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
  vlmMs: number;
  vlmTurns: number;
  totalMs: number;
  traceId: string | null;
}

const DEMO_CHIPS = [
  { label: "Notes + Type", cmd: "Open Notes and type Hello from Cloud VLM" },
  { label: "Calc 7 × 8", cmd: "Open calculator and compute seven times eight" },
  { label: "Terminal ls", cmd: "Open Terminal and run ls" },
  { label: "Open Safari", cmd: "Open Safari" },
  { label: "Spotlight", cmd: "Open Spotlight" },
  { label: "Close Window", cmd: "Close the current window" }
];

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

async function callFlyMyRoute(
  name: string,
  input: Record<string, any>
): Promise<{ output: any; traceId: string | null }> {
  const fm = (window as any).flymy;
  if (!fm?.available) {
    throw new Error("Open this app on FlyMy.AI for live Cloud VLM calls");
  }
  if (typeof fm.callWithMeta === "function") {
    const res = await fm.callWithMeta(name, input);
    return {
      output: res?.output ?? res,
      traceId: res?.traceId ?? res?.trace_id ?? null
    };
  }
  const output = await fm.call(name, input);
  return { output, traceId: null };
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
    const x = item.x != null && Number.isFinite(Number(item.x)) ? Math.max(0, Math.min(1000, Math.round(Number(item.x)))) : null;
    const y = item.y != null && Number.isFinite(Number(item.y)) ? Math.max(0, Math.min(1000, Math.round(Number(item.y)))) : null;
    return {
      kind: "TYPE",
      x,
      y,
      text: String(item.text ?? "")
    };
  }
  if (act === "key" || act === "press") {
    return {
      kind: "KEY",
      key: String(item.key || item.text || "Enter").trim()
    };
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
    return { actions: [], shouldContinue: false, reason: cleaned.slice(0, 60) || "Unparseable response" };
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
  const [connState, setConnState] = useState<"live" | "offline">("live");
  const [statusText, setStatusText] = useState<string>("Instant · Zero GPU · Ready");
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

  const micHandleRef = useRef<any>(null);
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

  useEffect(() => {
    const fm = (window as any).flymy;
    if (fm?.available) {
      setConnState("live");
      setStatusText("Instant · Zero GPU · Ready");
      addLog("hit", "Cloud VLM Ready (0ms cold start)", "gemini-3.8-flash · thinking_level=low · server STT");
    } else {
      setConnState("offline");
      setStatusText("Local preview (open on FlyMy.AI for live Cloud VLM)");
    }
    return () => {
      try {
        micHandleRef.current?.stop();
      } catch {}
    };
  }, [addLog]);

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

      let sttMs = 0;
      let totalVlmMs = 0;
      let vlmTurns = 0;
      let firstActionMs = 0;
      let finalReason = "";
      let latestTraceId: string | null = null;
      const traceIds: string[] = [];
      const vlmStepMs: number[] = [];
      const history: string[] = [];
      const executedDetails: string[] = [];
      const rawSteps: string[] = [];

      try {
        // Step 0: Server-side English STT via Cloud VLM (thinking_level: low, zero client WASM/ONNX)
        if (audioBase64) {
          setStatusText("Transcribing English voice (Cloud STT)...");
          const tStt = performance.now();
          const sttRes = await callFlyMyRoute("stt", {
            audio_data_url: `data:audio/wav;base64,${audioBase64}`,
            prompt:
              "Transcribe this English macOS voice command verbatim. Output ONLY the spoken words or [SILENCE]."
          });
          sttMs = Math.round(performance.now() - tStt);
          if (sttRes.traceId) {
            latestTraceId = sttRes.traceId;
            traceIds.push(sttRes.traceId);
            setLastTraceId(sttRes.traceId);
          }
          resolvedCommand = String(sttRes.output?.text || "")
            .replace(/^["']|["']$/g, "")
            .trim();
          setLastTranscript(resolvedCommand);
          setCommandInput(resolvedCommand);
          addLog(
            "hit",
            `Cloud STT · ${sttMs}ms`,
            `"${resolvedCommand}"${sttRes.traceId ? ` · trace ${sttRes.traceId.slice(0, 12)}` : ""}`
          );
          if (!resolvedCommand || /^\[?silence\]?$/i.test(resolvedCommand)) {
            const totalMs = Math.round(performance.now() - tStart);
            setStatusText(`No speech detected · STT ${sttMs}ms`);
            const emptySummary = {
              command: "",
              sttMs,
              vlmMs: 0,
              vlmTurns: 0,
              vlmStepMs: [],
              totalMs,
              traceId: latestTraceId,
              traceIds,
              mode: "cloud-vlm",
              say: "No speech detected",
              executed: [],
              rawSteps: []
            };
            lastStateRef.current = emptySummary;
            return emptySummary;
          }
        }

        const MAX_STEPS = 8;
        for (let step = 1; step <= MAX_STEPS; step++) {
          const snap = captureMacDesktopJpeg();
          const calcDisp = document.getElementById("macos-calc-display")?.textContent?.trim() || "";
          const calcExpr = document.getElementById("macos-calc-expr")?.textContent?.trim() || "";
          const notesVal =
            (document.getElementById("macos-notes-editor") as HTMLTextAreaElement | null)?.value || "";

          const elemText = snap.elements
            .slice(0, 42)
            .map((e) => `- ${e.label} @ ${e.x},${e.y}`)
            .join("\n");

          const stateNotes: string[] = [];
          if (snap.openApps.includes("Calculator")) {
            stateNotes.push(`Calculator display="${calcDisp}" expr="${calcExpr}"`);
          }
          if (snap.openApps.includes("Notes")) {
            stateNotes.push(`Notes text=${JSON.stringify(notesVal.slice(0, 120))}`);
          }

          const prompt = [
            `User voice command: "${resolvedCommand}"`,
            `Step: ${step}/${MAX_STEPS}`,
            `Open windows: ${snap.openApps.join(", ") || "none"}`,
            stateNotes.length ? `App state: ${stateNotes.join(" | ")}` : "",
            `Prior completed steps: ${history.length ? history.join(" -> ") : "none"}`,
            `Visible interactive elements (label @ x,y in 0..1000):`,
            elemText || "(none)",
            `Return ONLY the strict single-action JSON object for the next step.`
          ]
            .filter(Boolean)
            .join("\n");

          setStatusText(`Cloud VLM step ${step}...`);
          const tVlm = performance.now();
          let visionRes: { output: any; traceId: string | null } | null = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              visionRes = await callFlyMyRoute("vision", {
                image_data_url: snap.jpegDataUrl,
                prompt
              });
              break;
            } catch (err: any) {
              const msg = String(err?.message || err);
              if (attempt === 0 && /429|502|503|504|timeout/i.test(msg)) {
                await new Promise((r) => setTimeout(r, 700));
                continue;
              }
              throw err;
            }
          }
          const stepVlmMs = Math.round(performance.now() - tVlm);
          totalVlmMs += stepVlmMs;
          vlmTurns += 1;
          vlmStepMs.push(stepVlmMs);

          if (visionRes?.traceId) {
            latestTraceId = visionRes.traceId;
            traceIds.push(visionRes.traceId);
            setLastTraceId(visionRes.traceId);
          }

          const rawText = String(visionRes?.output?.text || "");
          rawSteps.push(rawText);
          const parsed = parseVlmJsonResponse(rawText);

          if (parsed.reason) {
            finalReason = parsed.reason;
            setLastSay(parsed.reason);
          }

          addLog(
            "hit",
            `VLM Step ${step} · ${stepVlmMs}ms`,
            `${parsed.reason || resolvedCommand}${visionRes?.traceId ? ` · trace ${visionRes.traceId.slice(0, 12)}` : ""}`
          );

          if (!parsed.actions.length) break;

          let sawDone = false;
          for (const act of parsed.actions) {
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
            await new Promise((r) => setTimeout(r, 110));
          }

          if (sawDone || !parsed.shouldContinue) break;
          await new Promise((r) => setTimeout(r, 200));
        }

        const totalMs = Math.round(performance.now() - tStart);
        const summary = {
          command: resolvedCommand,
          sttMs,
          vlmMs: totalVlmMs,
          vlmTurns,
          vlmStepMs,
          ttfaMs: firstActionMs || totalMs,
          totalMs,
          traceId: latestTraceId,
          traceIds,
          mode: "cloud-vlm",
          say: finalReason,
          executed: executedDetails,
          rawSteps
        };
        setTimings({
          sttMs,
          vlmMs: totalVlmMs,
          vlmTurns,
          totalMs,
          traceId: latestTraceId
        });
        setStatusText(
          `${finalReason || "Done"} · ${sttMs ? `STT ${sttMs}ms · ` : ""}VLM ${totalVlmMs}ms`
        );
        lastStateRef.current = summary;
        return summary;
      } catch (err: any) {
        const msg = String(err?.message || err);
        setStatusText(`Error: ${msg.slice(0, 64)}`);
        addLog("err", "Cloud VLM error", msg);
        lastStateRef.current = { error: msg, traceId: latestTraceId };
        return { error: msg, traceId: latestTraceId };
      } finally {
        inFlightRef.current = false;
        setBusy(false);
      }
    },
    [addLog, moveCursor, triggerRipple]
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
      addLog("hit", "Mic active (350ms VAD)", "Server Cloud STT -> gemini-3.8-flash");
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
          busy,
          lastTranscript,
          lastSay,
          lastTraceId,
          timings,
          lastResult: lastStateRef.current,
          openWindows,
          notesValue: notesEl?.value ?? null,
          calcDisplay: calcEl?.textContent ?? null,
          terminalText: termEl?.textContent?.slice(0, 600) ?? null,
          spotlightOpen: Boolean(document.querySelector(".spotlight"))
        };
      }
    };
  }, [busy, connState, executeCommandPipeline, lastSay, lastTraceId, lastTranscript, timings]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = commandInput.trim();
    if (!cmd || busy) return;
    setLastTranscript(cmd);
    void executeCommandPipeline({ text: cmd });
  };

  const dotClass = connState === "live" ? "bg-emerald-400" : "bg-rose-500";
  const dotGlow = connState === "live" ? "0 0 8px #34d399" : "none";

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
              style={{ filter: "drop-shadow(0 0 8px rgba(14,165,233,0.95))" }}
            >
              <path
                d="M4 3L19 11L12.5 13L10 19.5L4 3Z"
                fill="#0ea5e9"
                stroke="#ffffff"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
            </svg>
            {cursor.tag && (
              <span
                className={`ml-4 inline-block px-2 py-0.5 rounded-full text-[10px] font-bold tracking-wide bg-sky-600/95 text-white shadow-md whitespace-nowrap ${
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
            className="absolute w-10 h-10 -ml-5 -mt-5 rounded-full border-2 border-emerald-400 bg-sky-500/25 animate-ping"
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
        <div className="pointer-events-auto rounded-2xl bg-[#0b1020]/90 backdrop-blur-xl border border-sky-400/25 shadow-2xl px-3 py-2 text-white w-[740px] max-w-[94vw]">
          {/* Cloud Provider VLM Badge + Live Telemetry Header */}
          <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-white/10 text-[11px]">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`}
                style={{ boxShadow: dotGlow }}
              />
              <span className="font-semibold text-sky-300 truncate">
                macOS Voice Cursor · Cloud VLM + NVIDIA Chromium (:8001)
              </span>
            </div>
            <div className="flex items-center gap-1.5 font-mono shrink-0 text-[10px]">
              <span className="px-1.5 py-0.5 rounded bg-white/8 text-emerald-300 border border-white/10">
                STT {timings?.sttMs ? `${timings.sttMs}ms` : "--"}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-white/8 text-sky-300 border border-white/10">
                VLM {timings?.vlmMs ? `${timings.vlmMs}ms` : "--"}
              </span>
              {lastTraceId && (
                <span
                  title={`FlyMy.AI Trace ID: ${lastTraceId}`}
                  className="px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-200 border border-violet-400/25 select-all"
                >
                  Trace {lastTraceId.slice(0, 10)}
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
                    : "bg-sky-600 hover:bg-sky-500 text-white"
              }`}
            >
              {listening ? "Listening..." : micActive ? "Mic ON" : "Mic / Hold Space"}
            </button>

            <form onSubmit={handleSubmit} className="flex-1 flex items-center gap-1.5 min-w-0">
              <input
                type="text"
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                placeholder='Say or type: "Open Notes and type Hello from Cloud VLM"'
                className="flex-1 min-w-0 bg-white/10 border border-white/10 focus:border-sky-400 rounded-xl px-2.5 py-1 text-xs text-white placeholder-white/45 outline-none"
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
                  className="px-2 py-0.5 rounded-lg text-[11px] bg-white/8 hover:bg-sky-500/35 border border-white/10 text-white/85 disabled:opacity-40 transition cursor-pointer"
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <div className="text-[11px] font-mono text-emerald-300/95 truncate max-w-[260px]">
              {statusText}
            </div>
          </div>

          {drawerOpen && (
            <div className="mt-2 pt-2 border-t border-white/10 max-h-40 overflow-y-auto space-y-1 text-[11px] font-mono">
              <div className="flex items-center justify-between text-white/50 pb-1">
                <span>
                  {lastTranscript ? `Last: "${lastTranscript}"` : "Ready"}
                  {lastTraceId ? ` · trace=${lastTraceId}` : ""}
                </span>
                <span>Zero GPU · thinking_level=low</span>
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
