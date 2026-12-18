(() => {
  const $ = (id) => document.getElementById(id);

  const stageCanvas = $("stageCanvas");
  const sctx = stageCanvas.getContext("2d", { willReadFrequently: true });
  const hudCanvas = $("hudCanvas");
  const hctx = hudCanvas.getContext("2d");

  const W = 800;
  const H = 540;
  const MODEL_ID = "Qwen/Qwen3-VL-4B-Instruct";

  const state = {
    mode: "grid", // "grid" | "game2048" | "camera"
    gpuReady: false,
    loopRunning: false,
    inFlight: false,
    ttsOn: true,
    latencies: [],
    // Speed Grid state (Open Voice Cursor 4x4 Speed Grid)
    gridCols: ["A", "B", "C", "D"],
    gridRows: [1, 2, 3, 4],
    gridTarget: { r: 1, c: 2 }, // C2
    gridHits: 0,
    gridAttempts: 0,
    gridCells: [],
    // 2048 state
    board: [
      [2, 0, 0, 0],
      [0, 2, 0, 0],
      [0, 0, 4, 0],
      [0, 0, 0, 0],
    ],
    score2048: 0,
    moves2048: 0,
    // Camera + Mic bridge state
    camHandle: null,
    camRunning: false,
    hasCamFrame: false,
    micHandle: null,
    micRunning: false,
    sttInFlight: false,
    ttsPromise: Promise.resolve(),
    consecutiveErrors: 0,
  };

  /* ---------------- Compact Frame Encoder (<44 KB so page_call:server always passes 64 KB cap) ---------------- */

  function captureCompactJpeg() {
    const outW = 640;
    const outH = Math.round((outW * H) / W);
    const tmp = document.createElement("canvas");
    tmp.width = outW;
    tmp.height = outH;
    const tctx = tmp.getContext("2d");
    tctx.drawImage(stageCanvas, 0, 0, outW, outH);
    for (const q of [0.72, 0.56, 0.42, 0.28]) {
      const url = tmp.toDataURL("image/jpeg", q);
      if (url.length <= 44_000) return url;
    }
    return tmp.toDataURL("image/jpeg", 0.22);
  }

  /* ---------------- GPU Readiness Probe via window.flymy.call("vision", ...) ---------------- */

  function setGpuStatus(kind, text) {
    const dot = $("gpuDot");
    const pill = $("gpuStatusPill");
    dot.classList.remove("ready", "err");
    pill.classList.remove("ready", "err");
    if (kind === "ready") {
      dot.classList.add("ready");
      pill.classList.add("ready");
    } else if (kind === "err") {
      dot.classList.add("err");
      pill.classList.add("err");
    }
    pill.textContent = text;
  }

  async function waitForGpuReady() {
    state.gpuReady = false;
    $("runLoopBtn").disabled = true;
    $("stepOnceBtn").disabled = true;
    $("sendPromptBtn").disabled = true;

    if (!window.flymy || !window.flymy.available) {
      setGpuStatus("err", "Open on FlyMy.AI");
      $("tokenOutput").textContent = "Open this page on FlyMy.AI so window.flymy.call('vision') reaches the live GPU Workload.";
      return false;
    }

    for (let attempt = 1; attempt <= 60; attempt++) {
      try {
        setGpuStatus("boot", attempt === 1 ? "Probing GPU vLLM..." : `GPU warming up (${attempt * 5}s)...`);
        const t0 = performance.now();
        const out = await window.flymy.call("vision", {
          model: MODEL_ID,
          stream: false,
          max_tokens: 6,
          temperature: 0,
          messages: [{ role: "user", content: "Reply OK" }],
        });
        const dt = Math.round(performance.now() - t0);
        const reply = out?.choices?.[0]?.message?.content || "";
        if (reply) {
          state.gpuReady = true;
          setGpuStatus("ready", `RTX 4090 LIVE · ${dt}ms`);
          $("streamStateLabel").textContent = `Ready · warmup ${dt} ms`;
          $("tokenOutput").textContent = `GPU Workload ready (${MODEL_ID}, warmup ${dt} ms).\nClick "Start Realtime Loop" to watch Open Voice Cursor fly!`;
          $("runLoopBtn").disabled = false;
          $("stepOnceBtn").disabled = false;
          $("sendPromptBtn").disabled = false;
          return true;
        }
      } catch (err) {
        const msg = String(err?.message || err);
        $("tokenOutput").textContent = `GPU server booting (${attempt}/60): ${msg}\nRetrying every 5s...`;
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
    setGpuStatus("err", "GPU startup timeout");
    return false;
  }

  /* ---------------- Speed Grid Arena ---------------- */

  function pickNextGridTarget() {
    let r = Math.floor(Math.random() * 4);
    let c = Math.floor(Math.random() * 4);
    if (r === state.gridTarget.r && c === state.gridTarget.c) {
      c = (c + 1) % 4;
    }
    state.gridTarget = { r, c };
  }

  function renderSpeedGrid() {
    sctx.fillStyle = "#080d18";
    sctx.fillRect(0, 0, W, H);

    sctx.fillStyle = "#e2e8f0";
    sctx.font = "700 22px -apple-system, BlinkMacSystemFont, Inter, sans-serif";
    sctx.fillText("OPEN VOICE CURSOR - SPEED GRID 4x4", 32, 42);
    sctx.fillStyle = "#6ee7b7";
    sctx.font = "600 14px monospace";
    const targetName = `${state.gridCols[state.gridTarget.c]}${state.gridRows[state.gridTarget.r]}`;
    sctx.fillText(`TARGET: ${targetName} (GREEN)   HITS: ${state.gridHits}/${state.gridAttempts}`, 32, 68);

    const padX = 44;
    const padY = 92;
    const gap = 16;
    const cw = Math.floor((W - padX * 2 - gap * 3) / 4);
    const ch = Math.floor((H - padY - 34 - gap * 3) / 4);
    state.gridCells = [];

    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const x = padX + c * (cw + gap);
        const y = padY + r * (ch + gap);
        const label = `${state.gridCols[c]}${state.gridRows[r]}`;
        const active = r === state.gridTarget.r && c === state.gridTarget.c;
        state.gridCells.push({ r, c, label, x, y, w: cw, h: ch, active });

        sctx.fillStyle = active ? "#10b981" : "#151d30";
        sctx.strokeStyle = active ? "#6ee7b7" : "#2b3754";
        sctx.lineWidth = active ? 3 : 1.5;
        sctx.beginPath();
        sctx.rect(x, y, cw, ch);
        sctx.fill();
        sctx.stroke();

        sctx.fillStyle = active ? "#03150e" : "#cbd5e1";
        sctx.font = "800 26px monospace";
        sctx.textAlign = "center";
        sctx.textBaseline = "middle";
        sctx.fillText(label, x + cw / 2, y + ch / 2 - (active ? 8 : 0));

        if (active) {
          sctx.font = "700 12px sans-serif";
          sctx.fillText("CLICK ME", x + cw / 2, y + ch / 2 + 20);
        }
      }
    }
    sctx.textAlign = "left";
    sctx.textBaseline = "alphabetic";
  }

  /* ---------------- 2048 Live Arena ---------------- */

  function spawn2048Tile() {
    const empty = [];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        if (state.board[r][c] === 0) empty.push([r, c]);
      }
    }
    if (!empty.length) return;
    const [r, c] = empty[Math.floor(Math.random() * empty.length)];
    state.board[r][c] = Math.random() < 0.85 ? 2 : 4;
  }

  function reset2048() {
    state.board = [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    state.score2048 = 0;
    state.moves2048 = 0;
    spawn2048Tile();
    spawn2048Tile();
  }

  function slideLine(line) {
    const nonZero = line.filter((v) => v !== 0);
    const out = [];
    let gained = 0;
    for (let i = 0; i < nonZero.length; i++) {
      if (nonZero[i] === nonZero[i + 1]) {
        const merged = nonZero[i] * 2;
        out.push(merged);
        gained += merged;
        i++;
      } else {
        out.push(nonZero[i]);
      }
    }
    while (out.length < 4) out.push(0);
    return { out, gained };
  }

  function apply2048Move(dir) {
    const prev = JSON.stringify(state.board);
    let gained = 0;
    const b = state.board.map((row) => [...row]);
    if (dir === "LEFT" || dir === "RIGHT") {
      for (let r = 0; r < 4; r++) {
        const row = dir === "RIGHT" ? [...b[r]].reverse() : b[r];
        const res = slideLine(row);
        gained += res.gained;
        b[r] = dir === "RIGHT" ? res.out.reverse() : res.out;
      }
    } else if (dir === "UP" || dir === "DOWN") {
      for (let c = 0; c < 4; c++) {
        const col = [b[0][c], b[1][c], b[2][c], b[3][c]];
        const inp = dir === "DOWN" ? col.reverse() : col;
        const res = slideLine(inp);
        gained += res.gained;
        const fin = dir === "DOWN" ? res.out.reverse() : res.out;
        for (let r = 0; r < 4; r++) b[r][c] = fin[r];
      }
    }
    const changed = JSON.stringify(b) !== prev;
    if (changed) {
      state.board = b;
      state.score2048 += gained;
      state.moves2048 += 1;
      spawn2048Tile();
    }
    return changed;
  }

  const TILE_COLORS = {
    0: ["#161e30", "#475569"],
    2: ["#1e293b", "#f8fafc"],
    4: ["#312e81", "#e0e7ff"],
    8: ["#5b21b6", "#f5f3ff"],
    16: ["#7c3aed", "#ffffff"],
    32: ["#059669", "#ffffff"],
    64: ["#0d9488", "#ffffff"],
    128: ["#d97706", "#ffffff"],
    256: ["#ea580c", "#ffffff"],
    512: ["#dc2626", "#ffffff"],
    1024: ["#db2777", "#ffffff"],
    2048: ["#10b981", "#03150e"],
  };

  function render2048() {
    sctx.fillStyle = "#080d18";
    sctx.fillRect(0, 0, W, H);

    sctx.fillStyle = "#e2e8f0";
    sctx.font = "700 22px -apple-system, BlinkMacSystemFont, Inter, sans-serif";
    sctx.fillText("OPEN VOICE CURSOR - 2048 GPU ARENA", 32, 42);
    sctx.fillStyle = "#c4b5fd";
    sctx.font = "600 14px monospace";
    const maxTile = Math.max(...state.board.flat());
    sctx.fillText(`SCORE: ${state.score2048}   MOVES: ${state.moves2048}   MAX TILE: ${maxTile}`, 32, 68);

    const boardSize = 420;
    const ox = Math.floor((W - boardSize) / 2);
    const oy = 92;
    const gap = 12;
    const cell = Math.floor((boardSize - gap * 5) / 4);

    sctx.fillStyle = "#0f172a";
    sctx.strokeStyle = "#334155";
    sctx.lineWidth = 2;
    sctx.fillRect(ox, oy, boardSize, boardSize);
    sctx.strokeRect(ox, oy, boardSize, boardSize);

    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const val = state.board[r][c];
        const [bg, fg] = TILE_COLORS[val] || ["#10b981", "#ffffff"];
        const x = ox + gap + c * (cell + gap);
        const y = oy + gap + r * (cell + gap);
        sctx.fillStyle = bg;
        sctx.fillRect(x, y, cell, cell);
        if (val > 0) {
          sctx.fillStyle = fg;
          sctx.font = `800 ${val >= 100 ? 28 : 34}px monospace`;
          sctx.textAlign = "center";
          sctx.textBaseline = "middle";
          sctx.fillText(String(val), x + cell / 2, y + cell / 2);
        }
      }
    }
    sctx.textAlign = "left";
    sctx.textBaseline = "alphabetic";
  }

  /* ---------------- Live Camera via flymy.media-bridge/v1 ---------------- */

  async function drawJpeg(buf, w, h) {
    const blob = new Blob([buf], { type: "image/jpeg" });
    if (typeof createImageBitmap === "function") {
      const bmp = await createImageBitmap(blob);
      sctx.fillStyle = "#000";
      sctx.fillRect(0, 0, W, H);
      const scale = Math.min(W / w, H / h);
      const dw = Math.round(w * scale);
      const dh = Math.round(h * scale);
      sctx.drawImage(bmp, Math.round((W - dw) / 2), Math.round((H - dh) / 2), dw, dh);
      bmp.close();
    }
    state.hasCamFrame = true;
  }

  async function startCamera() {
    if (state.camRunning) {
      stopCamera();
      return;
    }
    try {
      const handle = await window.flymy.camera.start({ onEnd: () => stopCamera() });
      state.camHandle = handle;
      state.camRunning = true;
      $("camBtn").textContent = "Stop Camera";
      $("camBtn").classList.add("active");
      (async () => {
        while (state.camRunning && state.camHandle === handle) {
          try {
            const frame = await handle.nextFrame();
            if (!state.camRunning || state.camHandle !== handle) break;
            if (state.mode === "camera") await drawJpeg(frame.jpeg, frame.width, frame.height);
            await new Promise((r) => setTimeout(r, 45));
          } catch {
            stopCamera();
            break;
          }
        }
      })();
    } catch (e) {
      appendLog("err", "Camera error", e.message || String(e));
    }
  }

  function stopCamera() {
    state.camRunning = false;
    if (state.camHandle) {
      try { state.camHandle.stop(); } catch {}
      state.camHandle = null;
    }
    $("camBtn").textContent = "Start Camera";
    $("camBtn").classList.remove("active");
  }

  /* ---------------- Mic VAD + Real WAV STT via window.flymy.call("stt") ---------------- */

  function encodePcm16WavDataUrl(chunks, sampleRate = 16000) {
    let totalSamples = 0;
    for (const c of chunks) totalSamples += c.length;
    const dataBytes = totalSamples * 2;
    const buf = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(buf);
    const writeStr = (off, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    };
    writeStr(0, "RIFF");
    view.setUint32(4, 36 + dataBytes, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true); // PCM format
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true); // byte rate
    view.setUint16(32, 2, true); // block align
    view.setUint16(34, 16, true); // bits per sample
    writeStr(36, "data");
    view.setUint32(40, dataBytes, true);
    let offset = 44;
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.length; i++) {
        view.setInt16(offset, chunk[i], true);
        offset += 2;
      }
    }
    const bytes = new Uint8Array(buf);
    let binary = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return `data:audio/wav;base64,${btoa(binary)}`;
  }

  async function transcribeAndDispatch(chunks, sampleRate) {
    if (state.sttInFlight || !chunks.length) return;
    state.sttInFlight = true;
    const prevBtn = $("micBtn").textContent;
    $("micBtn").textContent = "Transcribing...";
    $("streamStateLabel").textContent = "Transcribing voice (Gemini STT)...";
    try {
      const audioDataUrl = encodePcm16WavDataUrl(chunks, sampleRate);
      const t0 = performance.now();
      const out = await window.flymy.call("stt", {
        audio_data_url: audioDataUrl,
        prompt: "Transcribe the spoken voice command accurately in Russian or English. Output ONLY the spoken words or [SILENCE].",
      });
      const sttMs = Math.round(performance.now() - t0);
      const transcript = String(out?.text || "").trim();
      if (!transcript || /^\[?silence\]?$/i.test(transcript)) {
        appendLog("", `Voice (${sttMs} ms)`, "No clear speech detected");
        return;
      }
      $("promptInput").value = transcript;
      $("capTag").textContent = "VOICE";
      $("capText").textContent = `«${transcript}»`;
      $("streamCaption").hidden = false;
      appendLog("hit", `Voice heard · ${sttMs} ms`, transcript);

      if (state.gpuReady) {
        // Wait briefly if a previous GPU turn is just finishing so the user's spoken command is never dropped
        let waited = 0;
        while (state.inFlight && waited < 4000) {
          await new Promise((r) => setTimeout(r, 80));
          waited += 80;
        }
        await runOneTurn(transcript);
      }
    } catch (err) {
      appendLog("err", "Voice STT error", err?.message || String(err));
    } finally {
      state.sttInFlight = false;
      if (state.micRunning) {
        $("micBtn").textContent = "Mic Voice: ON";
      } else {
        $("micBtn").textContent = prevBtn === "Listening..." ? "Mic Voice" : prevBtn;
      }
    }
  }

  async function toggleMic() {
    if (state.micRunning) {
      state.micRunning = false;
      if (state.micHandle) { try { state.micHandle.stop(); } catch {} state.micHandle = null; }
      $("micBtn").textContent = "Mic Voice";
      $("micBtn").classList.remove("active");
      return;
    }
    try {
      const sampleRate = 16000;
      const maxSamples = sampleRate * 10; // cap utterance at 10s (~320 KB WAV)
      const preRollMaxSamples = Math.round(sampleRate * 0.35);
      let preRoll = [];
      let preRollSamples = 0;
      let utterance = [];
      let utteranceSamples = 0;
      let speaking = false;
      let startMs = 0;
      let lastMs = 0;

      const flushUtterance = (durMs) => {
        const captured = utterance;
        utterance = [];
        utteranceSamples = 0;
        speaking = false;
        if (state.micRunning) $("micBtn").textContent = "Mic Voice: ON";
        if (durMs >= 260 && captured.length) {
          void transcribeAndDispatch(captured, sampleRate);
        }
      };

      const handle = await window.flymy.microphone.start({
        sampleRate,
        onChunk: (pcm16) => {
          const copy = new Int16Array(pcm16);
          let sum = 0;
          let cnt = 0;
          for (let i = 0; i < copy.length; i += 4) { sum += Math.abs(copy[i]); cnt++; }
          const avg = sum / Math.max(1, cnt);
          const now = performance.now();

          if (!speaking) {
            preRoll.push(copy);
            preRollSamples += copy.length;
            while (preRollSamples > preRollMaxSamples && preRoll.length > 1) {
              preRollSamples -= preRoll.shift().length;
            }
          }

          if (avg >= 750) {
            lastMs = now;
            if (!speaking) {
              speaking = true;
              startMs = now;
              utterance = [...preRoll];
              utteranceSamples = preRollSamples;
              preRoll = [];
              preRollSamples = 0;
              if (typeof window.speechSynthesis !== "undefined") { try { window.speechSynthesis.cancel(); } catch {} }
              $("micBtn").textContent = "Listening...";
            } else {
              utterance.push(copy);
              utteranceSamples += copy.length;
            }
            if (utteranceSamples >= maxSamples) {
              flushUtterance(now - startMs);
            }
          } else if (speaking) {
            utterance.push(copy);
            utteranceSamples += copy.length;
            if (now - lastMs > 680 || utteranceSamples >= maxSamples) {
              flushUtterance(lastMs - startMs);
            }
          }
        },
        onEnd: () => {
          state.micRunning = false;
          state.micHandle = null;
          $("micBtn").textContent = "Mic Voice";
          $("micBtn").classList.remove("active");
        },
      });
      state.micHandle = handle;
      state.micRunning = true;
      $("micBtn").textContent = "Mic Voice: ON";
      $("micBtn").classList.add("active");
      appendLog("", "Mic Voice active", "Говорите команду голосом (RU/EN) - распознаётся через Gemini STT и сразу идёт на RTX 4090");
    } catch (e) {
      appendLog("err", "Mic error", e.message || String(e));
    }
  }

  /* ---------------- Reticle, Animated Cursor & TTS ---------------- */

  function moveCursor(normX, normY, label) {
    const cx = Math.max(0, Math.min(1000, Number(normX)));
    const cy = Math.max(0, Math.min(1000, Number(normY)));
    const ghost = $("cursorGhost");
    ghost.hidden = false;
    ghost.style.left = `${(cx / 10).toFixed(1)}%`;
    ghost.style.top = `${(cy / 10).toFixed(1)}%`;
    $("cursorTag").textContent = label || "TARGET";

    hctx.clearRect(0, 0, W, H);
    const px = (cx / 1000) * W;
    const py = (cy / 1000) * H;
    hctx.save();
    hctx.strokeStyle = "#a78bfa";
    hctx.lineWidth = 2.5;
    hctx.beginPath();
    hctx.arc(px, py, 20, 0, Math.PI * 2);
    hctx.stroke();
    hctx.fillStyle = "#34d399";
    hctx.beginPath();
    hctx.arc(px, py, 4, 0, Math.PI * 2);
    hctx.fill();
    hctx.restore();
  }

  function speak(text) {
    if (!state.ttsOn || !text || typeof window.speechSynthesis === "undefined") {
      state.ttsPromise = Promise.resolve();
      return state.ttsPromise;
    }
    const p = new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        resolve();
      };
      const guard = setTimeout(finish, Math.min(12000, Math.max(2500, text.length * 95)));
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = /[А-Яа-яЁё]/.test(text) ? "ru-RU" : "en-US";
        u.rate = 1.12;
        u.onend = finish;
        u.onerror = finish;
        window.speechSynthesis.speak(u);
      } catch {
        finish();
      }
    });
    state.ttsPromise = p;
    return p;
  }

  function appendLog(kind, title, sub) {
    const row = document.createElement("div");
    row.className = `log-row ${kind}`;
    row.innerHTML = `<div class="log-top"><span>${escapeHtml(title)}</span><span class="mono">${new Date().toLocaleTimeString()}</span></div><div class="log-sub">${escapeHtml(sub)}</div>`;
    const list = $("actionLog");
    list.prepend(row);
    while (list.children.length > 25) list.lastChild.remove();
  }

  function escapeHtml(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function median(arr) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return Math.round(s[Math.floor(s.length / 2)]);
  }

  /* ---------------- Core GPU Inference Turn ---------------- */

  function buildPrompt(customPrompt) {
    if (state.mode === "grid") {
      return {
        system: `You control a cursor on this 4x4 grid (columns A-D, rows 1-4).
Follow the user's command if they name a specific cell or question; otherwise locate the bright green "CLICK ME" button.
Output EXACTLY 3 lines:
TARGET: <cell label>
BOX: [x1,y1,x2,y2]
SAY: <short callout in user's language>
Use normalized 0..1000 coordinates [x1,y1,x2,y2] for the chosen button's bounding box.`,
        user: customPrompt || "Click the bright green CLICK ME button.",
        maxTokens: 56,
      };
    }
    if (state.mode === "game2048") {
      return {
        system: `You are Open Voice Cursor playing 2048 at maximum speed.
If the user explicitly requests a direction (UP/DOWN/LEFT/RIGHT or вверх/вниз/влево/вправо), follow it; otherwise pick the strongest legal move to merge tiles and grow score.
Output EXACTLY 2 plain lines, no markdown:
MOVE: <UP|DOWN|LEFT|RIGHT>
SAY: <short 4-word reason in user's language>`,
        user: customPrompt || "Pick the best next 2048 move right now.",
        maxTokens: 44,
      };
    }
    return {
      system: `You are SkyDive Realtime GPU Narrator looking through the user's live camera.
Directly answer the user's exact question or voice command about what is visible in the frame.
Output EXACTLY 3 plain lines, no markdown:
OBJECT: <short 2-4 word object name>
XY: <x>,<y>
SAY: <direct, vivid 1-2 sentence answer in Russian if prompt is Russian else English>
Where x,y are integers 0..1000 at the center of the object you are talking about.`,
      user: customPrompt || "Коротко и живо опиши главный объект в кадре по-русски и укажи его координаты XY.",
      maxTokens: 112,
    };
  }

  function isTerminalServerError(msg) {
    return /not running|server_unavailable|project_stopped|app_paused|payment_required|insufficient_balance/i.test(msg);
  }

  async function runOneTurn(customPrompt = "") {
    if (state.inFlight || !state.gpuReady) return;
    if (state.mode === "camera" && !state.hasCamFrame) {
      await startCamera();
      await new Promise((r) => setTimeout(r, 900));
    }

    state.inFlight = true;
    const { system, user, maxTokens } = buildPrompt(customPrompt);
    const dataUrl = captureCompactJpeg();
    const payload = {
      model: MODEL_ID,
      stream: false,
      max_tokens: maxTokens,
      temperature: 0,
      messages: [
        { role: "system", content: system },
        {
          role: "user",
          content: [
            { type: "text", text: user },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
    };
    const kb = (JSON.stringify(payload).length / 1024).toFixed(1);
    $("mPayload").textContent = `${kb} KB`;
    $("streamStateLabel").textContent = "Inferencing on RTX 4090...";

    const t0 = performance.now();
    try {
      const out = await window.flymy.call("vision", payload);
      const totalMs = Math.round(performance.now() - t0);
      const text = out?.choices?.[0]?.message?.content || "";
      const outTokens = out?.usage?.completion_tokens || Math.max(1, Math.round(text.length / 4));
      const tps = (outTokens / Math.max(0.05, totalMs / 1000)).toFixed(1);

      state.latencies.push(totalMs);
      if (state.latencies.length > 30) state.latencies.shift();

      $("mTotal").textContent = `${totalMs} ms`;
      $("mMedian").textContent = `${median(state.latencies)} ms`;
      $("mTps").textContent = `${tps} tok/s`;
      $("streamTokLive").textContent = `${outTokens} tokens`;
      $("streamStateLabel").textContent = `RTX 4090 · ${totalMs} ms`;
      $("tokenOutput").textContent = text;
      $("streamCaption").hidden = false;

      state.consecutiveErrors = 0;
      applyAction(text, totalMs, outTokens);
    } catch (err) {
      const msg = String(err?.message || err);
      state.consecutiveErrors += 1;
      $("streamStateLabel").textContent = "GPU call error";
      $("tokenOutput").textContent = msg;
      appendLog("err", "GPU error", msg);
      if (isTerminalServerError(msg) || state.consecutiveErrors >= 3) {
        stopLoop();
        if (isTerminalServerError(msg)) {
          state.gpuReady = false;
          setGpuStatus("err", "GPU stopped - restart project");
          $("runLoopBtn").disabled = true;
          $("stepOnceBtn").disabled = true;
          $("sendPromptBtn").disabled = true;
          $("streamStateLabel").textContent = "GPU server stopped (auto-loop paused)";
          $("tokenOutput").textContent = `${msg}\n\nRealtime loop paused automatically to avoid error spam. Restart the project or click "Check GPU" once the server is running again.`;
        }
      }
    } finally {
      state.inFlight = false;
    }
  }

  function applyAction(raw, totalMs, outTokens) {
    const sayM = raw.match(/SAY:\s*(.+)/i);
    const say = sayM ? sayM[1].trim() : "";

    if (state.mode === "grid") {
      const boxM = raw.match(/BOX:\s*\[\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*\]/i);
      const xyM = raw.match(/XY:\s*(-?\d+)\s*,\s*(-?\d+)/i);
      const tgtM = raw.match(/TARGET:\s*(\S+)/i);
      state.gridAttempts += 1;
      let hit = false;
      const activeCell = state.gridCells.find((c) => c.active);
      let nx = null;
      let ny = null;
      if (boxM) {
        nx = Math.round((Number(boxM[1]) + Number(boxM[3])) / 2);
        ny = Math.round((Number(boxM[2]) + Number(boxM[4])) / 2);
      } else if (xyM) {
        nx = Number(xyM[1]);
        ny = Number(xyM[2]);
      }
      if (nx !== null && ny !== null && activeCell) {
        const px = (nx / 1000) * W;
        const py = (ny / 1000) * H;
        moveCursor(nx, ny, tgtM ? `CLICK ${tgtM[1]}` : "CLICK");
        hit = px >= activeCell.x && px <= activeCell.x + activeCell.w && py >= activeCell.y && py <= activeCell.y + activeCell.h;
        if (hit) {
          state.gridHits += 1;
          pickNextGridTarget();
          renderSpeedGrid();
        }
      }
      $("capTag").textContent = hit ? "HIT" : "AIM";
      $("capText").textContent = say || `${tgtM ? tgtM[1] : ""} (${totalMs} ms)`;
      $("mScore").textContent = `${state.gridHits} / ${state.gridAttempts}`;
      appendLog(
        hit ? "hit" : "",
        `${hit ? "HIT" : "MISS"} ${tgtM ? tgtM[1] : "?"} · ${totalMs} ms`,
        `${outTokens} tok · ${say || raw.slice(0, 80)}`,
      );
      if (say) speak(say);
      return;
    }

    if (state.mode === "game2048") {
      const mvM = raw.match(/MOVE:\s*(UP|DOWN|LEFT|RIGHT)/i);
      let dir = mvM ? mvM[1].toUpperCase() : "LEFT";
      let moved = apply2048Move(dir);
      if (!moved) {
        for (const fb of ["LEFT", "DOWN", "RIGHT", "UP"]) {
          if (apply2048Move(fb)) { dir = `${dir}->${fb}`; moved = true; break; }
        }
      }
      const swipePos = { UP: [500, 220], DOWN: [500, 780], LEFT: [220, 500], RIGHT: [780, 500] };
      const baseDir = dir.split("->")[0];
      const [sx, sy] = swipePos[baseDir] || [500, 500];
      moveCursor(sx, sy, `SWIPE ${dir}`);
      render2048();
      $("capTag").textContent = `MOVE ${dir}`;
      $("capText").textContent = say || `Score ${state.score2048}`;
      $("mScore").textContent = `${state.score2048} pts`;
      appendLog(moved ? "hit" : "", `MOVE ${dir} · ${totalMs} ms`, `Score ${state.score2048} · ${say}`);
      if (!moved) stopLoop();
      return;
    }

    // Live Camera mode
    const objM = raw.match(/OBJECT:\s*(.+)/i);
    const xyM = raw.match(/XY:\s*(-?\d+)\s*,\s*(-?\d+)/i);
    if (xyM) moveCursor(Number(xyM[1]), Number(xyM[2]), objM ? objM[1].trim() : "OBJECT");
    $("capTag").textContent = objM ? objM[1].trim().toUpperCase() : "CAMERA";
    $("capText").textContent = say || raw;
    $("mScore").textContent = `${totalMs} ms`;
    appendLog("hit", `${objM ? objM[1].trim() : "Camera"} · ${totalMs} ms`, say || raw.slice(0, 110));
    if (say) speak(say);
  }

  async function startLoop() {
    if (state.loopRunning) {
      stopLoop();
      return;
    }
    if (!state.gpuReady) return;
    state.loopRunning = true;
    $("runLoopBtn").textContent = "Stop Realtime Loop";
    $("runLoopBtn").classList.add("running");

    while (state.loopRunning) {
      await runOneTurn($("promptInput").value.trim());
      if (!state.loopRunning) break;
      if (state.ttsOn && state.mode === "camera") {
        await state.ttsPromise;
      }
      if (!state.loopRunning) break;
      await new Promise((r) => setTimeout(r, state.mode === "camera" ? 450 : 140));
    }
  }

  function stopLoop() {
    state.loopRunning = false;
    $("runLoopBtn").textContent = "Start Realtime Loop";
    $("runLoopBtn").classList.remove("running");
  }

  function switchMode(nextMode) {
    stopLoop();
    state.mode = nextMode;
    document.querySelectorAll(".mode-tabs .tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === nextMode);
    });
    hctx.clearRect(0, 0, W, H);
    $("cursorGhost").hidden = true;
    $("camBtn").hidden = nextMode !== "camera";

    if (nextMode === "grid") {
      $("mScoreLabel").textContent = "Grid Hits";
      $("mScore").textContent = `${state.gridHits} / ${state.gridAttempts}`;
      renderSpeedGrid();
    } else if (nextMode === "game2048") {
      $("mScoreLabel").textContent = "2048 Score";
      $("mScore").textContent = `${state.score2048} pts`;
      render2048();
    } else {
      $("mScoreLabel").textContent = "Camera Turn";
      $("mScore").textContent = "-- ms";
      if (!state.camRunning) {
        sctx.fillStyle = "#080d18";
        sctx.fillRect(0, 0, W, H);
        sctx.fillStyle = "#94a3b8";
        sctx.font = "600 18px sans-serif";
        sctx.textAlign = "center";
        sctx.fillText('Click "Start Camera" to stream live webcam frames to RTX 4090', W / 2, H / 2);
        sctx.textAlign = "left";
      }
    }
  }

  document.querySelectorAll(".mode-tabs .tab").forEach((btn) => {
    btn.addEventListener("click", () => switchMode(btn.dataset.mode));
  });
  $("runLoopBtn").addEventListener("click", () => void startLoop());
  $("stepOnceBtn").addEventListener("click", () => void runOneTurn($("promptInput").value.trim()));
  $("camBtn").addEventListener("click", () => void startCamera());
  $("micBtn").addEventListener("click", () => void toggleMic());
  $("reconnectBtn").addEventListener("click", () => void waitForGpuReady());
  $("resetBtn").addEventListener("click", () => {
    stopLoop();
    state.latencies = [];
    if (state.mode === "grid") {
      state.gridHits = 0;
      state.gridAttempts = 0;
      pickNextGridTarget();
      renderSpeedGrid();
      $("mScore").textContent = "0 / 0";
    } else if (state.mode === "game2048") {
      reset2048();
      render2048();
      $("mScore").textContent = "0 pts";
    }
  });
  $("promptForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    void runOneTurn($("promptInput").value.trim());
  });
  $("ttsBtn").addEventListener("click", () => {
    state.ttsOn = !state.ttsOn;
    $("ttsBtn").textContent = state.ttsOn ? "Voice: ON" : "Voice: OFF";
    if (!state.ttsOn && typeof window.speechSynthesis !== "undefined") {
      window.speechSynthesis.cancel();
    }
  });
  $("clearLogBtn").addEventListener("click", () => {
    $("actionLog").innerHTML = "";
  });

  reset2048();
  renderSpeedGrid();
  void waitForGpuReady();
})();
