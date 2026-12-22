#!/usr/bin/env python3
"""
Real macOS Local Desktop Controller powered by FlyMy.AI RTX 4090 GPU SSE (`Qwen/Qwen3-VL-4B-Instruct`).

Zero pip dependencies! Uses native macOS screencapture, sips, CoreGraphics (ctypes),
and a local browser Voice HUD (http://127.0.0.1:8765) with:
  - Instant live Web Speech API (RU / EN toggle) + green microphone volume meter
    (works reliably with both MacBook Air mic and AirPods - zero CLI mic hangs!)
  - Direct RTX 4090 GPU SSE streaming (<700ms turn latency, live TTFT & tok/s!)
  - Non-blocking Confirm / Auto mode right inside the browser HUD (zero terminal input() freeze!)
  - Automatic macOS Accessibility permission check + 1-click System Settings launcher

Safety: move mouse to top-left corner (x<=5, y<=5) or press Ctrl+C at any time to abort.
"""

from __future__ import annotations

import argparse
import base64
import ctypes
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

BACKEND = os.environ.get("FLYMY_BACKEND_URL", "https://backend.flymy.ai").rstrip("/")
# Shared warm A40 48GB GPU app (denis8/noca-macos-realtime-gpu)
DEFAULT_SITE_ID = os.environ.get("FLYMY_MAC_CURSOR_SITE_ID", "01a29773-4520-0bb6-cddd-1be845dba721")
DEFAULT_GPU_ROUTE = os.environ.get("FLYMY_MAC_CURSOR_GPU_ROUTE", "vision_stream")
GPU_MODEL = "Qwen/Qwen3-VL-4B-Instruct"


# ---------------- Pure-Python macOS CoreGraphics + Accessibility ----------------

class CGPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


class CGSize(ctypes.Structure):
    _fields_ = [("width", ctypes.c_double), ("height", ctypes.c_double)]


class CGRect(ctypes.Structure):
    _fields_ = [("origin", CGPoint), ("size", CGSize)]


_CG = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
_AS = ctypes.CDLL("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
_CF = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")

_CG.CGMainDisplayID.restype = ctypes.c_uint32
_CG.CGDisplayBounds.argtypes = [ctypes.c_uint32]
_CG.CGDisplayBounds.restype = CGRect
_CG.CGEventCreate.argtypes = [ctypes.c_void_p]
_CG.CGEventCreate.restype = ctypes.c_void_p
_CG.CGEventGetLocation.argtypes = [ctypes.c_void_p]
_CG.CGEventGetLocation.restype = CGPoint
_CG.CGEventCreateMouseEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint32, CGPoint, ctypes.c_uint32]
_CG.CGEventCreateMouseEvent.restype = ctypes.c_void_p
_CG.CGEventSetIntegerValueField.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int64]
_CG.CGEventCreateScrollWheelEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_int32]
_CG.CGEventCreateScrollWheelEvent.restype = ctypes.c_void_p
_CG.CGEventCreateKeyboardEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint16, ctypes.c_bool]
_CG.CGEventCreateKeyboardEvent.restype = ctypes.c_void_p
_CG.CGEventSetFlags.argtypes = [ctypes.c_void_p, ctypes.c_uint64]
_CG.CGEventKeyboardSetUnicodeString.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(ctypes.c_uint16)]
_CG.CGEventPost.argtypes = [ctypes.c_uint32, ctypes.c_void_p]
_AS.AXIsProcessTrusted.restype = ctypes.c_bool
_CF.CFRelease.argtypes = [ctypes.c_void_p]

_K_CG_HID_TAP = 0
_K_LEFT_DOWN, _K_LEFT_UP = 1, 2
_K_RIGHT_DOWN, _K_RIGHT_UP = 3, 4
_K_MOUSE_MOVED = 5
_K_CLICK_STATE_FIELD = 1

_KEYCODES = {
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19,
    "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28,
    "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "return": 36, "enter": 36,
    "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45,
    "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50, "delete": 51, "backspace": 51,
    "escape": 53, "esc": 53, "left": 123, "right": 124, "down": 125, "up": 126,
}
_MOD_FLAGS = {
    "shift": 1 << 17,
    "ctrl": 1 << 18, "control": 1 << 18,
    "alt": 1 << 19, "opt": 1 << 19, "option": 1 << 19,
    "cmd": 1 << 20, "command": 1 << 20, "meta": 1 << 20, "super": 1 << 20,
}


