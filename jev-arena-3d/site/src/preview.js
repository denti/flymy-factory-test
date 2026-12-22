// The phone screen's looping preview: two Jevs duel on a tiny floating island, side view, drawn in
// pixels on a 2D canvas. No WebGL and no network: a few local rules pick the moves.

const W = 200;
const H = 120;
const GROUND = 80;
const LEFT = 26;
const RIGHT = 174;
const MOVES = ["approach", "attack", "block", "jump", "retreat"];

function fighter(x, dir, main, light, eye, name) {
  return { x, y: GROUND, vx: 0, vy: 0, dir, main, light, eye, name, hp: 10, move: "approach", ms: 24, swing: 1, block: false, out: false, cool: 0, think: 0, hurt: 0 };
}

export function startPreview(canvas) {
  const buf = document.createElement("canvas");
  buf.width = W;
  buf.height = H;
  const b = buf.getContext("2d");
  const ctx = canvas.getContext("2d");
  let A;
  let Bf;
  let parts = [];
  let banner = null;
  let bannerT = 0;
  let resetT = 0;
  const clouds = [
    { x: 20, y: 18, w: 26 },
    { x: 110, y: 10, w: 34 },
    { x: 160, y: 28, w: 20 },
  ];
  const grass = [];
  for (let x = 0; x < W; x++) grass.push(Math.random());

  function reset() {
    A = fighter(70, 1, "#7c3aed", "#a78bfa", "#67e8f9", "Jev A");
    Bf = fighter(130, -1, "#f97316", "#fdba74", "#fde68a", "Jev B");
    parts = [];
  }
  reset();

  function size() {
    const r = window.devicePixelRatio || 1;
    const w = Math.max(200, Math.round(canvas.clientWidth * r));
    const h = Math.round((w * 3) / 5);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }

  function decide(me, foe) {
    const d = Math.abs(foe.x - me.x);
    let move;
    if (me.hp < foe.hp - 3 && d < 30) move = Math.random() < 0.5 ? "retreat" : "block";
    else if (d > 26) move = Math.random() < 0.8 ? "approach" : "jump";
    else if (me.cool <= 0) move = Math.random() < 0.7 ? "attack" : "jump";
    else move = foe.swing < 1 ? "block" : Math.random() < 0.5 ? "block" : "retreat";
    const edge = me.dir > 0 ? me.x - LEFT : RIGHT - me.x;
    if (move === "retreat" && edge < 16) move = "block";
    me.move = move;
    me.ms = 14 + Math.round(Math.random() * 30);
    if (move === "jump" && me.y >= GROUND) {
      me.vy = -95;
      me.vx = me.dir * 42;
    }
  }

  function hit(att, vic) {
    if (vic.out || vic.hurt > 0) return;
    const crit = att.y < GROUND - 1 && att.vy > 0;
    const blocked = vic.move === "block";
    vic.hp -= blocked ? 0.5 : crit ? 2 : 1;
    vic.vx = att.dir * (blocked ? 38 : crit ? 95 : 75);
    vic.vy = blocked ? -20 : -55;
    vic.hurt = 0.25;
    for (let i = 0; i < (crit ? 16 : 10); i++) {
      parts.push({ x: vic.x, y: vic.y - 12, vx: (Math.random() - 0.5) * 80 + att.dir * 30, vy: -Math.random() * 70, life: 0.5, c: crit ? "#fbbf24" : blocked ? "#bfdbfe" : Math.random() < 0.5 ? "#ef4444" : "#ffffff" });
    }
    if (vic.hp <= 0) {
      banner = "K.O.";
      bannerT = 1.4;
      resetT = 1.8;
    }
  }

  function step(f, foe, dt) {
    f.think -= dt;
    f.cool -= dt;
    f.hurt -= dt;
    if (f.think <= 0 && !f.out) {
      f.think = 0.28 + Math.random() * 0.08;
      decide(f, foe);
    }
    const onGround = f.y >= GROUND && f.x > LEFT - 3 && f.x < RIGHT + 3;
    const d = foe.x - f.x;
    f.dir = d >= 0 ? 1 : -1;
    if (onGround && f.hurt <= 0) {
      let want = 0;
      if (f.move === "approach" || f.move === "attack") want = Math.abs(d) > 12 ? f.dir * 38 : 0;
      if (f.move === "retreat") want = -f.dir * 32;
      if (f.move === "block") want = -f.dir * 8;
      const edge = f.x + Math.sign(want) * 8;
      if (edge < LEFT || edge > RIGHT) want = 0;
      f.vx += (want - f.vx) * Math.min(1, dt * 10);
    }
    if (f.move === "attack" && f.cool <= 0 && Math.abs(d) < 18 && Math.abs(foe.y - f.y) < 14) {
      f.swing = 0;
      f.cool = 0.5;
      setTimeout(() => {
        if (Math.abs(foe.x - f.x) < 20) hit(f, foe);
      }, 90);
    }
    if (f.y < GROUND - 1 && f.vy > 0 && f.cool <= 0 && Math.abs(d) < 20) {
      f.swing = 0;
      f.cool = 0.5;
      hit(f, foe);
    }
    f.swing = Math.min(1, f.swing + dt * 4);
    f.vy += 260 * dt;
    f.x += f.vx * dt;
    f.y += f.vy * dt;
    const over = f.x > LEFT - 3 && f.x < RIGHT + 3;
    if (over && f.y >= GROUND && f.vy >= 0 && f.y < GROUND + 6) {
      f.y = GROUND;
      f.vy = 0;
    }
    // bodies do not pass through each other
    const gap = foe.x - f.x;
    if (Math.abs(gap) < 9 && Math.abs(foe.y - f.y) < 16 && !foe.out) {
      const push = (9 - Math.abs(gap)) / 2;
      const sgn = gap >= 0 ? 1 : -1;
      f.x -= sgn * push;
      foe.x += sgn * push;
    }
    if (!over && !f.out && f.y > GROUND + 4) {
      f.out = true;
      banner = "RING OUT";
      bannerT = 1.4;
      resetT = 2;
    }
  }

  function px(x, y, w, h, c) {
    b.fillStyle = c;
    b.fillRect(Math.round(x), Math.round(y), w, h);
  }

  function drawFighter(f) {
    if (f.y > H + 30) return;
    const x = Math.round(f.x) - 5;
    const y = Math.round(f.y) - 22;
    const hurt = f.hurt > 0;
    const walk = Math.abs(f.vx) > 5 && f.y >= GROUND ? Math.floor(performance.now() / 110) % 2 : 0;
    px(x + 2, y + 15, 3, 7 - walk, "#1f1a2e");
    px(x + 6, y + 15, 3, 7 - (1 - walk), "#1f1a2e");
    px(x + 1, y + 8, 9, 8, hurt ? "#ef4444" : "#2a2340");
    px(x + 4, y + 10, 3, 2, f.light);
    px(x + 1, y + 1, 9, 8, hurt ? "#f87171" : f.main);
    px(x + (f.dir > 0 ? 4 : 1), y + 3, 6, 3, "#140c24");
    px(x + (f.dir > 0 ? 7 : 2), y + 4, 2, 1, f.eye);
    // arm and sword
    const hx = x + 5 + f.dir * 4;
    const hy = y + 11;
    px(hx - 1, hy - 1, 3, 3, f.light);
    const t = f.swing;
    const ang = t < 1 ? -1.9 + t * 2.6 : -0.6;
    for (let i = 2; i < 10; i++) px(hx + Math.cos(ang) * i * f.dir, hy + Math.sin(ang) * i, 1, 1, i > 3 ? "#e5f2ff" : "#6b4a2a");
    if (f.move === "block") {
      px(x + 5 + f.dir * 6, y + 7, 2, 8, "#7a5a35");
      px(x + 5 + f.dir * 6, y + 10, 2, 2, f.main);
    }
  }

  function draw() {
    const g = b.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#3d7fe0");
    g.addColorStop(0.7, "#bfe2ff");
    g.addColorStop(1, "#8fb4e8");
    b.fillStyle = g;
    b.fillRect(0, 0, W, H);
    px(168, 8, 12, 12, "#fff6c2");
    for (const c of clouds) {
      px(c.x, c.y, c.w, 5, "rgba(255,255,255,0.9)");
      px(c.x + 4, c.y - 3, c.w - 10, 3, "rgba(255,255,255,0.9)");
    }
    // the island
    for (let x = LEFT; x < RIGHT; x++) {
      const t = (x - LEFT) / (RIGHT - LEFT);
      const depth = 8 + Math.round(Math.sin(t * Math.PI) * 24);
      px(x, GROUND, 1, 3, grass[x] > 0.5 ? "#5b9e36" : "#6db443");
      px(x, GROUND + 3, 1, 5, grass[x] > 0.7 ? "#6f4a2c" : "#7b5433");
      px(x, GROUND + 8, 1, depth - 8, grass[x] > 0.6 ? "#7f7f7f" : "#8a8a8a");
    }
    // a tree
    px(38, GROUND - 16, 3, 16, "#5a4026");
    px(31, GROUND - 26, 17, 11, "#2e7a2f");
    px(34, GROUND - 30, 11, 5, "#358a36");
    drawFighter(A);
    drawFighter(Bf);
    for (const p of parts) px(p.x, p.y, 2, 2, p.c);
  }

  function hudText() {
    const s = canvas.width / W;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(buf, 0, 0, canvas.width, canvas.height);
    const f = Math.max(10, Math.round(5.2 * s));
    ctx.font = `700 ${f}px system-ui, -apple-system, sans-serif`;
    ctx.textBaseline = "top";
    const line = (fi, x, align) => {
      ctx.textAlign = align;
      const text = `${fi.name}: ${fi.move} - ${fi.ms} ms`;
      const w = ctx.measureText(text).width;
      const bx = align === "left" ? x : x - w;
      ctx.fillStyle = "rgba(10,8,24,0.62)";
      ctx.fillRect(bx - 6, 6 * s - 4, w + 12, f + 8);
      ctx.fillStyle = fi.light;
      ctx.fillText(text, x, 6 * s);
      ctx.fillStyle = "rgba(10,8,24,0.62)";
      ctx.fillRect(bx - 6, 6 * s + f + 8, w + 12, 6);
      ctx.fillStyle = "#22c55e";
      ctx.fillRect(bx - 5, 6 * s + f + 9, Math.max(0, (w + 10) * (fi.hp / 10)), 4);
    };
    line(A, 8 * s, "left");
    line(Bf, canvas.width - 8 * s, "right");
    if (banner) {
      ctx.textAlign = "center";
      ctx.font = `900 ${Math.round(16 * s)}px system-ui, sans-serif`;
      ctx.lineWidth = Math.max(3, s * 1.5);
      ctx.strokeStyle = "#1e1b4b";
      ctx.strokeText(banner, canvas.width / 2, canvas.height * 0.36);
      ctx.fillStyle = "#fde68a";
      ctx.fillText(banner, canvas.width / 2, canvas.height * 0.36);
    }
  }

  let last = performance.now();
  function loop(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    size();
    if (!document.hidden) {
      step(A, Bf, dt);
      step(Bf, A, dt);
      for (const p of parts) {
        p.vy += 200 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.life -= dt;
      }
      parts = parts.filter((p) => p.life > 0);
      for (const c of clouds) c.x = c.x > W + 10 ? -40 : c.x + dt * 4;
      if (bannerT > 0) bannerT -= dt;
      else banner = null;
      if (resetT > 0) {
        resetT -= dt;
        if (resetT <= 0) reset();
      }
      draw();
      hudText();
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}
