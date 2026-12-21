async function loadSettings() {
  try {
    const res = await fetch("flymy.settings.json");
    if (!res.ok) return;
    const cfg = await res.json();
    if (cfg.release_marker) {
      document.getElementById("meta-marker").textContent = cfg.release_marker;
    }
    if (cfg.release_version) {
      document.getElementById("meta-version").textContent = "v" + cfg.release_version;
    }
    if (cfg.gpu_policy) {
      document.getElementById("meta-policy").textContent = cfg.gpu_policy;
    }
  } catch (_) {}
}

async function refreshGpuStatus() {
  const el = document.getElementById("gpu-status");
  if (!window.flymy || !window.flymy.resourceStatus) {
    el.textContent = "SDK unavailable in offline preview.";
    return;
  }
  try {
    const st = await window.flymy.resourceStatus("vision");
    el.textContent = "State: " + (st.state || "unknown") + (st.phase ? " (" + st.phase + ")" : "");
  } catch (err) {
    el.textContent = "Status check: " + (err.code || err.message || String(err));
  }
}

document.getElementById("btn-status").addEventListener("click", refreshGpuStatus);
document.getElementById("btn-wake").addEventListener("click", async () => {
  const out = document.getElementById("probe-output");
  try {
    const res = await window.flymy.wake("vision");
    out.textContent = JSON.stringify(res, null, 2);
  } catch (err) {
    out.textContent = "Wake refused (" + (err.code || "error") + "): " + (err.message || String(err));
  }
});

document.getElementById("probe-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const out = document.getElementById("probe-output");
  const prompt = document.getElementById("prompt-input").value.trim() || "Describe this test.";
  try {
    const res = await window.flymy.callWithMeta("vision", {
      model: "Qwen/Qwen2.5-VL-7B-Instruct",
      messages: [{ role: "user", content: prompt }],
    });
    out.textContent = JSON.stringify(res, null, 2);
  } catch (err) {
    out.textContent = "Route call error (traceId=" + (err.traceId || "none") + "): " + (err.code || err.message);
  }
});

loadSettings();
refreshGpuStatus();
