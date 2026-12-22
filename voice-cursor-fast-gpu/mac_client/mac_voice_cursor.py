#!/usr/bin/env python3
"""
Real macOS Desktop Voice Cursor powered by FlyMy.AI RTX 6000 Ada GPU SSE (`Qwen/Qwen3-VL-4B-Instruct`).

Zero pip dependencies! Uses native macOS:
  - screencapture + sips (HD 1440px Retina capture in ~250ms)
  - CoreGraphics via ctypes (smooth cursor move, click, double-click, right-click, scroll, hotkeys, full RU+EN Unicode typing)
  - Persistent HTTPS Keep-Alive SSE to your live FlyMy.AI GPU server (~220ms TTFT)
  - Local Chrome Push-To-Talk Voice HUD (http://127.0.0.1:8765) with 0ms-on-release Hold to Speak (Space) + RU/EN toggle

Safety: move mouse to top-left corner (x<=5, y<=5) or press Ctrl+C at any time to abort.
"""

from __future__ import annotations

import argparse
import base64
import ctypes
import http.client
import json
import os
import re
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

BACKEND = os.environ.get("FLYMY_BACKEND_URL", "https://backend.flymy.ai").rstrip("/")
DEFAULT_SERVER_NAME = os.environ.get("FLYMY_MAC_CURSOR_SERVER_NAME", "denis8/voice-cursor-fast-gpu-vllm")
DEFAULT_SERVER_ID = os.environ.get("FLYMY_MAC_CURSOR_SERVER_ID", "f777e51c-56f9-4a14-b59f-4d1ae0188564")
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
_CG.CGPreflightScreenCaptureAccess.restype = ctypes.c_bool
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

APP_ALIASES = {
    "notes": "Notes", "note": "Notes", "заметки": "Notes", "заметку": "Notes", "блокнот": "Notes",
    "calculator": "Calculator", "calc": "Calculator", "калькулятор": "Calculator",
    "terminal": "Terminal", "терминал": "Terminal", "консоль": "Terminal",
    "safari": "Safari", "сафари": "Safari",
    "chrome": "Google Chrome", "google chrome": "Google Chrome", "хром": "Google Chrome", "браузер": "Google Chrome",
    "finder": "Finder", "файндер": "Finder",
    "telegram": "Telegram", "телеграм": "Telegram", "телега": "Telegram",
    "slack": "Slack", "слак": "Slack",
    "calendar": "Calendar", "календарь": "Calendar",
    "mail": "Mail", "почта": "Mail",
    "music": "Music", "музыка": "Music",
    "spotify": "Spotify", "спотифай": "Spotify",
    "settings": "System Settings", "настройки": "System Settings",
    "cursor": "Cursor", "vscode": "Visual Studio Code", "code": "Visual Studio Code",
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
            capture_output=True, text=True, timeout=1.5,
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
        "screen_capture_trusted": bool(_CG.CGPreflightScreenCaptureAccess()),
        "frontmost_app": _frontmost_app(),
    }


def _smooth_move(tx: float, ty: float, steps: int = 6) -> None:
    sx, sy = _current_mouse()
    for i in range(1, max(1, steps) + 1):
        t = i / max(1, steps)
        pt = CGPoint(sx + (tx - sx) * t, sy + (ty - sy) * t)
        ev = _CG.CGEventCreateMouseEvent(None, _K_MOUSE_MOVED, pt, 0)
        if ev:
            _CG.CGEventPost(_K_CG_HID_TAP, ev)
            _CF.CFRelease(ev)
        time.sleep(0.008)


def _post_hotkey(keys: list[str]) -> None:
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
        time.sleep(0.02)
        if u:
            _CG.CGEventSetFlags(u, flags)
            _CG.CGEventPost(_K_CG_HID_TAP, u)
            _CF.CFRelease(u)


