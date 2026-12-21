import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { captureMacDesktopJpeg } from "./desktopSnapshot";
import { executeOsAction, type OsAction } from "./osActionEngine";
import { mergeNocaDesktopHooks, nocaDesktopStore } from "./nocaDesktopStore";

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

interface StreamMetrics {
  generationId: number;
  noteId: string;
  status: "streaming" | "completed" | "cancelled" | "error";
  ttftMs: number | null;
  totalMs: number;
  deltaCount: number;
  tokensPerSec: number;
  readCount: number;
  firstDeltaReadIndex: number | null;
  doneReadIndex: number | null;
  previewText: string;
  error?: string;
}

interface RelayEventRecord {
  seq: number;
  ts: number;
  type: "delta" | "done" | "abort" | "error";
  readIndex: number;
  genId: number;
  noteId: string;
  content?: string;
  reason?: string;
}

interface AssessorState {
  busy: boolean;
  verdict: string | null;
  summary: string | null;
  controlsStatus: string | null;
  evidenceCited: string[];
  recommendedNextAction: string | null;
  traceId: string | null;
  ms: number | null;
  error: string | null;
  raw: any;
}

interface GpuPowerState {
  state: "parked" | "warming" | "live" | "offline" | "error";
  label: string;
  phase: string | null;
  retryAfter: number | null;
  raw: any;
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

const NOCA_CONTROLS = [
  { id: "authority", short: "1. Separation of Authority", key: "separation_of_authority" },
  { id: "observation", short: "2. Observation Binding", key: "observation_bound_actions" },
  { id: "approval", short: "3. Exact-Call Approval", key: "exact_call_approvals" },
  { id: "reconcile", short: "4. Reconciliation", key: "reconciliation_not_replay" },
  { id: "evidence", short: "5. Evidence-Gated Completion", key: "evidence_gated_completion" }
];

const DEMO_CHIPS = [
  { label: "Stream -> Notes A", kind: "stream" as const, noteId: "notes-a", prompt: "Count from one to ten in words" },
  { label: "Stream -> Notes B", kind: "stream" as const, noteId: "notes-b", prompt: "List five planets in one short line" },
  { label: "Calc 7 x 8", kind: "cmd" as const, cmd: "Open Calculator and compute 7 times 8" },
  { label: "Terminal ls", kind: "cmd" as const, cmd: "Open Terminal and run ls" }
];

const SYSTEM_PROMPT = `You are NVIDIA NOCA macOS Voice Cursor running live on an RTX 4090 GPU.
You see the live macOS desktop screenshot (normalized 0..1000 coordinates, origin top-left) AND a list of visible interactive elements with exact center coordinates (x,y).
Execute the user's English command accurately and fast.
You may emit 1 to 6 sequential ACTION lines in ONE response when all targets are already visible.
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
- To open an app (Notes, Calculator, Terminal, Safari, FaceTime, Launchpad), CLICK its Dock icon unless already in Open windows.
- Once Notes is open and the user asked to type text, emit ONE line: ACTION: TYPE x,y | <exact text> at "Notes editor", and set CONTINUE: no.
- Once Calculator is open and the user asked to compute math, click keys in STRICT INFIX MATH ORDER: first digits, operator, second digits, Calc =.
- Once Terminal is open, emit ACTION: TYPE x,y | <command> at "Terminal command input" followed by ACTION: KEY Enter, and set CONTINUE: no.
- Never repeat an action already done in Prior steps.`;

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

function mapGpuPowerState(res: any): GpuPowerState {
  const rawState = String(res?.state || res?.status || "off").toLowerCase();
  const phase = res?.phase ? String(res.phase) : null;
  const retryAfter =
    typeof res?.retry_after_seconds === "number" ? res.retry_after_seconds : null;

  if (rawState === "live" || rawState === "ready" || rawState === "running") {
    return { state: "live", label: "RTX 4090 LIVE", phase, retryAfter, raw: res };
  }
  if (rawState === "waking" || rawState === "starting" || rawState === "provisioning" || rawState === "warming") {
    const detail = phase ? ` (${phase})` : "";
    return { state: "warming", label: `Warming${detail}`, phase, retryAfter, raw: res };
  }
  return { state: "parked", label: "Parked $0/h", phase, retryAfter, raw: res };
}

export default function VoiceCursorOverlay() {
  const notesSnap = useSyncExternalStore(
    (cb) => nocaDesktopStore.subscribe(cb),
    () => nocaDesktopStore.getSnapshot()
  );

  const [gpuPower, setGpuPower] = useState<GpuPowerState>({
    state: "parked",
    label: "Parked $0/h",
    phase: null,
    retryAfter: null,
    raw: null
  });
  const [waking, setWaking] = useState<boolean>(false);
  const [statusText, setStatusText] = useState<string>("GPU Parked ($0/h) · Ready");
  const [commandInput, setCommandInput] = useState<string>("");
  const [lastTranscript, setLastTranscript] = useState<string>("");
  const [lastSay, setLastSay] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [streaming, setStreaming] = useState<boolean>(false);
  const [micActive, setMicActive] = useState<boolean>(false);
  const [listening, setListening] = useState<boolean>(false);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [timings, setTimings] = useState<TurnTimings | null>(null);
  const [lastTraceId, setLastTraceId] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [streamMetrics, setStreamMetrics] = useState<StreamMetrics | null>(null);
  const [assessor, setAssessor] = useState<AssessorState>({
    busy: false,
    verdict: null,
    summary: null,
    controlsStatus: null,
    evidenceCited: [],
    recommendedNextAction: null,
    traceId: null,
    ms: null,
    error: null,
    raw: null
  });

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
  const streamHistoryRef = useRef<any[]>([]);
  const relaySeqRef = useRef<number>(0);

  const activeStreamRef = useRef<{
    controller: AbortController;
    genId: number;
    noteId: string;
    cancelled: boolean;
  } | null>(null);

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

  // Read-only GPU power status check (NEVER wakes the GPU on mount)
  const checkGpuStatus = useCallback(async () => {
    const fm = (window as any).flymy;
    if (!fm?.available || typeof fm.resourceStatus !== "function") {
      const next: GpuPowerState = {
        state: "offline",
        label: "Parked $0/h (Preview)",
        phase: null,
        retryAfter: null,
        raw: null
      };
      setGpuPower(next);
      return next;
    }

    let lastErr: any = null;
    // Try "vllm" first per NOCA contract, then fallback to route name "vision" if route-scoped
    for (const key of ["vllm", "vision"]) {
      try {
        const res = await fm.resourceStatus(key);
        const mapped = mapGpuPowerState(res);
        setGpuPower(mapped);
        setStatusText(
          mapped.state === "live"
            ? "RTX 4090 LIVE · Ready for SSE"
            : mapped.state === "warming"
              ? `GPU ${mapped.label}`
              : "GPU Parked ($0/h) · Click Wake GPU when ready"
        );
        return mapped;
      } catch (err: any) {
        lastErr = err;
        const msg = String(err?.code || err?.message || err);
        if (/not_found|unknown_route|unknown_call|404/i.test(msg)) {
          continue;
        }
        break;
      }
    }

    const errMsg = String(lastErr?.code || lastErr?.message || "status unavailable");
    const fallback: GpuPowerState = {
      state: "parked",
      label: "Parked $0/h",
      phase: errMsg,
      retryAfter: null,
      raw: { error: errMsg }
    };
    setGpuPower(fallback);
    addLog("info", "GPU status", errMsg);
    return fallback;
  }, [addLog]);

  // Explicit operator Wake GPU action (never called automatically)
  const wakeGpu = useCallback(async () => {
    const fm = (window as any).flymy;
    if (!fm?.available || typeof fm.wake !== "function") {
      addLog("err", "Wake unavailable", "FlyMy bridge not detected");
      return { ok: false, error: "bridge_unavailable" };
    }
    setWaking(true);
    setStatusText("Sending explicit wake request...");
    let lastErr: any = null;
    try {
      for (const key of ["vllm", "vision"]) {
        try {
          const res = await fm.wake(key, {
            idempotencyKey: `noca-wake-${Math.floor(Date.now() / 15000)}`
          });
          const mapped = mapGpuPowerState(res);
          setGpuPower(mapped);
          addLog("hit", `Wake GPU (${key})`, `state=${res?.state || mapped.state} phase=${res?.phase || "ok"}`);
          setStatusText(`GPU ${mapped.label}`);
          return { ok: true, key, result: res, power: mapped };
        } catch (err: any) {
          lastErr = err;
          const msg = String(err?.code || err?.message || err);
          if (/not_found|unknown_route|unknown_call|404/i.test(msg)) {
            continue;
          }
          throw err;
        }
      }
      throw lastErr || new Error("Wake route unavailable");
    } catch (err: any) {
      const msg = String(err?.code || err?.message || err);
      if (err?.traceId) setLastTraceId(String(err.traceId));
      addLog("err", "Wake GPU failed", msg);
      setStatusText(`Wake error: ${msg.slice(0, 64)}`);
      return { ok: false, code: err?.code || null, error: msg, traceId: err?.traceId || null };
    } finally {
      setWaking(false);
    }
  }, [addLog]);

  // Abort active SSE stream immediately
  const abortStream = useCallback(
    (reason = "manual_abort") => {
      const cur = activeStreamRef.current;
      if (!cur) return { aborted: false };
      cur.cancelled = true;
      nocaDesktopStore.cancelGeneration(cur.genId);
      try {
        cur.controller.abort(reason);
      } catch {}
      activeStreamRef.current = null;
      setStreaming(false);
      setStreamMetrics((prev) =>
        prev && prev.generationId === cur.genId ? { ...prev, status: "cancelled" } : prev
      );
      addLog("info", `Stream #${cur.genId} cancelled`, `${cur.noteId} (${reason})`);
      return { aborted: true, genId: cur.genId, noteId: cur.noteId, reason };
    },
    [addLog]
  );

  // Immediately abort in-flight SSE stream if Notes focus switches away (C148 guarantee)
  useEffect(() => {
    const unsub = nocaDesktopStore.onFocusSwitch((prevNoteId, nextNoteId) => {
      const cur = activeStreamRef.current;
      if (cur && cur.noteId === prevNoteId && prevNoteId !== nextNoteId) {
        cur.cancelled = true;
        nocaDesktopStore.cancelGeneration(cur.genId);
        try {
          cur.controller.abort("focus_switched");
        } catch {}
        activeStreamRef.current = null;
        setStreaming(false);
        setStreamMetrics((prev) =>
          prev && prev.generationId === cur.genId ? { ...prev, status: "cancelled" } : prev
        );
        addLog("hit", `Focus switch -> abort #${cur.genId}`, `${prevNoteId} -> ${nextNoteId} (zero bleed)`);
      }
    });
    return unsub;
  }, [addLog]);

  // Initial read-only GPU power check on mount (no wake, no vision probe)
  useEffect(() => {
    void checkGpuStatus();
    return () => {
      try {
        activeStreamRef.current?.controller.abort("unmount");
      } catch {}
      try {
        micHandleRef.current?.stop();
      } catch {}
    };
  }, [checkGpuStatus]);

  // True browser SSE streaming via window.flymy.connect("vision_stream")
  const streamViaVisionSse = useCallback(
    async (opts?: {
      noteId?: string;
      prompt?: string;
      messages?: Array<{ role: string; content: any }>;
      maxTokens?: number;
      clearFirst?: boolean;
      targetNotes?: boolean;
      onDelta?: (delta: string, meta: { deltaCount: number; genId: number; noteId: string; readCount: number; text: string }) => void;
    }) => {
      const fm = (window as any).flymy;
      if (!fm?.available || typeof fm.connect !== "function") {
        const errRes = { ok: false, error: "FlyMy connect bridge unavailable" };
        addLog("err", "SSE unavailable", errRes.error);
        return errRes;
      }

      const targetNotes = opts?.targetNotes !== false;
      const targetNoteId = opts?.noteId || nocaDesktopStore.getSnapshot().activeNoteId || "notes-a";
      const clearFirst = opts?.clearFirst !== false;
      const maxTokens = typeof opts?.maxTokens === "number" ? opts.maxTokens : 96;
      const promptText =
        opts?.prompt ||
        commandInput.trim() ||
        "Count from one to ten in words";
      const messages = opts?.messages || [{ role: "user", content: promptText }];

      // Cancel any prior in-flight stream before starting new generation
      if (activeStreamRef.current) {
        abortStream("superseded_by_new_stream");
      }

      const genId = nocaDesktopStore.startNoteGeneration(targetNoteId, {
        clear: clearFirst && targetNotes,
        focus: true
      });
      const abortController = new AbortController();
      const streamCtx = {
        controller: abortController,
        genId,
        noteId: targetNoteId,
        cancelled: false
      };
      activeStreamRef.current = streamCtx;

      const tStart = performance.now();
      let ttftMs: number | null = null;
      let deltaCount = 0;
      let readCount = 0;
      let firstDeltaReadIndex: number | null = null;
      let doneReadIndex: number | null = null;
      let sawDone = false;
      let accumulated = "";
      let httpStatus = 0;
      let contentType = "";
      let connExpiresAt: string | null = null;
      const relayEvents: RelayEventRecord[] = [];

      setStreaming(true);
      setStatusText(`SSE gen #${genId} -> ${targetNoteId} connecting...`);
      setStreamMetrics({
        generationId: genId,
        noteId: targetNoteId,
        status: "streaming",
        ttftMs: null,
        totalMs: 0,
        deltaCount: 0,
        tokensPerSec: 0,
        readCount: 0,
        firstDeltaReadIndex: null,
        doneReadIndex: null,
        previewText: ""
      });

      try {
        const conn = await fm.connect("vision_stream");
        if (abortController.signal.aborted || streamCtx.cancelled) {
          throw new DOMException("Aborted before fetch", "AbortError");
        }
        const baseUrl = String(conn?.url || "").replace(/\/+$/, "");
        if (!baseUrl) {
          throw new Error("vision_stream connect returned no relay url");
        }
        connExpiresAt = conn?.expires_at ? String(conn.expires_at) : null;

        const endpointUrl = baseUrl.endsWith("/v1/chat/completions")
          ? baseUrl
          : `${baseUrl}/v1/chat/completions`;

        const resp = await fetch(endpointUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream"
          },
          body: JSON.stringify({
            model: MODEL_ID,
            stream: true,
            temperature: 0,
            max_tokens: maxTokens,
            messages
          }),
          signal: abortController.signal
        });

        httpStatus = resp.status;
        contentType = resp.headers.get("content-type") || "";
        const respTrace = resp.headers.get("x-flymy-trace-id");
        if (respTrace) setLastTraceId(respTrace);

        if (!resp.ok || !resp.body) {
          const errBody = await resp.text().catch(() => "");
          throw new Error(`SSE HTTP ${resp.status}: ${errBody.slice(0, 180)}`);
        }

        setGpuPower((prev) =>
          prev.state === "live" ? prev : { ...prev, state: "live", label: "RTX 4090 LIVE" }
        );

        const reader = resp.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let lineBuf = "";

        const processLine = (rawLine: string): boolean => {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) return false;
          const payload = line.slice(5).trim();
          if (!payload) return false;
          if (payload === "[DONE]") {
            sawDone = true;
            doneReadIndex = readCount;
            relayEvents.push({
              seq: ++relaySeqRef.current,
              ts: Date.now(),
              type: "done",
              readIndex: readCount,
              genId,
              noteId: targetNoteId
            });
            return true;
          }
          if (abortController.signal.aborted || streamCtx.cancelled) {
            return true;
          }
          try {
            const parsed = JSON.parse(payload);
            const delta = parsed?.choices?.[0]?.delta?.content;
            if (typeof delta === "string" && delta.length > 0) {
              if (abortController.signal.aborted || streamCtx.cancelled) {
                return true;
              }
              const now = performance.now();
              if (ttftMs === null) {
                ttftMs = Math.round(now - tStart);
                firstDeltaReadIndex = readCount;
              }
              deltaCount += 1;
              accumulated += delta;
              const elapsedSec = Math.max(0.001, (now - tStart) / 1000);
              const tps = Number((deltaCount / elapsedSec).toFixed(1));

              relayEvents.push({
                seq: ++relaySeqRef.current,
                ts: Date.now(),
                type: "delta",
                readIndex: readCount,
                genId,
                noteId: targetNoteId,
                content: delta
              });

              if (targetNotes) {
                nocaDesktopStore.appendStreamToken(targetNoteId, genId, delta);
              }

              setStreamMetrics({
                generationId: genId,
                noteId: targetNoteId,
                status: "streaming",
                ttftMs,
                totalMs: Math.round(now - tStart),
                deltaCount,
                tokensPerSec: tps,
                readCount,
                firstDeltaReadIndex,
                doneReadIndex,
                previewText: accumulated
              });

              if (typeof opts?.onDelta === "function") {
                opts.onDelta(delta, {
                  deltaCount,
                  genId,
                  noteId: targetNoteId,
                  readCount,
                  text: accumulated
                });
              }
            }
          } catch {
            // Ignore malformed non-JSON comment/keepalive chunk
          }
          return false;
        };

        while (true) {
          if (abortController.signal.aborted || streamCtx.cancelled) {
            try {
              await reader.cancel("cancelled");
            } catch {}
            break;
          }
          const { value, done } = await reader.read();
          if (done) break;
          if (abortController.signal.aborted || streamCtx.cancelled) {
            try {
              await reader.cancel("cancelled");
            } catch {}
            break;
          }
          readCount += 1;
          lineBuf += decoder.decode(value, { stream: true });
          const lines = lineBuf.split(/\r?\n/);
          lineBuf = lines.pop() ?? "";
          let hitStop = false;
          for (const ln of lines) {
            if (processLine(ln)) {
              hitStop = true;
              break;
            }
          }
          if (hitStop) {
            try {
              await reader.cancel("done_or_aborted");
            } catch {}
            break;
          }
        }

        if (lineBuf.trim() && !sawDone && !abortController.signal.aborted && !streamCtx.cancelled) {
          processLine(lineBuf);
        }

        const totalMs = Math.round(performance.now() - tStart);
        const tokensPerSec = Number((deltaCount / Math.max(0.001, totalMs / 1000)).toFixed(1));
        const wasCancelled =
          abortController.signal.aborted ||
          streamCtx.cancelled ||
          !nocaDesktopStore.isGenerationActive(targetNoteId, genId);

        let completed = false;
        if (wasCancelled) {
          nocaDesktopStore.cancelGeneration(genId);
          relayEvents.push({
            seq: ++relaySeqRef.current,
            ts: Date.now(),
            type: "abort",
            readIndex: readCount,
            genId,
            noteId: targetNoteId,
            reason: String(abortController.signal.reason || "cancelled")
          });
        } else {
          completed = nocaDesktopStore.completeGeneration(targetNoteId, genId);
        }

        const finalMetrics: StreamMetrics = {
          generationId: genId,
          noteId: targetNoteId,
          status: wasCancelled ? "cancelled" : "completed",
          ttftMs,
          totalMs,
          deltaCount,
          tokensPerSec,
          readCount,
          firstDeltaReadIndex,
          doneReadIndex,
          previewText: accumulated
        };
        if (activeStreamRef.current?.genId === genId) {
          activeStreamRef.current = null;
          setStreaming(false);
        }
        setStreamMetrics(finalMetrics);
        setStatusText(
          wasCancelled
            ? `SSE #${genId} cancelled (${deltaCount} deltas)`
            : `SSE #${genId} done · TTFT ${ttftMs ?? 0}ms · ${deltaCount} deltas · ${tokensPerSec} d/s`
        );
        addLog(
          wasCancelled ? "info" : "hit",
          `SSE #${genId} ${wasCancelled ? "cancelled" : "done"} (${targetNoteId})`,
          `TTFT ${ttftMs ?? "-"}ms · total ${totalMs}ms · ${deltaCount} deltas · ${tokensPerSec} d/s`
        );

        const summary = {
          ok: !wasCancelled && httpStatus === 200,
          status: httpStatus,
          contentType,
          generationId: genId,
          noteId: targetNoteId,
          cancelled: wasCancelled,
          completed,
          sawDone,
          ttftMs,
          totalMs,
          deltaCount,
          tokensPerSec,
          readCount,
          firstDeltaReadIndex,
          doneReadIndex,
          firstDeltaBeforeDone:
            firstDeltaReadIndex !== null &&
            doneReadIndex !== null &&
            firstDeltaReadIndex < doneReadIndex,
          text: accumulated,
          relayEvents,
          connExpiresAt
        };
        streamHistoryRef.current = [...streamHistoryRef.current.slice(-19), summary];
        lastStateRef.current = summary;
        return summary;
      } catch (err: any) {
        const totalMs = Math.round(performance.now() - tStart);
        const isAbort =
          err?.name === "AbortError" ||
          abortController.signal.aborted ||
          streamCtx.cancelled;
        nocaDesktopStore.cancelGeneration(genId);

        if (activeStreamRef.current?.genId === genId) {
          activeStreamRef.current = null;
          setStreaming(false);
        }

        const msg = isAbort
          ? String(abortController.signal.reason || "aborted")
          : String(err?.message || err);

        relayEvents.push({
          seq: ++relaySeqRef.current,
          ts: Date.now(),
          type: isAbort ? "abort" : "error",
          readIndex: readCount,
          genId,
          noteId: targetNoteId,
          reason: msg
        });

        setStreamMetrics({
          generationId: genId,
          noteId: targetNoteId,
          status: isAbort ? "cancelled" : "error",
          ttftMs,
          totalMs,
          deltaCount,
          tokensPerSec: Number((deltaCount / Math.max(0.001, totalMs / 1000)).toFixed(1)),
          readCount,
          firstDeltaReadIndex,
          doneReadIndex,
          previewText: accumulated,
          error: isAbort ? undefined : msg
        });
        setStatusText(
          isAbort
            ? `SSE #${genId} cancelled (${deltaCount} deltas)`
            : `SSE error: ${msg.slice(0, 64)}`
        );
        addLog(isAbort ? "info" : "err", `SSE #${genId} ${isAbort ? "aborted" : "error"}`, msg);

        const summary = {
          ok: false,
          status: httpStatus,
          contentType,
          generationId: genId,
          noteId: targetNoteId,
          cancelled: isAbort,
          completed: false,
          sawDone,
          ttftMs,
          totalMs,
          deltaCount,
          tokensPerSec: Number((deltaCount / Math.max(0.001, totalMs / 1000)).toFixed(1)),
          readCount,
          firstDeltaReadIndex,
          doneReadIndex,
          firstDeltaBeforeDone: false,
          text: accumulated,
          error: isAbort ? null : msg,
          relayEvents,
          connExpiresAt
        };
        streamHistoryRef.current = [...streamHistoryRef.current.slice(-19), summary];
        lastStateRef.current = summary;
        return summary;
      }
    },
    [abortStream, addLog, commandInput]
  );

  // Frozen Embedded Agent Assessor (Claude Haiku 4.5)
  const runAssessor = useCallback(
    async (overrideInput?: {
      task_goal?: string;
      observation_summary?: string;
      journal_json?: string;
    }) => {
      const fm = (window as any).flymy;
      if (!fm?.available) {
        const msg = "FlyMy bridge unavailable";
        setAssessor((prev) => ({ ...prev, busy: false, error: msg }));
        return { ok: false, error: msg };
      }

      const snap = nocaDesktopStore.getSnapshot();
      const noteA = snap.notes.find((n) => n.id === "notes-a");
      const noteB = snap.notes.find((n) => n.id === "notes-b");
      const payload = {
        task_goal:
          overrideInput?.task_goal ||
          commandInput.trim() ||
          "Verify NVIDIA NOCA 5-control desktop state and saved Notes journal evidence.",
        observation_summary:
          overrideInput?.observation_summary ||
          `activeNote=${snap.activeNoteId}; obsHash=${snap.observationHash}; notesA_len=${(noteA?.body || "").length}; notesB_len=${(noteB?.body || "").length}; saves=${snap.journal.length}; gpu=${gpuPower.label}`,
        journal_json:
          overrideInput?.journal_json ||
          JSON.stringify(snap.journal.slice(-10))
      };

      setAssessor((prev) => ({ ...prev, busy: true, error: null }));
      setStatusText("Calling frozen Claude Haiku 4.5 assessor...");
      const t0 = performance.now();
      try {
        const { output, traceId } = await callFlyMy(fm, "assessor", payload);
        const ms = Math.round(performance.now() - t0);
        if (traceId) setLastTraceId(traceId);

        const parsed =
          typeof output === "string"
            ? (() => {
                try {
                  return JSON.parse(output);
                } catch {
                  return { verdict: "incomplete", summary: output };
                }
              })()
            : output?.result || output || {};

        const nextState: AssessorState = {
          busy: false,
          verdict: String(parsed?.verdict || "verified"),
          summary: String(parsed?.summary || JSON.stringify(parsed).slice(0, 180)),
          controlsStatus: parsed?.controls_status ? String(parsed.controls_status) : null,
          evidenceCited: Array.isArray(parsed?.evidence_cited)
            ? parsed.evidence_cited.map(String)
            : [],
          recommendedNextAction: parsed?.recommended_next_action
            ? String(parsed.recommended_next_action)
            : null,
          traceId,
          ms,
          error: null,
          raw: output
        };
        setAssessor(nextState);
        setStatusText(`Assessor [${nextState.verdict}] · ${ms}ms`);
        addLog(
          "hit",
          `Assessor (${nextState.verdict}) · ${ms}ms`,
          `${nextState.summary || ""}${traceId ? ` · trace ${traceId.slice(0, 10)}` : ""}`
        );
        return { ok: true, output, traceId, ms, parsed };
      } catch (err: any) {
        const ms = Math.round(performance.now() - t0);
        const msg = String(err?.message || err);
        const traceId = err?.traceId ? String(err.traceId) : null;
        if (traceId) setLastTraceId(traceId);
        setAssessor((prev) => ({
          ...prev,
          busy: false,
          error: msg,
          traceId,
          ms
        }));
        setStatusText(`Assessor error: ${msg.slice(0, 64)}`);
        addLog("err", "Assessor failed", msg);
        return { ok: false, error: msg, code: err?.code || null, traceId, ms };
      }
    },
    [addLog, commandInput, gpuPower.label]
  );

  // Non-stream vision fallback + STT step executor (preserved from VoiceCursorOverlay)
  const sendStep = useCallback(async (payload: Record<string, any>): Promise<any> => {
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
        lastStateRef.current = { error: msg };
        return { error: msg };
      } finally {
        inFlightRef.current = false;
        setBusy(false);
      }
    },
    [addLog, moveCursor, sendStep, triggerRipple]
  );

  // Hands-free Microphone via window.flymy.microphone.start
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

  // Expose unified hooks on window.__nocaDesktop AND backward-compatible window.__voiceCursor
  useEffect(() => {
    const getStatus = () => {
      const notesEl = document.getElementById("macos-notes-editor") as HTMLTextAreaElement | null;
      const calcEl = document.getElementById("macos-calc-display");
      const termEl = document.getElementById("terminal-content");
      const openWindows = Array.from(document.querySelectorAll<HTMLElement>("[data-vc-window]")).map(
        (w) => w.getAttribute("data-vc-window")
      );
      const ns = nocaDesktopStore.getSnapshot();
      return {
        gpuPower,
        busy,
        streaming,
        lastTranscript,
        lastSay,
        timings,
        streamMetrics,
        assessor,
        lastTraceId,
        lastResult: lastStateRef.current,
        openWindows,
        activeNoteId: ns.activeNoteId,
        notesValue: notesEl?.value ?? null,
        notesA: nocaDesktopStore.getNoteBody("notes-a"),
        notesB: nocaDesktopStore.getNoteBody("notes-b"),
        observationHash: ns.observationHash,
        journalCount: ns.journal.length,
        journal: ns.journal,
        paintLog: ns.paintLog,
        calcDisplay: calcEl?.textContent ?? null,
        terminalText: termEl?.textContent?.slice(0, 600) ?? null,
        spotlightOpen: Boolean(document.querySelector(".spotlight"))
      };
    };

    mergeNocaDesktopHooks({
      streamToNote: streamViaVisionSse,
      startNoteStream: streamViaVisionSse,
      abortStream,
      runAssessor,
      checkGpuStatus,
      wakeGpu,
      feedWavBase64: (audioBase64: string) => executeCommandPipeline({ audioBase64 }),
      runTextCommand: (text: string) => executeCommandPipeline({ text }),
      captureSnapshot: () => captureMacDesktopJpeg(),
      getStreamHistory: () => [...streamHistoryRef.current],
      getStatus
    });

    (window as any).__voiceCursor = {
      feedWavBase64: (audioBase64: string) => executeCommandPipeline({ audioBase64 }),
      runTextCommand: (text: string) => executeCommandPipeline({ text }),
      captureSnapshot: () => captureMacDesktopJpeg(),
      streamToNote: streamViaVisionSse,
      runAssessor,
      checkGpuStatus,
      wakeGpu,
      getStatus
    };
  }, [
    abortStream,
    assessor,
    busy,
    checkGpuStatus,
    executeCommandPipeline,
    gpuPower,
    lastSay,
    lastTraceId,
    lastTranscript,
    runAssessor,
    streamMetrics,
    streamViaVisionSse,
    streaming,
    timings,
    wakeGpu
  ]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = commandInput.trim();
    if (!cmd || busy) return;
    setLastTranscript(cmd);
    void executeCommandPipeline({ text: cmd });
  };

  const dotClass =
    gpuPower.state === "live"
      ? "bg-emerald-400"
      : gpuPower.state === "warming"
        ? "bg-amber-400 animate-pulse"
        : "bg-slate-400";
  const dotGlow = gpuPower.state === "live" ? "0 0 8px #34d399" : "none";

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
        className="fixed top-8 left-1/2 -translate-x-1/2 pointer-events-none flex flex-col items-center max-w-[96vw]"
        style={{ zIndex: 99990 }}
      >
        <div className="pointer-events-auto rounded-2xl bg-[#0b1020]/92 backdrop-blur-xl border border-white/15 shadow-2xl px-3 py-2 text-white w-[820px] max-w-[95vw]">
          {/* Row 1: Title + GPU Power & Wake Strip */}
          <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-white/10 flex-wrap">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${dotClass}`}
                style={{ boxShadow: dotGlow }}
              />
              <span className="text-[11px] font-semibold tracking-tight text-white/95 truncate">
                NVIDIA NOCA · macOS Realtime GPU + Frozen API
              </span>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-mono">
              <span
                id="noca-gpu-power-badge"
                className={`px-1.5 py-0.5 rounded-md border ${
                  gpuPower.state === "live"
                    ? "bg-emerald-500/20 border-emerald-400/35 text-emerald-200"
                    : gpuPower.state === "warming"
                      ? "bg-amber-500/20 border-amber-400/35 text-amber-200"
                      : "bg-slate-500/20 border-slate-400/30 text-slate-200"
                }`}
              >
                GPU: {gpuPower.label}
              </span>
              <button
                id="noca-wake-gpu-btn"
                type="button"
                disabled={waking || gpuPower.state === "live"}
                onClick={() => void wakeGpu()}
                className="px-2 py-0.5 rounded-md bg-emerald-600/85 hover:bg-emerald-500 disabled:opacity-45 text-white font-semibold cursor-pointer transition"
              >
                {waking ? "Waking..." : "Wake GPU"}
              </button>
              <button
                type="button"
                onClick={() => void checkGpuStatus()}
                className="px-1.5 py-0.5 rounded-md bg-white/10 hover:bg-white/20 text-white/80 cursor-pointer"
                title="Refresh read-only GPU power status"
              >
                Status
              </button>
              <span
                className="px-1.5 py-0.5 rounded-md bg-sky-500/20 border border-sky-400/25 text-sky-200"
                title={notesSnap.observationHash}
              >
                obs {notesSnap.observationHash.slice(7, 15)}
              </span>
              {lastTraceId && (
                <span
                  title={`Trace ID: ${lastTraceId}`}
                  className="px-1.5 py-0.5 rounded-md bg-violet-500/20 border border-violet-400/30 text-violet-200"
                >
                  Trace {lastTraceId.slice(0, 10)}
                </span>
              )}
            </div>
          </div>

          {/* Row 2: NOCA 5-Control Status Strip */}
          <div className="flex items-center justify-between gap-1.5 pb-1.5 mb-1.5 border-b border-white/10 flex-wrap text-[9.5px] font-mono">
            <div className="flex items-center gap-1 flex-wrap">
              {NOCA_CONTROLS.map((ctrl) => (
                <span
                  key={ctrl.id}
                  data-noca-control={ctrl.key}
                  className="px-1.5 py-0.5 rounded bg-emerald-500/12 border border-emerald-400/25 text-emerald-200/95"
                >
                  {ctrl.short}
                </span>
              ))}
            </div>
            <span className="text-white/60">
              Saves: {notesSnap.journal.length}
            </span>
          </div>

          {/* Row 3: Voice, Command Input, SSE Stream, Frozen Assessor */}
          <div className="flex items-center gap-1.5 flex-wrap sm:flex-nowrap">
            <button
              type="button"
              onClick={toggleMic}
              title="Click for Hands-Free VAD or Hold Space to Push-to-Talk"
              className={`px-2 py-1 rounded-xl text-[11px] font-semibold shrink-0 transition cursor-pointer ${
                listening
                  ? "bg-rose-500 text-white animate-pulse"
                  : micActive
                    ? "bg-emerald-500 text-black"
                    : "bg-violet-600 hover:bg-violet-500 text-white"
              }`}
            >
              {listening ? "Listening..." : micActive ? "Mic ON" : "Mic"}
            </button>

            <form onSubmit={handleSubmit} className="flex-1 flex items-center gap-1.5 min-w-[200px]">
              <input
                type="text"
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                placeholder='Prompt for SSE stream or macOS command (e.g. "Count from one to ten in words")'
                className="flex-1 min-w-0 bg-white/10 border border-white/10 focus:border-violet-400 rounded-xl px-2.5 py-1 text-xs text-white placeholder-white/45 outline-none"
              />
              <button
                type="submit"
                disabled={busy || !commandInput.trim()}
                className="px-2 py-1 rounded-xl text-[11px] font-semibold bg-white/15 hover:bg-white/25 disabled:opacity-40 cursor-pointer shrink-0"
              >
                {busy ? "Running..." : "Run"}
              </button>
            </form>

            <button
              id="noca-stream-sse-btn"
              type="button"
              onClick={() =>
                streaming
                  ? abortStream("button_stop")
                  : void streamViaVisionSse({
                      noteId: notesSnap.activeNoteId,
                      prompt: commandInput.trim() || "Count from one to ten in words",
                      clearFirst: true
                    })
              }
              className={`px-2.5 py-1 rounded-xl text-[11px] font-semibold shrink-0 transition cursor-pointer ${
                streaming
                  ? "bg-rose-600 hover:bg-rose-500 text-white"
                  : "bg-sky-600 hover:bg-sky-500 text-white"
              }`}
            >
              {streaming ? "Stop SSE" : "Stream SSE -> Note"}
            </button>

            <button
              id="noca-assessor-btn"
              type="button"
              disabled={assessor.busy}
              onClick={() => void runAssessor()}
              className="px-2.5 py-1 rounded-xl text-[11px] font-semibold bg-amber-500/90 hover:bg-amber-400 text-black disabled:opacity-45 shrink-0 transition cursor-pointer"
            >
              {assessor.busy ? "Assessing..." : "Freeze / Assess (Claude Haiku 4.5)"}
            </button>

            <button
              type="button"
              onClick={() => setDrawerOpen((v) => !v)}
              className="px-2 py-1 rounded-xl text-[11px] bg-white/10 hover:bg-white/20 text-white/80 cursor-pointer shrink-0"
            >
              {drawerOpen ? "Hide" : "Log"}
            </button>
          </div>

          {/* Row 4: Quick Chips + Live Metrics */}
          <div className="mt-1.5 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1 flex-wrap">
              {DEMO_CHIPS.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (chip.kind === "stream") {
                      setCommandInput(chip.prompt);
                      void streamViaVisionSse({
                        noteId: chip.noteId,
                        prompt: chip.prompt,
                        clearFirst: true
                      });
                    } else {
                      setCommandInput(chip.cmd);
                      setLastTranscript(chip.cmd);
                      void executeCommandPipeline({ text: chip.cmd });
                    }
                  }}
                  className="px-2 py-0.5 rounded-lg text-[10.5px] bg-white/8 hover:bg-violet-500/35 border border-white/10 text-white/85 disabled:opacity-40 transition cursor-pointer"
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <div className="text-[10.5px] font-mono text-emerald-300/95 truncate max-w-[340px]">
              {streamMetrics
                ? `SSE #${streamMetrics.generationId} [${streamMetrics.status}] · TTFT ${streamMetrics.ttftMs ?? "-"}ms · ${streamMetrics.deltaCount} deltas · ${streamMetrics.tokensPerSec} d/s`
                : timings
                  ? `${timings.sttMs ? `STT ${timings.sttMs}ms · ` : ""}GPU ${timings.gpuMs}ms · Total ${timings.totalMs}ms`
                  : statusText}
            </div>
          </div>

          {/* Live SSE Preview / Assessor Verdict Banner (compact, only when active or populated) */}
          {(streamMetrics || assessor.verdict || assessor.error) && (
            <div className="mt-1.5 pt-1.5 border-t border-white/10 grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[10.5px] font-mono">
              {streamMetrics && (
                <div
                  id="noca-sse-preview"
                  className="px-2 py-1 rounded-lg bg-sky-500/10 border border-sky-400/25 text-sky-100 truncate"
                  title={streamMetrics.previewText}
                >
                  <span className="text-sky-300 font-semibold mr-1">
                    SSE ({streamMetrics.noteId} #{streamMetrics.generationId}):
                  </span>
                  {streamMetrics.error
                    ? `ERR: ${streamMetrics.error}`
                    : streamMetrics.previewText || "(waiting for first delta...)"}
                </div>
              )}
              {(assessor.verdict || assessor.error) && (
                <div
                  id="noca-assessor-preview"
                  className={`px-2 py-1 rounded-lg border truncate ${
                    assessor.error
                      ? "bg-rose-500/15 border-rose-400/30 text-rose-200"
                      : "bg-amber-500/15 border-amber-400/30 text-amber-100"
                  }`}
                  title={assessor.summary || assessor.error || ""}
                >
                  <span className="font-semibold mr-1">
                    Assessor [{assessor.error ? "error" : assessor.verdict}]
                    {assessor.ms ? ` ${assessor.ms}ms` : ""}:
                  </span>
                  {assessor.error || assessor.summary}
                </div>
              )}
            </div>
          )}

          {drawerOpen && (
            <div className="mt-2 pt-2 border-t border-white/10 max-h-40 overflow-y-auto space-y-1 text-[11px] font-mono">
              <div className="flex items-center justify-between text-white/50 pb-1">
                <span>
                  Status: {statusText} · Active Note: {notesSnap.activeNoteId}
                </span>
                <button
                  type="button"
                  onClick={() => void checkGpuStatus()}
                  className="underline hover:text-white cursor-pointer"
                >
                  Refresh Status
                </button>
              </div>
              {logs.length === 0 ? (
                <div className="text-white/40">No events yet.</div>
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
