const bridgeStatus = document.getElementById("bridgeStatus");
const previewImg = document.getElementById("previewImg");
const sampleCanvas = document.getElementById("sampleCanvas");
const altOutput = document.getElementById("altOutput");
const htmlSnippet = document.getElementById("htmlSnippet");
const traceMeta = document.getElementById("traceMeta");
const imageFile = document.getElementById("imageFile");
const stylePrompt = document.getElementById("stylePrompt");

let activeDataUrl = "";

function hasBridge() {
  return typeof window.flymy !== "undefined" && typeof window.flymy.callWithMeta === "function";
}

function drawSampleImage() {
  const ctx = sampleCanvas.getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 320, 180);
  grad.addColorStop(0, "#0ea5e9");
  grad.addColorStop(1, "#4f46e5");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 320, 180);

  ctx.fillStyle = "rgba(255,255,255,0.16)";
  ctx.beginPath();
  ctx.arc(255, 48, 56, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 20px sans-serif";
  ctx.fillText("FlyMy.AI Vision", 22, 74);
  ctx.font = "14px sans-serif";
  ctx.fillText("Migrated from Vercel Alt-Tag", 22, 104);
  ctx.fillText("Zero API Keys Required", 22, 128);

  activeDataUrl = sampleCanvas.toDataURL("image/png");
  previewImg.src = activeDataUrl;
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

function escapeAttr(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

imageFile.addEventListener("change", async () => {
  const file = imageFile.files && imageFile.files[0];
  if (!file) return;
  activeDataUrl = await readAsDataUrl(file);
  previewImg.src = activeDataUrl;
});

document.getElementById("btnSample").addEventListener("click", () => {
  imageFile.value = "";
  drawSampleImage();
});

document.getElementById("btnGenerate").addEventListener("click", async () => {
  if (!activeDataUrl) drawSampleImage();
  const prompt = stylePrompt.value.trim() || "Describe this image in one concise alt attribute.";
  altOutput.textContent = "Generating alt text via Gemini 3.8 Flash Vision...";
  const t0 = performance.now();

  if (!hasBridge()) {
    altOutput.textContent = "window.flymy.callWithMeta is injected automatically when served on FlyMy.AI.";
    return;
  }

  try {
    const res = await window.flymy.callWithMeta("generate_alt", {
      image_data_url: activeDataUrl,
      prompt,
    });
    const ms = Math.round(performance.now() - t0);
    const traceId = res?.traceId || res?.meta?.traceId || "n/a";
    const text =
      (typeof res?.data === "string" && res.data) ||
      res?.data?.text ||
      res?.data?.output ||
      res?.text ||
      JSON.stringify(res?.data ?? res);
    const cleanAlt = String(text).trim().replace(/^["']|["']$/g, "");
    altOutput.textContent = cleanAlt;
    htmlSnippet.innerHTML = `<code>&lt;img src="photo.png" alt="${escapeAttr(cleanAlt)}" /&gt;</code>`;
    traceMeta.textContent = `status=ok · latency=${ms}ms · traceId=${traceId}`;
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    const traceId = err?.traceId || "n/a";
    altOutput.textContent = `Error: ${err?.message || String(err)}`;
    traceMeta.textContent = `status=error · latency=${ms}ms · traceId=${traceId}`;
  }
});

if (hasBridge()) {
  bridgeStatus.textContent = "Bridge: flymy.callWithMeta ready (zero-key vision)";
  bridgeStatus.classList.add("ok");
} else {
  bridgeStatus.textContent = "Bridge: standalone local view";
}

drawSampleImage();