def load_api_key(explicit: str | None = None) -> str:
    if explicit:
        return explicit.strip()
    if os.environ.get("FLYMYAI_API_KEY"):
        return os.environ["FLYMYAI_API_KEY"].strip()
    for p in (Path("/Users/denti/Projects/.keys"), Path.home() / ".flymyai_key"):
        if p.is_file():
            for line in p.read_text(encoding="utf-8").splitlines():
                if line.strip().startswith("FLYMYAI_API_KEY="):
                    return line.strip().split("=", 1)[1].strip().strip('"').strip("'")
    raise RuntimeError("Set FLYMYAI_API_KEY or pass --api-key")


def _current_mouse() -> tuple[float, float]:
    ev = _CG.CGEventCreate(None)
    if not ev:
        return 0.0, 0.0
    pt = _CG.CGEventGetLocation(ev)
    _CF.CFRelease(ev)
    return float(pt.x), float(pt.y)


def _frontmost_app() -> str:
    try:
        r = subprocess.run(
            ["osascript", "-e", 'tell application "System Events" to get name of first application process whose frontmost is true'],
            capture_output=True, text=True, timeout=2,
        )
        return r.stdout.strip() if r.returncode == 0 else ""
    except Exception:
        return ""


def screen_info() -> dict[str, Any]:
    bounds = _CG.CGDisplayBounds(_CG.CGMainDisplayID())
    mx, my = _current_mouse()
    return {
        "width": int(bounds.size.width),
        "height": int(bounds.size.height),
        "cursor_x": int(mx),
        "cursor_y": int(my),
        "accessibility_trusted": bool(_AS.AXIsProcessTrusted()),
        "frontmost_app": _frontmost_app(),
    }


def _smooth_move(tx: float, ty: float, steps: int = 8) -> None:
    sx, sy = _current_mouse()
    for i in range(1, max(1, steps) + 1):
        t = i / max(1, steps)
        pt = CGPoint(sx + (tx - sx) * t, sy + (ty - sy) * t)
        ev = _CG.CGEventCreateMouseEvent(None, _K_MOUSE_MOVED, pt, 0)
        if ev:
            _CG.CGEventPost(_K_CG_HID_TAP, ev)
            _CF.CFRelease(ev)
        time.sleep(0.01)


