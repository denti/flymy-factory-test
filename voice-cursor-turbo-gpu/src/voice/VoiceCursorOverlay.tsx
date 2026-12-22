import React, { useCallback, useEffect, useRef, useState } from "react";
import { captureMacDesktopJpeg } from "./desktopSnapshot";
import { executeOsAction, type OsAction } from "./osActionEngine";

interface LogEntry {
  id: number;
  time: string;
  kind: "info" | "hit" | "err";
  title: string;
  detail: string;
}

interface TurnTimings {
  ttftMs: number;
  gpuMs: number;
  tokPerSec: number;
  vlmTurns: number;
  totalMs: number;
}

const GPU_MODEL = "Qwen/Qwen3-VL-4B-Instruct";

const DEMO_CHIPS = [
  { label: "Turbo Bench", cmd: "Open Turbo Bench" },
  { label: "Notes + Type", cmd: "Open Notes and type Hello from FlyMy Turbo GPU" },
  { label: "Calc 7 × 8", cmd: "Open calculator and compute 7 * 8" },
  { label: "Terminal ls", cmd: "Open Terminal and run ls" },
  { label: "Open Safari", cmd: "Open Safari" },
  { label: "Close Window", cmd: "Close the current window" }
];

const SYSTEM_PROMPT = `Ultra-fast macOS Voice Cursor GPU controller (Qwen3-VL-4B-Instruct). Understand Russian & English.
Output ONLY 1-3 compact DSL lines (NO JSON, NO markdown, NO explanation):
O <App>       (Notes, Calculator, Terminal, Safari, FaceTime, TurboBench, Launchpad)
T <text>      (type text into Notes or Terminal)
CALC <expr>   (calculate expression on Calculator, e.g. CALC 7*8)
C <x> <y>     (click normalized 0..1000 from Elements list)
K <key>       (Enter, Escape)
X             (done)
Examples:
"Open Notes and type Hello" ->
O Notes
T Hello
"Посчитай 7 умножить на 8" ->
O Calculator
CALC 7*8
"Open Terminal and run ls" ->
O Terminal
T ls
K Enter
"Open Turbo Bench" ->
O TurboBench`;

