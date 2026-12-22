// The heads-up display: health bars, round and timer, the coach's line and the live Jev panel
// (current decision, round trip, top probabilities, a latency sparkline against the ~200 ms
// human reaction line, decisions per minute and who produced the move).
import { ACTION_LABEL, COMBAT } from "./config.js";
import { pixelText } from "./textures.js";

const $ = (id) => document.getElementById(id);

const SOURCE_TEXT = {
  jev: "Jev 1.13 via FlyMyAI",
  mock: "offline mock of Jev",
  local: "local rules",
};

export class Hud {
  constructor() {
    this.el = $("hud");
    this.youBar = $("you-bar");
    this.jevBar = $("jev-bar");
    this.youHp = $("you-hp");
    this.jevHp = $("jev-hp");
    this.roundN = $("round-n");
    this.roundOf = $("round-of");
    this.timer = $("timer");
    this.pips = $("pips");
    this.coachText = $("coach-text");
    this.coachSrc = $("coach-src");
    this.coachBox = $("coach-line");
    this.action = $("jev-action");
    this.ms = $("jev-ms");
    this.probs = $("jev-probs");
    this.avg = $("jev-avg");
    this.dpm = $("jev-dpm");
    this.src = $("jev-src");
    this.trail = $("jev-trail");
    this.pulse = $("jev-pulse");
    this.spend = $("jev-spend");
    this.spark = $("jev-spark");
    this.blocks = $("blocks-n");
    this.cool = $("cool");
    this.big = $("big");
    this.toastBox = $("toasts");
    this.vig = $("vignette");
    this.hint = $("hint");
    this.lat = [];
    this.lastTrail = [];
    this.bigTimer = 0;
    this.cache = {};
  }

  show(on) {
    this.el.hidden = !on;
  }

  set(key, el, value, prop = "textContent") {
    if (this.cache[key] === value) return;
    this.cache[key] = value;
    el[prop] = value;
  }

  bars(you, jev) {
    const f = (v) => Math.max(0, Math.min(1, v / COMBAT.HP));
    this.set("ybar", this.youBar.style, `${(f(you) * 100).toFixed(1)}%`, "width");
    this.set("jbar", this.jevBar.style, `${(f(jev) * 100).toFixed(1)}%`, "width");
    this.set("yhp", this.youHp, String(Math.ceil(Math.max(0, you))));
    this.set("jhp", this.jevHp, String(Math.ceil(Math.max(0, jev))));
    this.youBar.parentElement.classList.toggle("low", you <= 6);
    this.jevBar.parentElement.classList.toggle("low", jev <= 6);
  }

  round(n, of, timeLeft, wins) {
    this.set("rn", this.roundN, String(n));
    this.set("ro", this.roundOf, String(of));
    const t = Math.max(0, Math.ceil(timeLeft));
    this.set("tm", this.timer, `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`);
    this.timer.classList.toggle("urgent", timeLeft <= 10);
    const key = `${wins.you}-${wins.jev}`;
    if (this.cache.pips !== key) {
      this.cache.pips = key;
      const dots = (n2, cls) => [0, 1].map((i) => `<i class="${cls}${i < n2 ? " on" : ""}"></i>`).join("");
      this.pips.innerHTML = `<span class="you">${dots(wins.you, "you")}</span><span class="vs">wins</span><span class="jev">${dots(wins.jev, "jev")}</span>`;
    }
  }

  coach(line, source, stance) {
    this.set("ct", this.coachText, line);
    const tag = source === "agent" ? "coach agent" : source === "mock" ? "mock coach" : source === "opening" ? "opening plan" : "local coach";
    this.set("cs", this.coachSrc, stance ? `${tag} - ${stance.replace("_", " ")}` : tag);
    this.coachBox.classList.remove("flash");
    void this.coachBox.offsetWidth;
    this.coachBox.classList.add("flash");
  }

