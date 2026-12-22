#!/usr/bin/env python3
"""
Real macOS Local Desktop Controller powered by FlyMy.AI Frozen SSE Streaming API.

Zero external Python dependencies (uses built-in macOS screencapture, sips,
Swift CoreGraphics helper, and optional ffmpeg for push-to-talk voice).

Pipeline per step:
  1. Optional Push-to-Talk mic recording -> FlyMy.AI `stt` route (RU/EN).
  2. Native macOS screen capture (scaled JPEG <150 KB) + logical screen bounds.
  3. FlyMy.AI Frozen Agent SSE (`POST .../call/cursor_agent/` with `Accept: text/event-stream`)
     -> streams live planning/safety SSE events & X-Flymy-Trace-Id.
  4. FlyMy.AI Vision Grounding (`vision` cloud VLM <1s, OR `--backend gpu` private GPU vLLM SSE)
     -> returns pixel-grounded `{action, x_norm, y_norm, text, keys, scroll_dy, done}`.
  5. Executes on real macOS via native CoreGraphics (`--dry-run` previews only;
     `--confirm` asks Enter before each action; `--auto` loops until done).

Safety: move mouse to top-left corner (x<=5, y<=5) or press Ctrl+C at any time to abort.
"""

from __future__ import annotations

import argparse
import base64
import ctypes
import json
import os
import re
import shutil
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
DEFAULT_SITE_ID = os.environ.get("FLYMY_MAC_CURSOR_SITE_ID", "01a29b40-419d-dbef-4ade-b6f5c948c976")


# ---------------- Pure-Python macOS CoreGraphics + Accessibility (Zero Deps) ----------------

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


def _smooth_move(tx: float, ty: float, steps: int = 10) -> None:
    sx, sy = _current_mouse()
    for i in range(1, max(1, steps) + 1):
        t = i / max(1, steps)
        pt = CGPoint(sx + (tx - sx) * t, sy + (ty - sy) * t)
        ev = _CG.CGEventCreateMouseEvent(None, _K_MOUSE_MOVED, pt, 0)
        if ev:
            _CG.CGEventPost(_K_CG_HID_TAP, ev)
            _CF.CFRelease(ev)
        time.sleep(0.012)


def run_helper(cmd: str, *args: str) -> dict[str, Any]:
    if cmd == "screen-info":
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
    if cmd == "move":
        _smooth_move(float(args[0]), float(args[1]))
        return {"ok": True}
    if cmd in ("click", "double_click", "right_click"):
        x, y = float(args[0]), float(args[1])
        _smooth_move(x, y)
        pt = CGPoint(x, y)
        btn = 1 if cmd == "right_click" else 0
        down_t = _K_RIGHT_DOWN if btn == 1 else _K_LEFT_DOWN
        up_t = _K_RIGHT_UP if btn == 1 else _K_LEFT_UP
        clicks = 2 if cmd == "double_click" else 1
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
            time.sleep(0.035)
        return {"ok": True}
    if cmd == "scroll":
        _smooth_move(float(args[0]), float(args[1]), steps=5)
        ev = _CG.CGEventCreateScrollWheelEvent(None, 1, 1, int(args[2]))
        if ev:
            _CG.CGEventPost(_K_CG_HID_TAP, ev)
            _CF.CFRelease(ev)
        return {"ok": True}
    if cmd == "hotkey":
        flags = 0
        main_code = None
        for raw in args:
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
        return {"ok": True}
    if cmd == "type":
        text = " ".join(args)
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
            time.sleep(0.012)
        return {"ok": True}
    raise ValueError(f"Unknown helper cmd: {cmd}")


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


def check_kill_switch(info: dict[str, Any]) -> None:
    if info.get("cursor_x", 999) <= 5 and info.get("cursor_y", 999) <= 5:
        raise KeyboardInterrupt("Kill-switch triggered (mouse in top-left corner)")