function parseDslLine(raw: string): OsAction | null {
  const s = String(raw || "").trim().replace(/^[-*`>\s]+/, "").trim();
  if (!s) return null;
  if (/^X$/i.test(s) || /^DONE$/i.test(s)) return { kind: "DONE" };
  let m = s.match(/^O\s+(.+)$/i);
  if (m) return { kind: "OPEN_APP", app: m[1].trim(), label: m[1].trim() };
  m = s.match(/^CALC\s+(.+)$/i);
  if (m) return { kind: "CALC", expr: m[1].trim() };
  m = s.match(/^([CD])\s+(\d+)\s+(\d+)(?:\s+(.*))?$/i);
  if (m) {
    return {
      kind: m[1].toUpperCase() === "D" ? "DOUBLE_CLICK" : "CLICK",
      x: Math.max(0, Math.min(1000, parseInt(m[2], 10))),
      y: Math.max(0, Math.min(1000, parseInt(m[3], 10))),
      label: (m[4] || "").trim()
    };
  }
  m = s.match(/^T\s+(.+)$/i);
  if (m) return { kind: "TYPE", text: m[1] };
  m = s.match(/^K\s+(.+)$/i);
  if (m) return { kind: "KEY", key: m[1].trim() };
  return null;
}

function toOsAction(item: any): OsAction | null {
  if (!item || typeof item !== "object") return null;
  const act = String(item.action || item.kind || "").trim().toLowerCase();
  if (!act) return null;
  if (act === "done") return { kind: "DONE" };
  if (act === "open_app" || act === "open") {
    const app = String(item.app || item.target || item.text || "").trim();
    if (app) return { kind: "OPEN_APP", app, label: item.reason || app };
  }
  if (act === "click" || act === "double_click") {
    const x = Number(item.x);
    const y = Number(item.y);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      return {
        kind: act === "double_click" ? "DOUBLE_CLICK" : "CLICK",
        x: Math.max(0, Math.min(1000, Math.round(x))),
        y: Math.max(0, Math.min(1000, Math.round(y))),
        label: String(item.label || item.reason || "").trim()
      };
    }
  }
  if (act === "type") {
    const x =
      item.x != null && Number.isFinite(Number(item.x))
        ? Math.max(0, Math.min(1000, Math.round(Number(item.x))))
        : null;
    const y =
      item.y != null && Number.isFinite(Number(item.y))
        ? Math.max(0, Math.min(1000, Math.round(Number(item.y))))
        : null;
    return { kind: "TYPE", x, y, text: String(item.text ?? "") };
  }
  if (act === "key" || act === "press") {
    return { kind: "KEY", key: String(item.key || item.text || "Enter").trim() };
  }
  return null;
}

function parseVlmJsonResponse(rawText: string): {
  actions: OsAction[];
  shouldContinue: boolean;
  reason: string;
} {
  let cleaned = String(rawText || "").trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();

  let obj: any = null;
  try {
    obj = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        obj = JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        obj = null;
      }
    }
  }

  if (!obj || typeof obj !== "object") {
    return { actions: [], shouldContinue: false, reason: cleaned.slice(0, 60) || "Unparseable JSON" };
  }

  const actions: OsAction[] = [];
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const a = toOsAction(item);
      if (a) actions.push(a);
    }
    return {
      actions: actions.slice(0, 6),
      shouldContinue: false,
      reason: String(obj[obj.length - 1]?.reason || "Executed")
    };
  }

  if (Array.isArray(obj.actions)) {
    for (const item of obj.actions) {
      const a = toOsAction(item);
      if (a) actions.push(a);
    }
  } else {
    const single = toOsAction(obj);
    if (single) actions.push(single);
  }

  const hasDone = actions.some((a) => a.kind === "DONE");
  const explicitContinue =
    typeof obj.continue === "boolean"
      ? obj.continue
      : typeof obj.continue === "string"
        ? /^(yes|true)$/i.test(obj.continue)
        : null;
  const shouldContinue = hasDone ? false : explicitContinue ?? false;
  const reason = String(obj.reason || obj.say || "").trim();

  return { actions: actions.slice(0, 6), shouldContinue, reason };
}

export default function VoiceCursorOverlay() {
  const [gpuState, setGpuState] = useState<"live" | "waking" | "off">("off");
  const [gpuPhase, setGpuPhase] = useState<string>("");
  const [statusText, setStatusText] = useState<string>("Checking RTX 4090 GPU...");
  const [streamPreview, setStreamPreview] = useState<string>("");
  const [commandInput, setCommandInput] = useState<string>("");
  const [interimVoice, setInterimVoice] = useState<string>("");
  const [lastTranscript, setLastTranscript] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [micActive, setMicActive] = useState<boolean>(false);
  const [listening, setListening] = useState<boolean>(false);
  const [micLevel, setMicLevel] = useState<number>(0);
  const [voiceLang, setVoiceLang] = useState<"ru-RU" | "en-US">("ru-RU");
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [timings, setTimings] = useState<TurnTimings | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const [cursor, setCursor] = useState<{ x: number; y: number; visible: boolean; tag: string }>({
    x: 500,
    y: 500,
    visible: false,
    tag: ""
  });
  const [ripple, setRipple] = useState<{ x: number; y: number; key: number } | null>(null);

  const relayCacheRef = useRef<{ url: string; exp: number } | null>(null);
  const speechRecRef = useRef<any>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef<number>(0);
  const micActiveRef = useRef<boolean>(false);
  const inFlightRef = useRef<boolean>(false);
  const logIdRef = useRef<number>(1);
  const lastStateRef = useRef<any>({});

  const addLog = useCallback((kind: "info" | "hit" | "err", title: string, detail: string) => {
    const entry: LogEntry = {
      id: logIdRef.current++,
      time: new Date().toLocaleTimeString(),
      kind,
      title,
      detail
    };
    setLogs((prev) => [entry, ...prev].slice(0, 40));
  }, []);

  const moveCursor = useCallback((nx: number, ny: number, tag: string) => {
    setCursor({ x: nx, y: ny, visible: true, tag });
  }, []);

  const triggerRipple = useCallback((nx: number, ny: number) => {
    setRipple({ x: nx, y: ny, key: Date.now() + Math.random() });
  }, []);

  const checkGpuStatus = useCallback(async () => {
    const fm = (window as any).flymy;
    if (!fm?.resourceStatus) return;
    try {
      const st = await fm.resourceStatus("turbo_stream");
      const s = String(st?.state || "off");
      if (s === "live") {
        setGpuState("live");
        setGpuPhase("serving");
        if (!inFlightRef.current && !micActiveRef.current) {
          setStatusText("Turbo GPU LIVE · Speak or type (Sub-400ms 6-tok DSL)");
        }
      } else if (s === "waking") {
        setGpuState("waking");
        setGpuPhase(String(st?.phase || "starting"));
        if (!inFlightRef.current) {
          setStatusText(`GPU Waking (${st?.phase || "booting"})...`);
        }
      } else {
        setGpuState("off");
        setGpuPhase("parked");
        relayCacheRef.current = null;
        if (!inFlightRef.current) {
          setStatusText("GPU Parked ($0/h) - click Wake GPU");
        }
      }
    } catch {
      // ignore transient status poll error
    }
  }, []);

  const wakeGpu = useCallback(async () => {
    const fm = (window as any).flymy;
    if (!fm?.wake) return;
    setGpuState("waking");
    setStatusText("Waking Turbo GPU vLLM...");
    try {
      await fm.wake("turbo_stream");
      addLog("info", "Wake GPU", "Requested Turbo GPU vLLM startup");
      void checkGpuStatus();
    } catch (err: any) {
      addLog("err", "Wake GPU failed", String(err?.message || err));
      setStatusText("Wake GPU failed: " + String(err?.message || err).slice(0, 48));
    }
  }, [addLog, checkGpuStatus]);

  useEffect(() => {
    void checkGpuStatus();
    const id = window.setInterval(() => void checkGpuStatus(), 6000);
    return () => window.clearInterval(id);
  }, [checkGpuStatus]);

  const getRelayUrl = useCallback(async (forceRefresh = false): Promise<string> => {
    const now = Date.now();
    if (!forceRefresh && relayCacheRef.current && relayCacheRef.current.exp > now) {
      return relayCacheRef.current.url;
    }
    const fm = (window as any).flymy;
    if (!fm?.connect) {
      throw new Error("Open this app on FlyMy.AI for live GPU SSE streaming");
    }
    const conn = await fm.connect("turbo_stream");
    const url = String(conn?.url || "").replace(/\/+$/, "");
    if (!url) throw new Error("GPU SSE relay unavailable (is GPU awake?)");
    relayCacheRef.current = { url, exp: now + 90_000 };
    return url;
  }, []);

  const streamGpuVlm = useCallback(
    async (
      jpegDataUrl: string,
      prompt: string,
      onToken: (acc: string, ttftMs: number) => void
    ): Promise<{ text: string; ttftMs: number; totalMs: number; tokens: number }> => {
      const payload = {
        model: GPU_MODEL,
        stream: true,
        temperature: 0.0,
        max_tokens: 48,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: jpegDataUrl } }
            ]
          }
        ]
      };

      let lastErr: any = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const relayUrl = await getRelayUrl(attempt === 1);
          const t0 = performance.now();
          const res = await fetch(`${relayUrl}/v1/chat/completions`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "text/event-stream"
            },
            body: JSON.stringify(payload)
          });
          if (!res.ok) {
            const errTxt = await res.text().catch(() => "");
            if (attempt === 0 && (res.status === 401 || res.status === 403 || res.status === 502)) {
              relayCacheRef.current = null;
              continue;
            }
            throw new Error(`GPU HTTP ${res.status}: ${errTxt.slice(0, 140)}`);
          }

          const reader = res.body?.getReader();
          if (!reader) throw new Error("No SSE stream body");
          const decoder = new TextDecoder();
          let buffer = "";
          let fullText = "";
          let ttftMs = 0;
          let tokens = 0;

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() || "";
            for (const rawLine of lines) {
              const line = rawLine.trim();
              if (!line.startsWith("data:")) continue;
              const dataStr = line.slice(5).trim();
              if (!dataStr || dataStr === "[DONE]") continue;
              try {
                const parsed = JSON.parse(dataStr);
                const delta = parsed?.choices?.[0]?.delta?.content || "";
                if (delta) {
                  if (!ttftMs) ttftMs = Math.round(performance.now() - t0);
                  tokens += 1;
                  fullText += delta;
                  onToken(fullText, ttftMs);
                }
              } catch {
                // ignore partial SSE JSON frames
              }
            }
          }
          const totalMs = Math.round(performance.now() - t0);
          return { text: fullText, ttftMs: ttftMs || totalMs, totalMs, tokens };
        } catch (err) {
          lastErr = err;
          if (attempt === 0) {
            relayCacheRef.current = null;
            continue;
          }
        }
      }
      throw lastErr || new Error("GPU SSE stream failed");
    },
    [getRelayUrl]
  );

  const executeCommandPipeline = useCallback(
    async ({ text }: { text: string }) => {
      const resolvedCommand = String(text || "").trim();
      if (!resolvedCommand || inFlightRef.current) return null;
      inFlightRef.current = true;
      setBusy(true);
      setCommandInput(resolvedCommand);
      setLastTranscript(resolvedCommand);
      setStreamPreview("");

      const tStart = performance.now();
      let totalGpuMs = 0;
      let bestTtftMs = 0;
      let totalTokens = 0;
      let vlmTurns = 0;
      let finalReason = "";
      const history: string[] = [];

      try {
        const MAX_STEPS = 2;
        for (let step = 1; step <= MAX_STEPS; step++) {
          const snap = captureMacDesktopJpeg();
          const elemText = snap.elements
            .slice(0, 24)
            .map((e) => `${e.label}@${e.x},${e.y}`)
            .join(" | ");

          const prompt = [
            `Cmd: ${resolvedCommand}`,
            `Open: ${snap.openApps.join(",") || "none"}`,
            history.length ? `Done: ${history.join(";")}` : "",
            `UI: ${elemText}`
          ]
            .filter(Boolean)
            .join("\n");

          setStatusText(`Turbo GPU DSL #${step}...`);
          const res = await streamGpuVlm(snap.jpegDataUrl, prompt, (acc, ttft) => {
            setStreamPreview(acc.replace(/\n+/g, " · ").slice(-110));
            setStatusText(`Turbo SSE · TTFT ${ttft}ms`);
          });

          totalGpuMs += res.totalMs;
          if (!bestTtftMs) bestTtftMs = res.ttftMs;
          totalTokens += res.tokens;
          vlmTurns += 1;
          setGpuState("live");

          const dslActions: OsAction[] = [];
          for (const ln of res.text.split("\n")) {
            const a = parseDslLine(ln);
            if (a) dslActions.push(a);
          }
          const fallback = dslActions.length ? null : parseVlmJsonResponse(res.text);
          const actions = dslActions.length ? dslActions : fallback?.actions || [];
          finalReason = res.text.replace(/\n+/g, " · ").slice(0, 72);

          const tps = res.totalMs > 0 ? Math.round((res.tokens / (res.totalMs / 1000)) * 10) / 10 : 0;
          addLog(
            "hit",
            `Turbo DSL #${step} · TTFT ${res.ttftMs}ms · ${res.totalMs}ms (${tps} tok/s)`,
            finalReason || "Executed"
          );

          if (!actions.length) break;

          let sawDone = false;
          for (const act of actions) {
            if (act.kind === "DONE") {
              sawDone = true;
              break;
            }
            const execRes = await executeOsAction(act, {
              onMoveCursor: moveCursor,
              onClickRipple: triggerRipple
            });
            history.push(execRes.detail);
            addLog(execRes.ok ? "info" : "err", act.kind, execRes.detail);
            if (act.kind === "OPEN_APP") await new Promise((r) => setTimeout(r, 85));
          }

          if (sawDone || dslActions.length > 0 || !fallback?.shouldContinue) break;
        }

        const totalMs = Math.round(performance.now() - tStart);
        const tokPerSec = totalGpuMs > 0 ? Math.round((totalTokens / (totalGpuMs / 1000)) * 10) / 10 : 0;
        const tObj = { ttftMs: bestTtftMs, gpuMs: totalGpuMs, tokPerSec, vlmTurns, totalMs };
        setTimings(tObj);
        setStatusText(`${finalReason || "Done"} · TTFT ${bestTtftMs}ms · GPU ${totalGpuMs}ms (${tokPerSec} tok/s)`);
        lastStateRef.current = { command: resolvedCommand, ...tObj, history };
        return lastStateRef.current;
      } catch (err: any) {
        const msg = String(err?.message || err);
        setStatusText(`GPU Error: ${msg.slice(0, 64)}`);
        addLog("err", "GPU SSE error", msg);
        return { error: msg };
      } finally {
        inFlightRef.current = false;
        setBusy(false);
      }
    },
    [addLog, moveCursor, streamGpuVlm, triggerRipple]
  );

  // Stop microphone & live speech recognition cleanly
  const stopVoice = useCallback(() => {
    micActiveRef.current = false;
    setMicActive(false);
    setListening(false);
    setMicLevel(0);
    setInterimVoice("");
    if (speechRecRef.current) {
      try {
        speechRecRef.current.onend = null;
        speechRecRef.current.stop();
      } catch {}
      speechRecRef.current = null;
    }
    if (meterRafRef.current) {
      cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = 0;
    }
    if (audioStreamRef.current) {
      audioStreamRef.current.getTracks().forEach((t) => t.stop());
      audioStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      try {
        void audioCtxRef.current.close();
      } catch {}
      audioCtxRef.current = null;
    }
  }, []);

  // Instant Streaming Speech Recognition (~80ms live interim transcript + live audio level meter!)
  const startVoice = useCallback(async (langOverride?: "ru-RU" | "en-US") => {
    const lang = langOverride || voiceLang;
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) {
      addLog("err", "Speech API", "Browser SpeechRecognition unavailable; type command or use Chrome.");
      setStatusText("Use Chrome for live mic speech, or type command");
      return;
    }

    stopVoice();
    micActiveRef.current = true;
    setMicActive(true);
    setListening(true);
    setStatusText(`Listening (${lang === "ru-RU" ? "RU" : "EN"}) - speak now...`);

    // Live audio level meter (best effort, never blocks SpeechRecognition)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioStreamRef.current = stream;
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      audioCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (!micActiveRef.current) return;
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = Math.abs(buf[i] - 128);
          if (v > peak) peak = v;
        }
        setMicLevel(Math.min(100, Math.round((peak / 55) * 100)));
        meterRafRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      // SpeechRecognition can still work even if Analyser getUserMedia isn't granted separately
    }

    const rec = new SR();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event: any) => {
      let interim = "";
      let finalChunk = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const t = String(res[0]?.transcript || "").trim();
        if (res.isFinal) finalChunk += (finalChunk ? " " : "") + t;
        else interim += (interim ? " " : "") + t;
      }
      if (interim) {
        setInterimVoice(interim);
        setCommandInput(interim);
        setStatusText(`Hearing: "${interim}"`);
      }
      if (finalChunk) {
        setInterimVoice("");
        setLastTranscript(finalChunk);
        setCommandInput(finalChunk);
        addLog("hit", `Voice (${lang === "ru-RU" ? "RU" : "EN"})`, `"${finalChunk}"`);
        void executeCommandPipeline({ text: finalChunk });
      }
    };

    rec.onerror = (e: any) => {
      const code = String(e?.error || "error");
      if (code === "no-speech" || code === "aborted") return;
      addLog("err", "Speech recognition", code);
      setStatusText(`Mic error: ${code}`);
    };

    rec.onend = () => {
      if (micActiveRef.current) {
        try {
          rec.start();
        } catch {
          stopVoice();
        }
      }
    };

    speechRecRef.current = rec;
    try {
      rec.start();
      addLog("hit", "Live Voice ON", `Web Speech (${lang}) -> RTX 4090 GPU SSE`);
    } catch (e: any) {
      addLog("err", "Mic start failed", String(e?.message || e));
      stopVoice();
    }
  }, [addLog, executeCommandPipeline, stopVoice, voiceLang]);

  const toggleMic = useCallback(() => {
    if (micActiveRef.current) {
      stopVoice();
      setStatusText("Mic stopped");
    } else {
      void startVoice();
    }
  }, [startVoice, stopVoice]);

  const switchLang = useCallback(() => {
    const next: "ru-RU" | "en-US" = voiceLang === "ru-RU" ? "en-US" : "ru-RU";
    setVoiceLang(next);
    if (micActiveRef.current) {
      void startVoice(next);
    }
  }, [startVoice, voiceLang]);

  useEffect(() => {
    return () => stopVoice();
  }, [stopVoice]);

  useEffect(() => {
    (window as any).__voiceCursor = {
      runTextCommand: (text: string) => executeCommandPipeline({ text }),
      captureSnapshot: () => captureMacDesktopJpeg(),
      wakeGpu,
      getStatus: () => ({ gpuState, gpuPhase, busy, lastTranscript, timings, lastResult: lastStateRef.current })
    };
  }, [busy, executeCommandPipeline, gpuPhase, gpuState, lastTranscript, timings, wakeGpu]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = commandInput.trim();
    if (!cmd || busy) return;
    setLastTranscript(cmd);
    void executeCommandPipeline({ text: cmd });
  };

  const dotClass =
    gpuState === "live" ? "bg-emerald-400" : gpuState === "waking" ? "bg-amber-400 animate-pulse" : "bg-slate-400";
  const dotGlow = gpuState === "live" ? "0 0 8px #34d399" : "none";

  return (
    <>
      <div id="vc-cursor-layer" className="fixed inset-0 pointer-events-none" style={{ zIndex: 99999 }}>
        {cursor.visible && (
          <div
            className="absolute transition-all duration-150 ease-out"
            style={{
              left: `${(cursor.x / 10).toFixed(2)}%`,
              top: `${(cursor.y / 10).toFixed(2)}%`,
              transform: "translate(-3px, -3px)"
            }}
          >
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" style={{ filter: "drop-shadow(0 0 8px rgba(118,185,0,0.95))" }}>
              <path d="M4 3L19 11L12.5 13L10 19.5L4 3Z" fill="#76b900" stroke="#ffffff" strokeWidth="1.8" strokeLinejoin="round" />
            </svg>
            {cursor.tag && (
              <span className={`ml-4 inline-block px-2 py-0.5 rounded-full text-[10px] font-bold tracking-wide bg-[#76b900] text-black shadow-md whitespace-nowrap ${cursor.y > 860 ? "-translate-y-10" : "-mt-1"}`}>
                {cursor.tag}
              </span>
            )}
          </div>
        )}
        {ripple && (
          <div
            key={ripple.key}
            className="absolute w-10 h-10 -ml-5 -mt-5 rounded-full border-2 border-[#76b900] bg-emerald-500/25 animate-ping"
            style={{ left: `${(ripple.x / 10).toFixed(2)}%`, top: `${(ripple.y / 10).toFixed(2)}%` }}
          />
        )}
      </div>

      <div id="vc-hud-root" className="fixed top-9 left-1/2 -translate-x-1/2 pointer-events-none flex flex-col items-center max-w-[95vw]" style={{ zIndex: 99990 }}>
        <div className="pointer-events-auto rounded-2xl bg-[#0b1020]/90 backdrop-blur-xl border border-emerald-400/25 shadow-2xl px-3 py-2 text-white w-[760px] max-w-[94vw]">
          <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-white/10 text-[11px]">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} style={{ boxShadow: dotGlow }} />
              <span className="font-semibold text-emerald-300 truncate">
                Voice Cursor Turbo GPU · Qwen3-VL-4B (6-tok DSL · Sub-400ms SSE)
              </span>
            </div>
            <div className="flex items-center gap-1.5 font-mono shrink-0 text-[10px]">
              {gpuState !== "live" && (
                <button
                  type="button"
                  onClick={wakeGpu}
                  className="px-2 py-0.5 rounded bg-[#76b900] text-black font-bold cursor-pointer"
                >
                  {gpuState === "waking" ? `Waking (${gpuPhase})` : "Wake GPU"}
                </button>
              )}
              <span className="px-1.5 py-0.5 rounded bg-white/8 text-emerald-300 border border-white/10">
                TTFT {timings?.ttftMs ? `${timings.ttftMs}ms` : "--"}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-white/8 text-sky-300 border border-white/10">
                GPU {timings?.gpuMs ? `${timings.gpuMs}ms` : "--"}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-white/8 text-amber-300 border border-white/10">
                {timings?.tokPerSec ? `${timings.tokPerSec} tok/s` : "-- tok/s"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleMic}
              className={`px-2.5 py-1 rounded-xl text-xs font-semibold shrink-0 transition cursor-pointer ${
                listening ? "bg-rose-500 text-white" : micActive ? "bg-emerald-500 text-black" : "bg-[#76b900] hover:brightness-110 text-black"
              }`}
            >
              {micActive ? "Mic ON (Live)" : "Start Voice"}
            </button>

            <button
              type="button"
              onClick={switchLang}
              title="Switch speech recognition language (Russian / English)"
              className="px-2 py-1 rounded-xl text-[11px] font-bold bg-white/10 hover:bg-white/20 text-white shrink-0 cursor-pointer"
            >
              {voiceLang === "ru-RU" ? "RU" : "EN"}
            </button>

            <form onSubmit={handleSubmit} className="flex-1 flex items-center gap-1.5 min-w-0">
              <input
                type="text"
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                placeholder={voiceLang === "ru-RU" ? 'Скажи или напиши: "Открой заметки и напиши Привет"' : 'Speak or type: "Open Notes and type Hello from RTX 4090"'}
                className="flex-1 min-w-0 bg-white/10 border border-white/10 focus:border-emerald-400 rounded-xl px-2.5 py-1 text-xs text-white placeholder-white/45 outline-none"
              />
              <button
                type="submit"
                disabled={busy || !commandInput.trim()}
                className="px-2.5 py-1 rounded-xl text-xs font-semibold bg-white/15 hover:bg-white/25 disabled:opacity-40 cursor-pointer shrink-0"
              >
                {busy ? "GPU..." : "Run"}
              </button>
            </form>

            <button
              type="button"
              onClick={() => setDrawerOpen((v) => !v)}
              className="px-2 py-1 rounded-xl text-[11px] bg-white/10 hover:bg-white/20 text-white/80 cursor-pointer shrink-0"
            >
              {drawerOpen ? "Hide Log" : "Log"}
            </button>
          </div>

          {micActive && (
            <div className="mt-1.5 flex items-center gap-2">
              <div className="w-24 h-1.5 bg-white/10 rounded-full overflow-hidden shrink-0">
                <div className="h-full bg-gradient-to-r from-emerald-400 to-sky-400 transition-all duration-75" style={{ width: `${micLevel}%` }} />
              </div>
              <span className="text-[11px] text-emerald-200 truncate">
                {interimVoice ? `Hearing: "${interimVoice}"` : `Listening (${voiceLang === "ru-RU" ? "Russian" : "English"})...`}
              </span>
            </div>
          )}

          <div className="mt-1.5 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1 flex-wrap">
              {DEMO_CHIPS.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setCommandInput(chip.cmd);
                    void executeCommandPipeline({ text: chip.cmd });
                  }}
                  className="px-2 py-0.5 rounded-lg text-[11px] bg-white/8 hover:bg-emerald-500/35 border border-white/10 text-white/85 disabled:opacity-40 transition cursor-pointer"
                >
                  {chip.label}
                </button>
              ))}
            </div>
            <div className="text-[11px] font-mono text-emerald-300/95 truncate max-w-[270px]">
              {streamPreview || statusText}
            </div>
          </div>

          {drawerOpen && (
            <div className="mt-2 pt-2 border-t border-white/10 max-h-40 overflow-y-auto space-y-1 text-[11px] font-mono">
              {logs.length === 0 ? (
                <div className="text-white/40">No GPU turns yet.</div>
              ) : (
                logs.map((l) => (
                  <div
                    key={l.id}
                    className={`px-2 py-0.5 rounded ${
                      l.kind === "err" ? "bg-rose-500/20 text-rose-200" : l.kind === "hit" ? "bg-emerald-500/15 text-emerald-200" : "bg-white/5 text-white/80"
                    }`}
                  >
                    <span className="opacity-50 mr-1.5">{l.time}</span>
                    <span className="font-semibold mr-1.5">{l.title}</span>
                    <span className="opacity-85">{l.detail}</span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