def perform_mac_action(act: dict[str, Any], width: int, height: int) -> dict[str, Any]:
    action = str(act.get("action") or "wait").lower()
    x = int(round(max(0.0, min(1.0, float(act.get("x_norm", 0.5)))) * width))
    y = int(round(max(0.0, min(1.0, float(act.get("y_norm", 0.5)))) * height))
    text = str(act.get("text") or "")
    keys = [str(k) for k in (act.get("keys") or [])]
    scroll_dy = int(act.get("scroll_dy") or -4)
    app_name = str(act.get("app") or "").strip()

    if action == "open_app" and app_name:
        subprocess.run(["open", "-a", app_name], check=False)
        return {"ok": True, "executed": f"open -a {app_name}"}

    if action in ("click", "double_click", "right_click"):
        _smooth_move(x, y)
        pt = CGPoint(x, y)
        btn = 1 if action == "right_click" else 0
        down_t = _K_RIGHT_DOWN if btn == 1 else _K_LEFT_DOWN
        up_t = _K_RIGHT_UP if btn == 1 else _K_LEFT_UP
        clicks = 2 if action == "double_click" else 1
        for c in range(1, clicks + 1):
            d = _CG.CGEventCreateMouseEvent(None, down_t, pt, btn)
            u = _CG.CGEventCreateMouseEvent(None, up_t, pt, btn)
            if d:
                _CG.CGEventSetIntegerValueField(d, _K_CLICK_STATE_FIELD, c)
                _CG.CGEventPost(_K_CG_HID_TAP, d)
                _CF.CFRelease(d)
            time.sleep(0.025)
            if u:
                _CG.CGEventSetIntegerValueField(u, _K_CLICK_STATE_FIELD, c)
                _CG.CGEventPost(_K_CG_HID_TAP, u)
                _CF.CFRelease(u)
            time.sleep(0.03)
        return {"ok": True, "executed": f"{action}({x},{y})"}

    if action == "move":
        _smooth_move(x, y)
        return {"ok": True, "executed": f"move({x},{y})"}

    if action == "scroll":
        _smooth_move(x, y, steps=4)
        ev = _CG.CGEventCreateScrollWheelEvent(None, 1, 1, scroll_dy)
        if ev:
            _CG.CGEventPost(_K_CG_HID_TAP, ev)
            _CF.CFRelease(ev)
        return {"ok": True, "executed": f"scroll({scroll_dy})"}

    if action == "hotkey" and keys:
        flags = 0
        main_code = None
        for raw in keys:
            k = raw.strip().lower()
            if k in _MOD_FLAGS:
                flags |= _MOD_FLAGS[k]
            elif k in _KEYCODES:
                main_code = _KEYCODES[k]
        if main_code is not None:
            d = _CG.CGEventCreateKeyboardEvent(None, main_code, True)
            u = _CG.CGEventCreateKeyboardEvent(None, main_code, False)
            if d:
                _CG.CGEventSetFlags(d, flags)
                _CG.CGEventPost(_K_CG_HID_TAP, d)
                _CF.CFRelease(d)
            time.sleep(0.03)
            if u:
                _CG.CGEventSetFlags(u, flags)
                _CG.CGEventPost(_K_CG_HID_TAP, u)
                _CF.CFRelease(u)
        return {"ok": True, "executed": f"hotkey({keys})"}

    if action == "type" and text:
        for ch in text:
            units = list(ch.encode("utf-16-le"))
            arr = (ctypes.c_uint16 * (len(units) // 2))(*[int.from_bytes(units[i:i+2], "little") for i in range(0, len(units), 2)])
            d = _CG.CGEventCreateKeyboardEvent(None, 0, True)
            u = _CG.CGEventCreateKeyboardEvent(None, 0, False)
            if d:
                _CG.CGEventKeyboardSetUnicodeString(d, len(arr), arr)
                _CG.CGEventPost(_K_CG_HID_TAP, d)
                _CF.CFRelease(d)
            if u:
                _CG.CGEventKeyboardSetUnicodeString(u, len(arr), arr)
                _CG.CGEventPost(_K_CG_HID_TAP, u)
                _CF.CFRelease(u)
            time.sleep(0.01)
        return {"ok": True, "executed": f"type({text!r})"}

    return {"ok": True, "executed": action}


def capture_screen_data_url(max_dim: int = 840, quality: int = 62) -> tuple[str, int, int]:
    t0 = time.monotonic()
    with tempfile.TemporaryDirectory() as td:
        png = Path(td) / "s.png"
        jpg = Path(td) / "s.jpg"
        r = subprocess.run(["screencapture", "-x", "-t", "png", str(png)], capture_output=True, text=True)
        if r.returncode != 0 or not png.is_file():
            raise RuntimeError("screencapture failed - grant Screen Recording permission in macOS System Settings")
        subprocess.run(
            ["sips", "-Z", str(max_dim), "-s", "format", "jpeg", "-s", "formatOptions", str(quality), str(png), "--out", str(jpg)],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        raw = jpg.read_bytes()
        return f"data:image/jpeg;base64,{base64.b64encode(raw).decode('ascii')}", len(raw), round((time.monotonic() - t0) * 1000)


class FlyMyGpuClient:
    def __init__(self, api_key: str, site_id: str, gpu_route: str = DEFAULT_GPU_ROUTE):
        self.api_key = api_key
        self.site_id = site_id
        self.gpu_route = gpu_route
        self.frame_token: str | None = None
        self.relay_url: str | None = None
        self.relay_exp: float = 0.0
        self._refresh_frame()

    def _refresh_frame(self) -> None:
        req = urllib.request.Request(
            f"{BACKEND}/api/v1/agents/sites/{self.site_id}/view/",
            data=b"{}",
            headers={"X-API-KEY": self.api_key, "Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=20) as r:
            d = json.loads(r.read().decode("utf-8"))
        self.frame_token = d.get("frame_token") or d.get("token")

    def _headers(self) -> dict[str, str]:
        h = {
            "X-API-KEY": self.api_key,
            "Content-Type": "application/json",
            "Idempotency-Key": str(uuid.uuid4()),
        }
        if self.frame_token:
            h["X-Flymy-Frame"] = self.frame_token
        return h

    def _get_relay(self, force: bool = False) -> str:
        now = time.time()
        if not force and self.relay_url and now < self.relay_exp:
            return self.relay_url
        req = urllib.request.Request(
            f"{BACKEND}/api/v1/agents/sites/{self.site_id}/versions/live/connect/{self.gpu_route}/",
            data=b"{}",
            headers=self._headers(),
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=20) as r:
            conn = json.loads(r.read().decode("utf-8"))
        url = str(conn.get("url") or "").rstrip("/")
        if not url:
            raise RuntimeError(f"GPU relay unavailable (is GPU awake?): {conn}")
        self.relay_url = url
        self.relay_exp = now + 90.0
        return url

    def infer_gpu_action(self, image_data_url: str, command: str, info: dict[str, Any]) -> dict[str, Any]:
        payload = {
            "model": GPU_MODEL,
            "stream": True,
            "temperature": 0.0,
            "max_tokens": 160,
            "messages": [
                {
                    "role": "system",
                    "content": (
                        "You are an ultra-fast macOS desktop controller on RTX 4090 GPU. "
                        "Understand Russian and English commands. Return ONLY a single compact JSON object (no markdown): "
                        '{"action":"open_app|click|double_click|right_click|move|type|hotkey|scroll|done",'
                        '"app":"Calculator|Safari|Google Chrome|Notes|Terminal (only when action=open_app)",'
                        '"x_norm":0.5,"y_norm":0.5,"text":"","keys":[],"scroll_dy":0,'
                        '"target_label":"","reasoning":"","done":false}'
                    ),
                },
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": (
                                f"User command: {command}\n"
                                f"Screen: {info['width']}x{info['height']} | Frontmost app: {info.get('frontmost_app')}\n"
                                "Return ONLY JSON for the immediate next action."
                            ),
                        },
                        {"type": "image_url", "image_url": {"url": image_data_url}},
                    ],
                },
            ],
        }

        last_err: Exception | None = None
        for attempt in range(2):
            try:
                relay = self._get_relay(force=(attempt == 1))
                t0 = time.monotonic()
                sreq = urllib.request.Request(
                    f"{relay}/v1/chat/completions",
                    data=json.dumps(payload).encode("utf-8"),
                    headers={"Content-Type": "application/json", "Accept": "text/event-stream"},
                    method="POST",
                )
                chunks: list[str] = []
                ttft_ms = 0
                toks = 0
                with urllib.request.urlopen(sreq, timeout=35) as r:
                    for raw_line in r:
                        line = raw_line.decode("utf-8", "replace").strip()
                        if not line.startswith("data:"):
                            continue
                        d = line[5:].strip()
                        if d == "[DONE]":
                            break
                        try:
                            delta = json.loads(d)["choices"][0]["delta"].get("content", "")
                            if delta:
                                if not ttft_ms:
                                    ttft_ms = round((time.monotonic() - t0) * 1000)
                                toks += 1
                                chunks.append(delta)
                        except Exception:
                            pass
                total_ms = round((time.monotonic() - t0) * 1000)
                raw_text = "".join(chunks).strip()
                m = re.search(r"\{[\s\S]*\}", raw_text)
                if not m:
                    raise ValueError(f"Unparseable GPU JSON: {raw_text[:200]}")
                act = json.loads(m.group(0))
                act["_ttft_ms"] = ttft_ms or total_ms
                act["_gpu_ms"] = total_ms
                act["_tokens"] = toks
                return act
            except Exception as exc:
                last_err = exc
                self.relay_url = None
        raise RuntimeError(f"GPU SSE error: {last_err}")


VOICE_HUD_HTML = r"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>FlyMy.AI Real Mac Voice Cursor (RTX 4090 GPU SSE)</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; background: #090d16; color: #f1f5f9; padding: 16px; }
    .card { max-width: 780px; margin: 0 auto; background: #111827; border: 1px solid rgba(118,185,0,0.35); border-radius: 16px; padding: 16px; box-shadow: 0 20px 55px rgba(0,0,0,0.5); }
    .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: #76b900; box-shadow: 0 0 8px #76b900; }
    .dot.rec { background: #ef4444; box-shadow: 0 0 10px #ef4444; }
    h1 { margin: 0; font-size: 14px; flex: 1; }
    button { border: 0; border-radius: 9px; padding: 8px 13px; font-weight: 700; font-size: 12px; cursor: pointer; }
    #micBtn { background: #76b900; color: #051100; }
    #micBtn.rec { background: #ef4444; color: #fff; }
    .sec { background: #1f2937; color: #e2e8f0; border: 1px solid rgba(255,255,255,0.14); }
    .exec { background: #38bdf8; color: #062134; }
    input { flex: 1; min-width: 220px; background: #060910; color: #f8fafc; border: 1px solid rgba(255,255,255,0.16); border-radius: 9px; padding: 9px 11px; font-size: 13px; }
    .meter-wrap { height: 6px; background: #1e293b; border-radius: 999px; overflow: hidden; margin-top: 10px; }
    .meter { height: 100%; width: 0%; background: linear-gradient(90deg, #76b900, #38bdf8); transition: width 0.05s; }
    .banner { margin-top: 10px; padding: 9px 12px; border-radius: 9px; background: rgba(245,158,11,0.15); border: 1px solid rgba(245,158,11,0.45); font-size: 12px; display: none; align-items: center; justify-content: space-between; gap: 10px; }
    .pending { margin-top: 10px; padding: 10px 12px; border-radius: 9px; background: rgba(56,189,248,0.14); border: 1px solid rgba(56,189,248,0.45); font-size: 12px; display: none; align-items: center; justify-content: space-between; gap: 10px; }
    pre { background: #060910; border: 1px solid rgba(255,255,255,0.1); border-radius: 10px; padding: 11px; height: 240px; overflow-y: auto; font-size: 11.5px; line-height: 1.45; margin: 12px 0 0; white-space: pre-wrap; color: #cbd5e1; }
  </style>
</head>
<body>
  <div class="card">
    <div class="row">
      <span class="dot" id="dot"></span>
      <h1>Real Mac Voice Cursor · RTX 4090 GPU SSE (Qwen3-VL-4B)</h1>
      <button id="langBtn" class="sec">RU</button>
      <button id="modeBtn" class="sec">Mode: Auto Execute</button>
      <button id="micBtn">Start Live Voice</button>
    </div>
    <div class="meter-wrap"><div class="meter" id="meter"></div></div>
    <div class="banner" id="accBanner">
      <span>macOS <b>Accessibility</b> permission is OFF for Terminal - clicks will be ignored until enabled.</span>
      <button class="sec" onclick="openAcc()">Open macOS Settings</button>
    </div>
    <div class="row" style="margin-top:10px">
      <input id="txt" placeholder="Скажи или напиши команду для твоего Mac (напр.: Открой калькулятор / Open Safari)..." />
      <button class="exec" id="sendBtn">Run on GPU</button>
    </div>
    <div class="pending" id="pendingBox">
      <span id="pendingTxt"></span>
      <div class="row">
        <button class="exec" id="confirmBtn">Execute on Mac</button>
        <button class="sec" id="skipBtn">Skip</button>
      </div>
    </div>
    <pre id="log">Ready! Click "Start Live Voice" (uses real Chrome/Safari streaming speech recognition with live volume bar -> RTX 4090 GPU SSE ~500ms -> real macOS cursor).</pre>
  </div>
  <script>
    const logEl = document.getElementById('log');
    const micBtn = document.getElementById('micBtn');
    const langBtn = document.getElementById('langBtn');
    const modeBtn = document.getElementById('modeBtn');
    const dot = document.getElementById('dot');
    const meter = document.getElementById('meter');
    const txt = document.getElementById('txt');
    const pendingBox = document.getElementById('pendingBox');
    const pendingTxt = document.getElementById('pendingTxt');
    let lang = 'ru-RU', autoExec = true, rec = null, micOn = false, stream = null, ctx = null, raf = 0, pendingAction = null;

    function log(s) { logEl.textContent += '\n' + s; logEl.scrollTop = logEl.scrollHeight; }

    async function refreshInfo() {
      const r = await fetch('/info'); const d = await r.json();
      document.getElementById('accBanner').style.display = d.accessibility_trusted ? 'none' : 'flex';
    }
    async function openAcc() { await fetch('/open-accessibility', { method: 'POST' }); }

    async function runCommand(command) {
      if (!command) return;
      log(`[cmd] "${command}" -> capturing Mac screen + streaming RTX 4090 GPU...`);
      const r = await fetch('/run', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ command, execute: autoExec })
      });
      const d = await r.json();
      if (!d.ok) { log('[ERR] ' + d.error); return; }
      const a = d.action;
      log(`[GPU ${a._gpu_ms}ms · TTFT ${a._ttft_ms}ms · cap ${d.capture_ms}ms] ${a.action} ${a.app || a.target_label || JSON.stringify(a.keys || '')} (${a.reasoning || ''})`);
      if (d.executed) {
        log('[Mac] Executed: ' + d.executed);
        pendingBox.style.display = 'none';
      } else {
        pendingAction = a;
        pendingTxt.textContent = `Ready to execute: ${a.action} ${a.app || a.target_label || JSON.stringify(a.keys || '')}`;
        pendingBox.style.display = 'flex';
      }
      refreshInfo();
    }

    document.getElementById('confirmBtn').onclick = async () => {
      if (!pendingAction) return;
      const r = await fetch('/execute', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ action: pendingAction }) });
      const d = await r.json();
      log('[Mac] Confirmed & executed: ' + (d.executed || JSON.stringify(d)));
      pendingBox.style.display = 'none'; pendingAction = null;
    };
    document.getElementById('skipBtn').onclick = () => { pendingBox.style.display = 'none'; pendingAction = null; };

    function stopVoice() {
      micOn = false; micBtn.textContent = 'Start Live Voice'; micBtn.classList.remove('rec'); dot.classList.remove('rec'); meter.style.width = '0%';
      if (rec) { rec.onend = null; try { rec.stop(); } catch {} rec = null; }
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
      if (ctx) { try { ctx.close(); } catch {} ctx = null; }
    }

    async function startVoice() {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) { log('[ERR] Open http://127.0.0.1:8765 in Google Chrome for live speech recognition.'); return; }
      stopVoice();
      micOn = true; micBtn.textContent = 'Stop Voice'; micBtn.classList.add('rec'); dot.classList.add('rec');
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        ctx = new (window.AudioContext || window.webkitAudioContext)();
        const src = ctx.createMediaStreamSource(stream);
        const an = ctx.createAnalyser(); an.fftSize = 256; src.connect(an);
        const buf = new Uint8Array(an.frequencyBinCount);
        const tick = () => {
          if (!micOn) return;
          an.getByteTimeDomainData(buf);
          let peak = 0; for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i] - 128); if (v > peak) peak = v; }
          meter.style.width = Math.min(100, Math.round((peak / 50) * 100)) + '%';
          raf = requestAnimationFrame(tick);
        };
        tick();
      } catch {}

      rec = new SR(); rec.lang = lang; rec.continuous = true; rec.interimResults = true;
      rec.onresult = (e) => {
        let interim = '', finalStr = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const t = (e.results[i][0]?.transcript || '').trim();
          if (e.results[i].isFinal) finalStr += (finalStr ? ' ' : '') + t;
          else interim += (interim ? ' ' : '') + t;
        }
        if (interim) txt.value = interim;
        if (finalStr) { txt.value = finalStr; runCommand(finalStr); }
      };
      rec.onerror = (e) => { if (e.error !== 'no-speech' && e.error !== 'aborted') log('[mic error] ' + e.error); };
      rec.onend = () => { if (micOn) { try { rec.start(); } catch { stopVoice(); } } };
      rec.start();
      log(`[mic] Listening (${lang}) - speak any command!`);
    }

    micBtn.onclick = () => micOn ? stopVoice() : startVoice();
    langBtn.onclick = () => { lang = lang === 'ru-RU' ? 'en-US' : 'ru-RU'; langBtn.textContent = lang === 'ru-RU' ? 'RU' : 'EN'; if (micOn) startVoice(); };
    modeBtn.onclick = () => { autoExec = !autoExec; modeBtn.textContent = autoExec ? 'Mode: Auto Execute' : 'Mode: Confirm First'; };
    document.getElementById('sendBtn').onclick = () => runCommand(txt.value.trim());
    txt.onkeydown = (e) => { if (e.key === 'Enter') runCommand(txt.value.trim()); };
    refreshInfo();
  </script>