  decision(d, brain) {
    const label = ACTION_LABEL[d.action] || d.action;
    this.set("act", this.action, label);
    const ms = d.latency != null ? `- ${Math.round(d.latency)} ms` : d.source === "local" ? "- local rules" : "";
    this.set("ms", this.ms, ms);
    this.action.dataset.src = d.source;
    this.set("src", this.src, SOURCE_TEXT[d.source] || d.source);
    this.src.dataset.src = d.source;
    const avg = brain.avgLatency;
    this.set("avg", this.avg, avg != null ? `avg ${Math.round(avg)} ms` : "avg -");
    const per = brain.perMinute;
    this.set("dpm", this.dpm, per != null ? `${Math.round(per)} decisions/min` : "- decisions/min");
    const probs = d.probabilities || (d.confidence != null ? { [d.action]: d.confidence } : { [d.action]: 1 });
    {
      const top = Object.entries(probs)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3);
      const html = top
        .map(([a, p]) => `<div class="p"><span>${ACTION_LABEL[a] || a}</span><i style="width:${Math.max(3, p * 100).toFixed(0)}%"></i><b>${Math.round(p * 100)}%</b></div>`)
        .join("");
      this.set("probs", this.probs, html, "innerHTML");
    }
  }

  trailPush(action, source) {
    this.lastTrail.push({ action, source });
    if (this.lastTrail.length > 7) this.lastTrail.shift();
    this.trail.innerHTML = this.lastTrail.map((t, i) => `<span class="chip ${t.source}${i === this.lastTrail.length - 1 ? " last" : ""}">${ACTION_LABEL[t.action] || t.action}</span>`).join("");
  }

  thinking(on) {
    this.pulse.classList.toggle("on", on);
  }

  spent(text) {
    this.set("spend", this.spend, text);
  }

  latency(ms, source) {
    this.lat.push({ ms, source });
    if (this.lat.length > 48) this.lat.shift();
    this.drawSpark();
  }

  drawSpark() {
    const c = this.spark;
    const g = c.getContext("2d");
    const w = c.width;
    const h = c.height;
    g.clearRect(0, 0, w, h);
    const max = 400;
    const bw = w / 48;
    this.lat.forEach((p, i) => {
      const v = Math.min(max, p.ms);
      const bh = Math.max(2, (v / max) * (h - 4));
      g.fillStyle = p.source === "jev" ? "#a78bfa" : p.source === "mock" ? "#c4b5fd" : "#64748b";
      g.fillRect(i * bw + 1, h - bh, Math.max(1, bw - 2), bh);
    });
    const y = h - (200 / max) * (h - 4);
    g.strokeStyle = "rgba(45, 212, 191, 0.9)";
    g.setLineDash([4, 3]);
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(w, y);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = "rgba(45, 212, 191, 0.95)";
    g.font = "600 10px system-ui, sans-serif";
    g.textAlign = "right";
    g.fillText("you ~200 ms", w - 2, y - 3);
  }

  blocksLeft(n) {
    this.set("blk", this.blocks, String(n));
  }

  cooldown(frac) {
    const v = frac <= 0 ? "0%" : `${Math.round(frac * 100)}%`;
    this.set("cool", this.cool.style, v, "width");
    this.cool.parentElement.classList.toggle("ready", frac <= 0);
  }

  bigText(text, cls = "", ms = 900, sub = "") {
    this.big.innerHTML = "";
    const colors = {
      fight: ["#fde68a", "#92400e", "#fff7d6"],
      you: ["#5eead4", "#115e59", "#ccfbf1"],
      jev: ["#c4b5fd", "#3b0764", "#ede9fe"],
      warn: ["#fca5a5", "#7f1d1d", "#fee2e2"],
      "": ["#ffffff", "#1e1b4b", "#ffffff"],
    }[cls] || ["#ffffff", "#1e1b4b", "#ffffff"];
    const canvas = pixelText(text, { scale: Math.max(5, Math.min(11, Math.floor(window.innerWidth / 110))), color: colors[0], shade: colors[1], top: colors[2] });
    this.big.appendChild(canvas);
    if (sub) {
      const s = document.createElement("div");
      s.className = "big-sub";
      s.textContent = sub;
      this.big.appendChild(s);
    }
    this.big.className = `big show ${cls}`;
    clearTimeout(this.bigTimer);
    if (ms > 0) this.bigTimer = setTimeout(() => (this.big.className = "big"), ms);
  }

  clearBig() {
    clearTimeout(this.bigTimer);
    this.big.className = "big";
  }

  toast(text, cls = "") {
    const t = document.createElement("div");
    t.className = `toast ${cls}`;
    t.textContent = text;
    this.toastBox.appendChild(t);
    while (this.toastBox.children.length > 4) this.toastBox.firstChild.remove();
    setTimeout(() => t.classList.add("out"), 2200);
    setTimeout(() => t.remove(), 2700);
  }

  damage(strength) {
    this.vig.style.opacity = String(Math.min(1, strength));
  }

  hintText(text) {
    this.set("hint", this.hint, text || "");
    this.hint.hidden = !text;
  }
}