def capture_screen_data_url(max_dim: int = 1280, quality: int = 72) -> tuple[str, int]:
    with tempfile.TemporaryDirectory() as td:
        png = Path(td) / "screen.png"
        jpg = Path(td) / "screen.jpg"
        r = subprocess.run(["screencapture", "-x", "-t", "png", str(png)], capture_output=True, text=True)
        if r.returncode != 0 or not png.is_file():
            raise RuntimeError(
                "screencapture failed. Grant Screen Recording permission in "
                "System Settings -> Privacy & Security -> Screen Recording."
            )
        subprocess.run(
            ["sips", "-Z", str(max_dim), "-s", "format", "jpeg", "-s", "formatOptions", str(quality), str(png), "--out", str(jpg)],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        raw = jpg.read_bytes()
        b64 = base64.b64encode(raw).decode("ascii")
        return f"data:image/jpeg;base64,{b64}", len(raw)


def list_avfoundation_audio_devices() -> list[tuple[str, str]]:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return []
    r = subprocess.run(
        [ffmpeg, "-f", "avfoundation", "-list_devices", "true", "-i", ""],
        capture_output=True, text=True, timeout=6,
    )
    out: list[tuple[str, str]] = []
    in_audio = False
    for ln in (r.stderr or "").splitlines():
        if "AVFoundation audio devices:" in ln:
            in_audio = True
            continue
        if in_audio:
            m = re.search(r"\[(\d+)\]\s+(.+)$", ln)
            if m:
                out.append((m.group(1), m.group(2).strip()))
    return out


def pick_default_mic_index() -> tuple[str, str]:
    devs = list_avfoundation_audio_devices()
    for idx, name in devs:
        if "macbook" in name.lower() or "built-in" in name.lower():
            return idx, name
    return (devs[0] if devs else ("0", "default"))


def record_voice_data_url(seconds: int = 5, mic_device: str | None = None) -> str:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg not found in PATH for CLI voice recording")
    if mic_device is None:
        dev_idx, dev_name = pick_default_mic_index()
    else:
        dev_idx, dev_name = str(mic_device), f"device :{mic_device}"
    with tempfile.TemporaryDirectory() as td:
        wav = Path(td) / "voice.wav"
        print(f"[voice] Recording {seconds}s from [{dev_idx}] {dev_name} - SPEAK NOW...", flush=True)
        try:
            r = subprocess.run(
                [ffmpeg, "-nostdin", "-y", "-f", "avfoundation", "-i", f":{dev_idx}", "-t", str(seconds), "-ar", "16000", "-ac", "1", str(wav)],
                capture_output=True, text=True, timeout=seconds + 8,
            )
        except subprocess.TimeoutExpired:
            raise RuntimeError(
                f"macOS blocked CLI microphone access for [{dev_idx}] {dev_name}. "
                "Use default --voice (opens your browser mic HUD with zero macOS Terminal mic bugs) "
                "or grant Microphone permission to your Terminal in System Settings -> Privacy & Security -> Microphone."
            )
        if r.returncode != 0 or not wav.is_file():
            raise RuntimeError(f"ffmpeg mic recording failed: {r.stderr[-400:]}")
        b64 = base64.b64encode(wav.read_bytes()).decode("ascii")
        return f"data:audio/wav;base64,{b64}"


VOICE_HUD_HTML = r"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>FlyMy.AI Local Mac Voice Cursor HUD</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; background: #0b0f17; color: #f1f5f9; padding: 18px; }
    .pill { max-width: 760px; margin: 0 auto; background: rgba(20,27,40,0.95); border: 1px solid rgba(255,255,255,0.14); border-radius: 16px; padding: 16px; box-shadow: 0 20px 50px rgba(0,0,0,0.45); }
    .top { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .dot { width: 10px; height: 10px; border-radius: 50%; background: #22c55e; }
    .dot.rec { background: #ef4444; box-shadow: 0 0 12px #ef4444; }
    h1 { margin: 0; font-size: 15px; flex: 1; }
    button { border: 0; border-radius: 10px; padding: 10px 16px; font-weight: 700; font-size: 13px; cursor: pointer; }
    #micBtn { background: #22c55e; color: #052e16; }
    #micBtn.rec { background: #ef4444; color: #fff; }
    #sendBtn { background: #38bdf8; color: #082f49; }
    .row { display: flex; gap: 8px; margin-top: 12px; }
    input { flex: 1; background: #060910; color: #f8fafc; border: 1px solid rgba(255,255,255,0.16); border-radius: 10px; padding: 10px 12px; font-size: 13px; }
    .meter-wrap { height: 6px; background: #1e293b; border-radius: 999px; overflow: hidden; margin-top: 10px; }
    .meter { height: 100%; width: 0%; background: linear-gradient(90deg, #22c55e, #38bdf8); transition: width 0.06s; }
    pre { background: #060910; border: 1px solid rgba(255,255,255,0.1); border-radius: 10px; padding: 12px; height: 260px; overflow-y: auto; font-size: 12px; line-height: 1.45; margin: 12px 0 0; white-space: pre-wrap; color: #cbd5e1; }
  </style>
</head>
<body>
  <div class="pill">
    <div class="top">
      <span class="dot" id="dot"></span>
      <h1>FlyMy.AI Real Mac Voice Cursor (Browser Mic -> Frozen SSE -> macOS)</h1>
      <button id="micBtn">Hold / Click to Speak</button>
    </div>
    <div class="meter-wrap"><div class="meter" id="meter"></div></div>
    <div class="row">
      <input id="txt" placeholder="Or type a command in Russian / English (e.g. Открой калькулятор и посчитай 42 * 7)..." />
      <button id="sendBtn">Run on Mac</button>
    </div>
    <pre id="log">Ready. Click "Hold / Click to Speak" (uses your browser's real MacBook / AirPods mic with live volume meter), speak your command, and click again to stop &amp; execute on your real Mac.</pre>
  </div>
  <script>
    const logEl = document.getElementById('log');
    const micBtn = document.getElementById('micBtn');
    const dot = document.getElementById('dot');
    const meter = document.getElementById('meter');
    const txt = document.getElementById('txt');
    let recording = false, audioCtx = null, stream = null, processor = null, chunks = [];

    function log(s) { logEl.textContent += '\n' + s; logEl.scrollTop = logEl.scrollHeight; }

    function encodeWavBase64(pcmChunks, srcRate) {
      const targetRate = 16000;
      const total = pcmChunks.reduce((a, b) => a + b.length, 0);
      const merged = new Float32Array(total);
      let off = 0;
      for (const c of pcmChunks) { merged.set(c, off); off += c.length; }
      const ratio = srcRate / targetRate;
      const newLen = Math.max(1, Math.round(merged.length / ratio));
      const down = new Int16Array(newLen);
      for (let i = 0; i < newLen; i++) {
        const s = Math.max(-1, Math.min(1, merged[Math.min(merged.length - 1, Math.round(i * ratio))]));
        down[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      const buf = new ArrayBuffer(44 + down.length * 2);
      const v = new DataView(buf);
      const ws = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
      ws(0, 'RIFF'); v.setUint32(4, 36 + down.length * 2, true); ws(8, 'WAVE');
      ws(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, targetRate, true); v.setUint32(28, targetRate * 2, true);
      v.setUint16(32, 2, true); v.setUint16(34, 16, true); ws(36, 'data'); v.setUint32(40, down.length * 2, true);
      for (let i = 0; i < down.length; i++) v.setInt16(44 + i * 2, down[i], true);
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return 'data:audio/wav;base64,' + btoa(bin);
    }

    async function toggleMic() {
      if (!recording) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          audioCtx = new (window.AudioContext || window.webkitAudioContext)();
          const src = audioCtx.createMediaStreamSource(stream);
          processor = audioCtx.createScriptProcessor(4096, 1, 1);
          chunks = [];
          processor.onaudioprocess = (e) => {
            const d = e.inputBuffer.getChannelData(0);
            chunks.push(new Float32Array(d));
            let sum = 0;
            for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
            const rms = Math.sqrt(sum / d.length);
            meter.style.width = Math.min(100, Math.round(rms * 420)) + '%';
          };
          src.connect(processor);
          processor.connect(audioCtx.destination);
          recording = true;
          micBtn.textContent = 'Stop & Send Voice';
          micBtn.classList.add('rec');
          dot.classList.add('rec');
          log('[mic] Listening via browser microphone...');
        } catch (err) {
          log('[mic error] ' + err);
        }
      } else {
        recording = false;
        micBtn.textContent = 'Hold / Click to Speak';
        micBtn.classList.remove('rec');
        dot.classList.remove('rec');
        meter.style.width = '0%';
        const rate = audioCtx ? audioCtx.sampleRate : 48000;
        if (processor) processor.disconnect();
        if (stream) stream.getTracks().forEach(t => t.stop());
        if (audioCtx) audioCtx.close();
        const audio_data_url = encodeWavBase64(chunks, rate);
        log('[mic] Sending ' + Math.round(audio_data_url.length / 1024) + ' KB audio to FlyMy.AI STT + Frozen SSE...');
        const r = await fetch('/voice', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ audio_data_url }) });
        const d = await r.json();
        log('[result] ' + JSON.stringify(d, null, 2));
      }
    }

    async function sendText() {
      const command = txt.value.trim();
      if (!command) return;
      log('[cmd] ' + command);
      const r = await fetch('/command', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ command }) });
      const d = await r.json();
      log('[result] ' + JSON.stringify(d, null, 2));
    }

    micBtn.onclick = toggleMic;
    document.getElementById('sendBtn').onclick = sendText;
    txt.onkeydown = (e) => { if (e.key === 'Enter') sendText(); };
  </script>
</body>
</html>
"""


def run_browser_voice_server(
    client: Any,
    *,
    backend: str,
    dry_run: bool,
    confirm: bool,
    max_steps: int,
    plan_every_step: bool,
    port: int = 8765,
) -> None:
    def _exec_command(command: str) -> dict[str, Any]:
        history: list[str] = []
        plan: dict[str, Any] = {}
        actions_run: list[dict[str, Any]] = []
        for step in range(1, max_steps + 1):
            info = run_helper("screen-info")
            check_kill_switch(info)
            if step == 1 or plan_every_step:
                plan, sse_events, plan_trace = client.call_frozen_agent_sse({
                    "command": command,
                    "screen_context": f"{info['width']}x{info['height']} frontmost={info.get('frontmost_app') or 'Unknown'}",
                    "history_json": json.dumps(history, ensure_ascii=False),
                })
            img_url, _ = capture_screen_data_url()
            step_prompt = (
                f"Overall user goal: {command}\n"
                f"Current step instruction from frozen planner: {plan.get('current_step_instruction') or command}\n"
                f"Suggested shortcut (optional): {plan.get('suggested_hotkey') or []}\n"
                f"Previous steps completed: {history}\n"
                f"Screen dimensions: {info['width']}x{info['height']} (frontmost app: {info.get('frontmost_app')}).\n"
                "Return ONLY the single JSON action object for this screenshot."
            )
            if backend == "gpu":
                act = client.call_gpu_vllm_sse(img_url, step_prompt)
            else:
                vis_body, _ = client.call_json("vision", {"image_data_url": img_url, "prompt": step_prompt})
                act = extract_json(vis_body)
            done = execute_mac_action(act, info["width"], info["height"], dry_run=dry_run, confirm=confirm)
            actions_run.append(act)
            history.append(f"Step {step}: {act.get('action')} {act.get('target_label') or act.get('keys') or act.get('text')}")
            if done or dry_run:
                break
            time.sleep(0.45)
        return {"ok": True, "command": command, "plan": plan, "actions": actions_run}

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
            self._send(200, VOICE_HUD_HTML.encode("utf-8"), "text/html; charset=utf-8")
        def do_POST(self) -> None:
            n = int(self.headers.get("Content-Length", "0"))
            data = json.loads(self.rfile.read(n).decode("utf-8")) if n else {}
            try:
                if self.path == "/voice":
                    stt_body, stt_trace = client.call_json("stt", {"audio_data_url": data["audio_data_url"], "prompt": "Transcribe voice command."})
                    cmd = str((stt_body.get("output") or {}).get("text") or stt_body.get("output") or "").strip()
                    print(f"[browser voice STT] ({stt_trace}) -> {cmd!r}", flush=True)
                    if not cmd or "[SILENCE]" in cmd:
                        self._send(200, json.dumps({"ok": False, "transcript": cmd, "error": "silence"}).encode(), "application/json")
                        return
                    res = _exec_command(cmd)
                    res["transcript"] = cmd
                    self._send(200, json.dumps(res, ensure_ascii=False).encode(), "application/json")
                    return
                if self.path == "/command":
                    res = _exec_command(str(data.get("command") or "").strip())
                    self._send(200, json.dumps(res, ensure_ascii=False).encode(), "application/json")
                    return
                self._send(404, b'{"error":"not_found"}', "application/json")
            except Exception as exc:
                self._send(500, json.dumps({"ok": False, "error": str(exc)}).encode(), "application/json")

    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    url = f"http://127.0.0.1:{port}"
    print(f"\n[voice HUD] Browser microphone HUD running at {url}", flush=True)
    print("            Opening in your browser (uses Chrome/Safari Mic permission, works with AirPods & MacBook mic)...", flush=True)
    print("            Press Ctrl+C to stop.\n", flush=True)
    threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    srv.serve_forever()


class FlyMySiteClient:
    def __init__(self, api_key: str, site_id: str):
        self.api_key = api_key
        self.site_id = site_id
        self.frame_token = self._get_frame_token()

    def _get_frame_token(self) -> str | None:
        req = urllib.request.Request(
            f"{BACKEND}/api/v1/agents/sites/{self.site_id}/view/",
            data=b"{}",
            headers={"X-API-KEY": self.api_key, "Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=20) as r:
            d = json.loads(r.read().decode("utf-8"))
        return d.get("frame_token") or d.get("token")

    def _headers(self, accept: str = "application/json") -> dict[str, str]:
        h = {
            "X-API-KEY": self.api_key,
            "Content-Type": "application/json",
            "Accept": accept,
            "Idempotency-Key": str(uuid.uuid4()),
        }
        if self.frame_token:
            h["X-Flymy-Frame"] = self.frame_token
        return h

    def call_json(self, route: str, input_payload: dict[str, Any], timeout: float = 60.0) -> tuple[dict[str, Any], str]:
        req = urllib.request.Request(
            f"{BACKEND}/api/v1/agents/sites/{self.site_id}/versions/live/call/{route}/",
            data=json.dumps({"input": input_payload}).encode("utf-8"),
            headers=self._headers("application/json"),
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=timeout) as r:
            trace_id = r.headers.get("X-Flymy-Trace-Id") or ""
            body = json.loads(r.read().decode("utf-8"))
        return body, trace_id

    def call_frozen_agent_sse(self, input_payload: dict[str, Any], timeout: float = 60.0) -> tuple[dict[str, Any], list[dict[str, Any]], str]:
        """Call frozen embedded-agent route with Accept: text/event-stream and stream live SSE events."""
        req = urllib.request.Request(
            f"{BACKEND}/api/v1/agents/sites/{self.site_id}/versions/live/call/cursor_agent/",
            data=json.dumps({"input": input_payload}).encode("utf-8"),
            headers=self._headers("text/event-stream"),
            method="POST",
        )
        events: list[dict[str, Any]] = []
        final_output: dict[str, Any] = {}
        trace_id = ""
        with urllib.request.urlopen(req, timeout=timeout) as r:
            trace_id = r.headers.get("X-Flymy-Trace-Id") or ""
            ct = r.headers.get("Content-Type", "")
            if "text/event-stream" not in ct:
                raw = json.loads(r.read().decode("utf-8"))
                out = raw.get("output") or raw
                return (out if isinstance(out, dict) else {"raw": out}), events, trace_id

            ev_name = "message"
            for raw_line in r:
                line = raw_line.decode("utf-8", "replace").rstrip("\r\n")
                if line.startswith("event: "):
                    ev_name = line[7:].strip()
                elif line.startswith("data: "):
                    data_str = line[6:].strip()
                    if not data_str or data_str == "[DONE]":
                        continue
                    try:
                        parsed = json.loads(data_str)
                    except Exception:
                        parsed = {"raw": data_str}
                    events.append({"event": ev_name, "data": parsed})
                    print(f"  [SSE {ev_name}] {json.dumps(parsed, ensure_ascii=False)[:180]}", flush=True)
                    if isinstance(parsed, dict):
                        if isinstance(parsed.get("output"), dict):
                            final_output = parsed["output"]
                        elif isinstance(parsed.get("result"), dict):
                            final_output = parsed["result"]
                        elif isinstance(parsed.get("result"), str):
                            try:
                                final_output = json.loads(parsed["result"])
                            except Exception:
                                pass
                        elif "current_step_instruction" in parsed:
                            final_output = parsed
        return final_output, events, trace_id

    def call_gpu_vllm_sse(self, image_data_url: str, prompt: str, timeout: float = 60.0) -> dict[str, Any]:
        """Stream OpenAI-compatible tokens directly from FlyMy.AI private GPU vLLM relay."""
        req = urllib.request.Request(
            f"{BACKEND}/api/v1/agents/sites/{self.site_id}/versions/live/connect/gpu_vision_stream/",
            data=b"{}",
            headers=self._headers("application/json"),
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=20) as r:
            conn = json.loads(r.read().decode("utf-8"))
        relay_url = (conn.get("url") or "").rstrip("/")
        if not relay_url:
            raise RuntimeError(f"GPU relay unavailable (is GPU vLLM awake?): {conn}")

        payload = {
            "model": "Qwen/Qwen3-VL-4B-Instruct",
            "stream": True,
            "temperature": 0.0,
            "max_tokens": 384,
            "messages": [
                {
                    "role": "system",
                    "content": (
                        "Return ONLY a single JSON object for macOS GUI action: "
                        '{"action":"click|double_click|right_click|move|type|hotkey|scroll|wait|done",'
                        '"x_norm":0.5,"y_norm":0.5,"text":"","keys":[],"scroll_dy":0,'
                        '"target_label":"","reasoning":"","done":false}'
                    ),
                },
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {"type": "image_url", "image_url": {"url": image_data_url}},
                    ],
                },
            ],
        }
        sreq = urllib.request.Request(
            f"{relay_url}/v1/chat/completions",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json", "Accept": "text/event-stream"},
            method="POST",
        )
        chunks: list[str] = []
        with urllib.request.urlopen(sreq, timeout=timeout) as r:
            for raw_line in r:
                line = raw_line.decode("utf-8", "replace").strip()
                if not line.startswith("data: "):
                    continue
                d = line[6:].strip()
                if d == "[DONE]":
                    break
                try:
                    delta = json.loads(d)["choices"][0]["delta"].get("content", "")
                    if delta:
                        chunks.append(delta)
                        print(delta, end="", flush=True)
                except Exception:
                    pass
        print("", flush=True)
        return extract_json("".join(chunks))


def extract_json(text: Any) -> dict[str, Any]:
    if isinstance(text, dict):
        if "output" in text and isinstance(text["output"], (dict, str)):
            return extract_json(text["output"])
        if "text" in text and isinstance(text["text"], str) and "action" not in text:
            return extract_json(text["text"])
        return text
    s = str(text or "").strip()
    m = re.search(r"\{[\s\S]*\}", s)
    if not m:
        raise ValueError(f"Could not parse JSON action from: {s[:300]}")
    return json.loads(m.group(0))


def execute_mac_action(act: dict[str, Any], width: int, height: int, dry_run: bool, confirm: bool) -> bool:
    action = str(act.get("action") or "wait").lower()
    x = int(round(max(0.0, min(1.0, float(act.get("x_norm", 0.5)))) * width))
    y = int(round(max(0.0, min(1.0, float(act.get("y_norm", 0.5)))) * height))
    text = str(act.get("text") or "")
    keys = [str(k) for k in (act.get("keys") or [])]
    scroll_dy = int(act.get("scroll_dy") or 0)
    label = act.get("target_label") or ""
    reason = act.get("reasoning") or ""

    print(f"\n>>> ACTION: {action.upper()} target={label!r} pos=({x}, {y}) keys={keys} text={text!r}", flush=True)
    print(f"    Reason: {reason}", flush=True)

    if action == "done" or act.get("done"):
        print(">>> Goal marked DONE.", flush=True)
        return True
    if dry_run:
        print("    [DRY-RUN] Skipping actual macOS input execution.", flush=True)
        return False
    if confirm:
        ans = input("    Press Enter to execute on your Mac (or type 's' to skip / 'q' to quit): ").strip().lower()
        if ans == "q":
            raise KeyboardInterrupt("User aborted")
        if ans == "s":
            print("    Skipped.", flush=True)
            return False

    if action == "click":
        run_helper("click", str(x), str(y))
    elif action == "double_click":
        run_helper("double_click", str(x), str(y))
    elif action == "right_click":
        run_helper("right_click", str(x), str(y))
    elif action == "move":
        run_helper("move", str(x), str(y))
    elif action == "scroll":
        run_helper("scroll", str(x), str(y), str(scroll_dy or -4))
    elif action == "hotkey" and keys:
        run_helper("hotkey", *keys)
    elif action == "type" and text:
        run_helper("type", text)
    elif action == "wait":
        time.sleep(0.8)
    return False


def main() -> None:
    ap = argparse.ArgumentParser(description="Control your real Mac via FlyMy.AI Frozen SSE Streaming API")
    ap.add_argument("command", nargs="*", help="Command in English or Russian (omit when using --voice)")
    ap.add_argument("--site-id", default=DEFAULT_SITE_ID, help="FlyMy.AI site ID for mac-cursor-frozen-sse")
    ap.add_argument("--api-key", default=None, help="FlyMy.AI API key (defaults to FLYMYAI_API_KEY or ~/.flymyai_key)")
    ap.add_argument("--backend", choices=("cloud", "gpu"), default="cloud", help="Vision grounding backend: cloud (<1s) or gpu (Qwen3-VL-4B SSE)")
    ap.add_argument("--voice", action="store_true", help="Open local browser Voice HUD (http://127.0.0.1:8765) using Chrome/Safari microphone -> FlyMy.AI STT -> Frozen SSE -> real macOS")
    ap.add_argument("--cli-voice", action="store_true", help="Record directly from CLI via ffmpeg AVFoundation instead of browser Voice HUD")
    ap.add_argument("--mic-device", default=None, help="AVFoundation audio device index for --cli-voice (default: auto-pick MacBook Air Microphone)")
    ap.add_argument("--voice-seconds", type=int, default=5)
    ap.add_argument("--port", type=int, default=8765, help="Port for local browser Voice HUD")
    ap.add_argument("--dry-run", action="store_true", help="Capture screen & stream plan/coords without clicking")
    ap.add_argument("--confirm", action="store_true", help="Ask Enter before executing each real click/keystroke")
    ap.add_argument("--max-steps", type=int, default=6, help="Maximum autonomous steps")
    ap.add_argument("--plan-every-step", action="store_true", help="Re-run frozen planner SSE on every step (default: plan once on step 1, then fast VLM loop)")
    args = ap.parse_args()

    if not args.site_id:
        print("Error: pass --site-id <site_id> or set FLYMY_MAC_CURSOR_SITE_ID", file=sys.stderr)
        sys.exit(2)

    api_key = load_api_key(args.api_key)
    client = FlyMySiteClient(api_key, args.site_id)

    info = run_helper("screen-info")
    print(f"[mac] Logical screen: {info['width']}x{info['height']} | frontmost={info['frontmost_app']!r} | accessibility={info['accessibility_trusted']}", flush=True)
    if not args.dry_run and not info.get("accessibility_trusted"):
        print(
            "[warn] macOS Accessibility permission is NOT granted to this terminal yet.\n"
            "       Grant it in: System Settings -> Privacy & Security -> Accessibility (add Terminal/iTerm/Warp).\n"
            "       Continuing anyway (clicks may be ignored until granted)...",
            flush=True,
        )

    if args.voice:
        run_browser_voice_server(
            client,
            backend=args.backend,
            dry_run=args.dry_run,
            confirm=args.confirm,
            max_steps=args.max_steps,
            plan_every_step=args.plan_every_step,
            port=args.port,
        )
        return

    command = " ".join(args.command).strip()
    if args.cli_voice:
        audio_url = record_voice_data_url(args.voice_seconds, mic_device=args.mic_device)
        stt_body, stt_trace = client.call_json("stt", {"audio_data_url": audio_url, "prompt": "Transcribe voice command."})
        command = str((stt_body.get("output") or {}).get("text") or stt_body.get("output") or "").strip()
        print(f"[voice STT] ({stt_trace}) -> {command!r}", flush=True)
        if not command or "[SILENCE]" in command:
            print("No speech detected.")
            return
    if not command:
        command = input("Enter command for your Mac (EN/RU): ").strip()
    if not command:
        return

    history: list[str] = []
    plan: dict[str, Any] = {}
    for step in range(1, args.max_steps + 1):
        info = run_helper("screen-info")
        check_kill_switch(info)
        print(f"\n================ STEP {step}/{args.max_steps} ================", flush=True)

        # 1. Stream Frozen Agent plan via Accept: text/event-stream (step 1 or every step with --plan-every-step)
        if step == 1 or args.plan_every_step:
            t0 = time.monotonic()
            plan, sse_events, plan_trace = client.call_frozen_agent_sse({
                "command": command,
                "screen_context": f"{info['width']}x{info['height']} frontmost={info.get('frontmost_app') or 'Unknown'}",
                "history_json": json.dumps(history, ensure_ascii=False),
            })
            print(
                f"[frozen SSE] {round((time.monotonic()-t0)*1000)}ms | events={len(sse_events)} | "
                f"trace={plan_trace} | step_instruction={plan.get('current_step_instruction')!r}",
                flush=True,
            )
            if plan.get("requires_confirmation") and not args.dry_run:
                print(f"[safety gate] Planner flagged confirmation required: {plan.get('safety_reason')}", flush=True)
        need_confirm = args.confirm or bool(plan.get("requires_confirmation"))

        # 2. Capture real macOS screenshot
        t_cap = time.monotonic()
        img_url, img_bytes = capture_screen_data_url()
        print(f"[capture] {img_bytes/1024:.1f} KB JPEG in {round((time.monotonic()-t_cap)*1000)}ms", flush=True)

        # 3. Ground exact UI coordinates via Cloud VLM (<1s) or Private GPU vLLM SSE
        t_vis = time.monotonic()
        step_prompt = (
            f"Overall user goal: {command}\n"
            f"Current step instruction from frozen planner: {plan.get('current_step_instruction') or command}\n"
            f"Suggested shortcut (optional): {plan.get('suggested_hotkey') or []}\n"
            f"Previous steps completed: {history}\n"
            f"Screen dimensions: {info['width']}x{info['height']} (frontmost app: {info.get('frontmost_app')}).\n"
            "Return ONLY the single JSON action object for this screenshot."
        )
        if args.backend == "gpu":
            act = client.call_gpu_vllm_sse(img_url, step_prompt)
            vis_trace = "gpu-sse-relay"
        else:
            vis_body, vis_trace = client.call_json("vision", {"image_data_url": img_url, "prompt": step_prompt})
            act = extract_json(vis_body)
        print(f"[vision/{args.backend}] {round((time.monotonic()-t_vis)*1000)}ms | trace={vis_trace}", flush=True)

        done = execute_mac_action(act, info["width"], info["height"], dry_run=args.dry_run, confirm=need_confirm)
        history.append(f"Step {step}: {act.get('action')} {act.get('target_label') or act.get('keys') or act.get('text')}")
        if done or args.dry_run:
            break
        time.sleep(0.45)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt as exc:
        print(f"\nStopped safely: {exc}", flush=True)
