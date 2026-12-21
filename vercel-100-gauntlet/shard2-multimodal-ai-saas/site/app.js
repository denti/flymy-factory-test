const TINY_RED_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const sdkStatus = document.getElementById("sdkStatus");
const traceMeta = document.getElementById("traceMeta");

function hasBridge() {
  return typeof window.flymy !== "undefined" && typeof window.flymy.callWithMeta === "function";
}

function updateBridgeBadge() {
  if (hasBridge()) {
    sdkStatus.textContent = "Bridge: flymy.callWithMeta ready";
    sdkStatus.classList.add("ok");
  } else {
    sdkStatus.textContent = "Bridge: standalone preview";
  }
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error("file read failed"));
    reader.readAsDataURL(file);
  });
}

async function runCall(route, payload, outEl) {
  outEl.textContent = "Calling " + route + "...";
  const t0 = performance.now();
  if (!hasBridge()) {
    outEl.textContent = "window.flymy.callWithMeta is only injected inside FlyMy.AI hosted pages.";
    return;
  }
  try {
    const res = await window.flymy.callWithMeta(route, payload);
    const ms = Math.round(performance.now() - t0);
    const traceId = res?.traceId || res?.meta?.traceId || "n/a";
    traceMeta.textContent = `route=${route} | status=ok | latency=${ms}ms | traceId=${traceId}`;
    outEl.textContent = JSON.stringify(res, null, 2);
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    const traceId = err?.traceId || "n/a";
    traceMeta.textContent = `route=${route} | status=error | latency=${ms}ms | traceId=${traceId}`;
    outEl.textContent = JSON.stringify(
      { error: err?.message || String(err), code: err?.code, traceId },
      null,
      2
    );
  }
}

document.getElementById("btnVision").addEventListener("click", async () => {
  const file = document.getElementById("visionFile").files[0];
  const image_data_url = file ? await readAsDataUrl(file) : TINY_RED_PNG;
  const prompt = document.getElementById("visionPrompt").value.trim() || "Describe this image.";
  await runCall("inspect", { image_data_url, prompt }, document.getElementById("outVision"));
});

document.getElementById("btnTriage").addEventListener("click", async () => {
  const state = document.getElementById("triageState").value.trim();
  await runCall("triage", { state }, document.getElementById("outTriage"));
});

document.getElementById("btnImage").addEventListener("click", async () => {
  const prompt = document.getElementById("imgPrompt").value.trim();
  await runCall("generate", { prompt }, document.getElementById("outImage"));
});

document.getElementById("btnAudio").addEventListener("click", async () => {
  const file = document.getElementById("audioFile").files[0];
  if (!file) {
    document.getElementById("outAudio").textContent = "Select a WAV, MP3, or WebM file first.";
    return;
  }
  const audio_data_url = await readAsDataUrl(file);
  await runCall("transcribe", { audio_data_url, prompt: "Transcribe cleanly." }, document.getElementById("outAudio"));
});

updateBridgeBadge();
