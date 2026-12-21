async function init() {
  const out = document.getElementById("settings-out");
  const badge = document.getElementById("marker-badge");
  try {
    const res = await fetch("./flymy.settings.json");
    if (res.ok) {
      const cfg = await res.json();
      if (cfg.release_marker && badge) {
        badge.textContent = cfg.release_marker;
      }
      if (out) {
        out.textContent = JSON.stringify(cfg, null, 2);
      }
    }
  } catch (err) {
    if (out) out.textContent = "Preview runtime ready.";
  }
}
init();
