#!/usr/bin/env python3
"""
FlyMy.AI Runtime Host for Official NVIDIA/NOCA (Apache-2.0).

Downloads and runs the ACTUAL upstream NVIDIA/NOCA repository:
  - agent/ (noca-agent CLI, Pydantic-AI Planner, Executor, Approval Gate, Assessor, SQLite store)
  - controllers/terminal_controller/ (FastAPI HTTPS TLS + Bearer-authenticated terminal & file service)

Bridges noca-agent's OpenAI-compatible model endpoint (http://127.0.0.1:8009/v1/chat/completions)
to FlyMy.AI's private GPU vLLM server through the platform's scoped server handle (`flymy_server.py`).
"""

from __future__ import annotations

import asyncio
import datetime
import inspect
import ipaddress
import json
import os
import secrets
import shutil
import ssl
import subprocess
import sys
import tarfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

# Ensure /flymy server SDK is importable
if "/flymy" not in sys.path:
    sys.path.insert(0, "/flymy")

NOCA_REPO = "https://github.com/NVIDIA/NOCA"
NOCA_COMMIT = "532a0fc983640b6540d47e6d6e0007792c27620c"
NOCA_TARBALL_URL = f"https://github.com/NVIDIA/NOCA/archive/{NOCA_COMMIT}.tar.gz"
GPU_MODEL_ID = os.environ.get("NOCA_GPU_MODEL", "Qwen/Qwen2.5-7B-Instruct-AWQ")

PORT = int(os.environ.get("PORT", "8080"))
OPENAI_PROXY_PORT = 8009
TERMINAL_CONTROLLER_PORT = 8002

BASE_DIR = Path("/tmp/noca-official")
SRC_DIR = BASE_DIR / "src"
VENV_DIR = BASE_DIR / "venv"
CERTS_DIR = BASE_DIR / "certs"
STATE_DIR = BASE_DIR / "agent-state"
WORKSPACE_DIR = BASE_DIR / "workspace"
CONFIG_PATH = BASE_DIR / "agent.toml"

LOCK = threading.Lock()
BOOTSTRAP_STATE: dict[str, Any] = {
    "status": "starting",
    "stage": "init",
    "error": None,
    "started_at": time.time(),
    "ready_at": None,
    "upstream_repo": NOCA_REPO,
    "upstream_commit": NOCA_COMMIT,
    "gpu_model": GPU_MODEL_ID,
    "noca_agent_bin": None,
    "config_check": None,
    "terminal_controller_pid": None,
    "terminal_controller_health": None,
    "flymy_sdk_loaded": False,
    "vllm_calls": 0,
    "vllm_last_ms": None,
    "vllm_last_error": None,
    "log": [],
}

SERVICE_TOKEN: str = ""
TERMINAL_PROC: subprocess.Popen | None = None
ACTIVE_TASKS: dict[str, dict[str, Any]] = {}


def log_boot(msg: str) -> None:
    ts = datetime.datetime.now(datetime.timezone.utc).strftime("%H:%M:%S")
    line = f"[{ts}] {msg}"
    print(line, flush=True)
    with LOCK:
        BOOTSTRAP_STATE["log"].append(line)
        if len(BOOTSTRAP_STATE["log"]) > 80:
            BOOTSTRAP_STATE["log"] = BOOTSTRAP_STATE["log"][-80:]


# ---------------- FlyMy.AI Scoped Server Handle Client ----------------

_FLYMY_SDK: Any = None
_RUNTIME_TOKEN_CACHE: dict[str, Any] = {"token": None, "exp": 0.0}


def init_flymy_sdk() -> None:
    global _FLYMY_SDK
    for mod_name in ("flymy_server", "flymy"):
        try:
            mod = __import__(mod_name)
            _FLYMY_SDK = getattr(mod, "flymy", mod)
            BOOTSTRAP_STATE["flymy_sdk_loaded"] = True
            log_boot(f"Loaded platform server SDK: {mod_name} (attrs={ [a for a in dir(_FLYMY_SDK) if not a.startswith('_')][:10] })")
            return
        except Exception:
            continue
    log_boot("Platform flymy_server module not found; will use FLYMY_SERVER_IDENTITY REST fallback")


