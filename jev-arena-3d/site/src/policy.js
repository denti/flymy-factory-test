// Local rules for Jev's move. They read the same text observation the page sends to Jev, so they
// see exactly what Jev sees. The page uses them when Jev is not reachable (opened outside
// FlyMyAI, or a call failed), the start screen uses them for its sparring preview, and the
// offline mock (?mock=1) answers `decide` with them.

export const ACTIONS = [
  "approach",
  "attack",
  "jump",
  "block",
  "retreat",
  "strafe_left",
  "strafe_right",
  "circle",
  "place_block_between",
  "dig_down",
];

function grab(text, re, fallback) {
  const m = text.match(re);
  return m ? m[1] : fallback;
}

export function parseObservation(text) {
  const t = String(text || "");
  const jevLine = grab(t, /^jev: (.*)$/m, "");
  const playerLine = grab(t, /^player: (.*)$/m, "");
  const voidLine = grab(t, /^jev void distance: (.*)$/m, "");
  const num = (s, re, f) => {
    const v = parseFloat(grab(s, re, ""));
    return Number.isFinite(v) ? v : f;
  };
  const bearing = playerLine.match(/(\d+) deg to the (left|right)/);
  const stance = grab(t, /^coach tactic \(([a-z_]+)\)/m, "");
  return {
    timeLeft: num(t, /(\d+)s left/, 60),
    jevHp: num(jevLine, /hp ([\d.]+)\//, 20),
    jevOnGround: /on ground/.test(jevLine),
    jevGuard: /guard on/.test(jevLine),
    jevAttackReady: /attack ready/.test(jevLine),
    blocks: num(jevLine, /blocks (\d+)/, 0),
    doing: grab(jevLine, /doing ([a-z_]+)/, ""),
    voidAhead: num(voidLine, /ahead ([\d.]+)/, 15),
    voidBehind: num(voidLine, /behind ([\d.]+)/, 15),
    voidLeft: num(voidLine, /left ([\d.]+)/, 15),
    voidRight: num(voidLine, /right ([\d.]+)/, 15),
    playerHp: num(playerLine, /hp ([\d.]+)\//, 20),
    dist: num(playerLine, /dist ([\d.]+)/, 10),
    inReach: /\(in reach\)/.test(playerLine),
    bearing: bearing ? (bearing[2] === "left" ? -1 : 1) * parseFloat(bearing[1]) : 0,
    closing: /closing/.test(playerLine) ? num(playerLine, /closing ([\d.]+)/, 0) : /backing off/.test(playerLine) ? -num(playerLine, /backing off ([\d.]+)/, 0) : 0,
    playerSwinging: /swinging yes/.test(playerLine),
    playerGuarding: /guarding yes/.test(playerLine),
    playerAirborne: /airborne yes/.test(playerLine),
    playerFalling: /falling/.test(playerLine),
    playerAttackReady: /attack ready/.test(playerLine),
    playerVoidBehind: num(t, /^player void behind: ([\d.]+)/m, 15),
    stance,
  };
}

// Scores for every move, then probabilities; `rand` adds a little life so two local fighters
// never mirror each other.
export function localDecide(text, rand = Math.random) {
  const o = typeof text === "string" ? parseObservation(text) : text;
  const s = {};
  for (const a of ACTIONS) s[a] = 0.05;
  const reach = o.inReach || o.dist <= 3.0;
  const near = o.dist <= 4.4;
  const lead = o.jevHp - o.playerHp;
  if (!near) {
    s.approach += 3.0;
    s.circle += 0.35;
    if (o.dist < 5.4 && o.jevAttackReady && o.jevOnGround) s.jump += 0.7;
    if (o.closing > 3 && lead <= -6 && o.blocks >= 2 && o.dist < 6) s.place_block_between += 2.4;
  } else if (reach) {
    if (o.jevAttackReady) {
      s.attack += 3.0;
      if (o.jevOnGround && !o.playerGuarding) s.jump += 1.3;
    } else {
      if (o.playerSwinging || o.playerAttackReady) s.block += 1.8;
      s.strafe_left += 0.8;
      s.strafe_right += 0.8;
    }
    if (o.playerGuarding) {
      s.circle += 1.1;
      s.jump += 0.5;
    }
  } else {
    s.approach += 1.6;
    if (o.jevAttackReady && o.jevOnGround) s.jump += 1.7;
    if (o.playerSwinging) {
      s.strafe_left += 0.7;
      s.strafe_right += 0.7;
    }
  }
  if (lead <= -6) {
    s.retreat += 1.6;
    s.block += 0.6;
    if (o.blocks >= 2 && o.dist >= 2 && o.dist <= 5 && o.closing > 1) s.place_block_between += 1.6;
  }
  if (o.voidBehind <= 2.5) {
    s.retreat = 0.01;
    if (near) {
      s.circle += 1.5;
      s.dig_down += o.voidBehind <= 1.5 && o.doing !== "dig_down" ? 1.0 : 0.1;
    }
    s[o.voidLeft > o.voidRight ? "strafe_left" : "strafe_right"] += 1.2;
  }
  if (o.voidLeft <= 1.5) s.strafe_left = 0.01;
  if (o.voidRight <= 1.5) s.strafe_right = 0.01;
  if (o.voidAhead <= 1.5) {
    s.approach *= 0.3;
    s.jump *= 0.3;
  }
  if (o.playerVoidBehind <= 3 && near) {
    s.attack += 1.2;
    s.jump += 0.6;
  }
  if (o.playerAirborne && o.playerFalling && reach) s.block += 1.0;
  if (o.doing === "place_block_between" || o.doing === "dig_down") {
    s[o.doing] *= 0.4;
  }
  if (o.stance === "rush") {
    s.approach *= 1.3;
    s.attack *= 1.2;
    s.jump *= 1.2;
  } else if (o.stance === "kite") {
    if (o.dist < 2.6) s.retreat += 1.2;
    s.strafe_left += 0.4;
    s.strafe_right += 0.4;
  } else if (o.stance === "counter") {
    if (o.playerSwinging || o.closing > 2) s.block += 1.0;
  } else if (o.stance === "edge_push") {
    if (o.playerVoidBehind > 4 && near) s.circle += 1.2;
  }
  // probabilities with a little noise
  let total = 0;
  const p = {};
  for (const a of ACTIONS) {
    const v = Math.pow(Math.max(0.01, s[a] * (0.85 + rand() * 0.3)), 2.2);
    p[a] = v;
    total += v;
  }
  let best = ACTIONS[0];
  for (const a of ACTIONS) {
    p[a] = p[a] / total;
    if (p[a] > p[best]) best = a;
  }
  return { choice: best, confidence: p[best], probabilities: p };
}
