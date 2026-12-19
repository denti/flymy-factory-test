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
}

const DEMO_CHIPS = [
  { label: "Notes + Type", cmd: "Open Notes and type hello from FlyMy GPU" },
  { label: "Calc 7 × 8", cmd: "Open Calculator and compute 7 times 8" },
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

const FALLBACK_SYSTEM_PROMPT = `You are macOS Voice Cursor on an RTX 4090 GPU.
Output ONLY plain lines:
ACTION: CLICK x,y | label
ACTION: TYPE x,y | exact text
ACTION: KEY Enter
CONTINUE: yes|no
SAY: crisp 2-5 word status
Use exact (x,y) coordinates from the Visible elements list (0..1000). Emit up to 6 actions in one turn when controls are visible.`;

function parseFallbackActions(rawText: string): {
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
          x: Number(clickM[2]),
          y: Number(clickM[3]),
          label: (clickM[4] || "").trim()
        });
        continue;
      }
      const typeM = body.match(/^TYPE\s+(-?\d+)\s*,\s*(-?\d+)\s*\|\s*(.*)$/i);
      if (typeM) {
        actions.push({
          kind: "TYPE",
          x: Number(typeM[1]),
          y: Number(typeM[2]),
          text: typeM[3]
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

export default function VoiceCursorOverlay() {
  const [connState, setConnState] = useState<"connecting" | "ws_live" | "direct_live" | "offline">(
    "connecting"
  );
  const [statusText, setStatusText] = useState<string>("Connecting Hub WS + RTX 4090...");
  const [commandInput, setCommandInput] = useState<string>("");
  const [lastTranscript, setLastTranscript] = useState<string>("");
  const [lastSay, setLastSay] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [micActive, setMicActive] = useState<boolean>(false);
  const [listening, setListening] = useState<boolean>(false);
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

  const wsRef = useRef<WebSocket | null>(null);
  const httpBaseRef = useRef<string>("");
  const micHandleRef = useRef<any>(null);
  const inFlightRef = useRef<boolean>(false);
  const pendingResolveRef = useRef<((ev: any) => void) | null>(null);
  const pendingRejectRef = useRef<((err: Error) => void) | null>(null);
  const pendingEventsRef = useRef<any[]>([]);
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
    setLogs((prev) => [entry, ...prev].slice(0, 30));
  }, []);

  const moveCursor = useCallback((nx: number, ny: number, tag: string) => {
    setCursor({ x: nx, y: ny, visible: true, tag });
  }, []);

  const triggerRipple = useCallback((nx: number, ny: number) => {
    setRipple({ x: nx, y: ny, key: Date.now() + Math.random() });
  }, []);

  // Connect to persistent WebSocket Hub via window.flymy.connect("hub")
  const connectHub = useCallback(async () => {
    const fm = (window as any).flymy;
    if (!fm?.available) {
      setConnState("offline");
      setStatusText("Local preview mode (open on FlyMy.AI for live GPU)");
      return;
    }

    setConnState("connecting");
    setStatusText("Opening Hub WebSocket...");
    try {
      if (typeof fm.connect === "function") {
        const session = await fm.connect("hub");
        httpBaseRef.current = String(session?.url || "").replace(/\/+$/, "");
        const wsBase = String(session?.ws_url || "").replace(/\/+$/, "");
        if (wsBase) {
          const wsUrl = wsBase.endsWith("/ws") ? wsBase : `${wsBase}/ws`;
          await new Promise<void>((resolve, reject) => {
            const ws = new WebSocket(wsUrl);
            const timer = setTimeout(() => {
              ws.close();
              reject(new Error("WebSocket connect timeout"));
            }, 8000);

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
                  addLog("hit", `RTX 4090 warm (${msg.ms} ms)`, msg.model || "Qwen3-VL-4B");
                  return;
                }
                if (msg.type === "probe_err") {
                  addLog("err", "GPU probe warning", msg.message || "warming up");
                  setStatusText("WS Hub live · GPU warming up...");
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
                if (msg.type === "status" && msg.detail) {
                  setStatusText(msg.detail);
                }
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
              reject(new Error("WebSocket connection failed"));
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
      }
    } catch (err: any) {
      addLog("info", "Hub WS fallback", `${err?.message || err} - using direct GPU route`);
    }

    // Direct fallback probe via window.flymy.call("vision")
    try {
      const t0 = performance.now();
      await fm.call("vision", {
        model: "Qwen/Qwen3-VL-4B-Instruct",
        stream: false,
        max_tokens: 4,
        temperature: 0,
        messages: [{ role: "user", content: "OK" }]
      });
      const ms = Math.round(performance.now() - t0);
      setConnState("direct_live");
      setStatusText(`RTX 4090 Direct LIVE · ${ms}ms`);
      addLog("hit", `RTX 4090 direct ready (${ms} ms)`, "Using direct vision + stt routes");
    } catch (e: any) {
      setConnState("offline");
      setStatusText(`GPU unavailable: ${e?.message || e}`);
      addLog("err", "GPU unavailable", String(e?.message || e));
    }
  }, [addLog]);

  useEffect(() => {
    void connectHub();
    return () => {
      try {
        wsRef.current?.close();
      } catch {}
      try {
        micHandleRef.current?.stop();
      } catch {}
    };
  }, [connectHub]);

  // Send one turn step over WS (or HTTP/direct fallback)
  const sendHubStep = useCallback(
    async (payload: Record<string, any>): Promise<any> => {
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

      // Direct fallback via window.flymy.call
      const fm = (window as any).flymy;
      if (!fm?.available) {
        throw new Error("FlyMy bridge unavailable in offline mode");
      }

      let cmd = String(payload.text || "").trim();
      let sttMs = 0;
      if (payload.type === "voice_turn" && payload.audio_base64) {
        const tStt = performance.now();
        const sttOut = await fm.call("stt", {
          audio_data_url: `data:audio/wav;base64,${payload.audio_base64}`,
          prompt: "Transcribe spoken English macOS command. Output ONLY spoken words or [SILENCE]."
        });
        sttMs = Math.round(performance.now() - tStt);
        cmd = String(sttOut?.text || "").trim();
        setLastTranscript(cmd);
        setCommandInput(cmd);
        if (!cmd || /^\[?silence\]?$/i.test(cmd)) {
          return {
            mode: "direct-fallback",
            transcript: "",
            sttMs,
            uploadMs: 0,
            gpuMs: 0,
            actions: [],
            shouldContinue: false,
            say: "No speech detected",
            raw: ""
          };
        }
      }

      const elemText = (payload.elements || [])
        .slice(0, 40)
        .map((e: any) => `- ${e.label} @ ${e.x},${e.y}`)
        .join("\n");
      const userText = `Command: "${cmd}"\nStep: ${payload.step || 1}/5\nOpen windows: ${
        (payload.open_apps || []).join(", ") || "none"
      }\nPrior steps: ${(payload.history || []).join(" -> ") || "none"}\nVisible elements:\n${elemText}`;

      const tGpu = performance.now();
      const out = await fm.call("vision", {
        model: "Qwen/Qwen3-VL-4B-Instruct",
        stream: false,
        max_tokens: 112,
        temperature: 0,
        messages: [
          { role: "system", content: FALLBACK_SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: userText },
              { type: "image_url", image_url: { url: payload.image_data_url } }
            ]
          }
        ]
      });
      const gpuMs = Math.round(performance.now() - tGpu);
      const raw = out?.choices?.[0]?.message?.content || "";
      const parsed = parseFallbackActions(raw);
      return {
        mode: "direct-fallback",
        transcript: cmd,
        sttMs,
        uploadMs: 0,
        gpuMs,
        actions: parsed.actions,
        shouldContinue: parsed.shouldContinue,
        say: parsed.say,
        raw
      };
    },
    []
  );

  // Full multi-step voice or text command orchestrator (up to 5 visual steps, up to 6 actions/step)
  const executeCommandPipeline = useCallback(
    async ({ text, audioBase64 }: { text?: string; audioBase64?: string }) => {
      if (inFlightRef.current) return null;
      inFlightRef.current = true;
      setBusy(true);

      const tStart = performance.now();
      let resolvedCommand = String(text || "").trim();
      let totalSttMs = 0;
      let totalUploadMs = 0;
      let totalGpuMs = 0;
      let firstActionMs = 0;
      let modeUsed = "ws-hub";
      const history: string[] = [];
      const executedDetails: string[] = [];

      try {
        for (let step = 1; step <= 5; step++) {
          const snap = captureMacDesktopJpeg();
          const isVoiceFirstStep = step === 1 && Boolean(audioBase64);
          setStatusText(
            isVoiceFirstStep
              ? "Transcribing voice (server Whisper)..."
              : `RTX 4090 step ${step}...`
          );

          const res = await sendHubStep({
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
          if (isVoiceFirstStep) {
            resolvedCommand = res.transcript || "";
            totalSttMs = res.sttMs || 0;
            totalUploadMs = res.uploadMs || 0;
            if (!resolvedCommand) {
              setStatusText("No speech detected");
              break;
            }
            setLastTranscript(resolvedCommand);
            setCommandInput(resolvedCommand);
          }

          totalGpuMs += res.gpuMs || 0;
          if (res.say) setLastSay(res.say);

          const actions: OsAction[] = res.actions || [];
          addLog(
            "hit",
            `Step ${step} · GPU ${res.gpuMs}ms (${actions.length} act)`,
            `${res.say || resolvedCommand} [${modeUsed}]`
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
          // Allow React window render/animation before next visual capture
          await new Promise((r) => setTimeout(r, 220));
        }

        const totalMs = Math.round(performance.now() - tStart);
        const summary = {
          command: resolvedCommand,
          sttMs: totalSttMs,
          uploadMs: totalUploadMs,
          gpuMs: totalGpuMs,
          ttfaMs: firstActionMs || totalMs,
          totalMs,
          mode: modeUsed,
          executed: executedDetails
        };
        setTimings({
          sttMs: totalSttMs + totalUploadMs,
          uploadMs: totalUploadMs,
          gpuMs: totalGpuMs,
          totalMs,
          mode: modeUsed
        });
        setStatusText(
          `${lastSay || "Done"} · ${totalSttMs ? `STT ${totalSttMs + totalUploadMs}ms · ` : ""}GPU ${totalGpuMs}ms`
        );
        lastStateRef.current = summary;
        return summary;
      } catch (err: any) {
        const msg = String(err?.message || err);
        setStatusText(`Error: ${msg.slice(0, 64)}`);
        addLog("err", "Execution error", msg);
        lastStateRef.current = { error: msg };
        return { error: msg };
      } finally {
        inFlightRef.current = false;
        setBusy(false);
      }
    },
    [addLog, lastSay, moveCursor, sendHubStep, triggerRipple]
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
      addLog("hit", "Mic active (350ms VAD)", "Audio streams to FlyMy Hub -> Whisper STT -> RTX 4090");
    } catch (e: any) {
      addLog("err", "Mic error", String(e?.message || e));
    }
  }, [addLog, executeCommandPipeline, micActive]);

  const pttActiveRef = useRef<boolean>(false);
  const pttChunksRef = useRef<Int16Array[]>([]);
  const pttHandleRef = useRef<any>(null);

  // Hold Space (Push-to-Talk) when no text input/textarea is focused
  useEffect(() => {
    const isTypingTarget = (t: EventTarget | null) => {
      if (!(t instanceof HTMLElement)) return false;
      const tag = t.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || t.isContentEditable;
    };

    const onKeyDown = async (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || pttActiveRef.current || micActive || inFlightRef.current) return;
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

  // Expose deterministic test/simulation handle on window.__voiceCursor (zero getUserMedia)
  useEffect(() => {
    (window as any).__voiceCursor = {
      feedWavBase64: (audioBase64: string) => executeCommandPipeline({ audioBase64 }),
      runTextCommand: (text: string) => executeCommandPipeline({ text }),
      reconnectHub: () => connectHub(),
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
          lastResult: lastStateRef.current,
          openWindows,
          notesValue: notesEl?.value ?? null,
          calcDisplay: calcEl?.textContent ?? null,
          terminalText: termEl?.textContent?.slice(0, 600) ?? null,
          spotlightOpen: Boolean(document.querySelector(".spotlight"))
        };
      }
    };
  }, [busy, connState, connectHub, executeCommandPipeline, lastSay, lastTranscript, timings]);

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
        ? "bg-sky-400"
        : connState === "connecting"
          ? "bg-amber-400 animate-pulse"
          : "bg-rose-500";
  const dotGlow =
    connState === "ws_live"
      ? "0 0 8px #34d399"
      : connState === "direct_live"
        ? "0 0 8px #38bdf8"
        : "none";

  return (
    <>
      {/* Animated SkyDive Cursor + Click Ripple Layer (pointer-events: none ALWAYS!) */}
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
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" style={{ filter: "drop-shadow(0 0 8px rgba(124,58,237,0.9))" }}>
              <path
                d="M4 3L19 11L12.5 13L10 19.5L4 3Z"
                fill="#7c3aed"
                stroke="#ffffff"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
            </svg>
            {cursor.tag && (
              <span className="ml-4 -mt-1 inline-block px-2 py-0.5 rounded-full text-[10px] font-bold tracking-wide bg-violet-600/95 text-white shadow-md whitespace-nowrap">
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

      {/* Floating SkyDive Voice Cursor HUD Pill (top-center below macOS Menu Bar) */}
      <div
        id="vc-hud-root"
        className="fixed top-9 left-1/2 -translate-x-1/2 pointer-events-none flex flex-col items-center max-w-[95vw]"
        style={{ zIndex: 99990 }}
      >
        <div className="pointer-events-auto rounded-2xl bg-[#0b1020]/88 backdrop-blur-xl border border-white/15 shadow-2xl px-3 py-2 text-white w-[680px] max-w-[94vw]">
          {/* Top row: status + mic + command input */}
          <div className="flex items-center gap-2">
            <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${dotClass}`} style={{ boxShadow: dotGlow }} />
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

          {/* Second row: 1-click demo chips + live telemetry */}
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

            <div className="text-[11px] font-mono text-emerald-300/95 truncate max-w-[260px]">
              {timings
                ? `${timings.sttMs ? `STT ${timings.sttMs}ms · ` : ""}GPU ${timings.gpuMs}ms · Total ${timings.totalMs}ms`
                : statusText}
            </div>
          </div>

          {/* Collapsible Action Log Drawer */}
          {drawerOpen && (
            <div className="mt-2 pt-2 border-t border-white/10 max-h-40 overflow-y-auto space-y-1 text-[11px] font-mono">
              <div className="flex items-center justify-between text-white/50 pb-1">
                <span>
                  Status: {statusText} {lastTranscript ? `· Last: "${lastTranscript}"` : ""}
                </span>
                <button
                  type="button"
                  onClick={() => connectHub()}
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