def _get_runtime_token() -> tuple[str, str]:
    api_base = (
        os.environ.get("FLYMY_API_URL")
        or os.environ.get("FLYMY_RUNTIME_URL")
        or os.environ.get("FLYMY_BACKEND_URL")
        or "https://backend.flymy.ai"
    ).rstrip("/")
    now = time.time()
    if _RUNTIME_TOKEN_CACHE["token"] and now < _RUNTIME_TOKEN_CACHE["exp"] - 30:
        return api_base, _RUNTIME_TOKEN_CACHE["token"]
    identity = os.environ.get("FLYMY_SERVER_IDENTITY", "").strip()
    if not identity:
        raise RuntimeError("FLYMY_SERVER_IDENTITY not present in server environment")
    req = urllib.request.Request(
        f"{api_base}/api/v1/agents/apps/runtime/token/",
        data=b"{}",
        headers={
            "Authorization": f"Bearer {identity}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    tok = data.get("token") or data.get("access_token") or data.get("handles_token")
    ttl = float(data.get("expires_in") or data.get("ttl_seconds") or 600)
    if not tok:
        raise RuntimeError(f"Unexpected runtime token response keys: {list(data.keys())}")
    _RUNTIME_TOKEN_CACHE["token"] = tok
    _RUNTIME_TOKEN_CACHE["exp"] = now + ttl
    return api_base, tok


def call_vllm_via_flymy(payload: dict[str, Any]) -> dict[str, Any]:
    """Forward an OpenAI chat/completions payload to the private GPU vLLM server via FlyMy.AI handles."""
    t0 = time.monotonic()
    # Force non-streaming over server_call:server JSON handle (noca-agent sets stream=false by default)
    clean_payload = dict(payload)
    clean_payload["stream"] = False
    clean_payload.pop("stream_options", None)

    # Enforce 64 KiB server_call:server limit gracefully by trimming long older tool outputs if needed
    raw_bytes = json.dumps(clean_payload, separators=(",", ":")).encode("utf-8")
    if len(raw_bytes) > 61000 and isinstance(clean_payload.get("messages"), list):
        msgs = list(clean_payload["messages"])
        for i in range(1, max(1, len(msgs) - 2)):
            c = msgs[i].get("content")
            if isinstance(c, str) and len(c) > 2000:
                msgs[i] = dict(msgs[i], content=c[:1800] + "\n...[compacted for 64KiB handle]")
        clean_payload["messages"] = msgs

    try:
        if _FLYMY_SDK is not None and hasattr(_FLYMY_SDK, "call"):
            res = _FLYMY_SDK.call("vllm", clean_payload)
            if inspect.isawaitable(res):
                res = asyncio.run(res)
            if isinstance(res, dict) and "result" in res and "choices" not in res and isinstance(res["result"], dict):
                res = res["result"]
            if isinstance(res, dict) and "body" in res and "choices" not in res and isinstance(res["body"], dict):
                res = res["body"]
        else:
            api_base, tok = _get_runtime_token()
            req = urllib.request.Request(
                f"{api_base}/api/v1/agents/apps/runtime/call/vllm/",
                data=json.dumps({"input": clean_payload}).encode("utf-8"),
                headers={
                    "Authorization": f"Bearer {tok}",
                    "Content-Type": "application/json",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=110) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            res = data.get("output") or data.get("result") or data.get("data") or data

        dt_ms = round((time.monotonic() - t0) * 1000, 1)
        with LOCK:
            BOOTSTRAP_STATE["vllm_calls"] += 1
            BOOTSTRAP_STATE["vllm_last_ms"] = dt_ms
            BOOTSTRAP_STATE["vllm_last_error"] = None
        return res
    except Exception as exc:
        err_msg = str(exc)
        if isinstance(exc, urllib.error.HTTPError):
            try:
                err_msg = f"HTTP {exc.code}: {exc.read().decode('utf-8', 'replace')[:400]}"
            except Exception:
                pass
        with LOCK:
            BOOTSTRAP_STATE["vllm_last_error"] = err_msg
        raise RuntimeError(err_msg) from exc


# ---------------- Local OpenAI-Compatible Proxy (127.0.0.1:8009) ----------------

class OpenAIProxyHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        return

    def _send_json(self, code: int, obj: Any) -> None:
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path.rstrip("/") in ("/v1/models", "/models"):
            self._send_json(200, {
                "object": "list",
                "data": [{"id": GPU_MODEL_ID, "object": "model", "owned_by": "flymy-gpu-vllm"}],
            })
            return
        self._send_json(200, {"status": "ok", "model": GPU_MODEL_ID})

    def do_POST(self) -> None:
        if self.path.rstrip("/") not in ("/v1/chat/completions", "/chat/completions"):
            self._send_json(404, {"error": {"message": f"Unsupported path {self.path}"}})
            return
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8"))
        except Exception as exc:
            self._send_json(400, {"error": {"message": f"Invalid JSON: {exc}"}})
            return
        try:
            result = call_vllm_via_flymy(payload)
            self._send_json(200, result)
        except Exception as exc:
            log_boot(f"OpenAI proxy vLLM error: {exc}")
            self._send_json(503, {"error": {"message": str(exc), "type": "vllm_upstream_error"}})


def start_openai_proxy() -> None:
    srv = ThreadingHTTPServer(("127.0.0.1", OPENAI_PROXY_PORT), OpenAIProxyHandler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    log_boot(f"Local OpenAI->FlyMy GPU bridge listening on http://127.0.0.1:{OPENAI_PROXY_PORT}/v1")


# ---------------- Self-Signed TLS CA + Server Cert (NVIDIA Controller Spec) ----------------

def generate_noca_tls_and_token(venv_python: Path) -> None:
    global SERVICE_TOKEN
    CERTS_DIR.mkdir(parents=True, exist_ok=True)
    SERVICE_TOKEN = secrets.token_hex(32)
    token_file = CERTS_DIR / "service-auth-token"
    token_file.write_text(SERVICE_TOKEN + "\n", encoding="utf-8")
    os.chmod(token_file, 0o600)

    cert_script = r"""
import datetime, ipaddress
from pathlib import Path
from cryptography import x509
from cryptography.x509.oid import NameOID
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa

certs = Path("/tmp/noca-official/certs")
now = datetime.datetime.now(datetime.timezone.utc)

ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "NOCA FlyMy Local CA")])
ca_cert = (
    x509.CertificateBuilder()
    .subject_name(ca_name)
    .issuer_name(ca_name)
    .public_key(ca_key.public_key())
    .serial_number(x509.random_serial_number())
    .not_valid_before(now - datetime.timedelta(minutes=5))
    .not_valid_after(now + datetime.timedelta(days=30))
    .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
    .sign(ca_key, hashes.SHA256())
)

srv_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
srv_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "127.0.0.1")])
srv_cert = (
    x509.CertificateBuilder()
    .subject_name(srv_name)
    .issuer_name(ca_name)
    .public_key(srv_key.public_key())
    .serial_number(x509.random_serial_number())
    .not_valid_before(now - datetime.timedelta(minutes=5))
    .not_valid_after(now + datetime.timedelta(days=30))
    .add_extension(
        x509.SubjectAlternativeName([
            x509.IPAddress(ipaddress.IPv4Address("127.0.0.1")),
            x509.DNSName("localhost"),
        ]),
        critical=False,
    )
    .sign(ca_key, hashes.SHA256())
)

(certs / "ca.pem").write_bytes(ca_cert.public_bytes(serialization.Encoding.PEM))
(certs / "server-cert.pem").write_bytes(srv_cert.public_bytes(serialization.Encoding.PEM))
(certs / "server-key.pem").write_bytes(
    srv_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.TraditionalOpenSSL,
        encryption_algorithm=serialization.NoEncryption(),
    )
)
"""
    subprocess.run([str(venv_python), "-c", cert_script], check=True)
    os.chmod(CERTS_DIR / "server-key.pem", 0o600)
    log_boot("Generated TLS CA, 127.0.0.1 SAN cert, and bearer token for NVIDIA controllers")


def check_terminal_controller_health() -> dict[str, Any]:
    ca_file = CERTS_DIR / "ca.pem"
    if not ca_file.is_file() or not SERVICE_TOKEN:
        return {"ok": False, "error": "certs_not_ready"}
    ctx = ssl.create_default_context(cafile=str(ca_file))
    req = urllib.request.Request(
        f"https://127.0.0.1:{TERMINAL_CONTROLLER_PORT}/health",
        headers={"Authorization": f"Bearer {SERVICE_TOKEN}"},
    )
    try:
        with urllib.request.urlopen(req, context=ctx, timeout=5) as r:
            return {"ok": True, "status": r.status, "body": json.loads(r.read().decode("utf-8"))}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


# ---------------- Official NVIDIA/NOCA Bootstrap ----------------

def noca_env() -> dict[str, str]:
    env = dict(os.environ)
    env["NOCA_AGENT_MODELS__DEFAULT__API_KEY"] = "flymy-internal-gpu-bridge"
    env["NOCA_AGENT_SERVICES__AUTH_TOKEN"] = SERVICE_TOKEN
    env["OPENSHELL"] = "true"
    env["PYTHONUNBUFFERED"] = "1"
    return env


def run_noca_cli(args: list[str], timeout: float = 180.0) -> dict[str, Any]:
    noca_bin = VENV_DIR / "bin" / "noca-agent"
    if not noca_bin.is_file():
        return {"ok": False, "error": {"code": "not_ready", "message": "noca-agent is still installing"}}
    cmd = [str(noca_bin), "--config", str(CONFIG_PATH), *args]
    t0 = time.monotonic()
    try:
        proc = subprocess.run(
            cmd,
            env=noca_env(),
            capture_output=True,
            text=True,
            timeout=timeout,
            cwd=str(BASE_DIR),
        )
        dt_ms = round((time.monotonic() - t0) * 1000, 1)
        out = proc.stdout.strip()
        parsed: Any = None
        if out:
            try:
                parsed = json.loads(out)
            except Exception:
                # Some commands may print multiple lines; take last JSON object
                for line in reversed(out.splitlines()):
                    line = line.strip()
                    if line.startswith("{"):
                        try:
                            parsed = json.loads(line)
                            break
                        except Exception:
                            pass
        if isinstance(parsed, dict):
            parsed.setdefault("_meta", {})["exit_code"] = proc.returncode
            parsed["_meta"]["duration_ms"] = dt_ms
            if proc.stderr.strip():
                parsed["_meta"]["stderr_tail"] = proc.stderr.strip()[-600:]
            return parsed
        return {
            "ok": proc.returncode == 0,
            "exit_code": proc.returncode,
            "duration_ms": dt_ms,
            "stdout": out[-1200:],
            "stderr": proc.stderr.strip()[-1200:],
        }
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": {"code": "timeout", "message": f"noca-agent timed out after {timeout}s"}}
    except Exception as exc:
        return {"ok": False, "error": {"code": "exec_error", "message": str(exc)}}


def bootstrap_nvidia_noca() -> None:
    global TERMINAL_PROC
    try:
        BASE_DIR.mkdir(parents=True, exist_ok=True)
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        WORKSPACE_DIR.mkdir(parents=True, exist_ok=True)

        # Seed a real README in target workspace so NOCA terminal tasks have rich context
        (WORKSPACE_DIR / "README.txt").write_text(
            "Official NVIDIA/NOCA Target Workspace on FlyMy.AI\n"
            f"Upstream: {NOCA_REPO}\n"
            f"Commit:   {NOCA_COMMIT}\n"
            f"GPU LLM:  {GPU_MODEL_ID}\n",
            encoding="utf-8",
        )

        # Stage 1: Download official NVIDIA/NOCA tarball
        BOOTSTRAP_STATE["stage"] = "downloading_nvidia_noca"
        tar_path = BASE_DIR / "noca.tar.gz"
        if not (SRC_DIR / "agent" / "pyproject.toml").is_file():
            log_boot(f"Downloading official NVIDIA/NOCA tarball ({NOCA_COMMIT[:10]})...")
            req = urllib.request.Request(NOCA_TARBALL_URL, headers={"User-Agent": "flymy-noca-runtime/1.0"})
            with urllib.request.urlopen(req, timeout=90) as resp, open(tar_path, "wb") as fh:
                shutil.copyfileobj(resp, fh)
            log_boot(f"Downloaded {tar_path.stat().st_size:,} bytes; extracting...")
            with tarfile.open(tar_path, "r:gz") as tf:
                tf.extractall(BASE_DIR)
            extracted = BASE_DIR / f"NOCA-{NOCA_COMMIT}"
            if SRC_DIR.exists():
                shutil.rmtree(SRC_DIR)
            extracted.rename(SRC_DIR)
            tar_path.unlink(missing_ok=True)
            log_boot(f"Extracted official NVIDIA/NOCA to {SRC_DIR}")

        # Stage 2: Create Python 3.12 venv and install official noca-agent + terminal_controller deps
        BOOTSTRAP_STATE["stage"] = "installing_noca_agent"
        venv_py = VENV_DIR / "bin" / "python"
        venv_pip = VENV_DIR / "bin" / "pip"
        if not (VENV_DIR / "bin" / "noca-agent").is_file():
            log_boot("Creating Python 3.12 virtualenv for NVIDIA noca-agent + terminal_controller...")
            subprocess.run([sys.executable, "-m", "venv", str(VENV_DIR)], check=True)
            log_boot("Installing official NVIDIA/NOCA agent package + FastAPI/Uvicorn/aiofiles...")
            p = subprocess.run(
                [
                    str(venv_pip),
                    "install",
                    "--no-cache-dir",
                    "--quiet",
                    str(SRC_DIR / "agent"),
                    "fastapi>=0.115,<1",
                    "uvicorn[standard]>=0.32,<1",
                    "aiofiles>=23.0.0",
                ],
                capture_output=True,
                text=True,
                timeout=300,
            )
            if p.returncode != 0:
                raise RuntimeError(f"pip install failed ({p.returncode}): {(p.stderr or p.stdout)[-1200:]}")
            log_boot("Installed official NVIDIA noca-agent wheel & controller runtime dependencies")

        BOOTSTRAP_STATE["noca_agent_bin"] = str(VENV_DIR / "bin" / "noca-agent")

        # Stage 3: Generate TLS certs + bearer token
        BOOTSTRAP_STATE["stage"] = "generating_tls_certs"
        generate_noca_tls_and_token(venv_py)

        # Stage 4: Write official agent.toml
        BOOTSTRAP_STATE["stage"] = "writing_agent_toml"
        CONFIG_PATH.write_text(
            f"""# Official NVIDIA/NOCA agent.toml generated by FlyMy.AI runtime
state_dir = "{STATE_DIR}"

[models.default]
model = "{GPU_MODEL_ID}"
base_url = "http://127.0.0.1:{OPENAI_PROXY_PORT}/v1"
temperature = 0.0
max_output_tokens = 2048
context_window = 8192

[services]
base_host = "127.0.0.1"
computer_use_port = 8000
browser_port = 8001
terminal_use_port = {TERMINAL_CONTROLLER_PORT}
ca_file = "{CERTS_DIR / 'ca.pem'}"

[parser]
enabled = false

[limits]
max_steps = 10
max_substeps = 10
max_model_requests = 20
concurrency = 1
request_timeout_seconds = 100
tool_retries = 2
model_retries = 2
model_retry_seconds = 30
""",
            encoding="utf-8",
        )

        # Stage 5: Start official NVIDIA controllers/terminal_controller over HTTPS TLS + Bearer auth
        BOOTSTRAP_STATE["stage"] = "starting_terminal_controller"
        ctrl_env = dict(os.environ)
        ctrl_env["PYTHONPATH"] = str(SRC_DIR / "controllers")
        ctrl_env["NOCA_SERVICE_AUTH_TOKEN_FILE"] = str(CERTS_DIR / "service-auth-token")
        ctrl_env["NOCA_SERVICE_TLS_CERT_FILE"] = str(CERTS_DIR / "server-cert.pem")
        ctrl_env["NOCA_SERVICE_TLS_KEY_FILE"] = str(CERTS_DIR / "server-key.pem")
        ctrl_env["NOCA_SERVICE_TLS_CA_FILE"] = str(CERTS_DIR / "ca.pem")
        ctrl_env["NOCA_SERVICE_AUTH_PUBLIC_DOCS"] = "false"
        ctrl_env["TERMINAL_HOST"] = "127.0.0.1"
        ctrl_env["TERMINAL_PORT"] = str(TERMINAL_CONTROLLER_PORT)
        ctrl_env["TERMINAL_USE_RELOAD"] = "false"
        ctrl_env["TERMINAL_WORKING_DIRECTORY"] = str(WORKSPACE_DIR)
        ctrl_env["PYTHONUNBUFFERED"] = "1"

        ctrl_log = open(BASE_DIR / "terminal_controller.log", "w", encoding="utf-8")
        TERMINAL_PROC = subprocess.Popen(
            [str(venv_py), str(SRC_DIR / "controllers" / "terminal_controller" / "run_server.py")],
            cwd=str(SRC_DIR / "controllers"),
            env=ctrl_env,
            stdout=ctrl_log,
            stderr=subprocess.STDOUT,
        )
        BOOTSTRAP_STATE["terminal_controller_pid"] = TERMINAL_PROC.pid
        log_boot(f"Started official NVIDIA terminal_controller (pid={TERMINAL_PROC.pid}) on https://127.0.0.1:{TERMINAL_CONTROLLER_PORT}")

        # Wait up to 25s for terminal_controller HTTPS health
        health = {"ok": False}
        for _ in range(50):
            health = check_terminal_controller_health()
            if health.get("ok"):
                break
            time.sleep(0.5)
        BOOTSTRAP_STATE["terminal_controller_health"] = health
        if not health.get("ok"):
            tail = (BASE_DIR / "terminal_controller.log").read_text(encoding="utf-8", errors="replace")[-1000:]
            raise RuntimeError(f"NVIDIA terminal_controller failed health check: {health} | log: {tail}")
        log_boot(f"NVIDIA terminal_controller HTTPS health OK: {health.get('body')}")

        # Stage 6: Verify official noca-agent config --check
        BOOTSTRAP_STATE["stage"] = "verifying_noca_config"
        chk = run_noca_cli(["config", "--check"], timeout=30)
        BOOTSTRAP_STATE["config_check"] = chk
        if not chk.get("ok"):
            raise RuntimeError(f"noca-agent config --check failed: {chk}")

        BOOTSTRAP_STATE["stage"] = "ready"
        BOOTSTRAP_STATE["status"] = "ready"
        BOOTSTRAP_STATE["ready_at"] = time.time()
        log_boot(f"Official NVIDIA/NOCA runtime READY in {BOOTSTRAP_STATE['ready_at'] - BOOTSTRAP_STATE['started_at']:.1f}s!")
    except Exception as exc:
        BOOTSTRAP_STATE["status"] = "failed"
        BOOTSTRAP_STATE["error"] = str(exc)
        log_boot(f"BOOTSTRAP FAILED: {exc}")


# ---------------- Async Background Task Runner for noca-agent ----------------

def _spawn_noca_background(task_id: str, cli_args: list[str], mode: str) -> None:
    def _worker() -> None:
        with LOCK:
            ACTIVE_TASKS.setdefault(task_id, {})
            ACTIVE_TASKS[task_id].update({
                "task_id": task_id,
                "running": True,
                "last_command": mode,
                "started_at": time.time(),
                "finished_at": None,
                "last_output": None,
            })
        res = run_noca_cli(cli_args, timeout=240.0)
        with LOCK:
            ACTIVE_TASKS[task_id].update({
                "running": False,
                "finished_at": time.time(),
                "last_output": res,
            })

    t = threading.Thread(target=_worker, daemon=True)
    t.start()


def list_workspace_files() -> list[dict[str, Any]]:
    out = []
    if not WORKSPACE_DIR.is_dir():
        return out
    for p in sorted(WORKSPACE_DIR.rglob("*")):
        if p.is_file():
            rel = str(p.relative_to(WORKSPACE_DIR))
            size = p.stat().st_size
            preview = ""
            if size <= 8192:
                try:
                    preview = p.read_text(encoding="utf-8", errors="replace")
                except Exception:
                    preview = "<binary>"
            out.append({"path": rel, "size": size, "preview": preview})
            if len(out) >= 40:
                break
    return out


# ---------------- Unified RPC Dispatcher ----------------

def handle_rpc(body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    action = str(body.get("action") or "health").strip()

    if action == "health":
        with LOCK:
            snap = dict(BOOTSTRAP_STATE)
            snap["log"] = list(BOOTSTRAP_STATE["log"][-25:])
        if snap["status"] == "ready":
            snap["terminal_controller_health"] = check_terminal_controller_health()
        snap["uptime_s"] = round(time.time() - snap["started_at"], 1)
        return 200, snap

    if action == "probe_vllm":
        t0 = time.monotonic()
        try:
            res = call_vllm_via_flymy({
                "model": GPU_MODEL_ID,
                "max_tokens": 16,
                "temperature": 0,
                "messages": [{"role": "user", "content": "Reply with exactly: NOCA_GPU_OK"}],
            })
            content = ""
            choices = res.get("choices") or []
            if choices:
                content = (choices[0].get("message") or {}).get("content") or ""
            return 200, {
                "ok": True,
                "model": GPU_MODEL_ID,
                "latency_ms": round((time.monotonic() - t0) * 1000, 1),
                "reply": content.strip(),
                "usage": res.get("usage"),
            }
        except Exception as exc:
            return 200, {
                "ok": False,
                "model": GPU_MODEL_ID,
                "latency_ms": round((time.monotonic() - t0) * 1000, 1),
                "error": str(exc),
            }

    if BOOTSTRAP_STATE["status"] != "ready":
        return 200, {
            "ok": False,
            "bootstrapping": True,
            "status": BOOTSTRAP_STATE["status"],
            "stage": BOOTSTRAP_STATE["stage"],
            "error": BOOTSTRAP_STATE["error"],
            "log": BOOTSTRAP_STATE["log"][-15:],
        }

    if action == "config":
        return 200, run_noca_cli(["config", "--check"], timeout=20)

    if action == "list_tasks":
        return 200, run_noca_cli(["list"], timeout=20)

    if action == "workspace":
        return 200, {"ok": True, "root": str(WORKSPACE_DIR), "files": list_workspace_files()}

    if action == "start_task":
        query = str(body.get("query") or "").strip()
        if not query:
            return 400, {"ok": False, "error": "query is required"}
        task_id = str(body.get("task_id") or f"noca-{int(time.time())}-{secrets.token_hex(2)}").strip()
        approve_tools = bool(body.get("approve_tools", False))
        # Ensure terminal-only guidance so NOCA's real planner uses NVIDIA's live terminal_controller
        full_query = query
        if "terminal" not in query.lower():
            full_query = (
                f"{query}\n\n"
                "Environment note: Use the terminal_use controller on the target Linux host "
                f"(working directory {WORKSPACE_DIR}). Computer desktop and browser controllers are not running."
            )
        cli_args = ["run", "--task-id", task_id, "--query", full_query, "--mode", "sequential"]
        if approve_tools:
            cli_args.append("--approve-tools")
        _spawn_noca_background(task_id, cli_args, "run")
        return 200, {
            "ok": True,
            "task_id": task_id,
            "approve_tools": approve_tools,
            "command": f"noca-agent run --task-id {task_id} --mode sequential" + (" --approve-tools" if approve_tools else ""),
            "upstream": f"{NOCA_REPO}/commit/{NOCA_COMMIT[:10]}",
        }

    if action == "status":
        task_id = str(body.get("task_id") or "").strip()
        if not task_id:
            return 400, {"ok": False, "error": "task_id is required"}
        res = run_noca_cli(["status", "--task-id", task_id], timeout=20)
        with LOCK:
            res["_runner"] = ACTIVE_TASKS.get(task_id)
        return 200, res

    if action == "events":
        task_id = str(body.get("task_id") or "").strip()
        after = int(body.get("after") or 0)
        limit = min(200, max(1, int(body.get("limit") or 100)))
        if not task_id:
            return 400, {"ok": False, "error": "task_id is required"}
        res = run_noca_cli(["events", "--task-id", task_id, "--after", str(after), "--limit", str(limit)], timeout=20)
        with LOCK:
            res["_runner"] = ACTIVE_TASKS.get(task_id)
        return 200, res

    if action == "result":
        task_id = str(body.get("task_id") or "").strip()
        if not task_id:
            return 400, {"ok": False, "error": "task_id is required"}
        return 200, run_noca_cli(["result", "--task-id", task_id], timeout=20)

    if action == "respond":
        task_id = str(body.get("task_id") or "").strip()
        request_id = str(body.get("request_id") or "").strip()
        decision = body.get("decision")
        answer = body.get("answer")
        if not task_id or not request_id:
            return 400, {"ok": False, "error": "task_id and request_id are required"}
        args = ["respond", "--task-id", task_id, "--request-id", request_id]
        if decision in ("approve", "deny"):
            args += ["--decision", decision]
        elif answer is not None:
            args += ["--answer", str(answer)]
        else:
            return 400, {"ok": False, "error": "decision (approve|deny) or answer is required"}
        resp_res = run_noca_cli(args, timeout=20)
        if resp_res.get("ok"):
            _spawn_noca_background(task_id, ["resume", "--task-id", task_id], "resume")
        return 200, {"ok": bool(resp_res.get("ok")), "respond": resp_res, "resuming": bool(resp_res.get("ok"))}

    if action == "stop_task":
        task_id = str(body.get("task_id") or "").strip()
        if not task_id:
            return 400, {"ok": False, "error": "task_id is required"}
        return 200, run_noca_cli(["stop", "--task-id", task_id], timeout=20)

    return 400, {"ok": False, "error": f"Unknown action: {action}"}


# ---------------- Public HTTP + SSE Operator Server (port 8080) ----------------

class OperatorHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        return

    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

    def _send_json(self, code: int, obj: Any) -> None:
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self) -> None:
        if self.path.startswith("/health") or self.path == "/":
            code, obj = handle_rpc({"action": "health"})
            self._send_json(code, obj)
            return
        self._send_json(404, {"ok": False, "error": f"Not found: {self.path}"})

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(raw.decode("utf-8")) if raw else {}
        except Exception as exc:
            self._send_json(400, {"ok": False, "error": f"Invalid JSON: {exc}"})
            return

        # Site-bridge wraps payloads as {"input": ...} or passes direct JSON
        if isinstance(body, dict) and "input" in body and isinstance(body["input"], dict) and "action" not in body:
            body = body["input"]

        if self.path.rstrip("/") == "/stream":
            self._handle_sse_stream(body)
            return

        if self.path.rstrip("/") == "/rpc":
            code, obj = handle_rpc(body)
            self._send_json(code, obj)
            return

        self._send_json(404, {"ok": False, "error": f"Not found: {self.path}"})

    def _handle_sse_stream(self, body: dict[str, Any]) -> None:
        task_id = str(body.get("task_id") or "").strip()
        after = int(body.get("after") or 0)
        max_seconds = min(90, max(5, int(body.get("max_seconds") or 45)))

        self.send_response(200)
        self._cors()
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()

        def emit(event_name: str, payload: Any) -> None:
            chunk = f"event: {event_name}\ndata: {json.dumps(payload)}\n\n".encode("utf-8")
            self.wfile.write(chunk)
            self.wfile.flush()

        if not task_id:
            emit("error", {"error": "task_id is required"})
            return

        deadline = time.time() + max_seconds
        last_seq = after
        try:
            while time.time() < deadline:
                ev_res = run_noca_cli(["events", "--task-id", task_id, "--after", str(last_seq), "--limit", "100"], timeout=15)
                events = (ev_res.get("data") or {}).get("events") or []
                for ev in events:
                    seq = ev.get("sequence") or ev.get("seq") or 0
                    if isinstance(seq, int) and seq > last_seq:
                        last_seq = seq
                    emit("noca_event", ev)

                st_res = run_noca_cli(["status", "--task-id", task_id], timeout=15)
                st_data = st_res.get("data") or {}
                emit("noca_status", {
                    "task_id": task_id,
                    "status": st_data.get("status"),
                    "pending_requests": st_data.get("pending_requests") or [],
                    "last_seq": last_seq,
                    "vllm_calls": BOOTSTRAP_STATE["vllm_calls"],
                    "vllm_last_ms": BOOTSTRAP_STATE["vllm_last_ms"],
                })
                if st_data.get("status") in ("completed", "failed", "stopped", "waiting_for_approval", "waiting_for_input", "paused"):
                    break
                time.sleep(1.0)
            emit("done", {"task_id": task_id, "last_seq": last_seq})
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception as exc:
            try:
                emit("error", {"error": str(exc)})
            except Exception:
                pass


def main() -> None:
    init_flymy_sdk()
    start_openai_proxy()
    threading.Thread(target=bootstrap_nvidia_noca, daemon=True).start()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), OperatorHandler)
    log_boot(f"NVIDIA NOCA Official Operator HTTP+SSE server listening on 0.0.0.0:{PORT}")
    server.serve_forever()


if __name__ == "__main__":
    main()
