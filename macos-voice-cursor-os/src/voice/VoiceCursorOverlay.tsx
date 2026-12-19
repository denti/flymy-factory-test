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
  sttMs: number;
  uploadMs: number;
  gpuMs: number;
  totalMs: number;
  mode: string;
  sttTraceId?: string | null;
  gpuTraceId?: string | null;
}

async function callFlyMy(
  fm: any,
  name: string,
  input: Record<string, any>
): Promise<{ output: any; traceId: string | null }> {
  if (typeof fm?.callWithMeta === "function") {
    const res = await fm.callWithMeta(name, input);
    return {
      output: res?.output,
      traceId: typeof res?.traceId === "string" && res.traceId ? res.traceId : null
    };
  }
  const output = await fm.call(name, input);
  return { output, traceId: null };
}

const MODEL_ID = "Qwen/Qwen3-VL-4B-Instruct";

const DEMO_CHIPS = [
  { label: "Notes + Type", cmd: "Open Notes and type hello from FlyMy GPU" },
  { label: "Calc 7 × 8", cmd: "Open Calculator and compute 7 times 8" },
  { label: "Terminal ls", cmd: "Open Terminal and run ls" },
  { label: "Open Safari", cmd: "Open Safari" },
  { label: "Spotlight", cmd: "Open Spotlight" },
  { label: "Close Window", cmd: "Close the current window" }
];

const SYSTEM_PROMPT = `You are macOS Voice Cursor running live on an RTX 4090 GPU.
You see the live macOS desktop screenshot (normalized 0..1000 coordinates, origin top-left) AND a list of visible interactive elements with exact center coordinates (x,y).
Execute the user's English command accurately and fast.
You may emit 1 to 6 sequential ACTION lines in ONE response when all targets are already visible (for example clicking multiple Calculator keys 7, x, 8, = in one shot, or typing into an open Notes or Terminal window).
If an app must be opened first before its controls are visible, emit the CLICK to open it and set CONTINUE: yes so you receive a fresh screenshot right after it opens.
Output ONLY plain lines in this exact format (no markdown, no code fences, no extra prose):
ACTION: CLICK x,y | short label
ACTION: TYPE x,y | exact text to type
ACTION: KEY Enter
ACTION: DONE
CONTINUE: yes|no
SAY: crisp 2-5 word status

Rules:
- ALWAYS use the exact (x,y) coordinates from the visible elements list whenever a matching element is listed.
- To open an app (Notes, Calculator, Terminal, Safari, FaceTime, Launchpad), CLICK its Dock icon. If that app is ALREADY in Open windows and its controls are listed in Visible elements, do NOT click the Dock icon again - use its controls directly!
- To open Spotlight, CLICK "Spotlight Search" in the top-right menu bar.
- To close the front window, CLICK its "Close <App>" red traffic-light button.
- Once Notes is open and the user asked to type text, emit ONE line: ACTION: TYPE x,y | <exact text> at the "Notes editor" coordinates, and set CONTINUE: no.
- Once Calculator is open and the user asked to compute math (e.g. "7 times 8", "12 plus 5"), click keys in STRICT INFIX MATH ORDER: FIRST number digits, THEN the operator (Calc x for times/multiply, Calc plus for +, Calc minus for -, Calc divide for /), THEN second number digits, THEN Calc =. Example for "7 times 8": ACTION: CLICK <Calc 7>, THEN ACTION: CLICK <Calc x>, THEN ACTION: CLICK <Calc 8>, THEN ACTION: CLICK <Calc =>, and set CONTINUE: no. NEVER put both numbers before the operator!
- Once Terminal is open and the user asked to run a command (e.g. "ls", "help", "whoami"), emit ACTION: TYPE x,y | <command> at "Terminal command input" followed by ACTION: KEY Enter, and set CONTINUE: no.
- Never repeat an action already done in Prior steps. Once the full user request is satisfied, set CONTINUE: no.`;

function encodePcm16WavBase64(chunks: Int16Array[], sampleRate = 16000): string {
  let totalSamples = 0;
  for (const c of chunks) totalSamples += c.length;
  const dataBytes = totalSamples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (const ch of chunks) {
    for (let i = 0; i < ch.length; i++) {
      view.setInt16(offset, ch[i], true);
      offset += 2;
    }
  }
  const bytes = new Uint8Array(buf);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + step)));
  }
  return btoa(binary);
}