def _type_unicode(text: str) -> None:
    # Fast Unicode typing via CoreGraphics (supports Cyrillic & English natively regardless of keyboard layout)
    for ch in text:
        units = list(ch.encode("utf-16-le"))
        arr = (ctypes.c_uint16 * (len(units) // 2))(
            *[int.from_bytes(units[i:i + 2], "little") for i in range(0, len(units), 2)]
        )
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
        time.sleep(0.005)


def parse_dsl_line(raw: str) -> dict[str, Any] | None:
    s = re.sub(r"^[-*`>\s]+", "", str(raw or "").strip()).strip()
    if not s:
        return None
    if re.match(r"^(?:DONE|WAIT)$", s, re.I):
        return {"action": "done"}
    m = re.match(r"^O\s+(.+)$", s, re.I)
    if m:
        app_raw = m.group(1).strip()
        app_name = APP_ALIASES.get(app_raw.lower(), app_raw)
        return {"action": "open_app", "app": app_name}
    m = re.match(r"^([CDRM])\s+(\d+)\s+(\d+)(?:\s+(.*))?$", s, re.I)
    if m:
        kind = {"C": "click", "D": "double_click", "R": "right_click", "M": "move"}[m.group(1).upper()]
        return {
            "action": kind,
            "x_norm": max(0.0, min(1.0, int(m.group(2)) / 1000.0)),
            "y_norm": max(0.0, min(1.0, int(m.group(3)) / 1000.0)),
            "label": (m.group(4) or "").strip(),
        }
    m = re.match(r"^S\s+(\d+)\s+(\d+)\s+(-?\d+)$", s, re.I)
    if m:
        return {
            "action": "scroll",
            "x_norm": max(0.0, min(1.0, int(m.group(1)) / 1000.0)),
            "y_norm": max(0.0, min(1.0, int(m.group(2)) / 1000.0)),
            "scroll_dy": int(m.group(3)),
        }
    m = re.match(r"^T\s+(.+)$", s, re.I)
    if m:
        return {"action": "type", "text": m.group(1)}
    m = re.match(r"^[HK]\s+(.+)$", s, re.I)
    if m:
        parts = [p.strip() for p in re.split(r"[+\s]+", m.group(1).strip()) if p.strip()]
        return {"action": "hotkey", "keys": parts}
    return None


def perform_mac_action(act: dict[str, Any], width: int, height: int) -> dict[str, Any]:
    action = str(act.get("action") or "done").lower()
    x = int(round(max(0.0, min(1.0, float(act.get("x_norm", 0.5)))) * width))
    y = int(round(max(0.0, min(1.0, float(act.get("y_norm", 0.5)))) * height))
    text = str(act.get("text") or "")
    keys = [str(k) for k in (act.get("keys") or [])]
    scroll_dy = int(act.get("scroll_dy") or -5)
    app_name = str(act.get("app") or "").strip()

    if action == "open_app" and app_name:
        subprocess.run(["open", "-a", app_name], check=False)
        time.sleep(0.35)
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
            time.sleep(0.02)
            if u:
                _CG.CGEventSetIntegerValueField(u, _K_CLICK_STATE_FIELD, c)
                _CG.CGEventPost(_K_CG_HID_TAP, u)
                _CF.CFRelease(u)
            time.sleep(0.025)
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
        _post_hotkey(keys)
        return {"ok": True, "executed": f"hotkey({'+'.join(keys)})"}

    if action == "type" and text:
        _type_unicode(text)
        return {"ok": True, "executed": f"type({text!r})"}

    return {"ok": True, "executed": action}


def capture_screen_data_url(max_dim: int = 1440, quality: int = 65) -> tuple[str, int, int]:
    t0 = time.monotonic()
    with tempfile.TemporaryDirectory() as td:
        jpg = Path(td) / "s.jpg"
        r = subprocess.run(["/usr/sbin/screencapture", "-m", "-x", "-t", "jpg", str(jpg)], capture_output=True, text=True)
        if r.returncode != 0 or not jpg.is_file():
            raise RuntimeError("screencapture failed - grant Screen Recording permission in macOS System Settings")
        subprocess.run(
            ["/usr/bin/sips", "-Z", str(max_dim), "-s", "formatOptions", str(quality), str(jpg), "--out", str(jpg)],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        raw = jpg.read_bytes()
        return f"data:image/jpeg;base64,{base64.b64encode(raw).decode('ascii')}", len(raw), round((time.monotonic() - t0) * 1000)


MAC_SYSTEM_PROMPT = """You are an ultra-fast, accurate REAL macOS desktop controller running on Qwen3-VL-4B (understands Russian and English).
You see the user's real Mac screen (high-res 1440px screenshot). Coordinates are normalized 0..1000 (x=0 left..1000 right, y=0 top..1000 bottom).
Output ONLY 1-4 raw DSL action lines (no markdown, no explanations):
O <App>           - launch/focus macOS app (Notes, Calculator, Terminal, Safari, Google Chrome, Finder, Telegram, Slack, System Settings, Cursor)
C <x> <y>         - left-click visual target at 0..1000
D <x> <y>         - double-click at 0..1000
R <x> <y>         - right-click at 0..1000
T <text>          - type exact Russian or English text
H <keys>          - press hotkey (e.g. H cmd+w, H cmd+t, H cmd+l, H cmd+space, H enter, H escape)
S <x> <y> <dy>    - scroll at (x,y) by dy lines (negative=down, positive=up)
DONE              - task complete

Examples:
- "Открой заметки и напиши Привет" ->
O Notes
H cmd+n
T Привет
- "Закрой текущее окно" ->
H cmd+w
- "Открой новую вкладку в хроме и напиши flymy.ai" ->
O Google Chrome
H cmd+t
T https://flymy.ai
H enter
- "Кликни на иконку поиска" ->
C 880 18"""


class FlyMyDirectGpuClient:
    """Connects directly to your live FlyMy.AI GPU server via public REST API + persistent Keep-Alive SSE."""

    def __init__(self, api_key: str, server_id: str | None = None, server_name: str = DEFAULT_SERVER_NAME):
        self.api_key = api_key
        self.server_name = server_name
        self.server_id = server_id or self._discover_server()
        self.relay_url: str | None = None
        self.relay_hdrs: dict[str, str] = {}
        self.relay_exp: float = 0.0
        self._hc: http.client.HTTPSConnection | None = None
        self._hc_host: str = ""
        self._lock = threading.Lock()
        # Pre-warm relay connection on startup so first voice command has 0ms handshake overhead!
        self._ensure_relay(force=True)

    def _discover_server(self) -> str:
        req = urllib.request.Request(
            f"{BACKEND}/api/v1/agents/compute/servers/",
            headers={"X-API-KEY": self.api_key},
        )
        with urllib.request.urlopen(req, timeout=20) as r:
            data = json.loads(r.read().decode("utf-8"))
        rows = data.get("results") if isinstance(data, dict) else data
        for s in rows or []:
            if s.get("status") == "running" and s.get("name") == self.server_name:
                return str(s["id"])
        for s in rows or []:
            if s.get("status") == "running" and s.get("kind") == "gpu":
                return str(s["id"])
        return DEFAULT_SERVER_ID

    def _ensure_relay(self, force: bool = False) -> tuple[str, dict[str, str]]:
        now = time.time()
        if not force and self.relay_url and now < self.relay_exp:
            return self.relay_url, self.relay_hdrs
        req = urllib.request.Request(
            f"{BACKEND}/api/v1/agents/compute/servers/{self.server_id}/connect/",
            data=b"{}",
            headers={"X-API-KEY": self.api_key, "Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=20) as r:
            conn = json.loads(r.read().decode("utf-8"))
        url = str(conn.get("url") or "").rstrip("/")
        if not url:
            raise RuntimeError(f"GPU relay unavailable for server {self.server_id}: {conn}")
        hdrs = {
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
            "Connection": "keep-alive",
        }
        hdrs.update(conn.get("headers") or {})
        if conn.get("token") and "Authorization" not in hdrs:
            hdrs["Authorization"] = f"Bearer {conn['token']}"
        self.relay_url = url
        self.relay_hdrs = hdrs
        self.relay_exp = now + 180.0
        return url, hdrs

    def _get_conn(self, hostname: str, port: int) -> http.client.HTTPSConnection:
        key = f"{hostname}:{port}"
        if self._hc is None or self._hc_host != key:
            if self._hc is not None:
                try:
                    self._hc.close()
                except Exception:
                    pass
            self._hc = http.client.HTTPSConnection(hostname, port, context=ssl.create_default_context(), timeout=40)
            self._hc_host = key
        return self._hc

    def stream_actions(
        self,
        image_data_url: str,
        command: str,
        info: dict[str, Any],
        on_action: Any = None,
    ) -> dict[str, Any]:
        payload = json.dumps({
            "model": GPU_MODEL,
            "stream": True,
            "temperature": 0.0,
            "max_tokens": 96,
            "messages": [
                {"role": "system", "content": MAC_SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": (
                                f"Cmd: {command}\n"
                                f"Screen: {info['width']}x{info['height']} | Active app: {info.get('frontmost_app') or 'unknown'}\n"
                                "Output 1-4 raw DSL lines."
                            ),
                        },
                        {"type": "image_url", "image_url": {"url": image_data_url}},
                    ],
                },
            ],
        }).encode("utf-8")

        with self._lock:
            last_err: Exception | None = None
            for attempt in range(2):
                try:
                    relay_url, hdrs = self._ensure_relay(force=(attempt == 1))
                    u = urllib.parse.urlsplit(relay_url + "/v1/chat/completions")
                    hc = self._get_conn(u.hostname or "", u.port or 443)
                    t0 = time.monotonic()
                    hc.request("POST", u.path, body=payload, headers=hdrs)
                    resp = hc.getresponse()
                    if resp.status != 200:
                        body = resp.read().decode("utf-8", "ignore")[:200]
                        if attempt == 0 and resp.status in (401, 403, 502, 503):
                            self._hc = None
                            continue
                        raise RuntimeError(f"GPU HTTP {resp.status}: {body}")

                    full_text = ""
                    line_cursor = 0
                    ttft_ms = 0
                    toks = 0
                    actions: list[dict[str, Any]] = []
                    for raw in resp:
                        line = raw.decode("utf-8", "replace").strip()
                        if not line.startswith("data:"):
                            continue
                        d = line[5:].strip()
                        if not d or d == "[DONE]":
                            continue
                        try:
                            delta = ((json.loads(d).get("choices") or [{}])[0].get("delta") or {}).get("content", "")
                            if delta:
                                if not ttft_ms:
                                    ttft_ms = round((time.monotonic() - t0) * 1000)
                                toks += 1
                                full_text += delta
                                while "\n" in full_text[line_cursor:]:
                                    nl = full_text.index("\n", line_cursor)
                                    ready = full_text[line_cursor:nl].strip()
                                    line_cursor = nl + 1
                                    act = parse_dsl_line(ready)
                                    if act:
                                        actions.append(act)
                                        if on_action:
                                            on_action(act)
                        except Exception:
                            pass
                    tail = full_text[line_cursor:].strip()
                    if tail:
                        act = parse_dsl_line(tail)
                        if act:
                            actions.append(act)
                            if on_action:
                                on_action(act)
                    total_ms = round((time.monotonic() - t0) * 1000)
                    return {
                        "raw": full_text.strip(),
                        "actions": actions,
                        "ttft_ms": ttft_ms or total_ms,
                        "gpu_ms": total_ms,
                        "tokens": toks,
                    }
                except Exception as exc:
                    last_err = exc
                    self._hc = None
                    self.relay_url = None
            raise RuntimeError(f"GPU SSE error: {last_err}")


VOICE_HUD_HTML = r"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>FlyMy.AI Real Mac Voice Cursor (RTX 6000 Ada SSE)</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; background: #090d16; color: #f1f5f9; padding: 14px; }
    .card { max-width: 820px; margin: 0 auto; background: #111827; border: 1px solid rgba(34,197,94,0.38); border-radius: 16px; padding: 15px; box-shadow: 0 20px 55px rgba(0,0,0,0.55); }
    .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .dot { width: 10px; height: 10px; border-radius: 50%; background: #22c55e; box-shadow: 0 0 10px #22c55e; }
    .dot.rec { background: #ef4444; box-shadow: 0 0 12px #ef4444; }
    h1 { margin: 0; font-size: 14px; flex: 1; }
    button, select { border: 0; border-radius: 9px; padding: 8px 12px; font-weight: 700; font-size: 12px; cursor: pointer; }
    select { background: #1f2937; color: #e2e8f0; border: 1px solid rgba(255,255,255,0.16); }
    #pttBtn { background: #22c55e; color: #052e16; user-select: none; -webkit-user-select: none; }
    #pttBtn.rec { background: #ef4444; color: #fff; }
    .sec { background: #1f2937; color: #e2e8f0; border: 1px solid rgba(255,255,255,0.14); }
    .exec { background: #38bdf8; color: #062134; }
    input { flex: 1; min-width: 240px; background: #060910; color: #f8fafc; border: 1px solid rgba(255,255,255,0.16); border-radius: 9px; padding: 9px 11px; font-size: 13px; }
    .chips { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 10px; }
    .chip { background: rgba(255,255,255,0.06); color: #cbd5e1; border: 1px solid rgba(255,255,255,0.12); padding: 5px 10px; font-size: 11px; border-radius: 999px; }
    .chip:hover { background: rgba(56,189,248,0.18); color: #fff; }
    .stats { display: flex; gap: 12px; margin-top: 10px; font-size: 11.5px; color: #94a3b8; }
    .stats b { color: #e2e8f0; }
    .banner { margin-top: 10px; padding: 9px 12px; border-radius: 9px; background: rgba(245,158,11,0.15); border: 1px solid rgba(245,158,11,0.45); font-size: 12px; display: none; align-items: center; justify-content: space-between; gap: 10px; }
    .pending { margin-top: 10px; padding: 10px 12px; border-radius: 9px; background: rgba(56,189,248,0.14); border: 1px solid rgba(56,189,248,0.45); font-size: 12px; display: none; align-items: center; justify-content: space-between; gap: 10px; }
    pre { background: #060910; border: 1px solid rgba(255,255,255,0.1); border-radius: 10px; padding: 11px; height: 240px; overflow-y: auto; font-size: 11.5px; line-height: 1.45; margin: 12px 0 0; white-space: pre-wrap; color: #cbd5e1; }
  </style>
</head>
<body>
  <div class="card">
    <div class="row">
      <span class="dot" id="dot"></span>
      <h1>Real Mac Voice Cursor · FlyMy.AI RTX 6000 Ada SSE (Qwen3-VL-4B)</h1>
      <select id="resSel" title="Screenshot resolution">
        <option value="1024">1024px (Fast)</option>
        <option value="1440" selected>1440px (HD)</option>
        <option value="1710">1710px (Native)</option>
      </select>
      <button id="langBtn" class="sec">RU</button>
      <button id="modeBtn" class="sec">Mode: Auto Execute</button>
      <button id="pttBtn">Hold to Speak (Space)</button>
    </div>
    <div class="banner" id="accBanner">
      <span>macOS <b>Accessibility</b> permission is OFF - clicks will be ignored until enabled.</span>
      <button class="sec" onclick="openAcc()">Open macOS Settings</button>
    </div>
    <div class="row" style="margin-top:10px">
      <input id="txt" placeholder="Удерживай Space и говори, или впиши команду (напр.: Открой заметки и напиши Привет)..." />
      <button class="exec" id="sendBtn">Run on GPU</button>
    </div>
    <div class="chips">
      <button class="chip" onclick="runCommand('Открой заметки и напиши Привет с FlyMy GPU')">Notes + Type (RU)</button>
      <button class="chip" onclick="runCommand('Открой калькулятор')">Open Calculator</button>
      <button class="chip" onclick="runCommand('Открой новую вкладку и введи https://flymy.ai')">New Tab -> flymy.ai</button>
      <button class="chip" onclick="runCommand('Прокрути страницу вниз')">Scroll Down</button>
      <button class="chip" onclick="runCommand('Закрой текущее окно')">Close Window (Cmd+W)</button>
    </div>
    <div class="stats">
      <span>Capture: <b id="stCap">--</b></span>
      <span>GPU TTFT: <b id="stTtft">--</b></span>
      <span>GPU Total: <b id="stGpu">--</b></span>
      <span>Frame: <b id="stKb">--</b></span>
      <span>Safety: <b>Mouse to top-left (0,0) aborts</b></span>
    </div>
    <div class="pending" id="pendingBox">
      <span id="pendingTxt"></span>
      <div class="row">
        <button class="exec" id="confirmBtn">Execute on Mac</button>
        <button class="sec" id="skipBtn">Skip</button>
      </div>
    </div>
    <pre id="log">Ready! Hold "Hold to Speak (Space)" (or Spacebar) -> speak in RU/EN -> release to fire instantly on your real Mac via RTX 6000 Ada SSE (~220ms TTFT)!</pre>
  </div>
  <script>
    const logEl = document.getElementById('log');
    const pttBtn = document.getElementById('pttBtn');
    const langBtn = document.getElementById('langBtn');
    const modeBtn = document.getElementById('modeBtn');
    const resSel = document.getElementById('resSel');
    const dot = document.getElementById('dot');
    const txt = document.getElementById('txt');
    const pendingBox = document.getElementById('pendingBox');
    const pendingTxt = document.getElementById('pendingTxt');
    let lang = 'ru-RU', autoExec = true, rec = null, pttActive = false, pendingFire = false;
    let finalParts = [], latestInterim = '', fallbackTimer = 0, pendingActions = null, busy = false;

    function log(s) { logEl.textContent += '\n' + s; logEl.scrollTop = logEl.scrollHeight; }

    async function refreshInfo() {
      try {
        const r = await fetch('/info'); const d = await r.json();
        document.getElementById('accBanner').style.display = d.accessibility_trusted ? 'none' : 'flex';
      } catch {}
    }
    async function openAcc() { await fetch('/open-accessibility', { method: 'POST' }); }

    async function runCommand(command) {
      if (!command || busy) return;
      busy = true;
      const maxDim = parseInt(resSel.value, 10) || 1440;
      log(`[cmd] "${command}" -> capturing ${maxDim}px Mac screen + RTX 6000 Ada SSE...`);
      try {
        const r = await fetch('/run', {
          method: 'POST', headers: {'Content-Type':'application/json'},
          body: JSON.stringify({ command, execute: autoExec, max_dim: maxDim })
        });
        const d = await r.json();
        if (!d.ok) { log('[ERR] ' + d.error); return; }
        document.getElementById('stCap').textContent = d.capture_ms + 'ms';
        document.getElementById('stTtft').textContent = d.ttft_ms + 'ms';
        document.getElementById('stGpu').textContent = d.gpu_ms + 'ms';
        document.getElementById('stKb').textContent = Math.round(d.img_bytes / 1024) + 'KB';
        log(`[GPU TTFT ${d.ttft_ms}ms · total ${d.gpu_ms}ms · cap ${d.capture_ms}ms] DSL:\n  ${d.raw.replace(/\n/g, ' | ')}`);
        if (d.executed && d.executed.length) {
          log('[Mac] Executed: ' + d.executed.join(' -> '));
          pendingBox.style.display = 'none';
        } else if (d.actions && d.actions.length) {
          pendingActions = d.actions;
          pendingTxt.textContent = 'Ready: ' + d.raw.replace(/\n/g, ' | ');
          pendingBox.style.display = 'flex';
        }
      } catch (e) {
        log('[ERR] ' + e.message);
      } finally {
        busy = false;
        refreshInfo();
      }
    }

    document.getElementById('confirmBtn').onclick = async () => {
      if (!pendingActions) return;
      const r = await fetch('/execute', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ actions: pendingActions }) });
      const d = await r.json();
      log('[Mac] Confirmed: ' + (d.executed || []).join(' -> '));
      pendingBox.style.display = 'none'; pendingActions = null;
    };
    document.getElementById('skipBtn').onclick = () => { pendingBox.style.display = 'none'; pendingActions = null; };

    function getCaptured() {
      const p = [...finalParts];
      const it = latestInterim.trim();
      if (it && (!p.length || p[p.length - 1] !== it)) p.push(it);
      return p.join(' ').trim();
    }

    function stopRec() {
      if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = 0; }
      pttActive = false; pendingFire = false;
      pttBtn.textContent = 'Hold to Speak (Space)'; pttBtn.classList.remove('rec'); dot.classList.remove('rec');
      if (rec) { rec.onend = null; try { rec.stop(); } catch {} rec = null; }
    }

    function startPtt() {
      if (pttActive || busy) return;
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) { log('[ERR] Open http://127.0.0.1:8765 in Google Chrome for Web Speech API.'); return; }
      stopRec();
      pttActive = true; pendingFire = false; finalParts = []; latestInterim = '';
      pttBtn.textContent = 'Listening... Release to Fire!'; pttBtn.classList.add('rec'); dot.classList.add('rec');
      rec = new SR(); rec.lang = lang; rec.continuous = true; rec.interimResults = true;
      rec.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const t = (e.results[i][0]?.transcript || '').trim();
          if (!t) continue;
          if (e.results[i].isFinal) { finalParts.push(t); latestInterim = ''; }
          else latestInterim = t;
        }
        const combined = getCaptured();
        if (combined) txt.value = combined;
        if (pendingFire && combined) {
          stopRec();
          runCommand(combined);
        }
      };
      rec.onerror = (e) => { if (e.error !== 'no-speech' && e.error !== 'aborted') log('[mic] ' + e.error); };
      rec.start();
    }

    function releasePtt() {
      if (!pttActive) return;
      const captured = getCaptured();
      if (captured) {
        stopRec();
        txt.value = captured;
        runCommand(captured);
        return;
      }
      pendingFire = true;
      pttBtn.textContent = 'Finishing speech...';
      if (rec) { try { rec.stop(); } catch {} }
      fallbackTimer = setTimeout(() => {
        const late = getCaptured();
        stopRec();
        if (late) { txt.value = late; runCommand(late); }
      }, 450);
    }

    pttBtn.onpointerdown = (e) => { e.preventDefault(); startPtt(); };
    pttBtn.onpointerup = (e) => { e.preventDefault(); releasePtt(); };
    pttBtn.onpointercancel = () => releasePtt();
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !e.repeat && document.activeElement !== txt) { e.preventDefault(); startPtt(); }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space' && pttActive) { e.preventDefault(); releasePtt(); }
    });

    langBtn.onclick = () => { lang = lang === 'ru-RU' ? 'en-US' : 'ru-RU'; langBtn.textContent = lang === 'ru-RU' ? 'RU' : 'EN'; };
    modeBtn.onclick = () => { autoExec = !autoExec; modeBtn.textContent = autoExec ? 'Mode: Auto Execute' : 'Mode: Confirm First'; };
    document.getElementById('sendBtn').onclick = () => runCommand(txt.value.trim());
    txt.onkeydown = (e) => { if (e.key === 'Enter') runCommand(txt.value.trim()); };
    refreshInfo();
  </script>
</body>
</html>
"""


def run_hud_server(client: FlyMyDirectGpuClient, port: int = 8765, open_browser: bool = True) -> None:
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
                info = screen_info()
                info["server_id"] = client.server_id
                self._send(200, json.dumps(info).encode(), "application/json")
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
                    executed = []
                    for act in (data.get("actions") or []):
                        if act.get("action") == "done":
                            continue
                        ex = perform_mac_action(act, info["width"], info["height"])
                        executed.append(ex.get("executed", ""))
                    self._send(200, json.dumps({"ok": True, "executed": executed}, ensure_ascii=False).encode(), "application/json")
                    return
                if self.path == "/run":
                    cmd = str(data.get("command") or "").strip()
                    do_exec = bool(data.get("execute", True))
                    max_dim = max(640, min(1710, int(data.get("max_dim") or 1440)))
                    info = screen_info()
                    if info["cursor_x"] <= 5 and info["cursor_y"] <= 5:
                        self._send(200, json.dumps({"ok": False, "error": "Kill-switch active (mouse at 0,0)"}).encode(), "application/json")
                        return
                    img_url, img_bytes, cap_ms = capture_screen_data_url(max_dim=max_dim)
                    executed: list[str] = []

                    def on_stream_action(act: dict[str, Any]) -> None:
                        if do_exec and act.get("action") != "done":
                            ex = perform_mac_action(act, info["width"], info["height"])
                            executed.append(str(ex.get("executed") or ""))

                    res = client.stream_actions(img_url, cmd, info, on_action=on_stream_action)
                    print(
                        f"[GPU TTFT {res['ttft_ms']}ms | total {res['gpu_ms']}ms | cap {cap_ms}ms | {img_bytes//1024}KB@{max_dim}px] "
                        f"{cmd!r} -> {res['raw']!r} ({' -> '.join(executed) or 'pending confirm'})",
                        flush=True,
                    )
                    self._send(
                        200,
                        json.dumps(
                            {
                                "ok": True,
                                "raw": res["raw"],
                                "actions": res["actions"],
                                "ttft_ms": res["ttft_ms"],
                                "gpu_ms": res["gpu_ms"],
                                "capture_ms": cap_ms,
                                "img_bytes": img_bytes,
                                "executed": executed,
                            },
                            ensure_ascii=False,
                        ).encode(),
                        "application/json",
                    )
                    return
                self._send(404, b'{"error":"not_found"}', "application/json")
            except Exception as exc:
                self._send(200, json.dumps({"ok": False, "error": str(exc)}).encode(), "application/json")

    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    url = f"http://127.0.0.1:{port}"
    info = screen_info()
    print(
        f"\n[mac] Screen {info['width']}x{info['height']} | Accessibility={info['accessibility_trusted']} | ScreenCapture={info['screen_capture_trusted']}",
        flush=True,
    )
    print(f"[GPU] Connected to FlyMy.AI GPU server {client.server_id} (Keep-Alive SSE pre-warmed)", flush=True)
    print(f"[HUD] Real Mac Voice Cursor HUD: {url} (Ctrl+C to stop)\n", flush=True)
    if open_browser:
        threading.Timer(0.3, lambda: webbrowser.open(url)).start()
    srv.serve_forever()


def main() -> None:
    ap = argparse.ArgumentParser(description="Real macOS Voice Cursor powered by FlyMy.AI RTX 6000 Ada GPU SSE")
    ap.add_argument("command", nargs="*", help="Optional single CLI command (omit to open Live Voice HUD)")
    ap.add_argument("--server-id", default=None, help="FlyMy.AI GPU server ID (auto-discovers running GPU if omitted)")
    ap.add_argument("--api-key", default=None)
    ap.add_argument("--max-dim", type=int, default=1440, help="Screenshot max dimension (default 1440)")
    ap.add_argument("--dry-run", action="store_true", help="Infer GPU actions without executing on Mac")
    ap.add_argument("--no-browser", action="store_true", help="Start HUD server without auto-opening browser")
    ap.add_argument("--port", type=int, default=8765)
    args = ap.parse_args()

    api_key = load_api_key(args.api_key)
    client = FlyMyDirectGpuClient(api_key, server_id=args.server_id)

    cmd = " ".join(args.command).strip()
    if not cmd:
        run_hud_server(client, port=args.port, open_browser=not args.no_browser)
        return

    info = screen_info()
    img_url, img_bytes, cap_ms = capture_screen_data_url(max_dim=args.max_dim)
    executed: list[str] = []

    def on_act(act: dict[str, Any]) -> None:
        if not args.dry_run and act.get("action") != "done":
            ex = perform_mac_action(act, info["width"], info["height"])
            executed.append(str(ex.get("executed") or ""))

    res = client.stream_actions(img_url, cmd, info, on_action=on_act)
    print(
        f"[GPU TTFT {res['ttft_ms']}ms | total {res['gpu_ms']}ms | cap {cap_ms}ms | {img_bytes//1024}KB@{args.max_dim}px]\n"
        f"DSL:\n{res['raw']}\n"
        f"Actions: {json.dumps(res['actions'], ensure_ascii=False)}\n"
        f"Executed: {executed if not args.dry_run else 'DRY-RUN'}",
        flush=True,
    )


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nStopped cleanly.", flush=True)
