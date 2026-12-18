(() => {
  const $ = (id) => document.getElementById(id);

  const camCanvas = $("camCanvas");
  const camCtx = camCanvas.getContext("2d", { willReadFrequently: true });
  const overlayCanvas = $("overlayCanvas");
  const overlayCtx = overlayCanvas.getContext("2d");

  const I18N = {
    ru: {
      emptyTitle: "Наведи камеру на любой объект",
      emptyDesc:
        "SkyDive Camera видит предмет в кадре, подсвечивает его рамкой и рассказывает о нём голосом в реальном времени.",
      startCam: "Включить камеру",
      stopCam: "Выключить камеру",
      uploadPhoto: "Загрузить фото",
      sampleFrame: "Тестовый кадр",
      autoOn: "Авто-рассказ: ВКЛ",
      autoOff: "Авто-рассказ: ВЫКЛ",
      micOn: "Микрофон: ВКЛ",
      micOff: "Микрофон",
      inspectNow: "Рассказать о кадре",
      analyzing: "Анализирую...",
      askPlaceholder: "Спроси о том, что в кадре (например: что это за предмет?)",
      askBtn: "Спросить",
      feedTitle: "Лента наблюдений",
      placeholder: "Включи камеру, загрузи фото или нажми «Тест-кадр», затем «Рассказать о кадре».",
      voiceOn: "Голос: ВКЛ",
      voiceOff: "Голос: ВЫКЛ",
      camIdle: "Камера выключена",
      camLive: "Камера LIVE",
      camStarting: "Запуск камеры...",
      staticFrame: "Фото в кадре",
      defaultPrompt:
        "Опиши главный объект в кадре по-русски живо и коротко (1-2 предложения), отметь его точные координаты target.",
      chips: [
        "Что это за предмет? Расскажи интересно",
        "Прочитай весь текст на этом объекте",
        "Что лежит на столе и для чего это нужно?",
        "Оцени бренд, модель и примерную стоимость",
      ],
    },
    en: {
      emptyTitle: "Point the camera at any object",
      emptyDesc:
        "SkyDive Camera sees what is in front of you, locks onto the object with a reticle, and narrates it aloud in realtime.",
      startCam: "Start Camera",
      stopCam: "Stop Camera",
      uploadPhoto: "Upload Photo",
      sampleFrame: "Sample Frame",
      autoOn: "Live Narrator: ON",
      autoOff: "Live Narrator: OFF",
      micOn: "Mic: LIVE",
      micOff: "Microphone",
      inspectNow: "Describe Frame",
      analyzing: "Analyzing...",
      askPlaceholder: "Ask about anything in view (e.g. what object is this?)",
      askBtn: "Ask",
      feedTitle: "Live Observations",
      placeholder: "Start the camera, upload a photo, or load Sample Frame, then tap Describe Frame.",
      voiceOn: "Voice: ON",
      voiceOff: "Voice: OFF",
      camIdle: "Camera idle",
      camLive: "Camera LIVE",
      camStarting: "Starting camera...",
      staticFrame: "Photo loaded",
      defaultPrompt:
        "Describe the main object in view in English concisely and vividly (1-2 sentences), with accurate target coordinates.",
      chips: [
        "What is this object? Tell me something interesting",
        "Read any visible text or labels",
        "Identify the brand, model, and rough price",
        "What am I holding right now?",
      ],
    },
  };

  const state = {
    lang: "ru",
    ttsEnabled: true,
    camHandle: null,
    camRunning: false,
    hasFrame: false,
    frameW: 640,
    frameH: 480,
    fpsCount: 0,
    lastFpsTick: performance.now(),
    liveNarrator: false,
    narratorTimer: null,
    inFlight: false,
    lastSignature: null,
    micHandle: null,
    micRunning: false,
    speechRec: null,
    engineMode: "cloud", // "cloud" | "relay"
    relayUrl: "",
    relayModel: "Qwen/Qwen3-VL-4B-Instruct",
    relayKey: "",
    intervalSec: 4,
    skipStatic: true,
    lastTarget: null,
    history: [],
  };

  function t(key) {
    return I18N[state.lang][key];
  }

  function applyLang() {
    $("emptyTitle").textContent = t("emptyTitle");
    $("emptyDesc").textContent = t("emptyDesc");
    $("heroStartCam").textContent = t("startCam");
    $("heroUploadLabel").textContent = t("uploadPhoto");
    $("heroSampleBtn").textContent = t("sampleFrame");
    $("camToggleBtn").textContent = state.camRunning ? t("stopCam") : t("startCam");
    $("camToggleBtn").classList.toggle("stop", state.camRunning);
    $("liveNarratorBtn").textContent = state.liveNarrator ? t("autoOn") : t("autoOff");
    $("liveNarratorBtn").classList.toggle("active", state.liveNarrator);
    $("micToggleBtn").textContent = state.micRunning ? t("micOn") : t("micOff");
    $("micToggleBtn").classList.toggle("active", state.micRunning);
    $("inspectNowBtn").textContent = state.inFlight ? t("analyzing") : t("inspectNow");
    $("promptInput").placeholder = t("askPlaceholder");
    $("askSendBtn").textContent = t("askBtn");
    $("feedTitle").textContent = t("feedTitle");
    $("ttsLabel").textContent = state.ttsEnabled ? t("voiceOn") : t("voiceOff");
    if (!state.history.length && $("resultPlaceholder")) {
      $("resultPlaceholder").textContent = t("placeholder");
    }
    renderChips();
    updateStatusBadge();
  }

  function renderChips() {
    const wrap = $("quickChips");
    wrap.innerHTML = "";
    for (const text of t("chips")) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      btn.textContent = text;
      btn.addEventListener("click", () => {
        $("promptInput").value = text;
        void inspectFrame(text, { force: true });
      });
      wrap.appendChild(btn);
    }
  }

  function updateStatusBadge(custom) {
    const badge = $("camStateBadge");
    badge.classList.remove("live", "busy");
    if (custom) {
      badge.textContent = custom;
      badge.classList.add("busy");
      return;
    }
    if (state.inFlight) {
      badge.textContent = t("analyzing");
      badge.classList.add("busy");
    } else if (state.camRunning) {
      badge.textContent = t("camLive");
      badge.classList.add("live");
    } else if (state.hasFrame) {
      badge.textContent = t("staticFrame");
    } else {
      badge.textContent = t("camIdle");
    }
    $("liveDot").classList.toggle("live", state.camRunning || state.liveNarrator);
  }

  function setCanvasSize(w, h) {
    if (w > 0 && h > 0 && (camCanvas.width !== w || camCanvas.height !== h)) {
      camCanvas.width = w;
      camCanvas.height = h;
      overlayCanvas.width = w;
      overlayCanvas.height = h;
      state.frameW = w;
      state.frameH = h;
      $("resBadge").textContent = `${w}x${h}`;
    }
  }

  function drawReticle(target) {
    overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    if (!target) return;
    const W = overlayCanvas.width;
    const H = overlayCanvas.height;
    const clamp = (n) => Math.max(0, Math.min(1000, Number(n)));

    if (Array.isArray(target.box) && target.box.length === 4) {
      const [x1, y1, x2, y2] = target.box.map(clamp);
      const bx = (Math.min(x1, x2) / 1000) * W;
      const by = (Math.min(y1, y2) / 1000) * H;
      const bw = (Math.abs(x2 - x1) / 1000) * W;
      const bh = (Math.abs(y2 - y1) / 1000) * H;
      if (bw > 8 && bh > 8) {
        overlayCtx.save();
        overlayCtx.fillStyle = "rgba(124, 58, 237, 0.10)";
        overlayCtx.fillRect(bx, by, bw, bh);
        overlayCtx.strokeStyle = "#a78bfa";
        overlayCtx.lineWidth = 2.5;
        const corner = Math.min(22, bw * 0.22, bh * 0.22);
        const drawCorner = (cx, cy, dx, dy) => {
          overlayCtx.beginPath();
          overlayCtx.moveTo(cx + dx * corner, cy);
          overlayCtx.lineTo(cx, cy);
          overlayCtx.lineTo(cx, cy + dy * corner);
          overlayCtx.stroke();
        };
        drawCorner(bx, by, 1, 1);
        drawCorner(bx + bw, by, -1, 1);
        drawCorner(bx, by + bh, 1, -1);
        drawCorner(bx + bw, by + bh, -1, -1);

        if (target.label) {
          overlayCtx.font = "600 13px -apple-system, BlinkMacSystemFont, Inter, sans-serif";
          const label = String(target.label).slice(0, 32);
          const tw = overlayCtx.measureText(label).width;
          const lx = Math.max(6, Math.min(W - tw - 18, bx));
          const ly = by > 28 ? by - 26 : by + 8;
          overlayCtx.fillStyle = "rgba(124, 58, 237, 0.92)";
          overlayCtx.beginPath();
          overlayCtx.roundRect(lx, ly, tw + 14, 22, 6);
          overlayCtx.fill();
          overlayCtx.fillStyle = "#ffffff";
          overlayCtx.fillText(label, lx + 7, ly + 15);
        }
        overlayCtx.restore();
      }
    }

    if (Number.isFinite(Number(target.x)) && Number.isFinite(Number(target.y))) {
      const px = (clamp(target.x) / 1000) * W;
      const py = (clamp(target.y) / 1000) * H;
      overlayCtx.save();
      overlayCtx.strokeStyle = "#34d399";
      overlayCtx.lineWidth = 2;
      overlayCtx.beginPath();
      overlayCtx.arc(px, py, 10, 0, Math.PI * 2);
      overlayCtx.stroke();
      overlayCtx.fillStyle = "#34d399";
      overlayCtx.beginPath();
      overlayCtx.arc(px, py, 3, 0, Math.PI * 2);
      overlayCtx.fill();
      overlayCtx.restore();
    }
  }

  function frameSignature() {
    // 16x12 downsampled luma signature for fast motion/scene-change detection
    const small = document.createElement("canvas");
    small.width = 16;
    small.height = 12;
    const sctx = small.getContext("2d");
    sctx.drawImage(camCanvas, 0, 0, 16, 12);
    const data = sctx.getImageData(0, 0, 16, 12).data;
    const luma = new Uint8Array(192);
    for (let i = 0; i < 192; i++) {
      const p = i * 4;
      luma[i] = (data[p] * 3 + data[p + 1] * 6 + data[p + 2]) / 10;
    }
    return luma;
  }

  function signatureDiff(a, b) {
    if (!a || !b || a.length !== b.length) return 999;
    let total = 0;
    for (let i = 0; i < a.length; i++) total += Math.abs(a[i] - b[i]);
    return total / a.length;
  }

  function speakText(text) {
    if (!state.ttsEnabled || !text || typeof window.speechSynthesis === "undefined") return;
    try {
      window.speechSynthesis.cancel(); // instant barge-in interrupt
      const utter = new SpeechSynthesisUtterance(text);
      const isCyrillic = /[А-Яа-яЁё]/.test(text);
      utter.lang = isCyrillic ? "ru-RU" : "en-US";
      utter.rate = 1.06;
      const voices = window.speechSynthesis.getVoices() || [];
      const prefix = isCyrillic ? "ru" : "en";
      const preferred = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(prefix));
      if (preferred) utter.voice = preferred;
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore speech synthesis restrictions
    }
  }

  async function drawJpegBuffer(jpegBuffer, width, height) {
    setCanvasSize(width, height);
    const blob = new Blob([jpegBuffer], { type: "image/jpeg" });
    if (typeof createImageBitmap === "function") {
      const bmp = await createImageBitmap(blob);
      camCtx.drawImage(bmp, 0, 0, width, height);
      bmp.close();
    } else {
      const url = URL.createObjectURL(blob);
      await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          camCtx.drawImage(img, 0, 0, width, height);
          URL.revokeObjectURL(url);
          resolve();
        };
        img.onerror = (e) => {
          URL.revokeObjectURL(url);
          reject(e);
        };
        img.src = url;
      });
    }
    state.hasFrame = true;
    $("emptyOverlay").hidden = true;
    state.fpsCount += 1;
    const now = performance.now();
    if (now - state.lastFpsTick >= 1000) {
      $("fpsBadge").textContent = `${Math.round((state.fpsCount * 1000) / (now - state.lastFpsTick))} fps`;
      state.fpsCount = 0;
      state.lastFpsTick = now;
    }
  }

  async function pumpCameraLoop(handle) {
    while (state.camRunning && state.camHandle === handle) {
      try {
        const frame = await handle.nextFrame();
        if (!state.camRunning || state.camHandle !== handle) break;
        await drawJpegBuffer(frame.jpeg, frame.width, frame.height);
        await new Promise((r) => setTimeout(r, 45));
      } catch (err) {
        if (!state.camRunning) break;
        showError(`Camera stream ended: ${err.message || err}`);
        stopCamera();
        break;
      }
    }
  }

  async function startCamera() {
    if (state.camRunning) return;
    updateStatusBadge(t("camStarting"));
    try {
      if (window.flymy && window.flymy.available && window.flymy.camera) {
        const handle = await window.flymy.camera.start({
          onEnd: () => {
            if (state.camRunning) stopCamera();
          },
        });
        state.camHandle = handle;
        state.camRunning = true;
        setCanvasSize(handle.width, handle.height);
        $("liveNarratorBtn").disabled = false;
        applyLang();
        void pumpCameraLoop(handle);
        return;
      }
      // Standalone local fallback (outside FlyMy iframe)
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("Camera API unavailable in this browser");
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      const w = Math.min(640, video.videoWidth || 640);
      const h = Math.min(480, video.videoHeight || 480);
      setCanvasSize(w, h);
      const localHandle = {
        width: w,
        height: h,
        stop: () => {
          stream.getTracks().forEach((tr) => tr.stop());
          video.srcObject = null;
        },
        nextFrame: async () => {
          camCtx.drawImage(video, 0, 0, w, h);
          state.hasFrame = true;
          $("emptyOverlay").hidden = true;
          state.fpsCount += 1;
          const now = performance.now();
          if (now - state.lastFpsTick >= 1000) {
            $("fpsBadge").textContent = `${Math.round((state.fpsCount * 1000) / (now - state.lastFpsTick))} fps`;
            state.fpsCount = 0;
            state.lastFpsTick = now;
          }
          await new Promise((r) => setTimeout(r, 60));
          return null;
        },
      };
      state.camHandle = localHandle;
      state.camRunning = true;
      $("liveNarratorBtn").disabled = false;
      applyLang();
      (async () => {
        while (state.camRunning && state.camHandle === localHandle) {
          await localHandle.nextFrame();
        }
      })();
    } catch (err) {
      updateStatusBadge();
      showError(`Не удалось включить камеру: ${err.message || err}`);
    }
  }

  function stopCamera() {
    state.camRunning = false;
    setLiveNarrator(false);
    if (state.camHandle) {
      try {
        state.camHandle.stop();
      } catch {}
      state.camHandle = null;
    }
    $("fpsBadge").textContent = "0 fps";
    $("liveNarratorBtn").disabled = !state.hasFrame;
    applyLang();
  }

  function setLiveNarrator(on) {
    state.liveNarrator = Boolean(on);
    if (state.narratorTimer) {
      clearInterval(state.narratorTimer);
      state.narratorTimer = null;
    }
    if (state.liveNarrator) {
      void inspectFrame(t("defaultPrompt"), { force: true });
      state.narratorTimer = setInterval(() => {
        if (!state.inFlight && state.hasFrame) {
          void inspectFrame(t("defaultPrompt"), { force: !state.skipStatic });
        }
      }, Math.max(2000, state.intervalSec * 1000));
    }
    applyLang();
  }

  async function toggleMic() {
    if (state.micRunning) {
      stopMic();
      return;
    }
    $("micToggleBtn").disabled = true;
    try {
      if (!window.flymy || !window.flymy.microphone) {
        throw new Error("FlyMy microphone bridge unavailable");
      }
      const bars = Array.from($("micBars").querySelectorAll("span"));
      let speaking = false;
      let speechStartMs = 0;
      let lastVoiceMs = 0;
      const VOICE_THRESHOLD = 900;

      const handle = await window.flymy.microphone.start({
        sampleRate: 16000,
        onChunk: (pcm16) => {
          let sum = 0;
          let count = 0;
          for (let i = 0; i < pcm16.length; i += 4) {
            sum += Math.abs(pcm16[i]);
            count += 1;
          }
          const avg = sum / Math.max(1, count);
          const norm = Math.min(1, avg / 4500);
          bars.forEach((b, idx) => {
            const jitter = 0.65 + ((idx * 17) % 10) / 20;
            b.style.height = `${Math.max(3, Math.round(norm * 14 * jitter))}px`;
          });

          const now = performance.now();
          if (avg >= VOICE_THRESHOLD) {
            lastVoiceMs = now;
            if (!speaking) {
              speaking = true;
              speechStartMs = now;
              // Instant barge-in: stop TTS immediately when user speaks
              if (typeof window.speechSynthesis !== "undefined") {
                try {
                  window.speechSynthesis.cancel();
                } catch {}
              }
              $("micStatusText").textContent = state.lang === "ru" ? "Слушаю..." : "Listening...";
            }
          } else if (speaking && now - lastVoiceMs > 750) {
            const dur = lastVoiceMs - speechStartMs;
            speaking = false;
            $("micStatusText").textContent = state.lang === "ru" ? "Микрофон LIVE (VAD)" : "Mic LIVE (VAD)";
            if (dur >= 300 && !state.inFlight && state.hasFrame) {
              void inspectFrame($("promptInput").value || t("defaultPrompt"), { force: true });
            }
          }
        },
        onEnd: () => stopMic(),
      });
      state.micHandle = handle;
      state.micRunning = true;
      $("micMeter").hidden = false;
      $("micStatusText").textContent = state.lang === "ru" ? "Микрофон LIVE (VAD)" : "Mic LIVE (VAD)";
      applyLang();
    } catch (err) {
      showError(`Микрофон недоступен: ${err.message || err}`);
    } finally {
      $("micToggleBtn").disabled = false;
    }
  }

  function stopMic() {
    state.micRunning = false;
    if (state.micHandle) {
      try {
        state.micHandle.stop();
      } catch {}
      state.micHandle = null;
    }
    $("micMeter").hidden = true;
    applyLang();
  }

  function parseVisionJson(rawText) {
    const cleaned = String(rawText || "")
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/```$/i, "")
      .trim();
    try {
      const obj = JSON.parse(cleaned);
      if (obj && typeof obj === "object") return obj;
    } catch {
      const m = cleaned.match(/\{[\s\S]*\}/);
      if (m) {
        try {
          return JSON.parse(m[0]);
        } catch {}
      }
    }
    return {
      object: state.lang === "ru" ? "Наблюдение" : "Observation",
      summary: cleaned || "(empty response)",
      details: [],
      target: null,
    };
  }

  async function callVision(imageDataUrl, prompt) {
    if (state.engineMode === "relay" && state.relayUrl) {
      const headers = { "Content-Type": "application/json", Accept: "text/event-stream" };
      if (state.relayKey) headers.Authorization = `Bearer ${state.relayKey}`;
      const res = await fetch(state.relayUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: state.relayModel || "Qwen/Qwen3-VL-4B-Instruct",
          stream: true,
          max_tokens: 320,
          temperature: 0.2,
          messages: [
            {
              role: "system",
              content:
                'Return ONLY valid JSON: {"object":"...","summary":"...","details":["..."],"target":{"label":"...","x":500,"y":500,"box":[200,200,800,800]}}',
            },
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: imageDataUrl } },
              ],
            },
          ],
        }),
      });
      if (!res.ok) throw new Error(`Relay HTTP ${res.status}: ${(await res.text()).slice(0, 180)}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let full = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          const s = line.trim();
          if (!s.startsWith("data:")) continue;
          const p = s.slice(5).trim();
          if (p === "[DONE]") continue;
          try {
            const j = JSON.parse(p);
            const delta = j?.choices?.[0]?.delta?.content || "";
            if (delta) full += delta;
          } catch {}
        }
      }
      return full;
    }

    if (!window.flymy || !window.flymy.available) {
      throw new Error("Открой этот сайт на FlyMy.AI, чтобы вызывать встроенную VLM-модель.");
    }
    const out = await window.flymy.call("inspect", {
      image_data_url: imageDataUrl,
      prompt,
    });
    return (out && (out.text || out.analysis)) || JSON.stringify(out);
  }

  function showError(msg) {
    $("activeResult").innerHTML = `<div class="result-error">${escapeHtml(msg)}</div>`;
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderResult(parsed, latencyMs, thumbUrl) {
    const detailsHtml = Array.isArray(parsed.details) && parsed.details.length
      ? `<ul class="result-details">${parsed.details.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}</ul>`
      : "";
    $("activeResult").innerHTML = `
      <div class="result-title-row">
        <span class="result-object">${escapeHtml(parsed.object || "Object")}</span>
        <span class="result-meta mono">${latencyMs} ms</span>
      </div>
      <p class="result-summary">${escapeHtml(parsed.summary || "")}</p>
      ${detailsHtml}
    `;

    $("captionBar").hidden = false;
    $("captionObject").textContent = parsed.object || "";
    $("captionText").textContent = parsed.summary || "";
    drawReticle(parsed.target || null);

    state.history.unshift({
      object: parsed.object || "Object",
      summary: parsed.summary || "",
      latencyMs,
      thumbUrl,
      at: new Date().toLocaleTimeString(),
    });
    if (state.history.length > 15) state.history.pop();
    renderHistory();
  }

  function renderHistory() {
    const list = $("historyList");
    list.innerHTML = "";
    for (const item of state.history) {
      const el = document.createElement("div");
      el.className = "history-item";
      el.innerHTML = `
        <img class="history-thumb" src="${item.thumbUrl}" alt="" />
        <div class="history-body">
          <h4>${escapeHtml(item.object)}</h4>
          <p>${escapeHtml(item.summary)}</p>
          <div class="history-time mono">${item.at} · ${item.latencyMs} ms</div>
        </div>
      `;
      list.appendChild(el);
    }
  }

  async function inspectFrame(promptText, options = {}) {
    if (state.inFlight) return;
    if (!state.hasFrame) {
      loadSampleScene();
    }
    const sig = frameSignature();
    if (!options.force && state.skipStatic && state.lastSignature && signatureDiff(sig, state.lastSignature) < 5.5) {
      return;
    }
    state.lastSignature = sig;
    state.inFlight = true;
    $("inspectNowBtn").disabled = true;
    applyLang();

    const t0 = performance.now();
    const imageDataUrl = camCanvas.toDataURL("image/jpeg", 0.8);
    const prompt = (promptText || "").trim() || t("defaultPrompt");
    try {
      const raw = await callVision(imageDataUrl, prompt);
      const latencyMs = Math.round(performance.now() - t0);
      $("latencyBadge").textContent = `${latencyMs} ms`;
      const parsed = parseVisionJson(raw);
      renderResult(parsed, latencyMs, imageDataUrl);
      speakText(parsed.summary);
    } catch (err) {
      showError(err.message || String(err));
    } finally {
      state.inFlight = false;
      $("inspectNowBtn").disabled = false;
      applyLang();
    }
  }

  function loadSampleScene() {
    stopCamera();
    setCanvasSize(640, 480);
    // Draw a crisp desk scene with a red espresso mug, laptop, and sticky note so VLM grounding can be tested anywhere
    const g = camCtx.createLinearGradient(0, 0, 0, 480);
    g.addColorStop(0, "#1d2436");
    g.addColorStop(0.62, "#2b3248");
    g.addColorStop(0.62, "#5c4332");
    g.addColorStop(1, "#3f2c20");
    camCtx.fillStyle = g;
    camCtx.fillRect(0, 0, 640, 480);

    // Silver laptop on the left
    camCtx.fillStyle = "#cfd6e3";
    camCtx.fillRect(70, 140, 260, 175);
    camCtx.fillStyle = "#111827";
    camCtx.fillRect(82, 152, 236, 150);
    camCtx.fillStyle = "#34d399";
    camCtx.font = "bold 20px monospace";
    camCtx.fillText("FlyMy.AI LIVE", 120, 215);
    camCtx.fillStyle = "#94a3b8";
    camCtx.font = "14px monospace";
    camCtx.fillText("RTX 4090 · 782ms TTFT", 112, 245);
    camCtx.fillStyle = "#e2e8f0";
    camCtx.beginPath();
    camCtx.moveTo(55, 315);
    camCtx.lineTo(345, 315);
    camCtx.lineTo(370, 342);
    camCtx.lineTo(35, 342);
    camCtx.closePath();
    camCtx.fill();

    // Bright red ceramic coffee mug on the right
    camCtx.fillStyle = "#dc2626";
    camCtx.beginPath();
    camCtx.roundRect(430, 235, 110, 125, 14);
    camCtx.fill();
    camCtx.strokeStyle = "#dc2626";
    camCtx.lineWidth = 14;
    camCtx.beginPath();
    camCtx.arc(542, 295, 28, -Math.PI / 2, Math.PI / 2);
    camCtx.stroke();
    camCtx.fillStyle = "#fef2f2";
    camCtx.font = "bold 16px sans-serif";
    camCtx.fillText("COFFEE", 452, 304);

    // Steam wisps
    camCtx.strokeStyle = "rgba(255,255,255,0.45)";
    camCtx.lineWidth = 4;
    for (const sx of [465, 485, 505]) {
      camCtx.beginPath();
      camCtx.moveTo(sx, 222);
      camCtx.quadraticCurveTo(sx - 10, 200, sx + 4, 182);
      camCtx.stroke();
    }

    // Yellow sticky note
    camCtx.fillStyle = "#fde047";
    camCtx.fillRect(365, 125, 105, 95);
    camCtx.fillStyle = "#1f2937";
    camCtx.font = "bold 14px sans-serif";
    camCtx.fillText("SHIP PROD", 378, 165);
    camCtx.fillText("TODAY!", 390, 188);

    state.hasFrame = true;
    state.lastSignature = null;
    $("emptyOverlay").hidden = true;
    $("liveNarratorBtn").disabled = false;
    overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    updateStatusBadge();
  }

  function loadFile(file) {
    if (!file) return;
    stopCamera();
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 640 / img.naturalWidth, 480 / img.naturalHeight);
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      setCanvasSize(w, h);
      camCtx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      state.hasFrame = true;
      state.lastSignature = null;
      $("emptyOverlay").hidden = true;
      $("liveNarratorBtn").disabled = false;
      overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
      updateStatusBadge();
      void inspectFrame($("promptInput").value || t("defaultPrompt"), { force: true });
    };
    img.src = url;
  }

  // Event wiring
  $("heroStartCam").addEventListener("click", () => void startCamera());
  $("camToggleBtn").addEventListener("click", () => (state.camRunning ? stopCamera() : void startCamera()));
  $("liveNarratorBtn").addEventListener("click", () => setLiveNarrator(!state.liveNarrator));
  $("micToggleBtn").addEventListener("click", () => void toggleMic());
  $("inspectNowBtn").addEventListener("click", () => void inspectFrame($("promptInput").value || t("defaultPrompt"), { force: true }));
  $("heroSampleBtn").addEventListener("click", () => {
    loadSampleScene();
    void inspectFrame(t("defaultPrompt"), { force: true });
  });
  $("sampleBtn").addEventListener("click", () => loadSampleScene());
  $("fileInput").addEventListener("change", (ev) => loadFile(ev.target.files && ev.target.files[0]));
  $("askForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    void inspectFrame($("promptInput").value || t("defaultPrompt"), { force: true });
  });
  $("ttsToggle").addEventListener("click", () => {
    state.ttsEnabled = !state.ttsEnabled;
    if (!state.ttsEnabled && typeof window.speechSynthesis !== "undefined") {
      window.speechSynthesis.cancel();
    }
    applyLang();
  });
  $("clearFeedBtn").addEventListener("click", () => {
    state.history = [];
    renderHistory();
    overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    $("captionBar").hidden = true;
    $("activeResult").innerHTML = `<div class="result-placeholder" id="resultPlaceholder">${escapeHtml(t("placeholder"))}</div>`;
  });

  document.querySelectorAll(".lang-switch .pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".lang-switch .pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.lang = btn.dataset.lang;
      applyLang();
    });
  });

  $("settingsToggle").addEventListener("click", () => {
    $("settingsModal").hidden = false;
  });
  $("settingsClose").addEventListener("click", () => {
    $("settingsModal").hidden = true;
  });
  $("engineMode").addEventListener("change", (ev) => {
    $("relayFields").hidden = ev.target.value !== "relay";
  });
  $("settingsSave").addEventListener("click", () => {
    state.engineMode = $("engineMode").value;
    state.relayUrl = $("relayUrl").value.trim();
    state.relayModel = $("relayModel").value.trim() || "Qwen/Qwen3-VL-4B-Instruct";
    state.relayKey = $("relayKey").value.trim();
    state.intervalSec = Math.max(2, Number($("intervalSec").value) || 4);
    state.skipStatic = $("skipStaticCheck").checked;
    $("enginePill").textContent =
      state.engineMode === "relay"
        ? `GPU Relay - ${state.relayModel}`
        : "Cloud Vision - gemini-3.8-flash";
    $("settingsModal").hidden = true;
    if (state.liveNarrator) setLiveNarrator(true);
  });

  applyLang();
})();
