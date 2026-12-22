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

const SYSTEM_PROMPT = `You are a fast, accurate macOS desktop agent (Qwen3-VL-4B, understands Russian and English).
Inspect the 1280x800 HD screenshot, open apps, and Elements list (label@x,y in 0..1000).
Output ONLY 1-4 raw DSL action lines (no markdown, no explanations):
O <App>       - open app (Notes | Calculator | Terminal | Safari | FaceTime | TurboBench | Launchpad)
X <App>       - close app window (or X window to close active window)
C <x> <y>     - click element at 0..1000 coordinates from Elements or screenshot
D <x> <y>     - double click at 0..1000
T <text>      - type text into the active input/editor (keep exact Russian or English text requested)
CALC <expr>   - compute expression in Calculator (e.g. CALC 7*8 or CALC 125+45)
K <key>       - press key (Enter | Escape | Backspace)
DONE          - task already complete

Examples:
- "Открой заметки и напиши Привет" ->
O Notes
T Привет
- "Посчитай 7 на 8" / "Calculate 7 * 8" ->
O Calculator
CALC 7*8
- "Открой терминал и запусти ls" ->
O Terminal
T ls
K Enter
- "Закрой окно" / "Close Notes" ->
X Notes`;

function parseDslLine(raw: string): OsAction | null {
  const s = String(raw || "").trim().replace(/^[-*`>\s]+/, "").trim();
  if (!s) return null;
  if (/^DONE$/i.test(s) || /^X$/i.test(s)) return { kind: "DONE" };
  let m = s.match(/^(?:X|CLOSE)\s+(.+)$/i);
  if (m) return { kind: "CLOSE_APP", app: m[1].trim(), label: m[1].trim() };
  m = s.match(/^O\s+(.+)$/i);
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
  const [statusText, setStatusText] = useState<string>("Checking Turbo GPU...");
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
  const relayWarmingRef = useRef<boolean>(false);
  const speechHandleRef = useRef<any>(null);
  const pttActiveRef = useRef<boolean>(false);
  const pttFinalPartsRef = useRef<string[]>([]);
  const pttLatestInterimRef = useRef<string>("");
  const pttPendingFireRef = useRef<boolean>(false);
  const pttFallbackTimerRef = useRef<number>(0);
  const speechRecRef = useRef<any>(null);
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
      let st: any = null;
      try {
        st = await fm.resourceStatus("turbo_stream");
      } catch {
        st = await fm.resourceStatus("vision");
      }
      const s = String(st?.state || "off");
      if (s === "live") {
        setGpuState("live");
        setGpuPhase("serving");
        if (!inFlightRef.current && !pttActiveRef.current) {
          setStatusText("Turbo GPU LIVE · Hold button or Space to speak");
        }
        // Pre-warm turbo_stream relay URL in background so first command has 0ms handshake overhead
        const now = Date.now();
        if (
          !relayWarmingRef.current &&
          (!relayCacheRef.current || relayCacheRef.current.exp - now < 25_000) &&
          fm?.connect
        ) {
          relayWarmingRef.current = true;
          fm.connect("turbo_stream")
            .then((conn: any) => {
              const url = String(conn?.url || "").replace(/\/+$/, "");
              if (url) relayCacheRef.current = { url, exp: Date.now() + 90_000 };
            })
            .catch(() => {})
            .finally(() => {
              relayWarmingRef.current = false;
            });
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
      try {
        await fm.wake("turbo_stream");
      } catch {
        await fm.wake("vision");
      }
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
      onToken: (acc: string, ttftMs: number) => void,
      onLine?: (line: string, ttftMs: number) => void
    ): Promise<{ text: string; ttftMs: number; totalMs: number; tokens: number }> => {
      const payload = {
        model: GPU_MODEL,
        stream: true,
        temperature: 0.0,
        max_tokens: 96,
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
      // Fast path 1: direct SSE relay (`turbo_stream`) when declared on the site
      let relayNotDeclared = false;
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
          let emittedLineCursor = 0;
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
                  if (onLine) {
                    let nlIdx = fullText.indexOf("\n", emittedLineCursor);
                    while (nlIdx !== -1) {
                      const readyLine = fullText.slice(emittedLineCursor, nlIdx).trim();
                      emittedLineCursor = nlIdx + 1;
                      if (readyLine) onLine(readyLine, ttftMs);
                      nlIdx = fullText.indexOf("\n", emittedLineCursor);
                    }
                  }
                }
              } catch {
                // ignore partial SSE JSON frames
              }
            }
          }
          if (onLine && emittedLineCursor < fullText.length) {
            const tail = fullText.slice(emittedLineCursor).trim();
            if (tail) onLine(tail, ttftMs || Math.round(performance.now() - t0));
          }
          const totalMs = Math.round(performance.now() - t0);
          return { text: fullText, ttftMs: ttftMs || totalMs, totalMs, tokens };
        } catch (err: any) {
          lastErr = err;
          if (err?.code === "not_declared" || /not_declared|not declare/i.test(String(err?.message || ""))) {
            relayNotDeclared = true;
            break;
          }
          if (attempt === 0) {
            relayCacheRef.current = null;
            continue;
          }
        }
      }

      // Fast path 2: site bridge `vision` route (e.g. denis8/voice-cursor-gpu RTX 4090) with 6-token DSL
      const fm = (window as any).flymy;
      if (relayNotDeclared && fm?.call) {
        const t0 = performance.now();
        const nonStreamPayload = { ...payload, stream: false };
        const out = await fm.call("vision", nonStreamPayload);
        const totalMs = Math.round(performance.now() - t0);
        const text = String(out?.choices?.[0]?.message?.content ?? out?.text ?? "").trim();
        const tokens = Number(out?.usage?.completion_tokens || Math.max(1, text.split(/\s+/).length));
        onToken(text, totalMs);
        if (onLine) {
          for (const ln of text.split("\n")) {
            const s = ln.trim();
            if (s) onLine(s, totalMs);
          }
        }
        return { text, ttftMs: totalMs, totalMs, tokens };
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
          const calcDisp = document.getElementById("macos-calc-display")?.textContent?.trim() || "";
          const notesVal =
            (document.getElementById("macos-notes-editor") as HTMLTextAreaElement | null)?.value || "";
          const elemText = snap.elements
            .slice(0, 42)
            .map((e) => `${e.label}@${e.x},${e.y}`)
            .join(" | ");
          const stateNotes: string[] = [];
          if (snap.openApps.includes("Calculator")) stateNotes.push(`Calc="${calcDisp}"`);
          if (snap.openApps.includes("Notes")) stateNotes.push(`Notes=${JSON.stringify(notesVal.slice(0, 60))}`);

          const prompt = [
            `Cmd: ${resolvedCommand}`,
            `Open: ${snap.openApps.join(",") || "none"}`,
            stateNotes.length ? `State: ${stateNotes.join(" | ")}` : "",
            history.length ? `Done: ${history.join(";")}` : "",
            `Elements: ${elemText}`
          ]
            .filter(Boolean)
            .join("\n");

          setStatusText(`Turbo GPU #${step}...`);

          // Execute each completed DSL line immediately as it streams in from SSE!
          let streamedCount = 0;
          let sawDone = false;
          let actionChain: Promise<void> = Promise.resolve();

          const enqueueAct = (act: OsAction) => {
            if (act.kind === "DONE") {
              sawDone = true;
              return;
            }
            streamedCount++;
            actionChain = actionChain.then(async () => {
              const execRes = await executeOsAction(act, {
                onMoveCursor: moveCursor,
                onClickRipple: triggerRipple
              });
              history.push(execRes.detail);
              addLog(execRes.ok ? "info" : "err", act.kind, execRes.detail);
              if (act.kind === "OPEN_APP") {
                // Single rAF flush so React mounts newly opened app window before T/CALC executes
                await new Promise((r) => requestAnimationFrame(() => r(undefined)));
              }
            });
          };

          const res = await streamGpuVlm(
            snap.jpegDataUrl,
            prompt,
            (acc, ttft) => {
              setStreamPreview(acc.replace(/\n+/g, " · ").slice(-110));
              setStatusText(`Turbo SSE · TTFT ${ttft}ms`);
            },
            (readyLine) => {
              const parsed = parseDslLine(readyLine);
              if (parsed) enqueueAct(parsed);
            }
          );

          totalGpuMs += res.totalMs;
          if (!bestTtftMs) bestTtftMs = res.ttftMs;
          totalTokens += res.tokens;
          vlmTurns += 1;
          setGpuState("live");

          finalReason = res.text.replace(/\n+/g, " · ").slice(0, 72);
          const tps = res.totalMs > 0 ? Math.round((res.tokens / (res.totalMs / 1000)) * 10) / 10 : 0;
          addLog(
            "hit",
            `Turbo DSL #${step} · TTFT ${res.ttftMs}ms · ${res.totalMs}ms (${tps} tok/s)`,
            finalReason || "Executed"
          );

          // JSON fallback only if the model didn't emit any valid DSL lines
          let shouldContinue = false;
          if (streamedCount === 0 && !sawDone) {
            const fallback = parseVlmJsonResponse(res.text);
            for (const act of fallback.actions) enqueueAct(act);
            shouldContinue = fallback.shouldContinue;
          }

          await actionChain;
          if (sawDone || streamedCount > 0 || !shouldContinue) break;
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

  // Stop speech cleanly without firing a command
  const stopVoice = useCallback(() => {
    pttActiveRef.current = false;
    pttPendingFireRef.current = false;
    if (pttFallbackTimerRef.current) {
      window.clearTimeout(pttFallbackTimerRef.current);
      pttFallbackTimerRef.current = 0;
    }
    setMicActive(false);
    setListening(false);
    setMicLevel(0);
    setInterimVoice("");
    if (speechHandleRef.current) {
      try {
        speechHandleRef.current.stop();
      } catch {}
      speechHandleRef.current = null;
    }
    if (speechRecRef.current) {
      try {
        speechRecRef.current.onend = null;
        speechRecRef.current.stop();
      } catch {}
      speechRecRef.current = null;
    }
  }, []);

  const getCapturedPttText = () => {
    const parts = [...pttFinalPartsRef.current];
    const interim = pttLatestInterimRef.current.trim();
    if (interim && (!parts.length || parts[parts.length - 1] !== interim)) {
      parts.push(interim);
    }
    return parts.join(" ").trim();
  };

  // Push-To-Talk: Press & Hold button (or Space) -> streams live speech -> Release = INSTANT 0ms GPU fire!
  const startPushToTalk = useCallback(
    async (langOverride?: "ru-RU" | "en-US") => {
      if (pttActiveRef.current || inFlightRef.current) return;
      const lang = langOverride || voiceLang;
      stopVoice();
      pttActiveRef.current = true;
      pttPendingFireRef.current = false;
      pttFinalPartsRef.current = [];
      pttLatestInterimRef.current = "";
      setMicActive(true);
      setListening(true);
      setMicLevel(45);
      setInterimVoice("");
      setStatusText(`Listening (${lang === "ru-RU" ? "RU" : "EN"}) - release to fire!`);

      const fm = (window as any).flymy;

      const handleTranscript = (transcript: string, isFinal: boolean) => {
        const txt = String(transcript || "").trim();
        if (!txt) return;
        if (isFinal) {
          pttFinalPartsRef.current.push(txt);
          pttLatestInterimRef.current = "";
        } else {
          pttLatestInterimRef.current = txt;
        }
        const combined = getCapturedPttText();
        setInterimVoice(combined);
        setCommandInput(combined);
        setMicLevel(85);
        // If user already released the button while speech was still delivering the first chunk, fire immediately!
        if (pttPendingFireRef.current && combined) {
          pttPendingFireRef.current = false;
          if (pttFallbackTimerRef.current) {
            window.clearTimeout(pttFallbackTimerRef.current);
            pttFallbackTimerRef.current = 0;
          }
          stopVoice();
          addLog("hit", `Push-To-Talk (${lang === "ru-RU" ? "RU" : "EN"}) · 0ms release`, `"${combined}"`);
          void executeCommandPipeline({ text: combined });
        }
      };

      // 1. Primary: FlyMy.AI host-mediated live browser speech bridge (works in sandboxed iframe, $0, 0ms release)
      if (fm?.speech?.start) {
        try {
          const handle = await fm.speech.start({
            lang,
            onResult: ({ transcript, isFinal }: { transcript: string; isFinal: boolean }) => {
              handleTranscript(transcript, Boolean(isFinal));
            },
            onEnd: () => {
              speechHandleRef.current = null;
              if (!pttPendingFireRef.current) {
                pttActiveRef.current = false;
                setMicActive(false);
                setListening(false);
                setMicLevel(0);
              }
            }
          });
          // Handle case where user released button while awaiting permission/start
          if (!pttActiveRef.current && !pttPendingFireRef.current) {
            try {
              handle.stop();
            } catch {}
            return;
          }
          speechHandleRef.current = handle;
          return;
        } catch (err: any) {
          stopVoice();
          const msg = String(err?.message || err?.code || err);
          setStatusText(`Mic error: ${msg.slice(0, 64)}`);
          addLog("err", "Live Speech error", msg);
          return;
        }
      }

      // 2. Direct browser Web Speech fallback (local non-iframe testing)
      const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (!SR) {
        stopVoice();
        setStatusText("Use Chrome/Edge for live Push-To-Talk voice");
        addLog("err", "Speech unavailable", "window.flymy.speech requires Chrome/Edge");
        return;
      }
      const rec = new SR();
      rec.lang = lang;
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (event: any) => {
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const r = event.results[i];
          handleTranscript(String(r[0]?.transcript || ""), Boolean(r.isFinal));
        }
      };
      rec.onerror = (e: any) => {
        const code = String(e?.error || "error");
        if (code !== "no-speech" && code !== "aborted") setStatusText(`Mic error: ${code}`);
      };
      speechRecRef.current = rec;
      try {
        rec.start();
      } catch (e: any) {
        stopVoice();
        setStatusText(`Mic error: ${String(e?.message || e)}`);
      }
    },
    [addLog, executeCommandPipeline, stopVoice, voiceLang]
  );

  const releasePushToTalk = useCallback(() => {
    if (!pttActiveRef.current) return;
    pttActiveRef.current = false;
    setListening(false);
    setMicLevel(0);
    const spoken = getCapturedPttText();
    if (spoken) {
      // INSTANT 0ms FIRE - do NOT wait 1.5s for Chrome isFinal!
      stopVoice();
      addLog("hit", `Push-To-Talk (${voiceLang === "ru-RU" ? "RU" : "EN"}) · 0ms release`, `"${spoken}"`);
      void executeCommandPipeline({ text: spoken });
      return;
    }
    // User released very fast before Chrome delivered the first interim packet - wait briefly (350ms max) for it
    pttPendingFireRef.current = true;
    setStatusText("Catching last words...");
    pttFallbackTimerRef.current = window.setTimeout(() => {
      const late = getCapturedPttText();
      stopVoice();
      if (late) {
        addLog("hit", `Push-To-Talk (${voiceLang === "ru-RU" ? "RU" : "EN"})`, `"${late}"`);
        void executeCommandPipeline({ text: late });
      } else {
        setStatusText("No speech heard - hold button while speaking");
      }
    }, 350);
  }, [addLog, executeCommandPipeline, stopVoice, voiceLang]);

  // Hold Space Push-to-Talk -> uses the exact same instant window.flymy.speech bridge (0ms release!)
  useEffect(() => {
    const isTyping = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || pttActiveRef.current || inFlightRef.current) return;
      if (isTyping(e.target)) return;
      e.preventDefault();
      void startPushToTalk();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !pttActiveRef.current) return;
      e.preventDefault();
      releasePushToTalk();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [releasePushToTalk, startPushToTalk]);

  const switchLang = useCallback(() => {
    const next: "ru-RU" | "en-US" = voiceLang === "ru-RU" ? "en-US" : "ru-RU";
    setVoiceLang(next);
  }, [voiceLang]);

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
            className="absolute transition-all duration-75 ease-out"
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
              onPointerDown={(e) => {
                e.preventDefault();
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {}
                void startPushToTalk();
              }}
              onPointerUp={(e) => {
                e.preventDefault();
                releasePushToTalk();
              }}
              onPointerCancel={() => releasePushToTalk()}
              className={`px-2.5 py-1 rounded-xl text-xs font-semibold shrink-0 transition select-none cursor-pointer ${
                listening ? "bg-rose-500 text-white scale-95 shadow-lg shadow-rose-500/40" : "bg-[#76b900] hover:brightness-110 text-black"
              }`}
              title="Hold button (or Hold Space) to speak, release to fire instantly"
            >
              {listening ? "Release to Send..." : "Hold to Speak (Space)"}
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
