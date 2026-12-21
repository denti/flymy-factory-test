import hashlib
import os
import threading
import time
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, Field

app = FastAPI(title="FlyMy.AI Custom PyTorch GPU Microservice", version="1.0.0")

_state_lock = threading.Lock()
_state: Dict[str, Any] = {
    "status": "loading",  # loading -> warm | failed
    "error": None,
    "device": "cpu",
    "cuda_available": False,
    "gpu_name": None,
    "torch_version": None,
    "requests_total": 0,
    "started_at": time.time(),
    "ready_at": None,
}
_proj_weight = None


def _init_model() -> None:
    global _proj_weight
    try:
        import torch

        cuda_ok = torch.cuda.is_available()
        device = torch.device("cuda:0" if cuda_ok else "cpu")
        gpu_name = torch.cuda.get_device_name(0) if cuda_ok else None

        # Deterministic lightweight projection matrix warmed on GPU
        gen = torch.Generator(device="cpu").manual_seed(42)
        w = torch.randn((128, 32), generator=gen, dtype=torch.float32).to(device)
        # Warmup matmul
        _ = torch.matmul(torch.ones((1, 128), device=device), w)
        if cuda_ok:
            torch.cuda.synchronize()

        with _state_lock:
            _proj_weight = w
            _state["device"] = str(device)
            _state["cuda_available"] = cuda_ok
            _state["gpu_name"] = gpu_name
            _state["torch_version"] = torch.__version__
            _state["status"] = "warm"
            _state["ready_at"] = time.time()
    except Exception as exc:
        with _state_lock:
            _state["status"] = "failed"
            _state["error"] = str(exc)


@app.on_event("startup")
def _startup() -> None:
    threading.Thread(target=_init_model, daemon=True).start()


@app.get("/ping")
def ping() -> Response:
    """FlyMy.AI readiness contract: 204 loading, 200 warm, 503 failed."""
    with _state_lock:
        status = _state["status"]
        err = _state["error"]
    if status == "loading":
        return Response(status_code=204)
    if status == "failed":
        return Response(content=f"init_failed: {err}", status_code=503, media_type="text/plain")
    return Response(content="ok", status_code=200, media_type="text/plain")


@app.get("/health")
def health() -> Dict[str, Any]:
    with _state_lock:
        if _state["status"] != "warm":
            raise HTTPException(status_code=503, detail={"status": _state["status"], "error": _state["error"]})
        return {
            "ok": True,
            "device": _state["device"],
            "cuda_available": _state["cuda_available"],
            "gpu_name": _state["gpu_name"],
            "torch_version": _state["torch_version"],
            "requests_total": _state["requests_total"],
        }


@app.get("/metrics")
def metrics() -> Response:
    with _state_lock:
        count = _state["requests_total"]
    body = (
        "# HELP flymy_requests_total Total inference requests served\n"
        "# TYPE flymy_requests_total counter\n"
        f"flymy_requests_total {count}\n"
    )
    return Response(content=body, media_type="text/plain; version=0.0.4")


class InferRequest(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=65536)
    image_base64: Optional[str] = Field(default=None, max_length=450000)
    normalize: bool = True


class InferResponse(BaseModel):
    embedding: List[float]
    norm: float
    device: str
    gpu_name: Optional[str]
    latency_ms: float
    input_bytes: int


@app.post("/infer", response_model=InferResponse)
def infer(req: InferRequest) -> InferResponse:
    t0 = time.perf_counter()
    with _state_lock:
        if _state["status"] != "warm" or _proj_weight is None:
            raise HTTPException(status_code=503, detail="model_not_ready")
        _state["requests_total"] += 1
        weight = _proj_weight
        device_str = _state["device"]
        gpu_name = _state["gpu_name"]

    import torch

    payload_bytes = req.prompt.encode("utf-8") + (req.image_base64.encode("utf-8") if req.image_base64 else b"")
    digest = hashlib.sha256(payload_bytes).digest()
    # Expand digest deterministically into a 128-dim input vector
    vec_vals = [((digest[i % len(digest)] / 127.5) - 1.0) for i in range(128)]

    with torch.no_grad():
        x = torch.tensor([vec_vals], dtype=torch.float32, device=weight.device)
        y = torch.matmul(x, weight).squeeze(0)
        norm_val = float(torch.linalg.norm(y).item())
        if req.normalize and norm_val > 0:
            y = y / norm_val
        emb = [round(float(v), 6) for v in y.detach().cpu().tolist()]

    latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return InferResponse(
        embedding=emb,
        norm=round(norm_val, 6),
        device=device_str,
        gpu_name=gpu_name,
        latency_ms=latency_ms,
        input_bytes=len(payload_bytes),
    )
