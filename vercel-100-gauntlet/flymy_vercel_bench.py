#!/usr/bin/env python3
"""
flymy-vercel-bench - One-command iTerm Vercel-Parity & Full-Stack Performance Gauntlet for FlyMy.AI.

Executes 100% live against public customer surfaces:
  - Agents MCP:      https://mcp-agents.flymy.ai/mcp
  - Public REST API: https://backend.flymy.ai/api/v1/agents/...
  - Hosted Edge:     https://app.flymy.ai/sites/...
  - AI LLM Gateway:  https://api.flymy.ai/openai/v1/chat/completions
  - GPU Relay SSE:   Direct compute connect() SSE (when --with-gpu and a GPU server is live)

Usage in iTerm:
  flymy-vercel-bench                          # Full suite (platform + frontend + backend + agents + load)
  flymy-vercel-bench --quick                  # Fast 25s smoke + perf pass
  flymy-vercel-bench --with-gpu               # Include live GPU vLLM multimodal SSE benchmark
  flymy-vercel-bench --suites platform,frontend,agents
  flymy-vercel-bench --concurrency 16 --requests 64 --csv my_run.csv
"""
from __future__ import annotations

import argparse
import base64
import concurrent.futures
import csv
import datetime as dt
import http.client
import io
import json
import os
import pathlib
import ssl
import statistics
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zlib
from dataclasses import dataclass, asdict
from typing import Any

MCP_URL = os.environ.get("FLYMY_MCP_URL", "https://mcp-agents.flymy.ai/mcp")
API_BASE = os.environ.get("FLYMY_BACKEND_URL", "https://backend.flymy.ai").rstrip("/")
GATEWAY_BASE = os.environ.get("FLYMY_GATEWAY_URL", "https://api.flymy.ai").rstrip("/")
DEFAULT_OWNER = os.environ.get("FLYMY_BENCH_OWNER", "denis8")
BENCH_APP_NAME = os.environ.get("FLYMY_BENCH_APP", f"{DEFAULT_OWNER}/flymy-vercel-bench-live")
OUT_DIR = pathlib.Path("/Users/denti/Projects/FlyMyAI/flymy-factory-test/vercel-100-gauntlet/bench_runs")

# ANSI colors for crisp iTerm output
C_RESET = "\033[0m"
C_BOLD = "\033[1m"
C_DIM = "\033[2m"
C_GREEN = "\033[38;5;42m"
C_RED = "\033[38;5;203m"
C_YELLOW = "\033[38;5;214m"
C_VIOLET = "\033[38;5;99m"
C_CYAN = "\033[38;5;45m"


@dataclass
class BenchResult:
    test_id: str
    suite: str
    name: str
    vercel_equiv: str
    status: str  # PASS | WARN | FAIL | SKIP
    p50_or_ttft_ms: float | None = None
    p95_or_total_ms: float | None = None
    max_ms: float | None = None
    throughput: str = ""
    error_rate_pct: float = 0.0
    detail: str = ""


def load_api_key(explicit: str | None = None) -> str:
    if explicit:
        return explicit.strip()
    if os.environ.get("FLYMYAI_API_KEY"):
        return os.environ["FLYMYAI_API_KEY"].strip()
    for p in (pathlib.Path("/Users/denti/Projects/.keys"), pathlib.Path.home() / ".flymyai_key"):
        if p.is_file():
            for line in p.read_text(encoding="utf-8").splitlines():
                if line.strip().startswith("FLYMYAI_API_KEY="):
                    return line.strip().split("=", 1)[1].strip().strip('"').strip("'")
    raise RuntimeError("FLYMYAI_API_KEY not found. Set env FLYMYAI_API_KEY or create ~/.flymyai_key")


def pct(vals: list[float], p: float) -> float:
    if not vals:
        return 0.0
    sv = sorted(vals)
    idx = max(0, min(len(sv) - 1, int(round((p / 100.0) * (len(sv) - 1)))))
    return round(sv[idx], 1)


