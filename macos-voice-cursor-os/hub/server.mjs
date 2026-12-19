import http from "node:http";
import { createHash } from "node:crypto";
import { flymy } from "/flymy/flymy-server.mjs";

const PORT = Number(process.env.PORT || 8080);
const MODEL_ID = "Qwen/Qwen3-VL-4B-Instruct";
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_PAYLOAD = 4 * 1024 * 1024;
const MAX_VLLM_BODY = 58_000;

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
- To open an app (Notes, Calculator, Terminal, Safari, FaceTime, Launchpad), CLICK its Dock icon.
- To open Spotlight, CLICK "Spotlight Search" in the top-right menu bar.
- To close the front window, CLICK its "Close <App>" red traffic-light button.
- Once Notes is open and the user asked to type text, emit ONE line: ACTION: TYPE x,y | <exact text> at the "Notes editor" coordinates, and set CONTINUE: no.
- Once Calculator is open and the user asked to compute math (e.g. "7 times 8", "12 plus 5"), emit ALL needed key clicks in ONE response using the exact Calculator button coordinates (e.g. Calc 7, Calc x, Calc 8, Calc =) and set CONTINUE: no.
- Once Terminal is open and the user asked to run a command (e.g. "ls", "help", "whoami"), emit ACTION: TYPE x,y | <command> at "Terminal command input" followed by ACTION: KEY Enter, and set CONTINUE: no.
- Never repeat an action already done in Prior steps. Once the full user request is satisfied, set CONTINUE: no.`;

/* ---------------- Minimal Zero-Dependency RFC 6455 WebSocket ---------------- */

function sendWsFrame(socket, opcode, payloadBuf) {
  if (!socket || socket.destroyed || !socket.writable) return;
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  socket.write(Buffer.concat([header, payloadBuf]));
}

function sendWsJson(socket, obj) {
  sendWsFrame(socket, 0x1, Buffer.from(JSON.stringify(obj), "utf8"));
}

function attachWebSocket(req, socket, head, onMessage) {
  const key = req.headers["sec-websocket-key"];
  if (!key) {
    socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    socket.destroy();
    return;
  }
  const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
  const respHeaders = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    "\r\n",
  ].join("\r\n");
  socket.write(respHeaders);
  socket.setNoDelay(true);

  let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
  let fragments = [];
  let fragOpcode = 0;

  const pingTimer = setInterval(() => {
    sendWsFrame(socket, 0x9, Buffer.alloc(0));
  }, 15_000);

  socket.on("close", () => clearInterval(pingTimer));
  socket.on("error", () => clearInterval(pingTimer));

  const processBuffer = () => {
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buf.length < 4) return;
        payloadLen = buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.length < 10) return;
        const bigLen = buf.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_WS_PAYLOAD)) {
          sendWsFrame(socket, 0x8, Buffer.alloc(0));
          socket.destroy();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_WS_PAYLOAD) {
        sendWsFrame(socket, 0x8, Buffer.alloc(0));
        socket.destroy();
        return;
      }

      const maskBytes = masked ? 4 : 0;
      if (buf.length < offset + maskBytes + payloadLen) return;

      const maskKey = masked ? buf.subarray(offset, offset + 4) : null;
      offset += maskBytes;
      const payload = Buffer.from(buf.subarray(offset, offset + payloadLen));
      buf = buf.subarray(offset + payloadLen);

      if (masked && maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i & 3];
        }
      }

      if (opcode === 0x8) {
        sendWsFrame(socket, 0x8, Buffer.alloc(0));
        socket.end();
        return;
      }
      if (opcode === 0x9) {
        sendWsFrame(socket, 0xa, payload);
        continue;
      }
      if (opcode === 0xa) continue;

      if (opcode !== 0x0) {
        fragOpcode = opcode;
        fragments = [payload];
      } else {
        fragments.push(payload);
      }

      if (fin) {
        const full = fragments.length === 1 ? fragments[0] : Buffer.concat(fragments);
        const op = fragOpcode;
        fragments = [];
        fragOpcode = 0;
        if (op === 0x1) {
          onMessage(full.toString("utf8"));
        }
      }
    }
  };

  socket.on("data", (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    try {
      processBuffer();
    } catch (err) {
      sendWsJson(socket, { type: "error", message: String(err?.message || err) });
    }
  });

  if (buf.length) processBuffer();
}

/* ---------------- Server-Side STT (Storage + Whisper) ---------------- */

function extractTranscript(res) {
  if (!res) return "";
  if (typeof res === "string") return res.trim();
  const direct =
    res.text ??
    res.transcript ??
    res.transcription ??
    res.output?.text ??
    res.result?.text ??
    res.data?.text;
  if (typeof direct === "string") return direct.trim();
  if (Array.isArray(res.content)) {
    const joined = res.content
      .map((c) => (typeof c === "string" ? c : c?.text || ""))
      .join(" ")
      .trim();
    if (joined) return joined;
  }
  return "";
}

async function transcribeServerSide(audioBase64) {
  const cleanB64 = String(audioBase64 || "").replace(/^data:audio\/[^;]+;base64,/, "");
  const wavBuf = Buffer.from(cleanB64, "base64");
  if (!wavBuf.length) {
    return { text: "", uploadMs: 0, sttMs: 0 };
  }

  const tUp = Date.now();
  const stored = await flymy.store("audio", wavBuf, {
    contentType: "audio/wav",
    filename: `voice-${Date.now()}.wav`,
  });
  const uploadMs = Date.now() - tUp;

  const tStt = Date.now();
  const sttOut = await flymy.tool("stt", "transcribe_audio", {
    audio_url: stored.url,
    language: "en",
    task: "transcribe",
    prompt:
      "macOS voice commands: Open Notes, type hello from FlyMy GPU, Open Calculator, compute 7 times 8, Open Terminal, run ls, Open Safari, Open Spotlight, close window.",
  });
  const sttMs = Date.now() - tStt;
  const text = extractTranscript(sttOut).replace(/^["']|["']$/g, "").trim();
  return { text, uploadMs, sttMs };
}

/* ---------------- RTX 4090 Vision Action Planning ---------------- */

function parseActionPlan(rawText) {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const actions = [];
  let shouldContinue = false;
  let say = "";

  for (const line of lines) {
    const actM = line.match(/^ACTION:\s*(.+)$/i);
    if (actM) {
      const body = actM[1].trim();
      const clickM = body.match(/^(CLICK|DOUBLE_CLICK)\s+(-?\d+)\s*,\s*(-?\d+)(?:\s*\|\s*(.*))?$/i);
      if (clickM) {
        actions.push({
          kind: clickM[1].toUpperCase(),
          x: Math.max(0, Math.min(1000, Number(clickM[2]))),
          y: Math.max(0, Math.min(1000, Number(clickM[3]))),
          label: (clickM[4] || "").trim(),
        });
        continue;
      }
      const typeM = body.match(/^TYPE\s+(-?\d+)\s*,\s*(-?\d+)\s*\|\s*(.*)$/i);
      if (typeM) {
        actions.push({
          kind: "TYPE",
          x: Math.max(0, Math.min(1000, Number(typeM[1]))),
          y: Math.max(0, Math.min(1000, Number(typeM[2]))),
          text: typeM[3],
        });
        continue;
      }
      const typeShortM = body.match(/^TYPE\s+(.+)$/i);
      if (typeShortM) {
        actions.push({
          kind: "TYPE",
          x: null,
          y: null,
          text: typeShortM[1].replace(/^\|\s*/, ""),
        });
        continue;
      }
      const keyM = body.match(/^KEY\s+(.+)$/i);
      if (keyM) {
        actions.push({
          kind: "KEY",
          key: keyM[1].trim(),
        });
        continue;
      }
      if (/^DONE\b/i.test(body)) {
        actions.push({ kind: "DONE" });
        continue;
      }
    }
    const contM = line.match(/^CONTINUE:\s*(yes|no|true|false)/i);
    if (contM) {
      shouldContinue = /^(yes|true)$/i.test(contM[1]);
      continue;
    }
    const sayM = line.match(/^SAY:\s*(.+)$/i);
    if (sayM) {
      say = sayM[1].trim();
    }
  }

  return { actions: actions.slice(0, 6), shouldContinue, say };
}

async function callVllmWithRetry(payload) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await flymy.call("vllm", payload);
    } catch (err) {
      const msg = String(err?.message || err);
      const isTransient503 = err?.status === 503 && !/not running|stopped/i.test(msg);
      if (attempt === 0 && isTransient503) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      throw err;
    }
  }
}

async function runVisionStep({ command, imageDataUrl, elements, openApps, step, history }) {
  const elemText = Array.isArray(elements)
    ? elements
        .slice(0, 42)
        .map((e) => `- ${e.label} @ ${e.x},${e.y}`)
        .join("\n")
    : String(elements || "");
  const openStr = Array.isArray(openApps) && openApps.length ? openApps.join(", ") : "none";
  const histStr = Array.isArray(history) && history.length ? history.slice(-6).join(" -> ") : "none";

  const userText = [
    `Command: "${command}"`,
    `Step: ${step || 1}/5`,
    `Open windows: ${openStr}`,
    `Prior steps: ${histStr}`,
    `Visible elements (label @ x,y):`,
    elemText || "(none)",
  ].join("\n");

  const content = [{ type: "text", text: userText }];
  if (imageDataUrl && typeof imageDataUrl === "string" && imageDataUrl.startsWith("data:image/")) {
    content.push({ type: "image_url", image_url: { url: imageDataUrl } });
  }

  const payload = {
    model: MODEL_ID,
    stream: false,
    max_tokens: 112,
    temperature: 0,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content },
    ],
  };

  // Guard 64 KB server_call:server cap cleanly
  if (Buffer.byteLength(JSON.stringify(payload), "utf8") > MAX_VLLM_BODY && content.length > 1) {
    // Trim element list if needed, never exceed cap
    content[0].text = userText.slice(0, 3200);
    if (Buffer.byteLength(JSON.stringify(payload), "utf8") > MAX_VLLM_BODY) {
      content.pop();
    }
  }

  const t0 = Date.now();
  const out = await callVllmWithRetry(payload);
  const gpuMs = Date.now() - t0;
  const raw = out?.choices?.[0]?.message?.content || "";
  const tokens = out?.usage?.completion_tokens || Math.max(1, Math.round(raw.length / 4));
  const parsed = parseActionPlan(raw);
  return { gpuMs, tokens, raw, ...parsed };
}

async function handleTurn(msg, emit) {
  const turnId = msg.turnId || `t-${Date.now()}`;
  const step = Number(msg.step || 1);
  let command = String(msg.text || "").trim();
  let sttMs = 0;
  let uploadMs = 0;

  if (msg.type === "voice_turn" && msg.audio_base64) {
    emit({ type: "status", turnId, phase: "stt", detail: "Transcribing via FlyMy Whisper..." });
    const stt = await transcribeServerSide(msg.audio_base64);
    command = stt.text;
    sttMs = stt.sttMs;
    uploadMs = stt.uploadMs;
    emit({
      type: "transcript",
      turnId,
      text: command,
      sttMs,
      uploadMs,
      totalSttMs: sttMs + uploadMs,
    });
    if (!command || /^\[?silence\]?$/i.test(command)) {
      emit({ type: "done", turnId, step, reason: "silence", sttMs, uploadMs });
      return { turnId, transcript: "", sttMs, uploadMs, gpuMs: 0, actions: [], shouldContinue: false, say: "No speech detected" };
    }
  }

  if (!command) {
    emit({ type: "error", turnId, message: "Empty command" });
    return { turnId, error: "Empty command" };
  }

  emit({ type: "status", turnId, phase: "gpu", detail: "Planning on RTX 4090..." });
  const plan = await runVisionStep({
    command,
    imageDataUrl: msg.image_data_url,
    elements: msg.elements,
    openApps: msg.open_apps,
    step,
    history: msg.history,
  });

  emit({
    type: "plan",
    turnId,
    step,
    command,
    sttMs,
    uploadMs,
    gpuMs: plan.gpuMs,
    tokens: plan.tokens,
    say: plan.say,
    continue: plan.shouldContinue,
    raw: plan.raw,
    actions: plan.actions,
  });

  for (let i = 0; i < plan.actions.length; i++) {
    emit({
      type: "action",
      turnId,
      step,
      index: i,
      total: plan.actions.length,
      action: plan.actions[i],
    });
  }

  emit({
    type: "done",
    turnId,
    step,
    command,
    sttMs,
    uploadMs,
    gpuMs: plan.gpuMs,
    continue: plan.shouldContinue,
    say: plan.say,
  });

  return {
    turnId,
    transcript: command,
    sttMs,
    uploadMs,
    gpuMs: plan.gpuMs,
    tokens: plan.tokens,
    actions: plan.actions,
    continue: plan.shouldContinue,
    say: plan.say,
    raw: plan.raw,
  };
}

/* ---------------- HTTP + WebSocket Server ---------------- */

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Idempotency-Key, X-Flymy-Viewer",
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders());
    res.end();
    return;
  }

  if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
    let gpuOk = null;
    if (url.searchParams.get("probe") === "1") {
      try {
        const t0 = Date.now();
        const r = await flymy.call("vllm", {
          model: MODEL_ID,
          stream: false,
          max_tokens: 4,
          temperature: 0,
          messages: [{ role: "user", content: "OK" }],
        });
        gpuOk = { ok: true, ms: Date.now() - t0, reply: r?.choices?.[0]?.message?.content || "" };
      } catch (e) {
        gpuOk = { ok: false, error: String(e?.message || e) };
      }
    }
    res.writeHead(200, { "Content-Type": "application/json", ...corsHeaders() });
    res.end(
      JSON.stringify({
        ok: true,
        hub: "macos-voice-cursor-hub-v1",
        flymy_available: flymy.available,
        model: MODEL_ID,
        stt: "whisper:transcribe_audio",
        gpu: gpuOk,
      }),
    );
    return;
  }

  if (req.method === "POST" && url.pathname === "/turn") {
    try {
      const chunks = [];
      let total = 0;
      for await (const ch of req) {
        total += ch.length;
        if (total > MAX_WS_PAYLOAD) throw new Error("Request body too large");
        chunks.push(ch);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const result = await handleTurn(body, () => {});
      res.writeHead(200, { "Content-Type": "application/json", ...corsHeaders() });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(err?.status || 500, { "Content-Type": "application/json", ...corsHeaders() });
      res.end(JSON.stringify({ error: String(err?.message || err), code: err?.code || "hub_error" }));
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json", ...corsHeaders() });
  res.end(JSON.stringify({ error: "Not found" }));
});

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  if (url.pathname !== "/ws") {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }
  attachWebSocket(req, socket, head, async (rawText) => {
    let msg;
    try {
      msg = JSON.parse(rawText);
    } catch {
      sendWsJson(socket, { type: "error", message: "Invalid JSON frame" });
      return;
    }
    if (msg.type === "ping") {
      sendWsJson(socket, { type: "pong", ts: Date.now() });
      return;
    }
    if (msg.type === "probe") {
      try {
        const t0 = Date.now();
        const r = await flymy.call("vllm", {
          model: MODEL_ID,
          stream: false,
          max_tokens: 4,
          temperature: 0,
          messages: [{ role: "user", content: "Reply OK" }],
        });
        sendWsJson(socket, {
          type: "probe_ok",
          ms: Date.now() - t0,
          model: MODEL_ID,
          reply: r?.choices?.[0]?.message?.content || "OK",
        });
      } catch (err) {
        sendWsJson(socket, {
          type: "probe_err",
          code: err?.code || "gpu_error",
          status: err?.status || 0,
          message: String(err?.message || err),
        });
      }
      return;
    }
    if (msg.type === "voice_turn" || msg.type === "text_turn") {
      try {
        await handleTurn(msg, (ev) => sendWsJson(socket, ev));
      } catch (err) {
        sendWsJson(socket, {
          type: "error",
          turnId: msg.turnId,
          code: err?.code || "hub_error",
          status: err?.status || 0,
          message: String(err?.message || err),
        });
      }
    }
  });
  sendWsJson(socket, {
    type: "hello",
    hub: "macos-voice-cursor-hub-v1",
    model: MODEL_ID,
    stt: "whisper:transcribe_audio",
    flymy_available: flymy.available,
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[macos-voice-cursor-hub] listening on :${PORT} (flymy.available=${flymy.available})`);
});