function parseActionPlan(rawText: string): {
  actions: OsAction[];
  shouldContinue: boolean;
  say: string;
} {
  const actions: OsAction[] = [];
  let shouldContinue = false;
  let say = "";
  for (const rawLine of String(rawText || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const actM = line.match(/^ACTION:\s*(.+)$/i);
    if (actM) {
      const body = actM[1].trim();
      const clickM = body.match(/^(CLICK|DOUBLE_CLICK)\s+(-?\d+)\s*,\s*(-?\d+)(?:\s*\|\s*(.*))?$/i);
      if (clickM) {
        actions.push({
          kind: clickM[1].toUpperCase() as "CLICK" | "DOUBLE_CLICK",
          x: Math.max(0, Math.min(1000, Number(clickM[2]))),
          y: Math.max(0, Math.min(1000, Number(clickM[3]))),
          label: (clickM[4] || "").trim()
        });
        continue;
      }
      const typeM = body.match(/^TYPE\s+(-?\d+)\s*,\s*(-?\d+)\s*\|\s*(.*)$/i);
      if (typeM) {
        actions.push({
          kind: "TYPE",
          x: Math.max(0, Math.min(1000, Number(typeM[1]))),
          y: Math.max(0, Math.min(1000, Number(typeM[2]))),
          text: typeM[3]
        });
        continue;
      }
      const typeShortM = body.match(/^TYPE\s+(.+)$/i);
      if (typeShortM) {
        actions.push({
          kind: "TYPE",
          x: null,
          y: null,
          text: typeShortM[1].replace(/^\|\s*/, "")
        });
        continue;
      }
      const keyM = body.match(/^KEY\s+(.+)$/i);
      if (keyM) {
        actions.push({ kind: "KEY", key: keyM[1].trim() });
        continue;
      }
      if (/^DONE\b/i.test(body)) {
        actions.push({ kind: "DONE" });
        continue;
      }
    }
    const contM = line.match(/^CONTINUE:\s*(yes|no|true|false)/i);
    if (contM) shouldContinue = /^(yes|true)$/i.test(contM[1]);
    const sayM = line.match(/^SAY:\s*(.+)$/i);
    if (sayM) say = sayM[1].trim();
  }
  return { actions: actions.slice(0, 6), shouldContinue, say };
}

function isTerminalGpuError(msg: string): boolean {
  return /not running|project_stopped|app_paused|payment_required|insufficient_balance/i.test(msg);
}

export default function VoiceCursorOverlay() {
  const [connState, setConnState] = useState<"connecting" | "ws_live" | "direct_live" | "offline">(
    "connecting"
  );
  const [statusText, setStatusText] = useState<string>("Probing RTX 4090 GPU...");
  const [commandInput, setCommandInput] = useState<string>("");
  const [lastTranscript, setLastTranscript] = useState<string>("");
  const [lastSay, setLastSay] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [micActive, setMicActive] = useState<boolean>(false);
  const [listening, setListening] = useState<boolean>(false);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [timings, setTimings] = useState<TurnTimings | null>(null);
  const [lastTraceId, setLastTraceId] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const [cursor, setCursor] = useState<{ x: number; y: number; visible: boolean; tag: string }>({
    x: 500,
    y: 500,
    visible: false,
    tag: ""
  });
  const [ripple, setRipple] = useState<{ x: number; y: number; key: number } | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const micHandleRef = useRef<any>(null);
  const inFlightRef = useRef<boolean>(false);
  const pendingResolveRef = useRef<((ev: any) => void) | null>(null);
  const pendingRejectRef = useRef<((err: Error) => void) | null>(null);
  const pendingEventsRef = useRef<any[]>([]);
  const logIdRef = useRef<number>(1);
  const lastStateRef = useRef<any>({});
  const unmountedRef = useRef<boolean>(false);

  const addLog = useCallback((kind: "info" | "hit" | "err", title: string, detail: string) => {
    const entry: LogEntry = {
      id: logIdRef.current++,
      time: new Date().toLocaleTimeString(),
      kind,
      title,
      detail
    };
    setLogs((prev) => [entry, ...prev].slice(0, 30));
  }, []);

  const moveCursor = useCallback((nx: number, ny: number, tag: string) => {
    setCursor({ x: nx, y: ny, visible: true, tag });
  }, []);

  const triggerRipple = useCallback((nx: number, ny: number) => {
    setRipple({ x: nx, y: ny, key: Date.now() + Math.random() });
  }, []);

  // Connect to persistent WebSocket Hub if declared & healthy, else direct RTX 4090 route
  const connectBackend = useCallback(async () => {
    const fm = (window as any).flymy;
    if (!fm?.available) {
      setConnState("offline");
      setStatusText("Local preview (open on FlyMy.AI for live GPU)");
      return;
    }

    setConnState("connecting");
    // 1. Attempt persistent WebSocket Hub first (zero-lag open-voice-cursor architecture)
    if (typeof fm.connect === "function") {
      try {
        const session = await fm.connect("hub");
        const wsBase = String(session?.ws_url || "").replace(/\/+$/, "");
        if (wsBase) {
          const wsUrl = wsBase.endsWith("/ws") ? wsBase : `${wsBase}/ws`;
          await new Promise<void>((resolve, reject) => {
            const ws = new WebSocket(wsUrl);
            const timer = setTimeout(() => {
              ws.close();
              reject(new Error("WebSocket connect timeout"));
            }, 6000);

            ws.onopen = () => {
              clearTimeout(timer);
              wsRef.current = ws;
              setConnState("ws_live");
              setStatusText("WS Hub + Whisper + RTX 4090 LIVE");
              addLog("hit", "WebSocket Hub connected", "Persistent WS -> Whisper STT -> RTX 4090");
              ws.send(JSON.stringify({ type: "probe" }));
              resolve();
            };

            ws.onmessage = (ev) => {
              try {
                const msg = JSON.parse(String(ev.data || "{}"));
                if (msg.type === "probe_ok") {
                  setStatusText(`WS Hub + RTX 4090 LIVE · ${msg.ms}ms`);
                  addLog("hit", `RTX 4090 warm (${msg.ms} ms)`, msg.model || MODEL_ID);
                  return;
                }
                if (msg.type === "transcript") {
                  setLastTranscript(msg.text || "");
                  setCommandInput(msg.text || "");
                  setStatusText(`Heard (${msg.totalSttMs}ms): "${msg.text}"`);
                  addLog(
                    "hit",
                    `Whisper STT · ${msg.totalSttMs}ms`,
                    `upload ${msg.uploadMs}ms + whisper ${msg.sttMs}ms -> "${msg.text}"`
                  );
                }
                if (msg.type === "status" && msg.detail) setStatusText(msg.detail);
                if (pendingResolveRef.current) {
                  pendingEventsRef.current.push(msg);
                  if (msg.type === "done" || msg.type === "error") {
                    const resolver = pendingResolveRef.current;
                    const evs = pendingEventsRef.current;
                    pendingResolveRef.current = null;
                    pendingRejectRef.current = null;
                    pendingEventsRef.current = [];
                    resolver(evs);
                  }
                }
              } catch {}
            };

            ws.onerror = () => {
              clearTimeout(timer);
              reject(new Error("WS failed"));
            };
            ws.onclose = () => {
              if (wsRef.current === ws) wsRef.current = null;
              if (pendingRejectRef.current) {
                const rej = pendingRejectRef.current;
                pendingResolveRef.current = null;
                pendingRejectRef.current = null;
                pendingEventsRef.current = [];
                rej(new Error("WebSocket closed mid-turn"));
              }
            };
          });
          return;
        }
      } catch {
        // Hub route not declared or offline -> proceed smoothly to direct RTX 4090 route
      }
    }

    // 2. Direct RTX 4090 readiness probe (retries smoothly during warmup, stops on terminal error)
    for (let attempt = 1; attempt <= 25 && !unmountedRef.current; attempt++) {
      try {
        setStatusText(attempt === 1 ? "Probing RTX 4090 GPU..." : `RTX 4090 warming up (${attempt * 4}s)...`);
        const t0 = performance.now();
        const { output: out, traceId: probeTraceId } = await callFlyMy(fm, "vision", {
          model: MODEL_ID,
          stream: false,
          max_tokens: 4,
          temperature: 0,
          messages: [{ role: "user", content: "Reply OK" }]
        });
        const ms = Math.round(performance.now() - t0);
        if (out?.choices?.[0]?.message?.content !== undefined) {
          if (probeTraceId) setLastTraceId(probeTraceId);
          setConnState("direct_live");
          setStatusText(`RTX 4090 LIVE · ${ms}ms`);
          addLog(
            "hit",
            `RTX 4090 LIVE (${ms} ms)`,
            `${MODEL_ID} · server STT (thinking_level: low)${probeTraceId ? ` · trace ${probeTraceId.slice(0, 10)}` : ""}`
          );
          return;
        }
      } catch (e: any) {
        const msg = String(e?.message || e);
        if (isTerminalGpuError(msg)) {
          setConnState("offline");
          setStatusText("GPU stopped - restart project");
          addLog("err", "GPU stopped", msg);
          return;
        }
      }
      await new Promise((r) => setTimeout(r, 4000));
    }
    setConnState("offline");
    setStatusText("GPU startup timeout");
  }, [addLog]);

  useEffect(() => {
    unmountedRef.current = false;
    void connectBackend();
    return () => {
      unmountedRef.current = true;
      try {
        wsRef.current?.close();
      } catch {}
      try {
        micHandleRef.current?.stop();
      } catch {}
    };
  }, [connectBackend]);

  const sendStep = useCallback(async (payload: Record<string, any>): Promise<any> => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      const events = await new Promise<any[]>((resolve, reject) => {
        pendingEventsRef.current = [];
        pendingResolveRef.current = resolve;
        pendingRejectRef.current = reject;
        const timeout = setTimeout(() => {
          if (pendingRejectRef.current) {
            pendingResolveRef.current = null;
            pendingRejectRef.current = null;
            pendingEventsRef.current = [];
            reject(new Error("Hub WS turn timeout (30s)"));
          }
        }, 30_000);
        const origResolve = pendingResolveRef.current;
        pendingResolveRef.current = (evs) => {
          clearTimeout(timeout);
          origResolve(evs);
        };
        ws.send(JSON.stringify(payload));
      });
      const errEv = events.find((e) => e.type === "error");
      if (errEv) throw new Error(errEv.message || "Hub error");
      const planEv = events.find((e) => e.type === "plan");
      const trEv = events.find((e) => e.type === "transcript");
      const doneEv = events.find((e) => e.type === "done");
      return {
        mode: "ws-hub",
        transcript: trEv?.text || planEv?.command || payload.text || "",
        sttMs: trEv?.sttMs ?? planEv?.sttMs ?? 0,
        uploadMs: trEv?.uploadMs ?? planEv?.uploadMs ?? 0,
        gpuMs: planEv?.gpuMs ?? doneEv?.gpuMs ?? 0,
        actions: planEv?.actions || [],
        shouldContinue: Boolean(planEv?.continue ?? doneEv?.continue),
        say: planEv?.say || doneEv?.say || "",
        raw: planEv?.raw || ""
      };
    }

    const fm = (window as any).flymy;
    if (!fm?.available) {
      throw new Error("FlyMy bridge unavailable in offline mode");
    }

    let cmd = String(payload.text || "").trim();
    let sttMs = 0;
    let sttTraceId: string | null = null;
    if (payload.type === "voice_turn" && payload.audio_base64) {
      const tStt = performance.now();
      const sttCall = await callFlyMy(fm, "stt", {
        audio_data_url: `data:audio/wav;base64,${payload.audio_base64}`,
        prompt: "Transcribe this English macOS voice command verbatim. Output ONLY the spoken words or [SILENCE]."
      });
      sttMs = Math.round(performance.now() - tStt);
      sttTraceId = sttCall.traceId;
      if (sttTraceId) setLastTraceId(sttTraceId);
      const sttOut = sttCall.output;
      cmd = String(sttOut?.text || "").replace(/^["']|["']$/g, "").trim();
      setLastTranscript(cmd);
      setCommandInput(cmd);
      if (!cmd || /^\[?silence\]?$/i.test(cmd)) {
        return {
          mode: "direct-gpu",
          transcript: "",
          sttMs,
          uploadMs: 0,
          gpuMs: 0,
          sttTraceId,
          gpuTraceId: null,
          actions: [],
          shouldContinue: false,
          say: "No speech detected",
          raw: ""
        };
      }
    }

    const elemText = (payload.elements || [])
      .slice(0, 42)
      .map((e: any) => `- ${e.label} @ ${e.x},${e.y}`)
      .join("\n");
    const userText = [
      `Command: "${cmd}"`,
      `Step: ${payload.step || 1}/5`,
      `Open windows: ${(payload.open_apps || []).join(", ") || "none"}`,
      `Prior steps: ${(payload.history || []).slice(-6).join(" -> ") || "none"}`,
      `Visible elements (label @ x,y):`,
      elemText || "(none)"
    ].join("\n");

    const vllmReq = {
      model: MODEL_ID,
      stream: false,
      max_tokens: 112,
      temperature: 0,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            { type: "text", text: userText },
            { type: "image_url", image_url: { url: payload.image_data_url } }
          ]
        }
      ]
    };

    const tGpu = performance.now();
    let out: any = null;
    let gpuTraceId: string | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const visionCall = await callFlyMy(fm, "vision", vllmReq);
        out = visionCall.output;
        gpuTraceId = visionCall.traceId;
        if (gpuTraceId) setLastTraceId(gpuTraceId);
        break;
      } catch (err: any) {
        const msg = String(err?.message || err);
        if (err?.traceId) setLastTraceId(String(err.traceId));
        if (attempt < 2 && !isTerminalGpuError(msg) && /502|503|504|unavailable|timeout/i.test(msg)) {
          await new Promise((r) => setTimeout(r, attempt === 0 ? 600 : 1400));
          continue;
        }
        throw err;
      }
    }
    const gpuMs = Math.round(performance.now() - tGpu);
    const raw = out?.choices?.[0]?.message?.content || "";
    const parsed = parseActionPlan(raw);
    return {
      mode: "direct-gpu",
      transcript: cmd,
      sttMs,
      uploadMs: 0,
      gpuMs,
      sttTraceId,
      gpuTraceId,
      actions: parsed.actions,
      shouldContinue: parsed.shouldContinue,
      say: parsed.say,
      raw
    };
  }, []);

  const executeCommandPipeline = useCallback(
    async ({ text, audioBase64 }: { text?: string; audioBase64?: string }) => {
      if (inFlightRef.current) return null;
      inFlightRef.current = true;
      setBusy(true);

      const tStart = performance.now();
      let resolvedCommand = String(text || "").trim();
      if (resolvedCommand) {
        setCommandInput(resolvedCommand);
        setLastTranscript(resolvedCommand);
      }
      let totalSttMs = 0;
      let totalUploadMs = 0;
      let totalGpuMs = 0;
      let firstActionMs = 0;
      let sttTraceId: string | null = null;
      let gpuTraceId: string | null = null;
      const gpuTraceIds: string[] = [];
      let modeUsed = "direct-gpu";
      let finalSay = "";
      const history: string[] = [];
      const executedDetails: string[] = [];
      const rawSteps: string[] = [];

      try {
        for (let step = 1; step <= 5; step++) {
          const snap = captureMacDesktopJpeg();
          const isVoiceFirstStep = step === 1 && Boolean(audioBase64);
          setStatusText(
            isVoiceFirstStep ? "Transcribing voice (server STT)..." : `RTX 4090 step ${step}...`
          );

          const res = await sendStep({
            type: isVoiceFirstStep ? "voice_turn" : "text_turn",
            turnId: `t-${Date.now()}-${step}`,
            step,
            text: resolvedCommand,
            audio_base64: isVoiceFirstStep ? audioBase64 : undefined,
            image_data_url: snap.jpegDataUrl,
            elements: snap.elements,
            open_apps: snap.openApps,
            history
          });

          modeUsed = res.mode;
          if (res.raw) rawSteps.push(res.raw);
          if (isVoiceFirstStep) {
            resolvedCommand = res.transcript || "";
            totalSttMs = res.sttMs || 0;
            totalUploadMs = res.uploadMs || 0;
            sttTraceId = res.sttTraceId || null;
            if (!resolvedCommand) {
              setStatusText("No speech detected");
              break;
            }
            setLastTranscript(resolvedCommand);
            setCommandInput(resolvedCommand);
            addLog(
              "hit",
              `Server STT · ${totalSttMs + totalUploadMs}ms`,
              `"${resolvedCommand}"${sttTraceId ? ` · trace ${sttTraceId.slice(0, 10)}` : ""}`
            );
          }

          totalGpuMs += res.gpuMs || 0;
          if (res.gpuTraceId) {
            gpuTraceId = res.gpuTraceId;
            gpuTraceIds.push(res.gpuTraceId);
          }
          if (res.say) {
            finalSay = res.say;
            setLastSay(res.say);
          }

          const actions: OsAction[] = res.actions || [];
          addLog(
            "hit",
            `Step ${step} · RTX 4090 ${res.gpuMs}ms (${actions.length} act)`,
            `${res.say || resolvedCommand} [${modeUsed}]${res.gpuTraceId ? ` · trace ${res.gpuTraceId.slice(0, 10)}` : ""}`
          );

          if (!actions.length) break;

          let sawDone = false;
          for (const act of actions) {
            if (act.kind === "DONE") {
              sawDone = true;
              break;
            }
            if (!firstActionMs) firstActionMs = Math.round(performance.now() - tStart);
            const execRes = await executeOsAction(act, {
              onMoveCursor: moveCursor,
              onClickRipple: triggerRipple
            });
            history.push(execRes.detail);
            executedDetails.push(execRes.detail);
            addLog(execRes.ok ? "info" : "err", act.kind, execRes.detail);
            await new Promise((r) => setTimeout(r, 120));
          }

          if (sawDone || !res.shouldContinue) break;
          await new Promise((r) => setTimeout(r, 240));
        }

        const totalMs = Math.round(performance.now() - tStart);
        const summary = {
          command: resolvedCommand,
          sttMs: totalSttMs,
          uploadMs: totalUploadMs,
          gpuMs: totalGpuMs,
          ttfaMs: firstActionMs || totalMs,
          totalMs,
          sttTraceId,
          gpuTraceId,
          gpuTraceIds,
          mode: modeUsed,
          say: finalSay,
          executed: executedDetails,
          rawSteps
        };
        setTimings({
          sttMs: totalSttMs + totalUploadMs,
          uploadMs: totalUploadMs,
          gpuMs: totalGpuMs,
          totalMs,
          mode: modeUsed,
          sttTraceId,
          gpuTraceId
        });
        setStatusText(
          `${finalSay || "Done"} · ${totalSttMs ? `STT ${totalSttMs + totalUploadMs}ms · ` : ""}GPU ${totalGpuMs}ms`
        );
        lastStateRef.current = summary;
        return summary;
      } catch (err: any) {
        const msg = String(err?.message || err);
        setStatusText(`Error: ${msg.slice(0, 64)}`);
        addLog("err", "Execution error", msg);
        if (isTerminalGpuError(msg)) setConnState("offline");
        lastStateRef.current = { error: msg };
        return { error: msg };
      } finally {
        inFlightRef.current = false;
        setBusy(false);
      }
    },
    [addLog, moveCursor, sendStep, triggerRipple]
  );

  // Hands-free Microphone via window.flymy.microphone.start (snappy 350ms VAD)
  const toggleMic = useCallback(async () => {
    if (micActive) {
      setMicActive(false);
      setListening(false);
      if (micHandleRef.current) {
        try {
          micHandleRef.current.stop();
        } catch {}
        micHandleRef.current = null;
      }
      setStatusText("Mic stopped");
      return;
    }

    const fm = (window as any).flymy;
    if (!fm?.microphone?.start) {
      addLog("err", "Mic unavailable", "Open on FlyMy.AI for host-mediated microphone bridge");
      return;
    }

    try {
      const sampleRate = 16000;
      const maxSamples = sampleRate * 8;
      const preRollMax = Math.round(sampleRate * 0.25);
      let preRoll: Int16Array[] = [];
      let preRollSamples = 0;
      let utterance: Int16Array[] = [];
      let utteranceSamples = 0;
      let speaking = false;
      let startMs = 0;
      let lastSpeechMs = 0;

      const flush = (durMs: number) => {
        const captured = utterance;
        utterance = [];
        utteranceSamples = 0;
        speaking = false;
        setListening(false);
        if (durMs >= 220 && captured.length && !inFlightRef.current) {
          const wavB64 = encodePcm16WavBase64(captured, sampleRate);
          void executeCommandPipeline({ audioBase64: wavB64 });
        }
      };

      const handle = await fm.microphone.start({
        sampleRate,
        onChunk: (pcm16: Int16Array) => {
          const copy = new Int16Array(pcm16);
          let sum = 0;
          let cnt = 0;
          for (let i = 0; i < copy.length; i += 4) {
            sum += Math.abs(copy[i]);
            cnt++;
          }
          const avg = sum / Math.max(1, cnt);
          const now = performance.now();

          if (!speaking) {
            preRoll.push(copy);
            preRollSamples += copy.length;
            while (preRollSamples > preRollMax && preRoll.length > 1) {
              preRollSamples -= preRoll.shift()!.length;
            }
          }

          if (avg >= 720) {
            lastSpeechMs = now;
            if (!speaking) {
              speaking = true;
              startMs = now;
              utterance = [...preRoll];
              utteranceSamples = preRollSamples;
              preRoll = [];
              preRollSamples = 0;
              setListening(true);
              setStatusText("Listening (English)...");
            } else {
              utterance.push(copy);
              utteranceSamples += copy.length;
            }
            if (utteranceSamples >= maxSamples) flush(now - startMs);
          } else if (speaking) {
            utterance.push(copy);
            utteranceSamples += copy.length;
            if (now - lastSpeechMs >= 350 || utteranceSamples >= maxSamples) {
              flush(lastSpeechMs - startMs);
            }
          }
        },
        onEnd: () => {
          setMicActive(false);
          setListening(false);
          micHandleRef.current = null;
        }
      });

      micHandleRef.current = handle;
      setMicActive(true);
      setStatusText("Mic ON - speak any English macOS command");
      addLog("hit", "Mic active (350ms VAD)", "Server STT -> RTX 4090 Qwen3-VL");
    } catch (e: any) {
      addLog("err", "Mic error", String(e?.message || e));
    }
  }, [addLog, executeCommandPipeline, micActive]);

  const pttActiveRef = useRef<boolean>(false);
  const pttChunksRef = useRef<Int16Array[]>([]);
  const pttHandleRef = useRef<any>(null);

  useEffect(() => {
    const isTypingTarget = (t: EventTarget | null) => {
      if (!(t instanceof HTMLElement)) return false;
      const tag = t.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || t.isContentEditable;
    };

    const onKeyDown = async (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || pttActiveRef.current || micActive || inFlightRef.current)
        return;
      if (isTypingTarget(e.target)) return;
      const fm = (window as any).flymy;
      if (!fm?.microphone?.start) return;
      e.preventDefault();
      pttActiveRef.current = true;
      pttChunksRef.current = [];
      setListening(true);
      setStatusText("Hold Space: Listening (English)...");
      try {
        const handle = await fm.microphone.start({
          sampleRate: 16000,
          onChunk: (pcm16: Int16Array) => {
            if (pttActiveRef.current) pttChunksRef.current.push(new Int16Array(pcm16));
          },
          onEnd: () => {
            pttActiveRef.current = false;
            pttHandleRef.current = null;
            setListening(false);
          }
        });
        pttHandleRef.current = handle;
      } catch (err: any) {
        pttActiveRef.current = false;
        setListening(false);
        addLog("err", "PTT mic error", String(err?.message || err));
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !pttActiveRef.current) return;
      e.preventDefault();
      pttActiveRef.current = false;
      setListening(false);
      if (pttHandleRef.current) {
        try {
          pttHandleRef.current.stop();
        } catch {}
        pttHandleRef.current = null;
      }
      const chunks = pttChunksRef.current;
      pttChunksRef.current = [];
      if (chunks.length) {
        const wavB64 = encodePcm16WavBase64(chunks, 16000);
        void executeCommandPipeline({ audioBase64: wavB64 });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [addLog, executeCommandPipeline, micActive]);

  useEffect(() => {
    (window as any).__voiceCursor = {
      feedWavBase64: (audioBase64: string) => executeCommandPipeline({ audioBase64 }),
      runTextCommand: (text: string) => executeCommandPipeline({ text }),
      reconnectHub: () => connectBackend(),
      captureSnapshot: () => captureMacDesktopJpeg(),
      getStatus: () => {
        const notesEl = document.getElementById("macos-notes-editor") as HTMLTextAreaElement | null;
        const calcEl = document.getElementById("macos-calc-display");
        const termEl = document.getElementById("terminal-content");
        const openWindows = Array.from(document.querySelectorAll<HTMLElement>("[data-vc-window]")).map(
          (w) => w.getAttribute("data-vc-window")
        );
        return {
          connState,
          wsReady: wsRef.current?.readyState === WebSocket.OPEN,
          busy,
          lastTranscript,
          lastSay,
          timings,
          lastTraceId,
          lastResult: lastStateRef.current,
          openWindows,
          notesValue: notesEl?.value ?? null,
          calcDisplay: calcEl?.textContent ?? null,
          terminalText: termEl?.textContent?.slice(0, 600) ?? null,
          spotlightOpen: Boolean(document.querySelector(".spotlight"))
        };
      }
    };
  }, [busy, connState, connectBackend, executeCommandPipeline, lastSay, lastTraceId, lastTranscript, timings]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = commandInput.trim();
    if (!cmd || busy) return;
    setLastTranscript(cmd);
    void executeCommandPipeline({ text: cmd });
  };

  const dotClass =
    connState === "ws_live"
      ? "bg-emerald-400"
      : connState === "direct_live"
        ? "bg-emerald-400"
        : connState === "connecting"
          ? "bg-amber-400 animate-pulse"
          : "bg-rose-500";
  const dotGlow =
    connState === "ws_live" || connState === "direct_live" ? "0 0 8px #34d399" : "none";

  return (
    <>
      <div
        id="vc-cursor-layer"
        className="fixed inset-0 pointer-events-none"
        style={{ zIndex: 99999 }}
      >
        {cursor.visible && (
          <div
            className="absolute transition-all duration-170 ease-out"
            style={{
              left: `${(cursor.x / 10).toFixed(2)}%`,
              top: `${(cursor.y / 10).toFixed(2)}%`,
              transform: "translate(-3px, -3px)"
            }}
          >
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              style={{ filter: "drop-shadow(0 0 8px rgba(124,58,237,0.9))" }}
            >
              <path
                d="M4 3L19 11L12.5 13L10 19.5L4 3Z"
                fill="#7c3aed"
                stroke="#ffffff"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
            </svg>
            {cursor.tag && (
              <span
                className={`ml-4 inline-block px-2 py-0.5 rounded-full text-[10px] font-bold tracking-wide bg-violet-600/95 text-white shadow-md whitespace-nowrap ${
                  cursor.y > 860 ? "-translate-y-10" : "-mt-1"
                }`}
              >
                {cursor.tag}
              </span>
            )}
          </div>
        )}

        {ripple && (
          <div
            key={ripple.key}
            className="absolute w-10 h-10 -ml-5 -mt-5 rounded-full border-2 border-emerald-400 bg-violet-500/25 animate-ping"
            style={{
              left: `${(ripple.x / 10).toFixed(2)}%`,
              top: `${(ripple.y / 10).toFixed(2)}%`
            }}
          />
        )}
      </div>

      <div
        id="vc-hud-root"
        className="fixed top-9 left-1/2 -translate-x-1/2 pointer-events-none flex flex-col items-center max-w-[95vw]"
        style={{ zIndex: 99990 }}
      >
        <div className="pointer-events-auto rounded-2xl bg-[#0b1020]/90 backdrop-blur-xl border border-white/15 shadow-2xl px-3 py-2 text-white w-[740px] max-w-[94vw]">
          <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-white/10 flex-wrap">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${dotClass}`}
                style={{ boxShadow: dotGlow }}
              />
              <span className="text-[11px] font-semibold tracking-tight text-white/95 truncate">
                FlyMy.AI GPU · Qwen3-VL-4B-Instruct (open-voice-cursor)
              </span>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-mono">
              <span className="px-1.5 py-0.5 rounded-md bg-sky-500/20 border border-sky-400/25 text-sky-200">
                STT {timings?.sttMs ? `${timings.sttMs}ms` : "low"}
              </span>
              <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/25 text-emerald-200">
                RTX 4090 {timings ? `${timings.gpuMs}ms` : connState === "direct_live" || connState === "ws_live" ? "LIVE" : "..."}
              </span>
              {(timings?.gpuTraceId || timings?.sttTraceId || lastTraceId) && (
                <span
                  title={`Trace ID: ${timings?.gpuTraceId || timings?.sttTraceId || lastTraceId}`}
                  className="px-1.5 py-0.5 rounded-md bg-violet-500/20 border border-violet-400/30 text-violet-200"
                >
                  Trace {(timings?.gpuTraceId || timings?.sttTraceId || lastTraceId || "").slice(0, 10)}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleMic}
              title="Click for Hands-Free VAD or Hold Space to Push-to-Talk"
              className={`px-2.5 py-1 rounded-xl text-xs font-semibold shrink-0 transition cursor-pointer ${
                listening
                  ? "bg-rose-500 text-white animate-pulse"
                  : micActive
                    ? "bg-emerald-500 text-black"
                    : "bg-violet-600 hover:bg-violet-500 text-white"
              }`}
            >
              {listening ? "Listening..." : micActive ? "Mic ON" : "Mic / Hold Space"}
            </button>

            <form onSubmit={handleSubmit} className="flex-1 flex items-center gap-1.5 min-w-0">
              <input
                type="text"
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                placeholder='Say or type: "Open Calculator and compute 7 times 8"'
                className="flex-1 min-w-0 bg-white/10 border border-white/10 focus:border-violet-400 rounded-xl px-2.5 py-1 text-xs text-white placeholder-white/45 outline-none"
              />
              <button
                type="submit"
                disabled={busy || !commandInput.trim()}
                className="px-2.5 py-1 rounded-xl text-xs font-semibold bg-white/15 hover:bg-white/25 disabled:opacity-40 cursor-pointer shrink-0"
              >
                {busy ? "Running..." : "Run"}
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

          <div className="mt-1.5 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1 flex-wrap">
              {DEMO_CHIPS.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setCommandInput(chip.cmd);
                    setLastTranscript(chip.cmd);
                    void executeCommandPipeline({ text: chip.cmd });
                  }}
                  className="px-2 py-0.5 rounded-lg text-[11px] bg-white/8 hover:bg-violet-500/35 border border-white/10 text-white/85 disabled:opacity-40 transition cursor-pointer"
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <div className="text-[11px] font-mono text-emerald-300/95 truncate max-w-[290px]">
              {timings
                ? `${timings.sttMs ? `STT ${timings.sttMs}ms · ` : ""}GPU ${timings.gpuMs}ms · Total ${timings.totalMs}ms`
                : statusText}
            </div>
          </div>

          {drawerOpen && (
            <div className="mt-2 pt-2 border-t border-white/10 max-h-40 overflow-y-auto space-y-1 text-[11px] font-mono">
              <div className="flex items-center justify-between text-white/50 pb-1">
                <span>
                  Status: {statusText} {lastTranscript ? `· Last: "${lastTranscript}"` : ""}
                </span>
                <button
                  type="button"
                  onClick={() => connectBackend()}
                  className="underline hover:text-white cursor-pointer"
                >
                  Reconnect
                </button>
              </div>
              {logs.length === 0 ? (
                <div className="text-white/40">No actions yet.</div>
              ) : (
                logs.map((l) => (
                  <div
                    key={l.id}
                    className={`px-2 py-0.5 rounded ${
                      l.kind === "err"
                        ? "bg-rose-500/20 text-rose-200"
                        : l.kind === "hit"
                          ? "bg-emerald-500/15 text-emerald-200"
                          : "bg-white/5 text-white/80"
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