def tiny_png_data_url() -> str:
    """Build a valid 64x64 RGB PNG in pure stdlib (zero Pillow needed) for multimodal tests."""
    w, h = 64, 64
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        for x in range(w):
            # Purple-to-dark gradient with white center square
            if 20 <= x <= 44 and 20 <= y <= 44:
                raw.extend((255, 255, 255))
            else:
                raw.extend((105, 86, 229))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack("!I", len(data)) + tag + data + struct.pack("!I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack("!IIBBBBB", w, h, 8, 2, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b"")
    return "data:image/png;base64," + base64.b64encode(png).decode("ascii")


class MCPClient:
    def __init__(self, api_key: str):
        self.api_key = api_key
        self.session_id: str | None = None
        self.init_ms: float = 0.0
        self._init()

    def _raw(self, payload: dict[str, Any], timeout: int = 60) -> tuple[str | None, str]:
        data = json.dumps(payload).encode("utf-8")
        hdrs = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        if self.session_id:
            hdrs["Mcp-Session-Id"] = self.session_id
        req = urllib.request.Request(MCP_URL, data=data, headers=hdrs, method="POST")
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.headers.get("Mcp-Session-Id"), r.read().decode("utf-8", errors="replace")

    def _init(self) -> None:
        t0 = time.perf_counter()
        sid, _ = self._raw({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "flymy-vercel-bench", "version": "1.0"},
            },
        })
        self.init_ms = round((time.perf_counter() - t0) * 1000, 1)
        self.session_id = sid
        self._raw({"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}})

    def call(self, name: str, arguments: dict[str, Any] | None = None, timeout: int = 60) -> tuple[dict[str, Any], float]:
        t0 = time.perf_counter()
        for attempt in range(2):
            try:
                _, txt = self._raw({
                    "jsonrpc": "2.0",
                    "id": int(time.time() * 1000) % 1000000,
                    "method": "tools/call",
                    "params": {"name": name, "arguments": arguments or {}},
                }, timeout=timeout)
                ms = round((time.perf_counter() - t0) * 1000, 1)
                for line in txt.splitlines():
                    if line.startswith("data: "):
                        d = json.loads(line[6:])
                        if "result" in d:
                            content = d["result"].get("content") or []
                            if content and isinstance(content[0].get("text"), str):
                                t = content[0]["text"]
                                try:
                                    return json.loads(t), ms
                                except Exception:
                                    return {"raw": t, "isError": d["result"].get("isError", False)}, ms
                            return d["result"], ms
                        if "error" in d:
                            return {"error": d["error"]}, ms
                return {"raw": txt}, ms
            except Exception as exc:
                if attempt == 0:
                    self.session_id = None
                    self._init()
                    continue
                return {"error": str(exc)}, round((time.perf_counter() - t0) * 1000, 1)
        return {"error": "unreachable"}, round((time.perf_counter() - t0) * 1000, 1)


def rest_call(api_key: str, method: str, path: str, body: dict[str, Any] | None = None, timeout: int = 30) -> tuple[int, Any, float]:
    url = f"{API_BASE}{path}" if path.startswith("/") else path
    data = json.dumps(body).encode("utf-8") if body is not None else None
    hdrs = {"X-API-KEY": api_key, "Content-Type": "application/json"}
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            ms = round((time.perf_counter() - t0) * 1000, 1)
            raw = r.read().decode("utf-8", errors="replace")
            try:
                return r.status, json.loads(raw), ms
            except Exception:
                return r.status, raw, ms
    except urllib.error.HTTPError as e:
        ms = round((time.perf_counter() - t0) * 1000, 1)
        raw = e.read().decode("utf-8", errors="replace")
        try:
            return e.code, json.loads(raw), ms
        except Exception:
            return e.code, {"raw": raw[:200]}, ms
    except Exception as e:
        return 0, {"error": str(e)}, round((time.perf_counter() - t0) * 1000, 1)


def print_result(r: BenchResult) -> None:
    col = {
        "PASS": C_GREEN,
        "WARN": C_YELLOW,
        "FAIL": C_RED,
        "SKIP": C_DIM,
    }.get(r.status, C_RESET)
    p50_s = f"{r.p50_or_ttft_ms:6.1f}ms" if r.p50_or_ttft_ms is not None else "      --"
    p95_s = f"{r.p95_or_total_ms:6.1f}ms" if r.p95_or_total_ms is not None else "      --"
    tp_s = f"{r.throughput:14s}" if r.throughput else "            --"
    print(f"  {col}[{r.status:4s}]{C_RESET} {C_BOLD}{r.test_id:4s}{C_RESET} {r.name:42s} p50={p50_s}  p95={p95_s}  {tp_s}  {C_DIM}{r.detail[:72]}{C_RESET}", flush=True)


def build_bench_app_files(marker: str) -> list[dict[str, str]]:
    """Build a realistic full-stack Vercel-style app: SPA site + Python Flow + Storage + Secret."""
    yaml_text = f"""apiVersion: flymy.ai/v1alpha1
kind: App
metadata:
  name: {BENCH_APP_NAME}
  title: FlyMy Vercel Benchmark Live App
  version: "1.0.0"
runtime:
  compatibility_date: "2026-10-01"
access:
  visibility: public
secrets:
  BENCH_HMAC_SECRET:
    description: "Benchmark secret lifecycle check"
    purpose: general
    required: false
modules:
  web:
    use: flymy/site-bridge@^1.3.0
    with:
      path: site
      spa_fallback: true
resources:
  bench_kv:
    kind: Storage
    type: files
    scope: app
    retention: 7d
  worker:
    kind: Flow
    engine: flymy/code@1
    runtime: python-core
    entry: flows/worker.py
    input_schema:
      type: object
      properties:
        x:
          type: integer
        msg:
          type: string
"""
    index_html = f"""<!doctype html>
<html><head><meta charset="utf-8"><title>FlyMy Bench {marker}</title></head>
<body><div id="app" data-marker="{marker}">FlyMy Vercel Parity Bench {marker}</div>
<script src="./app.js"></script></body></html>
"""
    app_js = f'console.log("flymy-bench:{marker}"); window.__BENCH_MARKER__="{marker}";\n'
    flow_py = f"""def run(ctx, items):
    payload = items if isinstance(items, dict) else {{}}
    x = int(payload.get("x", 7))
    return {{"ok": True, "marker": "{marker}", "square": x * x, "echo": payload.get("msg", "hello")}}
"""
    return [
        {"path": "flymy.yaml", "content": yaml_text},
        {"path": "site/index.html", "content": index_html},
        {"path": "site/app.js", "content": app_js},
        {"path": "site/data.json", "content": json.dumps({"marker": marker, "status": "ok"})},
        {"path": "flows/worker.py", "content": flow_py},
    ]


def build_vercel_import_files() -> list[dict[str, str]]:
    """Create files simulating a real Next.js App Router + vercel.json + leaked secret repo."""
    return [
        {"path": "package.json", "content": json.dumps({
            "name": "acme-nextjs-vercel-bench",
            "scripts": {"build": "next build", "start": "next start"},
            "dependencies": {"next": "15.1.0", "react": "19.0.0", "react-dom": "19.0.0"},
        })},
        {"path": "next.config.mjs", "content": "export default { output: 'export', images: { unoptimized: true } };\n"},
        {"path": "vercel.json", "content": json.dumps({
            "rewrites": [{"source": "/(.*)", "destination": "/index.html"}],
            "redirects": [{"source": "/old", "destination": "/new", "permanent": True}],
            "headers": [{"source": "/(.*)", "headers": [{"key": "X-Bench", "value": "1"}]}],
            "env": {"NEXT_PUBLIC_APP": "bench", "SECRET_TOKEN": "@vercel-secret-tok"},
        })},
        {"path": "app/page.tsx", "content": "export default function Page() { return <main>Hello FlyMy</main>; }\n"},
        {"path": ".env", "content": "SUPER_SECRET=must_not_be_kept\n"},
        {"path": ".vercel/auth.json", "content": '{"token":"secret_vercel_auth"}\n'},
    ]


def run_suite_platform(api_key: str, mcp: MCPClient, state: dict[str, Any]) -> list[BenchResult]:
    out: list[BenchResult] = []
    print(f"\n{C_VIOLET}{C_BOLD}▸ SUITE 1: Platform Control Plane & Onboarding (занос на платформу){C_RESET}", flush=True)

    # P01: MCP handshake
    r = BenchResult("P01", "platform", "MCP Session Initialize", "Control Plane Handshake",
                    "PASS" if mcp.session_id else "FAIL", mcp.init_ms, mcp.init_ms, mcp.init_ms,
                    detail=f"session={str(mcp.session_id)[:12]}")
    print_result(r); out.append(r)

    # P02: Catalogs (apps + compute)
    ac, ac_ms = mcp.call("apps_catalog", {})
    cc, cc_ms = mcp.call("compute_catalog", {})
    gpu_cnt = len(cc.get("gpus") or cc.get("offers") or []) if isinstance(cc, dict) else 0
    cpu_cnt = len(cc.get("cpu_sizes") or cc.get("cpus") or []) if isinstance(cc, dict) else 0
    ok_cat = not ac.get("error") and not cc.get("error")
    r = BenchResult("P02", "platform", "Apps & Compute Catalog Discovery", "Regions / Compute Catalog API",
                    "PASS" if ok_cat else "FAIL", round((ac_ms + cc_ms) / 2, 1), max(ac_ms, cc_ms), max(ac_ms, cc_ms),
                    detail=f"apps_catalog={ac_ms}ms compute_catalog={cc_ms}ms (gpus={gpu_cnt} cpus={cpu_cnt})")
    print_result(r); out.append(r)

    # P03: Real Vercel Migration Inspect & Secret Exclusion
    imp_files = build_vercel_import_files()
    up, up_ms = mcp.call("apps_source_upload", {"app": f"{DEFAULT_OWNER}/vg-cli-import-check", "files": imp_files})
    rev_id = up.get("source_revision_id") or up.get("id")
    if rev_id:
        ins, ins_ms = mcp.call("apps_migration_inspect", {"source_revision": rev_id})
        imp, imp_ms = mcp.call("apps_import_vercel", {"source_revision": rev_id, "app": f"{DEFAULT_OWNER}/vg-cli-import-check"})
        kept = json.dumps(up.get("files") or up.get("kept_files") or [])
        leaked = ".env" in kept or "auth.json" in kept
        verdict = ins.get("verdict") or (ins.get("roots") or [{}])[0].get("verdict")
        ok_imp = not leaked and bool(verdict) and not imp.get("error") and not imp.get("isError")
        r = BenchResult("P03", "platform", "Vercel Import + Scanner + Secret Filter", "Vercel Git/CLI Import",
                        "PASS" if ok_imp else "WARN", up_ms, round(up_ms + ins_ms + imp_ms, 1), round(up_ms + ins_ms + imp_ms, 1),
                        detail=f"verdict={verdict} secret_leaked={leaked} (up={up_ms:.0f}ms ins={ins_ms:.0f}ms imp={imp_ms:.0f}ms)")
    else:
        r = BenchResult("P03", "platform", "Vercel Import + Scanner + Secret Filter", "Vercel Git/CLI Import",
                        "FAIL", up_ms, up_ms, up_ms, error_rate_pct=100.0, detail=str(up)[:90])
    print_result(r); out.append(r)

    # P04: Plan + Deploy Preview (v1)
    marker_v1 = f"v1-{uuid.uuid4().hex[:6]}"
    files_v1 = build_bench_app_files(marker_v1)
    plan1, plan1_ms = mcp.call("apps_plan", {"files": files_v1, "environment": "preview"})
    ptok1 = plan1.get("plan_token")
    if ptok1:
        ap1, ap1_ms = mcp.call("apps_apply", {
            "files": files_v1, "environment": "preview", "plan_token": ptok1,
            "operation_key": f"bench-prev-{uuid.uuid4().hex[:8]}",
        })
        ver1 = ap1.get("version_number")
        ok_ap = ap1.get("status") == "succeeded" and bool(ver1)
        state["ver1"] = ver1
        state["marker_v1"] = marker_v1
        state["files_v1"] = files_v1
        r = BenchResult("P04", "platform", "App Plan + Preview Deploy (SPA+Flow+KV)", "Vercel Preview Deploy",
                        "PASS" if ok_ap else "FAIL", plan1_ms, round(plan1_ms + ap1_ms, 1), round(plan1_ms + ap1_ms, 1),
                        detail=f"plan={plan1_ms:.0f}ms apply={ap1_ms:.0f}ms preview=v{ver1} status={ap1.get('status')}")
    else:
        r = BenchResult("P04", "platform", "App Plan + Preview Deploy (SPA+Flow+KV)", "Vercel Preview Deploy",
                        "FAIL", plan1_ms, plan1_ms, plan1_ms, error_rate_pct=100.0, detail=str(plan1)[:90])
    print_result(r); out.append(r)

    # P05: Promote Preview -> Prod + Health + Logs
    if state.get("ver1"):
        pr_plan, prp_ms = mcp.call("projects_promote", {"project_id": f"app:{BENCH_APP_NAME}", "version_number": state["ver1"]})
        ptok_p = pr_plan.get("plan_token")
        if ptok_p:
            pr_ap, pra_ms = mcp.call("projects_promote", {
                "project_id": f"app:{BENCH_APP_NAME}", "version_number": state["ver1"],
                "plan_token": ptok_p, "operation_key": f"bench-prom-{uuid.uuid4().hex[:8]}",
            })
        else:
            pr_ap, pra_ms = pr_plan, 0.0
        pg, pg_ms = mcp.call("projects_get", {"project_id": f"app:{BENCH_APP_NAME}"})
        logs, logs_ms = mcp.call("projects_logs", {"project_id": f"app:{BENCH_APP_NAME}", "limit": 10})
        site_id = None
        for p in (pg.get("pages") or []):
            if isinstance(p, dict) and p.get("site"):
                site_id = p["site"]
                break
        state["site_id"] = site_id
        ok_pr = not pr_ap.get("error") and not pr_ap.get("isError") and not logs.get("error") and bool(site_id)
        r = BenchResult("P05", "platform", "Promote to Prod + Health + Logs API", "Vercel Atomic Promote + Logs",
                        "PASS" if ok_pr else "FAIL", round(prp_ms + pra_ms, 1), round(prp_ms + pra_ms + logs_ms, 1),
                        round(prp_ms + pra_ms + logs_ms, 1),
                        detail=f"promote={prp_ms+pra_ms:.0f}ms logs={logs_ms:.0f}ms site={str(site_id)[:12]}")
    else:
        r = BenchResult("P05", "platform", "Promote to Prod + Health + Logs API", "Vercel Atomic Promote + Logs",
                        "SKIP", detail="Skipped (P04 failed)")
    print_result(r); out.append(r)
    return out


def fetch_url(url: str, headers: dict[str, str] | None = None, method: str = "GET", timeout: int = 15) -> tuple[int, dict[str, str], bytes, float]:
    h = {"User-Agent": "Mozilla/5.0 FlyMyVercelBench/1.0"}
    if headers:
        h.update(headers)
    req = urllib.request.Request(url, headers=h, method=method)
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read()
            return r.status, {k.lower(): v for k, v in r.headers.items()}, body, round((time.perf_counter() - t0) * 1000, 1)
    except urllib.error.HTTPError as e:
        body = e.read()
        return e.code, {k.lower(): v for k, v in e.headers.items()}, body, round((time.perf_counter() - t0) * 1000, 1)
    except Exception:
        return 0, {}, b"", round((time.perf_counter() - t0) * 1000, 1)


def run_suite_frontend(api_key: str, mcp: MCPClient, state: dict[str, Any], conc: int, n_reqs: int) -> list[BenchResult]:
    out: list[BenchResult] = []
    print(f"\n{C_VIOLET}{C_BOLD}▸ SUITE 2: Hosted Frontend / SPA Edge Perf, Security & Zero-Downtime Cutover{C_RESET}", flush=True)

    site_id = state.get("site_id")
    if not site_id:
        pg, _ = mcp.call("projects_get", {"project_id": f"app:{BENCH_APP_NAME}"})
        for p in (pg.get("pages") or []):
            if isinstance(p, dict) and p.get("site"):
                site_id = p["site"]
                break
        state["site_id"] = site_id

    if not site_id:
        r = BenchResult("F01", "frontend", "SPA Edge Security & Load", "Vercel Edge Network", "SKIP", detail="No bench site_id")
        print_result(r); return [r]

    c_pub, pub, pub_ms = rest_call(api_key, "GET", f"/api/v1/agents/sites/{site_id}/")
    view_url = ((pub.get("view") or {}).get("url") if isinstance(pub, dict) else None) or ""
    if not view_url:
        c_pub2, pub2, pub_ms = rest_call(api_key, "POST", f"/api/v1/agents/sites/{site_id}/view/", {})
        view_url = ((pub2.get("view") or {}).get("url") if isinstance(pub2, dict) else None) or (pub2.get("url") if isinstance(pub2, dict) else "") or ""
        c_pub = c_pub2
    if not view_url:
        r = BenchResult("F01", "frontend", "SPA Deep Routes, Caching & Security", "Vercel Edge Static/SPA",
                        "FAIL", pub_ms, pub_ms, pub_ms, error_rate_pct=100.0, detail=f"public HTTP {c_pub} no view.url")
        print_result(r); return [r]

    base = view_url.rsplit("/index.html", 1)[0].rstrip("/") + "/"
    # F01: Deep SPA route, 404 missing asset, 404 config leak, ETag 304, Range 206, CSP/nosniff
    st_root, h_root, b_root, ms_root = fetch_url(base)
    st_deep, _, b_deep, ms_deep = fetch_url(base + "dashboard/settings")
    st_miss, _, _, _ = fetch_url(base + "does-not-exist.js")
    st_cfg, _, _, _ = fetch_url(base + "flymy.site.json")
    etag = h_root.get("etag")
    st_304 = 304
    if etag:
        st_304, _, _, _ = fetch_url(base, headers={"If-None-Match": etag})
    st_206, _, b_206, _ = fetch_url(base + "app.js", headers={"Range": "bytes=0-15"})
    has_csp = "sandbox" in h_root.get("content-security-policy", "")
    has_nosniff = h_root.get("x-content-type-options", "").lower() == "nosniff"

    checks = [st_root == 200, st_deep == 200, st_miss == 404, st_cfg == 404, st_304 == 304, st_206 == 206 and len(b_206) == 16, has_csp, has_nosniff]
    passed = sum(checks)
    r = BenchResult("F01", "frontend", "SPA Fallback, ETag/Range & CSP Security", "Vercel Edge Routing + Security",
                    "PASS" if passed == len(checks) else "WARN", ms_root, max(ms_root, ms_deep), max(ms_root, ms_deep),
                    detail=f"{passed}/{len(checks)} (root={st_root} deep={st_deep} miss={st_miss} cfg={st_cfg} 304={st_304} 206={st_206} csp={has_csp})")
    print_result(r); out.append(r)

    # F02: Concurrent Edge Load Test
    paths = [base, base + "dashboard/settings", base + "app.js", base + "data.json"]
    t_start = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(max_workers=conc) as ex:
        res_list = list(ex.map(lambda i: fetch_url(paths[i % len(paths)]), range(n_reqs)))
    wall = max(0.001, time.perf_counter() - t_start)
    ok_lat = [x[3] for x in res_list if x[0] == 200]
    errs = n_reqs - len(ok_lat)
    err_pct = round((errs / max(1, n_reqs)) * 100.0, 2)
    rps = round(len(ok_lat) / wall, 2)
    r = BenchResult("F02", "frontend", f"Frontend Edge Load (c={conc}, N={n_reqs})", "Vercel Edge CDN Throughput",
                    "PASS" if errs == 0 else "FAIL", pct(ok_lat, 50), pct(ok_lat, 95), max(ok_lat) if ok_lat else 0,
                    throughput=f"{rps} RPS", error_rate_pct=err_pct,
                    detail=f"{len(ok_lat)}/{n_reqs} HTTP 200 | p99={pct(ok_lat, 99)}ms max={max(ok_lat) if ok_lat else 0}ms")
    print_result(r); out.append(r)

    # F03: Zero-Downtime Promote Cutover Under Live Reads
    marker_v2 = f"v2-{uuid.uuid4().hex[:6]}"
    files_v2 = build_bench_app_files(marker_v2)
    stop_flag = {"done": False}
    read_stats: list[tuple[int, float, bool]] = []

    def reader_worker() -> None:
        while not stop_flag["done"]:
            st, _, body, ms = fetch_url(base)
            torn = (st == 200 and b"FlyMy Vercel Parity Bench" not in body)
            read_stats.append((st, ms, torn))
            time.sleep(0.06)

    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
        futs = [ex.submit(reader_worker) for _ in range(4)]
        t_cut0 = time.perf_counter()
        pl2, _ = mcp.call("apps_plan", {"files": files_v2, "environment": "preview"})
        cut_ok = False
        if pl2.get("plan_token"):
            ap2, _ = mcp.call("apps_apply", {
                "files": files_v2, "environment": "preview", "plan_token": pl2["plan_token"],
                "operation_key": f"bench-zd-{uuid.uuid4().hex[:8]}",
            })
            v2_num = ap2.get("version_number")
            if v2_num:
                pp2, _ = mcp.call("projects_promote", {"project_id": f"app:{BENCH_APP_NAME}", "version_number": v2_num})
                if pp2.get("plan_token"):
                    pr2, _ = mcp.call("projects_promote", {
                        "project_id": f"app:{BENCH_APP_NAME}", "version_number": v2_num,
                        "plan_token": pp2["plan_token"], "operation_key": f"bench-zdp-{uuid.uuid4().hex[:8]}",
                    })
                    cut_ok = not pr2.get("error") and not pr2.get("isError")
        cut_ms = round((time.perf_counter() - t_cut0) * 1000, 1)
        stop_flag["done"] = True
        for f in futs:
            f.result()

    n_reads = len(read_stats)
    s5xx = sum(1 for st, _, _ in read_stats if st >= 500 or st == 0)
    torns = sum(1 for _, _, t in read_stats if t)
    rlats = [ms for st, ms, _ in read_stats if st == 200]
    r = BenchResult("F03", "frontend", "Zero-Downtime Promote Cutover Under Load", "Vercel Atomic Deployment Cutover",
                    "PASS" if cut_ok and s5xx == 0 and torns == 0 else "FAIL",
                    pct(rlats, 50), pct(rlats, 95), cut_ms,
                    throughput=f"{n_reads} live reads", error_rate_pct=round((s5xx / max(1, n_reads)) * 100, 2),
                    detail=f"cutover={cut_ms:.0f}ms | 5xx={s5xx} torn_html={torns}")
    print_result(r); out.append(r)
    return out


def run_suite_backend(api_key: str, mcp: MCPClient, state: dict[str, Any]) -> list[BenchResult]:
    out: list[BenchResult] = []
    print(f"\n{C_VIOLET}{C_BOLD}▸ SUITE 3: Serverless Backend / Flows / Storage CAS / Secrets / Security{C_RESET}", flush=True)

    # B01: Flow test + Flow run + Execution trace
    ft, ft_ms = mcp.call("flow_test", {
        "app": BENCH_APP_NAME, "flow": "worker", "mode": "fixture_dry_run",
        "input": {"x": 9, "msg": "vercel-parity"},
    })
    ft_out = ft.get("output") if isinstance(ft, dict) else {}
    ok_ft = (ft.get("status") == "passed") or (isinstance(ft_out, dict) and ft_out.get("square") == 81)
    r = BenchResult("B01", "backend", "Python Flow Sandbox Execution", "Vercel Serverless Function Execution",
                    "PASS" if ok_ft else "WARN", ft_ms, ft_ms, ft_ms,
                    detail=f"status={ft.get('status')} output={str(ft_out)[:65]}")
    print_result(r); out.append(r)

    # B02: Storage CAS (412) + 0-byte + Unicode round-trip
    key_name = f"bench/cas-{uuid.uuid4().hex[:6]}.json"
    w1, w1_ms = mcp.call("apps_storage_write", {
        "app": BENCH_APP_NAME, "storage": "bench_kv", "path": key_name,
        "content": json.dumps({"v": 1, "ru": "привет", "emoji": "🚀"}), "if_match": "none",
        "operation_key": f"sto1-{uuid.uuid4().hex[:8]}",
    })
    w2, w2_ms = mcp.call("apps_storage_write", {
        "app": BENCH_APP_NAME, "storage": "bench_kv", "path": key_name,
        "content": '{"v":2}', "if_match": "none",
        "operation_key": f"sto2-{uuid.uuid4().hex[:8]}",
    })
    w0, _ = mcp.call("apps_storage_write", {
        "app": BENCH_APP_NAME, "storage": "bench_kv", "path": f"bench/empty-{uuid.uuid4().hex[:6]}.txt",
        "content": "", "operation_key": f"sto0-{uuid.uuid4().hex[:8]}",
    })
    w1_ok = not w1.get("error") and not w1.get("isError")
    w0_ok = not w0.get("error") and not w0.get("isError")
    w2_str = json.dumps(w2).lower()
    cas_rejected = ("412" in w2_str or "precondition" in w2_str or "exists" in w2_str or bool(w2.get("error")) or bool(w2.get("isError")))
    ok_sto = w1_ok and cas_rejected and w0_ok
    r = BenchResult("B02", "backend", "App Storage CAS (412) + 0-Byte + Unicode", "Vercel KV / Blob Optimistic Locking",
                    "PASS" if ok_sto else "WARN", w1_ms, max(w1_ms, w2_ms), max(w1_ms, w2_ms),
                    detail=f"write1_ok={w1_ok} cas_conflict_caught={cas_rejected} empty_ok={w0_ok}")
    print_result(r); out.append(r)

    # B03: Managed Secrets + Zero Plaintext Echo
    sec_name = "BENCH_HMAC_SECRET"
    sg, sg_ms = mcp.call("apps_secrets_generate", {"app": BENCH_APP_NAME, "name": sec_name})
    sl, sl_ms = mcp.call("apps_secrets_list", {"app": BENCH_APP_NAME})
    sl_txt = json.dumps(sl)
    ok_sec = not sg.get("error") and sec_name in sl_txt and "value" not in sl_txt.lower()
    r = BenchResult("B03", "backend", "Managed Secrets Generate + No-Leak List", "Vercel Encrypted Environment Secrets",
                    "PASS" if ok_sec else "WARN", sg_ms, round(sg_ms + sl_ms, 1), round(sg_ms + sl_ms, 1),
                    detail=f"generated={not sg.get('error')} listed={sec_name in sl_txt} no_plaintext_echo={'value' not in sl_txt.lower()}")
    print_result(r); out.append(r)

    # B04: AST Sandbox Security + Cross-Tenant Isolation
    bad_files = [
        {"path": "flymy.yaml", "content": f"apiVersion: flymy.ai/v1alpha1\nkind: App\nmetadata:\n  name: {DEFAULT_OWNER}/bench-sec-check\nruntime:\n  compatibility_date: '2026-10-01'\nmodules:\n  bad:\n    use: flymy/flow@^1\n    with:\n      entry: flow/evil.py\n"},
        {"path": "flow/evil.py", "content": "import os\ndef run(ctx, payload):\n    return {'env': dict(os.environ)}\n"},
    ]
    bp, bp_ms = mcp.call("apps_plan", {"files": bad_files, "environment": "preview"})
    ast_blocked = bool(bp.get("error") or bp.get("isError") or bp.get("lint_diagnostics") or not bp.get("plan_token"))
    st_xt, _, xt_ms = rest_call(api_key, "GET", "/api/v1/agents/projects/app:otheruser999/nonexistent-secret/")
    xt_blocked = st_xt in (403, 404)
    r = BenchResult("B04", "backend", "Flow AST Sandbox + Cross-Tenant Isolation", "Multi-Tenant Security & Sandboxing",
                    "PASS" if ast_blocked and xt_blocked else "FAIL", bp_ms, max(bp_ms, xt_ms), max(bp_ms, xt_ms),
                    detail=f"import_os_blocked={ast_blocked} cross_tenant_http={st_xt}")
    print_result(r); out.append(r)
    return out


def stream_gateway_sse(api_key: str, model: str, messages: list[dict[str, Any]], max_tokens: int = 24) -> tuple[int, float, float, int, str]:
    u = urllib.parse.urlsplit(f"{GATEWAY_BASE}/api/v1/{model}/openai/v1/chat/completions")
    payload = json.dumps({
        "model": model, "stream": True, "temperature": 0, "max_tokens": max_tokens, "messages": messages,
    }).encode("utf-8")
    hdrs = {
        "Authorization": f"Bearer {api_key}",
        "X-API-KEY": api_key,
        "Content-Type": "application/json",
        "Accept": "text/event-stream",
    }
    hc = http.client.HTTPSConnection(u.hostname or "", u.port or 443, context=ssl.create_default_context(), timeout=35)
    t0 = time.perf_counter()
    try:
        hc.request("POST", u.path, body=payload, headers=hdrs)
        resp = hc.getresponse()
        ttft = None
        chunks = 0
        out = []
        if resp.status == 200:
            for raw in resp:
                line = raw.decode("utf-8", "ignore").strip()
                if not line.startswith("data:"):
                    continue
                d = line[5:].strip()
                if not d or d == "[DONE]":
                    continue
                try:
                    delta = ((json.loads(d).get("choices") or [{}])[0].get("delta") or {}).get("content")
                    if delta:
                        if ttft is None:
                            ttft = (time.perf_counter() - t0) * 1000
                        chunks += 1
                        out.append(delta)
                except Exception:
                    pass
        else:
            out.append(resp.read().decode("utf-8", "ignore")[:120])
        tot = (time.perf_counter() - t0) * 1000
        return resp.status, round(ttft or tot, 1), round(tot, 1), chunks, "".join(out).strip()
    finally:
        hc.close()


def run_suite_agents(api_key: str, mcp: MCPClient, quick: bool) -> list[BenchResult]:
    out: list[BenchResult] = []
    print(f"\n{C_VIOLET}{C_BOLD}▸ SUITE 4: AI Agents, Neural Network Gateway SSE & Multilingual Tool Search{C_RESET}", flush=True)

    model = "flymyai/google-gemini-31-flash-lite-preview"
    # A01: Text SSE Streaming (4 turns)
    n_turns = 2 if quick else 4
    ttfts, tots, chunks_l, errs = [], [], [], 0
    for i in range(n_turns):
        st, ttft, tot, ch, txt = stream_gateway_sse(
            api_key, model, [{"role": "user", "content": f"Reply with 5 comma-separated colors (#{i})."}], max_tokens=20
        )
        if st == 200 and txt:
            ttfts.append(ttft); tots.append(tot); chunks_l.append(ch)
        else:
            errs += 1
    avg_tps = round(sum(chunks_l) / max(0.001, sum(tots) / 1000.0), 1) if tots else 0.0
    r = BenchResult("A01", "agents", f"AI Gateway Text SSE ({n_turns} turns)", "Vercel AI SDK Text Streaming",
                    "PASS" if errs == 0 else "FAIL", pct(ttfts, 50), pct(tots, 95), max(tots) if tots else 0,
                    throughput=f"{avg_tps} ch/s", error_rate_pct=round((errs / n_turns) * 100, 1),
                    detail=f"model={model.split('/')[-1]} TTFT p50={pct(ttfts, 50)}ms Total p50={pct(tots, 50)}ms")
    print_result(r); out.append(r)

    # A02: Multimodal Vision + Text SSE
    png = tiny_png_data_url()
    st, ttft, tot, ch, txt = stream_gateway_sse(api_key, model, [{
        "role": "user",
        "content": [
            {"type": "text", "text": "What color is the square in the center of this image? Reply in 3 words."},
            {"type": "image_url", "image_url": {"url": png}},
        ],
    }], max_tokens=16)
    r = BenchResult("A02", "agents", "AI Gateway Multimodal Vision SSE", "Vercel AI SDK Vision Streaming",
                    "PASS" if st == 200 and bool(txt) else "FAIL", ttft, tot, tot,
                    throughput=f"{ch} chunks", error_rate_pct=0.0 if st == 200 else 100.0,
                    detail=f"HTTP {st} out={txt[:50]!r}")
    print_result(r); out.append(r)

    # A03: Concurrent AI Gateway Burst (c=4, N=8 or N=4)
    n_burst = 4 if quick else 8
    t_b0 = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
        bres = list(ex.map(lambda i: stream_gateway_sse(
            api_key, model, [{"role": "user", "content": f"Say OK-{i}"}], max_tokens=10
        ), range(n_burst)))
    b_wall = max(0.001, time.perf_counter() - t_b0)
    b_ok = [x for x in bres if x[0] == 200]
    b_ttft = [x[1] for x in b_ok]
    b_tot = [x[2] for x in b_ok]
    r = BenchResult("A03", "agents", f"AI Gateway Concurrent Burst (c=4, N={n_burst})", "Concurrent AI Streaming Throughput",
                    "PASS" if len(b_ok) == n_burst else "FAIL", pct(b_ttft, 50), pct(b_tot, 95), max(b_tot) if b_tot else 0,
                    throughput=f"{round(len(b_ok)/b_wall, 2)} RPS",
                    error_rate_pct=round(((n_burst - len(b_ok)) / n_burst) * 100, 1),
                    detail=f"{len(b_ok)}/{n_burst} HTTP 200 | TTFT p50={pct(b_ttft, 50)}ms Total p95={pct(b_tot, 95)}ms")
    print_result(r); out.append(r)

    # A04: Multilingual MCP Tool Search (EN + RU + ZH)
    queries = ["send email via gmail", "отправить сообщение в slack", "搜索网页新闻"]
    q_lats, q_hits = [], 0
    for q in queries:
        res, ms = mcp.call("search_tools", {"query": q})
        q_lats.append(ms)
        if not res.get("error") and len(json.dumps(res)) > 80:
            q_hits += 1
    r = BenchResult("A04", "agents", "Multilingual Agent Tool Search (EN/RU/ZH)", "Agent Tool Discovery Latency",
                    "PASS" if q_hits == len(queries) else "WARN", pct(q_lats, 50), pct(q_lats, 95), max(q_lats),
                    throughput=f"{q_hits}/{len(queries)} hits",
                    detail=f"EN={q_lats[0]:.0f}ms RU={q_lats[1]:.0f}ms ZH={q_lats[2]:.0f}ms")
    print_result(r); out.append(r)
    return out


def run_suite_load(api_key: str, conc: int, n_reqs: int) -> list[BenchResult]:
    out: list[BenchResult] = []
    print(f"\n{C_VIOLET}{C_BOLD}▸ SUITE 5: Multi-Surface Platform Load & External SRE Health{C_RESET}", flush=True)

    # L01: Public Customer REST API Load
    endpoints = [
        f"/api/v1/agents/projects/app:{BENCH_APP_NAME}/",
        "/api/v1/agents/compute/catalog/",
        "/api/v1/agents/projects/",
    ]
    t0 = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(max_workers=conc) as ex:
        r_res = list(ex.map(lambda i: rest_call(api_key, "GET", endpoints[i % len(endpoints)]), range(n_reqs)))
    wall = max(0.001, time.perf_counter() - t0)
    ok_lat = [x[2] for x in r_res if x[0] == 200]
    errs = n_reqs - len(ok_lat)
    r = BenchResult("L01", "load", f"Public REST API Load (c={conc}, N={n_reqs})", "Vercel Control Plane REST API",
                    "PASS" if errs == 0 else "FAIL", pct(ok_lat, 50), pct(ok_lat, 95), max(ok_lat) if ok_lat else 0,
                    throughput=f"{round(len(ok_lat)/wall, 2)} RPS",
                    error_rate_pct=round((errs / max(1, n_reqs)) * 100, 2),
                    detail=f"{len(ok_lat)}/{n_reqs} HTTP 200 | p99={pct(ok_lat, 99)}ms")
    print_result(r); out.append(r)

    # L02: Agents MCP Gateway Concurrent Mixed Load
    mcp_conc = min(8, conc)
    mcp_n = min(32, max(12, n_reqs // 2))

    def mcp_worker(i: int) -> tuple[bool, float]:
        c = MCPClient(api_key)
        tool = ["apps_catalog", "compute_catalog", "projects_list"][i % 3]
        res, ms = c.call(tool, {})
        return (not res.get("error")), ms

    t0 = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(max_workers=mcp_conc) as ex:
        m_res = list(ex.map(mcp_worker, range(mcp_n)))
    wall = max(0.001, time.perf_counter() - t0)
    m_ok = [x[1] for x in m_res if x[0]]
    m_errs = mcp_n - len(m_ok)
    r = BenchResult("L02", "load", f"Agents MCP Gateway Load (c={mcp_conc}, N={mcp_n})", "MCP Control Plane Concurrency",
                    "PASS" if m_errs == 0 else "FAIL", pct(m_ok, 50), pct(m_ok, 95), max(m_ok) if m_ok else 0,
                    throughput=f"{round(len(m_ok)/wall, 2)} RPS",
                    error_rate_pct=round((m_errs / max(1, mcp_n)) * 100, 2),
                    detail=f"{len(m_ok)}/{mcp_n} OK across {mcp_conc} concurrent MCP sessions")
    print_result(r); out.append(r)

    # L03: External Public Surfaces Health
    hosts = [
        ("flymy.ai", "https://flymy.ai/", (200,)),
        ("app.flymy.ai", "https://app.flymy.ai/", (200,)),
        ("docs.flymy.ai", "https://docs.flymy.ai/", (200,)),
        ("backend-api", "https://backend.flymy.ai/api/v1/agents/compute/catalog/", (200, 401, 403)),
        ("mcp-oauth", "https://mcp-agents.flymy.ai/.well-known/oauth-protected-resource", (200,)),
    ]
    h_lats, h_ok = [], 0
    for _, url, wants in hosts:
        st, _, _, ms = fetch_url(url)
        h_lats.append(ms)
        if st in wants:
            h_ok += 1
    r = BenchResult("L03", "load", "External Public Surfaces Probe (5 hosts)", "External Edge & API Uptime",
                    "PASS" if h_ok == len(hosts) else "FAIL", pct(h_lats, 50), max(h_lats), max(h_lats),
                    throughput=f"{h_ok}/{len(hosts)} live",
                    error_rate_pct=round(((len(hosts) - h_ok) / len(hosts)) * 100, 1),
                    detail="flymy.ai, app, docs, backend, mcp-agents")
    print_result(r); out.append(r)
    return out


def run_suite_gpu(api_key: str, mcp: MCPClient) -> list[BenchResult]:
    out: list[BenchResult] = []
    print(f"\n{C_VIOLET}{C_BOLD}▸ SUITE 6: Dedicated GPU vLLM Multimodal SSE & Compute Broker{C_RESET}", flush=True)

    cl, cl_ms = mcp.call("compute_list", {})
    running_gpu = None
    for s in (cl.get("results") or []):
        if s.get("status") == "running" and s.get("kind") == "gpu":
            running_gpu = s
            break

    if not running_gpu:
        # $0-spend compute_plan dry-run across GPU classes (v1alpha1 top-level schema)
        plan, pl_ms = mcp.call("compute_plan", {
            "config": f"apiVersion: flymy.ai/v1alpha1\nkind: Workload\nmetadata:\n  name: {DEFAULT_OWNER}/bench-gpu-dryrun\nimage: flymy/stack-vllm@1\nplacement:\n  backend: broker\ngpu:\n  count: 1\n  classes: [rtx-6000-ada, l40s, rtx-4090, l4]\nttl: 2h\nargs:\n  - \"--model\"\n  - \"Qwen/Qwen3-VL-4B-Instruct\"\n"
        })
        ok_p = not plan.get("error") and not plan.get("isError")
        r = BenchResult("G01", "gpu", "GPU Broker 2h TTL Compute Plan ($0 dry-run)", "GPU Workload Planning",
                        "PASS" if ok_p else "WARN", pl_ms, pl_ms, pl_ms,
                        detail=f"No active GPU running; 2h plan ok={ok_p} (start a GPU to run live SSE bench)")
        print_result(r); out.append(r)
        return out

    sid = running_gpu["id"]
    gpu_model = (running_gpu.get("gpu") or {}).get("physical_gpu") or "GPU"
    c_conn, conn, conn_ms = rest_call(api_key, "POST", f"/api/v1/agents/compute/servers/{sid}/connect/", {})
    if c_conn != 200 or not isinstance(conn, dict) or not conn.get("url"):
        r = BenchResult("G01", "gpu", f"Live GPU SSE ({gpu_model})", "Dedicated GPU Inference",
                        "FAIL", conn_ms, conn_ms, conn_ms, error_rate_pct=100.0, detail=f"connect HTTP {c_conn}")
        print_result(r); out.append(r); return out

    u = urllib.parse.urlsplit(conn["url"].rstrip("/") + "/v1/chat/completions")
    hdrs = {"Content-Type": "application/json", "Accept": "text/event-stream", "Connection": "keep-alive"}
    hdrs.update(conn.get("headers") or {})
    if conn.get("token") and "Authorization" not in hdrs:
        hdrs["Authorization"] = f"Bearer {conn['token']}"

    # G01: Live Multimodal Vision+Text Keep-Alive SSE (5 turns)
    png = tiny_png_data_url()
    hc = http.client.HTTPSConnection(u.hostname or "", u.port or 443, context=ssl.create_default_context(), timeout=40)
    ttfts, tots, ok_cnt = [], [], 0
    for i in range(5):
        body = json.dumps({
            "model": "Qwen/Qwen3-VL-4B-Instruct", "stream": True, "temperature": 0, "max_tokens": 16,
            "messages": [
                {"role": "system", "content": "Output 1 compact action line: O <App>"},
                {"role": "user", "content": [
                    {"type": "text", "text": f"Cmd: Open Notes #{i}"},
                    {"type": "image_url", "image_url": {"url": png}},
                ]},
            ],
        }).encode()
        t0 = time.perf_counter()
        hc.request("POST", u.path, body=body, headers=hdrs)
        resp = hc.getresponse()
        ttft = None
        if resp.status == 200:
            ok_cnt += 1
            for raw in resp:
                s = raw.decode("utf-8", "ignore").strip()
                if s.startswith("data: ") and s != "data: [DONE]":
                    d = json.loads(s[6:])
                    if ((d.get("choices") or [{}])[0].get("delta") or {}).get("content") and ttft is None:
                        ttft = (time.perf_counter() - t0) * 1000
        else:
            resp.read()
        tot = (time.perf_counter() - t0) * 1000
        if resp.status == 200:
            ttfts.append(round(ttft or tot, 1)); tots.append(round(tot, 1))
    hc.close()
    r = BenchResult("G01", "gpu", f"Live GPU Multimodal SSE ({gpu_model})", "Dedicated Realtime Vision GPU",
                    "PASS" if ok_cnt == 5 else "FAIL", pct(ttfts, 50), pct(tots, 95), max(tots) if tots else 0,
                    throughput=f"{ok_cnt}/5 OK", error_rate_pct=round(((5 - ok_cnt) / 5) * 100, 1),
                    detail=f"server={sid[:8]} TTFT p50={pct(ttfts, 50)}ms Total p50={pct(tots, 50)}ms")
    print_result(r); out.append(r)

    # G02: Concurrent GPU SSE Burst (c=4, N=8)
    def gpu_one(idx: int) -> tuple[int, float, float]:
        c2 = http.client.HTTPSConnection(u.hostname or "", u.port or 443, context=ssl.create_default_context(), timeout=35)
        body = json.dumps({
            "model": "Qwen/Qwen3-VL-4B-Instruct", "stream": True, "temperature": 0, "max_tokens": 12,
            "messages": [{"role": "user", "content": f"Reply OK-{idx}"}],
        }).encode()
        t0 = time.perf_counter()
        try:
            c2.request("POST", u.path, body=body, headers=hdrs)
            resp = c2.getresponse()
            ttft = None
            if resp.status == 200:
                for raw in resp:
                    s = raw.decode("utf-8", "ignore").strip()
                    if s.startswith("data: ") and s != "data: [DONE]":
                        d = json.loads(s[6:])
                        if ((d.get("choices") or [{}])[0].get("delta") or {}).get("content") and ttft is None:
                            ttft = (time.perf_counter() - t0) * 1000
            else:
                resp.read()
            tot = (time.perf_counter() - t0) * 1000
            return resp.status, round(ttft or tot, 1), round(tot, 1)
        finally:
            c2.close()

    t_g0 = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
        gres = list(ex.map(gpu_one, range(8)))
    g_wall = max(0.001, time.perf_counter() - t_g0)
    g_ok = [x for x in gres if x[0] == 200]
    g_ttft = [x[1] for x in g_ok]
    g_tot = [x[2] for x in g_ok]
    r = BenchResult("G02", "gpu", f"Live GPU Concurrent SSE (c=4, N=8, {gpu_model})", "Concurrent Dedicated GPU Streaming",
                    "PASS" if len(g_ok) == 8 else "FAIL", pct(g_ttft, 50), pct(g_tot, 95), max(g_tot) if g_tot else 0,
                    throughput=f"{round(len(g_ok)/g_wall, 2)} RPS",
                    error_rate_pct=round(((8 - len(g_ok)) / 8) * 100, 1),
                    detail=f"{len(g_ok)}/8 HTTP 200 | TTFT p50={pct(g_ttft, 50)}ms Total p95={pct(g_tot, 95)}ms")
    print_result(r); out.append(r)
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description="FlyMy.AI vs Vercel Full-Stack Live Benchmark & Parity Runner (iTerm CLI)")
    ap.add_argument("--suites", default="platform,frontend,backend,agents,load",
                    help="Comma-separated suites: platform,frontend,backend,agents,load,gpu")
    ap.add_argument("--with-gpu", action="store_true", help="Include live GPU vLLM multimodal SSE suite")
    ap.add_argument("--quick", action="store_true", help="Fast mode (lower load counts, ~20s total)")
    ap.add_argument("--concurrency", type=int, default=None, help="Load test concurrency (default 16, or 8 with --quick)")
    ap.add_argument("--requests", type=int, default=None, help="Load test request count (default 64, or 24 with --quick)")
    ap.add_argument("--csv", default=None, help="Custom output CSV path")
    ap.add_argument("--no-cleanup", action="store_true", help="Keep bench project running after test")
    ap.add_argument("--api-key", default=None)
    args = ap.parse_args()

    suites = [x.strip().lower() for x in args.suites.split(",") if x.strip()]
    if args.with_gpu and "gpu" not in suites:
        suites.append("gpu")
    conc = args.concurrency or (8 if args.quick else 16)
    n_reqs = args.requests or (24 if args.quick else 64)

    api_key = load_api_key(args.api_key)
    ts = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    print(f"\n{C_BOLD}{C_VIOLET}╔══════════════════════════════════════════════════════════════════════════════╗{C_RESET}")
    print(f"{C_BOLD}{C_VIOLET}║  FlyMy.AI vs Vercel - Live Full-Stack Parity & Performance Gauntlet (iTerm)  ║{C_RESET}")
    print(f"{C_BOLD}{C_VIOLET}╚══════════════════════════════════════════════════════════════════════════════╝{C_RESET}")
    print(f"  Time: {ts} | Suites: {', '.join(suites)} | Load: c={conc}, N={n_reqs} | App: {BENCH_APP_NAME}", flush=True)

    t_all = time.perf_counter()
    mcp = MCPClient(api_key)
    state: dict[str, Any] = {}
    results: list[BenchResult] = []

    if "platform" in suites:
        results.extend(run_suite_platform(api_key, mcp, state))
    if "frontend" in suites:
        results.extend(run_suite_frontend(api_key, mcp, state, conc=conc, n_reqs=n_reqs))
    if "backend" in suites:
        results.extend(run_suite_backend(api_key, mcp, state))
    if "agents" in suites:
        results.extend(run_suite_agents(api_key, mcp, quick=args.quick))
    if "load" in suites:
        results.extend(run_suite_load(api_key, conc=conc, n_reqs=n_reqs))
    if "gpu" in suites:
        results.extend(run_suite_gpu(api_key, mcp))

    # Clean teardown of temp bench project so zero resources stay running
    if not args.no_cleanup and ("platform" in suites or "frontend" in suites):
        mcp.call("projects_stop", {"project_id": f"app:{BENCH_APP_NAME}"})

    wall_all = round(time.perf_counter() - t_all, 1)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    csv_path = pathlib.Path(args.csv) if args.csv else (OUT_DIR / f"flymy_vercel_bench_{ts}.csv")
    json_path = OUT_DIR / f"flymy_vercel_bench_{ts}.json"

    with csv_path.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(asdict(results[0]).keys()) if results else ["test_id"])
        w.writeheader()
        for r in results:
            w.writerow(asdict(r))

    json_path.write_text(json.dumps({
        "timestamp_utc": ts,
        "wall_seconds": wall_all,
        "suites": suites,
        "results": [asdict(r) for r in results],
    }, indent=2, ensure_ascii=False), encoding="utf-8")

    n_pass = sum(1 for r in results if r.status == "PASS")
    n_warn = sum(1 for r in results if r.status == "WARN")
    n_fail = sum(1 for r in results if r.status == "FAIL")
    print(f"\n{C_BOLD}════════════════════════════════════════════════════════════════════════════════{C_RESET}")
    print(f"  {C_GREEN}PASS: {n_pass}{C_RESET}  |  {C_YELLOW}WARN: {n_warn}{C_RESET}  |  {C_RED}FAIL: {n_fail}{C_RESET}  |  Total: {len(results)} tests in {wall_all}s")
    print(f"  CSV Report:  {C_CYAN}{csv_path}{C_RESET}")
    print(f"  JSON Report: {C_DIM}{json_path}{C_RESET}")
    print(f"{C_BOLD}════════════════════════════════════════════════════════════════════════════════{C_RESET}\n")
    sys.exit(1 if n_fail > 0 else 0)


if __name__ == "__main__":
    main()