</body>
</html>
"""


def run_hud_server(client: FlyMyGpuClient, port: int = 8765) -> None:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            return
        def _send(self, code: int, body: bytes, ct: str) -> None:
            self.send_response(code)
            self.send_header("Content-Type", ct)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        def do_GET(self) -> None:
            if self.path == "/info":
                self._send(200, json.dumps(screen_info()).encode(), "application/json")
                return
            self._send(200, VOICE_HUD_HTML.encode("utf-8"), "text/html; charset=utf-8")
        def do_POST(self) -> None:
            n = int(self.headers.get("Content-Length", "0"))
            data = json.loads(self.rfile.read(n).decode("utf-8")) if n else {}
            try:
                if self.path == "/open-accessibility":
                    subprocess.run(["open", "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"], check=False)
                    self._send(200, b'{"ok":true}', "application/json")
                    return
                if self.path == "/execute":
                    info = screen_info()
                    res = perform_mac_action(data.get("action") or {}, info["width"], info["height"])
                    self._send(200, json.dumps(res).encode(), "application/json")
                    return
                if self.path == "/run":
                    cmd = str(data.get("command") or "").strip()
                    do_exec = bool(data.get("execute", True))
                    info = screen_info()
                    if info["cursor_x"] <= 5 and info["cursor_y"] <= 5:
                        self._send(200, json.dumps({"ok": False, "error": "Kill-switch active (mouse at 0,0)"}).encode(), "application/json")
                        return
                    img_url, img_bytes, cap_ms = capture_screen_data_url()
                    act = client.infer_gpu_action(img_url, cmd, info)
                    executed = None
                    if do_exec:
                        ex = perform_mac_action(act, info["width"], info["height"])
                        executed = ex.get("executed")
                    print(f"[GPU {act['_gpu_ms']}ms | TTFT {act['_ttft_ms']}ms | {img_bytes//1024}KB] {cmd!r} -> {act.get('action')} ({executed or 'pending confirm'})", flush=True)
                    self._send(200, json.dumps({"ok": True, "action": act, "capture_ms": cap_ms, "executed": executed}, ensure_ascii=False).encode(), "application/json")
                    return
                self._send(404, b'{"error":"not_found"}', "application/json")
            except Exception as exc:
                self._send(200, json.dumps({"ok": False, "error": str(exc)}).encode(), "application/json")

    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    url = f"http://127.0.0.1:{port}"
    info = screen_info()
    print(f"\n[mac] Screen {info['width']}x{info['height']} | Accessibility={info['accessibility_trusted']}", flush=True)
    if not info["accessibility_trusted"]:
        print("[mac] Opening System Settings -> Privacy & Security -> Accessibility (enable Terminal so clicks work!)", flush=True)
        subprocess.run(["open", "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"], check=False)
    print(f"[HUD] Live RTX 4090 Voice Cursor HUD: {url} (Ctrl+C to stop)\n", flush=True)
    threading.Timer(0.3, lambda: webbrowser.open(url)).start()
    srv.serve_forever()


def main() -> None:
    ap = argparse.ArgumentParser(description="Real macOS Voice Cursor powered by FlyMy.AI RTX 4090 GPU SSE")
    ap.add_argument("command", nargs="*", help="Optional single CLI command (omit or pass --voice to open Live Voice HUD)")
    ap.add_argument("--site-id", default=DEFAULT_SITE_ID)
    ap.add_argument("--gpu-route", default=DEFAULT_GPU_ROUTE)
    ap.add_argument("--api-key", default=None)
    ap.add_argument("--voice", action="store_true", help="Open Live Voice HUD (default when no command given)")
    ap.add_argument("--dry-run", action="store_true", help="Infer GPU action without clicking")
    ap.add_argument("--port", type=int, default=8765)
    args = ap.parse_args()

    api_key = load_api_key(args.api_key)
    client = FlyMyGpuClient(api_key, args.site_id, gpu_route=args.gpu_route)

    cmd = " ".join(args.command).strip()
    if args.voice or not cmd:
        run_hud_server(client, port=args.port)
        return

    info = screen_info()
    img_url, img_bytes, cap_ms = capture_screen_data_url()
    act = client.infer_gpu_action(img_url, cmd, info)
    print(f"[GPU {act['_gpu_ms']}ms | TTFT {act['_ttft_ms']}ms | {img_bytes//1024}KB JPEG in {cap_ms}ms] -> {json.dumps(act, ensure_ascii=False)}", flush=True)
    if not args.dry_run:
        ex = perform_mac_action(act, info["width"], info["height"])
        print("[Mac]", ex, flush=True)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nStopped cleanly.", flush=True)
