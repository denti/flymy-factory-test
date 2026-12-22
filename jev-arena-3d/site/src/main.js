// You vs Jev: boot, the match state machine, your controls, the camera and the screens.
// Platform calls go only through window.flymy.call (flymy-site.js), exactly as the other
// FlyMyAI templates do: `decide` for Jev's moves, `coach` for the agent between rounds.
import * as THREE from "three";
import { FLAGS, WORLD, PHYS, COMBAT, MATCH, JEV, COST, ACTION_LABEL, COLORS } from "./config.js";
import { makeAtlas, jevSkin, youSkin, pixelText } from "./textures.js";
import { World, WorldMesh, B, DEF } from "./world.js";
import { Fighter, applyHit, aimedHit, lookOf, rayFighter } from "./fighter.js";
import { Brain, Controller, observe } from "./jev.js";
import { Coach } from "./coach.js";
import { Effects } from "./fx.js";
import { Sfx } from "./audio.js";
import { Hand } from "./hand.js";
import { Sky, SKY } from "./sky.js";
import { Hud } from "./hud.js";
import { startPreview } from "./preview.js";

const $ = (id) => document.getElementById(id);
const bridge = window.flymy;
const MODE = bridge && bridge.mock ? "mock" : bridge && bridge.available ? "live" : "local";
const primaryCoarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
const small = Math.min(window.screen.width, window.screen.height) < 820 || window.innerWidth < 700;
const IS_PHONE = FLAGS.phone || (!FLAGS.desktop && primaryCoarse && small);

const errors = [];
window.addEventListener("error", (e) => errors.push(String(e.message || e)));
window.addEventListener("unhandledrejection", (e) => errors.push(String((e.reason && e.reason.message) || e.reason)));

// ---------------------------------------------------------------- state

let renderer;
let scene;
let camera;
let world;
let worldMesh;
let atlas;
let sky;
let fx;
let hand;
let hud;
let sun;
let highlight;
const sfx = new Sfx();
let you;
let jev;
let jevCtl;
let youCtl; // drives your fighter in the start-screen preview only
let jevBrain;
let youBrain;
let coach;
let state = "boot"; // attract | countdown | fight | roundEnd | break | end
let paused = false;
let T = 0; // game clock, seconds
let view = "first";
let locked = false;
let lockBroken = false;
let match = null;
let round = null;
let jevDecision = { action: "approach", source: "local", latency: null, probabilities: null };
let lastHitAt = { you: -1e9, jev: -1e9 };
let stateT = 0;
let countdownShown = 0;
let slowmo = 1;
let hurtVignette = 0;
let fovKick = 0;
let camMode = { pos: new THREE.Vector3(), look: new THREE.Vector3(), init: false };
let attractMid = new THREE.Vector3(20, 10, 20);
let hudClock = 0;
let breakInfo = null;
let wallToast = false;
const keys = new Set();
const mouse = { left: false, right: false, bufferedAttack: -1 };
let holdClock = { place: 0, dig: 0 };

// ---------------------------------------------------------------- boot

function fatal(text) {
  $("loading").classList.add("done");
  if (text) $("fatal-text").textContent = text;
  $("fatal").hidden = false;
}

function boot() {
  if (IS_PHONE) {
    $("loading").classList.add("done");
    showPhone();
    return;
  }
  boot3D();
}

function showPhone() {
  $("phone").hidden = false;
  const logo = pixelText("YOU VS JEV", { scale: 5, color: "#ffffff", shade: "#4c1d95", top: "#ede9fe" });
  $("phone-logo").appendChild(logo);
  startPreview($("phone-preview"));
  $("phone-anyway").onclick = () => {
    $("phone").hidden = true;
    $("loading").classList.remove("done");
    setTimeout(boot3D, 30);
  };
}

function boot3D() {
  try {
    renderer = new THREE.WebGLRenderer({ canvas: $("view"), antialias: true, powerPreference: "high-performance" });
  } catch (e) {
    fatal();
    return;
  }
  if (!renderer.getContext()) {
    fatal();
    return;
  }
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.autoClear = false;
  renderer.info.autoReset = false; // one frame is two passes (world, then your hand)
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  scene = new THREE.Scene();
  scene.fog = new THREE.Fog(SKY.fog, 48, 175);
  camera = new THREE.PerspectiveCamera(75, 1, 0.05, 900);
  camera.rotation.order = "YXZ";

  const center = new THREE.Vector3(WORLD.CENTER, WORLD.GROUND, WORLD.CENTER);
  scene.add(new THREE.HemisphereLight(0xd6ebff, 0x6f7d4a, 1.35));
  scene.add(new THREE.AmbientLight(0xffffff, 0.35));
  sun = new THREE.DirectionalLight(0xfff0d6, 2.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -27;
  sc.right = 27;
  sc.top = 27;
  sc.bottom = -27;
  sc.near = 5;
  sc.far = 140;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun);
  scene.add(sun.target);
  applyQuality(FLAGS.quality === "auto" ? "high" : FLAGS.quality);

  atlas = makeAtlas();
  world = new World();
  world.generate(FLAGS.seed);
  worldMesh = new WorldMesh(world, atlas, scene);
  worldMesh.update();
  sky = new Sky(scene, worldMesh.material, atlas);
  sun.position.copy(sky.sunDir).multiplyScalar(70).add(center);
  sun.target.position.copy(center);

  fx = new Effects(scene);
  hud = new Hud();

  const skins = {
    jev: { skin: jevSkin(0), glow: true },
    jevB: { skin: jevSkin(1), glow: true },
    you: { skin: youSkin(), glow: false },
  };
  jev = new Fighter({ id: "jev", name: "Jev", color: COLORS.jev, skins: { jev: skins.jev }, world, labelled: true });
  you = new Fighter({ id: "you", name: "Jev B", color: "#fb923c", skins: { jevB: skins.jevB, you: skins.you }, world, labelled: true });
  scene.add(jev.group, you.group);
  jev.onEvent = (type, d) => onFighterEvent(jev, type, d);
  you.onEvent = (type, d) => onFighterEvent(you, type, d);
  hand = new Hand(skins.you.skin);

  const hooks = { place: placeBlock, dig: breakBlock, hit: doHit };
  jevCtl = new Controller(jev, you, world, hooks);
  youCtl = new Controller(you, jev, world, hooks);

  const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.006, 1.006, 1.006));
  highlight = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x0b0b12, transparent: true, opacity: 0.6 }));
  highlight.visible = false;
  scene.add(highlight);

  setupStartScreen();
  bindInput();
  window.addEventListener("resize", resize);
  resize();
  enterAttract();
  requestAnimationFrame(frame);
  setTimeout(() => $("loading").classList.add("done"), 120);
  exposeDebug();
}

// Graphics steps down (never up) when a laptop cannot hold the frame rate: sharp shadows and a
// high pixel ratio first, then shadows altogether. ?quality=low|medium|high pins a level.
const QUALITY = {
  high: { dpr: 1.75, shadows: true, map: 2048 },
  medium: { dpr: 1.0, shadows: true, map: 1024 },
  low: { dpr: 0.75, shadows: false, map: 512 },
};
let quality = "high";
const perf = { frames: 0, time: 0, update: 0, render: 0, n: 0, lowFor: 0 };

function applyQuality(level) {
  quality = level;
  const q = QUALITY[level];
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.dpr));
  renderer.shadowMap.enabled = q.shadows;
  sun.castShadow = q.shadows;
  if (sun.shadow.map) {
    sun.shadow.map.dispose();
    sun.shadow.map = null;
  }
  sun.shadow.mapSize.set(q.map, q.map);
  scene.traverse((o) => {
    if (o.material && o.material.needsUpdate !== undefined) o.material.needsUpdate = true;
  });
  if (camera) resize();
}

function watchQuality(real) {
  if (FLAGS.quality !== "auto" || quality === "low") return;
  perf.frames++;
  perf.time += real;
  if (perf.time < 2) return;
  const fpsNow = perf.frames / perf.time;
  perf.frames = 0;
  perf.time = 0;
  perf.lowFor = fpsNow < 45 ? perf.lowFor + 1 : 0;
  if (perf.lowFor >= 2) {
    perf.lowFor = 0;
    applyQuality(quality === "high" ? "medium" : "low");
  }
}

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  if (hand) hand.resize(w / h);
}

function setupStartScreen() {
  const logo = pixelText("YOU VS JEV", { scale: Math.max(6, Math.min(10, Math.floor(window.innerWidth / 150))), color: "#ffffff", shade: "#4c1d95", top: "#ede9fe" });
  $("logo").appendChild(logo);
  const badge = $("mode-badge");
  if (MODE === "live") {
    badge.textContent = "Live: Jev 1.13 on FlyMyAI";
  } else if (MODE === "mock") {
    badge.textContent = "Offline mock: local rules answer as Jev";
    badge.classList.add("mock");
  } else {
    badge.textContent = "Local rules: open on FlyMyAI for live Jev";
    badge.classList.add("local");
  }
  const play = $("play");
  play.disabled = false;
  play.textContent = "Play";
  play.onclick = () => {
    sfx.unlock();
    startMatch();
    requestLock();
  };
  $("next-btn").onclick = () => {
    if (state === "break" && stateT > 1.2) {
      startRound();
      requestLock();
    }
  };
  $("again").onclick = () => {
    sfx.unlock();
    startMatch();
    requestLock();
  };
  $("resume").onclick = () => {
    resume();
    requestLock();
  };
  $("quit").onclick = () => {
    paused = false;
    $("pause").hidden = true;
    enterAttract();
  };
}

// ---------------------------------------------------------------- modes

function mkBrain(me, ctl, mode, name) {
  return new Brain({
    mode,
    name,
    observe: () =>
      observe({
        world,
        me,
        foe: me === jev ? you : jev,
        now: T,
        round: match ? match.round : 1,
        rounds: match ? Math.max(3, match.round) : 3,
        timeLeft: round ? round.timeLeft : 60,
        wins: match ? (me === jev ? { jev: match.wins.jev, you: match.wins.you } : { jev: match.wins.you, you: match.wins.jev }) : { jev: 0, you: 0 },
        tactic: me === jev && coach ? { line: coach.current.line, stance: coach.current.stance } : { line: "fight well", stance: "rush" },
        doing: ctl.action,
        doingFor: ctl.doingFor,
        hits: { mine: lastHitAt[me.id], theirs: lastHitAt[me === jev ? "you" : "jev"] },
      }),
    apply: (action, meta) => {
      if (me === jev && state !== "attract") onJevDecision(action, meta);
      else {
        ctl.setDecision(action, meta);
        me.labelText = ACTION_LABEL[action];
      }
    },
    onError: (code) => {
      if (me === jev && state !== "attract") onJevError(code);
    },
  });
}

function enterAttract() {
  state = "attract";
  match = null;
  round = null;
  paused = false;
  releaseLock();
  world.reset();
  worldMesh.update();
  you.useModel("jevB");
  you.setName("Jev B", "#fb923c");
  resetFighters();
  jevBrain = mkBrain(jev, jevCtl, "local", "jev");
  youBrain = mkBrain(you, youCtl, "local", "jevB");
  jevBrain.newRound(1);
  youBrain.newRound(1);
  jev.labelText = "";
  you.labelText = "";
  hud.show(false);
  for (const id of ["break", "end", "pause"]) $(id).hidden = true;
  $("start").hidden = false;
  stateT = 0;
  camMode.init = false;
}

function resetFighters() {
  you.reset(world.spawns.you, 0);
  jev.reset(world.spawns.jev, Math.PI);
  jevCtl.reset();
  youCtl.reset();
  lastHitAt = { you: -1e9, jev: -1e9 };
}

function startMatch() {
  $("start").hidden = true;
  $("end").hidden = true;
  $("break").hidden = true;
  you.useModel("you");
  you.setName("You", COLORS.you);
  coach = new Coach(MODE);
  jevBrain = mkBrain(jev, jevCtl, MODE, "jev");
  youBrain = null;
  hud.lat = [];
  hud.lastTrail = [];
  hud.trail.innerHTML = "";
  hud.drawSpark();
  match = { round: 0, wins: { you: 0, jev: 0 }, history: [], coachCalls: 0, coachAnswers: 0, coachDropped: 0, startedAt: performance.now() };
  hud.show(true);
  hud.coach(coach.current.line, coach.current.source, coach.current.stance);
  if (MODE === "local") hud.toast("Jev plays on local rules here: open this page on FlyMyAI for live Jev", "warn");
  if (MODE === "mock") hud.toast("Offline mock: local rules answer as Jev, 20-300 ms late on purpose", "gold");
  startRound();
}

function startRound() {
  match.round += 1;
  $("break").hidden = true;
  world.reset();
  worldMesh.update();
  resetFighters();
  jevDecision = { action: "approach", source: "local", latency: null, probabilities: null };
  jev.labelText = "";
  round = {
    timeLeft: MATCH.ROUND_SEC,
    time: 0,
    distSum: 0,
    edgeTime: 0,
    edgeClock: 0,
    airSwings: 0,
    jevActions: {},
    startDecisions: jevBrain.stats.applied,
    startLatSum: jevBrain.stats.sum,
    startLatCount: jevBrain.stats.count,
    startLocal: jevBrain.stats.local,
  };
  state = "countdown";
  stateT = 0;
  countdownShown = 0;
  slowmo = 1;
  view = view === "third" ? "third" : "first";
  hud.round(match.round, Math.max(3, match.round), round.timeLeft, match.wins);
  hud.bars(you.hp, jev.hp);
  hud.blocksLeft(you.blocks);
  camMode.init = false;
  if (!locked && !lockBroken) hud.hintText("Click the arena to capture the mouse");
}

function beginFight() {
  state = "fight";
  stateT = 0;
  jevBrain.newRound(match.round);
  hud.bigText("FIGHT!", "fight", 800);
  sfx.play("go");
}

function endRound(winner, how) {
  if (state !== "fight") return;
  state = "roundEnd";
  stateT = 0;
  slowmo = 0.3;
  const res = { round: match.round, winner, how, youHp: you.hp, jevHp: jev.hp, youHits: you.stats.hits, jevHits: jev.stats.hits };
  if (winner === "you") match.wins.you += 1;
  if (winner === "jev") match.wins.jev += 1;
  match.history.push(res);
  breakInfo = res;
  const who = winner === "you" ? "You win the round" : winner === "jev" ? "Jev wins the round" : "Draw";
  const big = how === "knockout" ? "K.O." : how === "ring out" ? "RING OUT" : "TIME";
  hud.bigText(big, winner === "you" ? "you" : winner === "jev" ? "jev" : "", 1700, who);
  sfx.play(how === "ring out" ? "ringout" : "ko");
  if (winner !== "draw") setTimeout(() => sfx.play(winner === "you" ? "win" : "lose", 0.6), 500);
  hud.round(match.round, Math.max(3, match.round), round.timeLeft, match.wins);
}

function matchOver() {
  return match.wins.you >= MATCH.WINS || match.wins.jev >= MATCH.WINS || match.round >= MATCH.MAX_ROUNDS;
}

// ---------------------------------------------------------------- the coach between rounds

function describePlayer() {
  const s = you.stats;
  const mins = Math.max(0.25, round.time / 60);
  const parts = [];
  if (s.swings > 3 && round.airSwings / s.swings > 0.4) parts.push("jumps before most swings");
  else if (s.jumps / mins > 14) parts.push(`jumps a lot (${s.jumps} jumps)`);
  const guard = s.guardTime / Math.max(1, round.time);
  parts.push(guard > 0.15 ? `guards often (${Math.round(guard * 100)}% of the time)` : "guards rarely");
  const avg = round.distSum / Math.max(0.1, round.time);
  if (avg < 2.8) parts.push(`fights close (about ${avg.toFixed(1)} blocks)`);
  else if (avg > 4.5) parts.push(`keeps distance (about ${avg.toFixed(1)} blocks)`);
  else parts.push(`fights at about ${avg.toFixed(1)} blocks`);
  if (round.edgeTime > 3) parts.push(`spent ${Math.round(round.edgeTime)}s near the edge`);
  if (s.placed >= 3) parts.push(`built ${s.placed} blocks`);
  if (s.broken >= 3) parts.push(`broke ${s.broken} blocks`);
  if (s.crits) parts.push(`landed ${s.crits} crits`);
  parts.push(`swung ${s.swings} times`);
  return parts.join(", ").slice(0, 240);
}

function describeMoves() {
  const counts = round.jevActions;
  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([a, n]) => `${a} ${Math.round((n * 100) / total)}%`)
    .join(", ");
}

function coachInput(res) {
  const hpLeft = res.winner === "you" ? res.youHp : res.jevHp;
  const result =
    res.winner === "draw"
      ? `a draw on time, both at ${Math.ceil(res.youHp)} health`
      : `${res.winner === "jev" ? "Jev" : "the human"} won by ${res.how}${res.how !== "ring out" ? ` with ${Math.ceil(hpLeft)} health left` : ""}`;
  return {
    round: res.round,
    rounds_to_win: MATCH.WINS,
    jev_wins: match.wins.jev,
    player_wins: match.wins.you,
    result,
    jev_hits: jev.stats.hits,
    player_hits: you.stats.hits,
    player_style: describePlayer(),
    jev_moves: describeMoves() || "approach 100%",
    tactic: coach.current.line.slice(0, 120),
  };
}

function showBreak() {
  state = "break";
  stateT = 0;
  releaseLock();
  hud.clearBig();
  const res = breakInfo;
  const title = res.winner === "you" ? `YOU WIN ROUND ${res.round}` : res.winner === "jev" ? `JEV WINS ROUND ${res.round}` : `ROUND ${res.round}: DRAW`;
  const cls = res.winner === "you" ? ["#5eead4", "#115e59", "#ccfbf1"] : res.winner === "jev" ? ["#c4b5fd", "#3b0764", "#ede9fe"] : ["#ffffff", "#1e1b4b", "#ffffff"];
  const slot = $("break-title");
  slot.innerHTML = "";
  slot.appendChild(pixelText(title, { scale: window.innerWidth < 700 ? 4 : 6, color: cls[0], shade: cls[1], top: cls[2] }));
  $("break-you").textContent = match.wins.you;
  $("break-jev").textContent = match.wins.jev;
  const how = res.how === "knockout" ? "Knockout" : res.how === "ring out" ? "Ring out: into the void" : "Time";
  $("break-how").textContent = res.winner === "draw" ? "Time ran out with equal health. This round does not count." : `${how}. ${res.winner === "you" ? "You" : "Jev"} had ${Math.ceil(res.winner === "you" ? res.youHp : res.jevHp)} health left.`;
  const dec = jevBrain.stats.applied - round.startDecisions;
  const latN = jevBrain.stats.count - round.startLatCount;
  const lat = latN ? (jevBrain.stats.sum - round.startLatSum) / latN : null;
  const localN = jevBrain.stats.local - round.startLocal;
  $("break-stats").textContent =
    `Your hits ${you.stats.hits} (${you.stats.crits} crits) - Jev hits ${jev.stats.hits} - ` +
    (MODE === "local" ? `${localN} local decisions` : `${dec} Jev decisions${lat != null ? `, ${Math.round(lat)} ms average round trip` : ""}`);
  $("break-tactic").textContent = "Reading the round...";
  $("break-read").textContent = "";
  $("coach-pulse").classList.add("on");
  const srcTag = $("break-coach-src");
  srcTag.textContent = MODE === "live" ? "agent" : MODE === "mock" ? "mock" : "local";
  srcTag.dataset.src = MODE === "live" ? "jev" : MODE;
  $("break").hidden = false;
  const forRound = match.round + 1;
  const m = match;
  match.coachCalls += MODE === "local" ? 0 : 1;
  breakInfo.coachAt = null;
  coach.ask(coachInput(res)).then((ans) => onCoach(ans, forRound, m));
}

function onCoach(ans, forRound, m) {
  if (m !== match) return; // another match by now
  const breakOfIt = state === "break" && match.round === forRound - 1;
  const duringIt = (state === "countdown" || state === "fight") && match.round === forRound;
  if (!breakOfIt && !duringIt) {
    match.coachDropped += 1;
    return;
  }
  if (ans.source === "agent" || ans.source === "mock") match.coachAnswers += 1;
  coach.current = { line: ans.line, stance: ans.stance, read: ans.read, source: ans.source };
  hud.coach(ans.line, ans.source, ans.stance);
  sfx.play("coach");
  if (breakOfIt) {
    breakInfo.coachAt = stateT;
    $("break-tactic").textContent = ans.line;
    $("break-read").textContent = ans.read ? `"${ans.read}"` : "";
    $("coach-pulse").classList.remove("on");
    const tag = $("break-coach-src");
    tag.textContent = ans.source === "agent" ? "coach agent, claude-haiku-4-5" : ans.source === "mock" ? "mock coach" : ans.error ? `local coach (agent: ${ans.error})` : "local coach";
    tag.dataset.src = ans.source === "agent" ? "jev" : ans.source === "mock" ? "mock" : "local";
  } else {
    hud.toast(`Coach to Jev: ${ans.line}`, "gold");
  }
}

function endMatch() {
  state = "end";
  stateT = 0;
  releaseLock();
  hud.clearBig();
  const w = match.wins;
  const winner = w.you > w.jev ? "you" : w.jev > w.you ? "jev" : "draw";
  const slot = $("end-title");
  slot.innerHTML = "";
  const title = winner === "you" ? "YOU BEAT JEV" : winner === "jev" ? "JEV WINS" : "DRAW";
  const cls = winner === "you" ? ["#5eead4", "#115e59", "#ccfbf1"] : winner === "jev" ? ["#c4b5fd", "#3b0764", "#ede9fe"] : ["#ffffff", "#1e1b4b", "#ffffff"];
  slot.appendChild(pixelText(title, { scale: window.innerWidth < 700 ? 5 : 8, color: cls[0], shade: cls[1], top: cls[2] }));
  $("end-you").textContent = w.you;
  $("end-jev").textContent = w.jev;
  const st = jevBrain.stats;
  const decisions = MODE === "local" ? st.local : st.applied;
  $("e-dec").textContent = String(decisions);
  $("e-dec").nextElementSibling.textContent = MODE === "local" ? "local decisions" : "Jev decisions";
  const avg = jevBrain.matchAvgLatency;
  $("e-lat").textContent = avg != null ? `${Math.round(avg)} ms` : "-";
  const fightMin = Math.max(0.1, jevBrain.clock / 60);
  $("e-dpm").textContent = MODE === "local" ? "-" : String(Math.round(st.applied / fightMin));
  // local rules make no calls: estimate what the same fight would have asked of the platform
  const coachRuns = MODE === "local" ? Math.max(0, match.history.length - 1) : match.coachCalls;
  const coachEst = coachRuns * COST.COACH_PER_CALL_USD;
  const jevCalls = MODE === "local" ? Math.round((jevBrain.clock * JEV.PER_MINUTE) / 60) : st.calls;
  const jevEst = jevCalls * COST.JEV_PER_CALL_USD;
  if (MODE === "live") {
    const total = st.spend + coachEst;
    $("e-cost").textContent = `$${total.toFixed(total < 0.1 ? 4 : 3)}`;
    $("e-cost").nextElementSibling.textContent = "cost of this match";
    $("e-cost-note").textContent = `Jev: $${st.spend.toFixed(5)} charged for ${st.calls} calls. Coach: ${coachRuns} agent run${coachRuns === 1 ? "" : "s"}, about $${coachEst.toFixed(3)} (settled after each run).`;
  } else {
    const total = jevEst + coachEst;
    $("e-cost").textContent = `~$${total.toFixed(3)}`;
    $("e-cost").nextElementSibling.textContent = "estimated on FlyMyAI";
    $("e-cost-note").textContent = `${MODE === "mock" ? "Offline mock" : "Local rules"}: nothing was charged. On FlyMyAI this match would cost about $${jevEst.toFixed(4)} for ${jevCalls} Jev decisions and $${coachEst.toFixed(3)} for ${coachRuns} coach run${coachRuns === 1 ? "" : "s"}.`;
  }
  const yh = match.history.reduce((a, r) => a + r.youHits, 0);
  const jh = match.history.reduce((a, r) => a + r.jevHits, 0);
  $("e-line").textContent = `Your hits ${yh} - Jev hits ${jh} - late Jev answers dropped ${st.dropped}${st.errors ? ` - failed calls ${st.errors}` : ""} - best round trip ${Number.isFinite(st.min) ? Math.round(st.min) + " ms" : "-"}`;
  $("end").hidden = false;
  hud.show(false);
  sfx.play(winner === "you" ? "win" : winner === "jev" ? "lose" : "coach");
}

// ---------------------------------------------------------------- Jev's decisions

function onJevDecision(action, meta) {
  const changed = jevCtl.setDecision(action, meta);
  jevDecision = { action, ...meta };
  jev.labelText = ACTION_LABEL[action];
  if (round && state === "fight") round.jevActions[action] = (round.jevActions[action] || 0) + 1;
  hud.decision(jevDecision, jevBrain);
  if (meta.latency != null) hud.latency(meta.latency, meta.source);
  if (meta.source !== "local" || changed) hud.trailPush(action, meta.source);
  if (changed) wallToast = false;
}

function onJevError(code) {
  const messages = {
    sign_in_required: "Jev needs you signed in to FlyMyAI. Jev plays on local rules for now.",
    consent_required: "This page needs your permission to spend. Jev plays on local rules for now.",
    payment_required: "No balance for Jev calls right now. Jev plays on local rules.",
    rate_limited: "Jev is at its call limit for this minute; local rules fill in.",
    not_declared: "This page version does not declare Jev's route. Local rules play.",
  };
  if (messages[code] && !onJevError.seen?.[code]) {
    onJevError.seen = onJevError.seen || {};
    onJevError.seen[code] = true;
    hud.toast(messages[code], "warn");
  }
}

// ---------------------------------------------------------------- the world and hits

function other(f) {
  return f === you ? jev : you;
}

function volumeFor(f) {
  if (!you || f === you) return 1;
  const d = f.pos.distanceTo(you.pos);
  return Math.max(0.15, 1 - d / 22);
}

function overlapsCell(g, x, y, z) {
  const hw = PHYS.HALF_W;
  return g.pos.x + hw > x && g.pos.x - hw < x + 1 && g.pos.z + hw > z && g.pos.z - hw < z + 1 && g.pos.y + PHYS.HEIGHT > y && g.pos.y < y + 1;
}

function placeBlock(f, x, y, z) {
  if (!world.inside(x, y, z) || y <= WORLD.BASE_Y || y >= world.H - 2) return false;
  const cur = world.get(x, y, z);
  if (cur && DEF[cur].solid) return false;
  if (f.blocks <= 0) return false;
  for (const g of [you, jev]) if (g.alive && overlapsCell(g, x, y, z)) return false;
  const near = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([a, b, c]) => world.solid(x + a, y + b, z + c));
  if (!near) return false;
  world.set(x, y, z, f === jev ? B.WOOL_JEV : B.WOOL_TEAL);
  f.blocks -= 1;
  f.stats.placed += 1;
  fx.dust(new THREE.Vector3(x + 0.5, y + 0.1, z + 0.5), 6);
  sfx.play("place", volumeFor(f));
  if (f === jev && state === "fight" && !wallToast) {
    wallToast = true;
    hud.toast("Jev built a wall", "jev");
  }
  return true;
}

function breakBlock(f, x, y, z) {
  if (!world.breakable(x, y, z)) return false;
  const id = world.get(x, y, z);
  world.set(x, y, z, B.AIR);
  const above = world.get(x, y + 1, z);
  if (above && DEF[above].cross !== undefined) world.set(x, y + 1, z, B.AIR);
  f.blocks = Math.min(COMBAT.MAX_BLOCKS, f.blocks + 1);
  f.stats.broken += 1;
  fx.blockBreak(x, y, z, atlas.avg[DEF[id].side !== undefined ? DEF[id].side : DEF[id].top]);
  sfx.play("break", volumeFor(f));
  if (f === jev && state === "fight") hud.toast("Jev dug in", "jev");
  return true;
}

function doHit(attacker, target) {
  const r = applyHit(attacker, target, T);
  if (!r) return;
  const at = target.chest;
  fx.hit(at, r.dir, r.crit, r.guarded);
  const dmg = Math.round(r.dmg * 10) / 10;
  fx.popup(at.clone().add(new THREE.Vector3(0, 0.9, 0)), r.crit ? `CRIT -${dmg}` : `-${dmg}`, r.crit ? "#fbbf24" : r.guarded ? "#93c5fd" : "#ffffff");
  sfx.play(r.guarded ? "blocked" : r.crit ? "crit" : "hit", volumeFor(attacker) * (target === you ? 1 : 0.9));
  if (state !== "attract") {
    if (target === you) {
      fx.shake(r.guarded ? 0.18 : r.crit ? 0.6 : 0.42);
      hurtVignette = r.guarded ? 0.35 : 0.85;
      fovKick = r.guarded ? 2 : 5;
      if (!r.guarded) sfx.play("hurt", 0.7);
    } else {
      fx.shake(0.1);
    }
  }
  lastHitAt[attacker.id] = T;
  if (state === "fight") {
    jevBrain.event();
    if (r.crit) hud.toast(attacker === you ? "Critical hit!" : "Jev landed a critical hit", "gold");
    else if (r.guarded && target === you && T - (doHit.guardToast || -9) > 4) {
      doHit.guardToast = T;
      hud.toast("Guarded: 60% less damage", "you");
    }
    if (r.ko) endRound(attacker === you ? "you" : "jev", "knockout");
  }
}

function onFighterEvent(f, type, d) {
  switch (type) {
    case "jump":
      if (f === you && state !== "attract") {
        sfx.play("jump", 0.6);
        if (state === "fight") jevBrain.event();
      }
      break;
    case "land":
      if (d.fall > 1.4) {
        fx.dust(f.pos.clone().add(new THREE.Vector3(0, 0.05, 0)), 8);
        if (f === you && state !== "attract") sfx.play("land", 0.8);
      }
      break;
    case "swing":
      sfx.play("swing", volumeFor(f) * (f === you ? 1 : 0.7));
      if (f === you && state === "fight") jevBrain.event();
      break;
    case "ringout":
      fx.poof(new THREE.Vector3(f.pos.x, WORLD.VOID_Y + 6, f.pos.z), f === jev ? COLORS.jev : "#fb923c");
      if (state === "fight") endRound(f === you ? "jev" : "you", "ring out");
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------- input

let lockAttempt = 0;
let lockByPromise = false;
let lockedAt = 0;

function requestLock() {
  const c = $("view");
  if (!c.requestPointerLock) {
    noteLockBroken();
    return;
  }
  const attempt = ++lockAttempt;
  const plain = () => {
    try {
      const p2 = c.requestPointerLock();
      lockByPromise = !!(p2 && typeof p2.catch === "function");
      if (lockByPromise) p2.catch(() => attempt === lockAttempt && noteLockBroken());
    } catch (e) {
      noteLockBroken();
    }
  };
  let p;
  try {
    p = c.requestPointerLock({ unadjustedMovement: true });
  } catch (e) {
    plain();
    return;
  }
  lockByPromise = !!(p && typeof p.catch === "function");
  if (lockByPromise) p.catch(() => plain());
}

function noteLockBroken() {
  lockBroken = true;
  if (hud && (state === "fight" || state === "countdown")) hud.hintText("Mouse capture is blocked here: move the mouse over the arena or use the arrow keys to look");
}

function releaseLock() {
  if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
}

function playing() {
  return state === "fight" || state === "countdown";
}

let pausedAt = 0;

function pause() {
  if (!playing() || paused) return;
  paused = true;
  pausedAt = performance.now();
  keys.clear();
  mouse.left = mouse.right = false;
  const slot = $("pause-title");
  slot.innerHTML = "";
  slot.appendChild(pixelText("PAUSED", { scale: 6, color: "#ffffff", shade: "#1e1b4b" }));
  $("pause-text").textContent = lockBroken
    ? "Resume to fight on. Jev waits: no calls while paused. Look with the mouse over the arena or the arrow keys."
    : "Resume to fight on. Jev waits: no calls while paused.";
  $("pause").hidden = false;
}

function resume() {
  paused = false;
  $("pause").hidden = true;
}

function bindInput() {
  const canvas = $("view");
  document.addEventListener("pointerlockchange", () => {
    locked = document.pointerLockElement === canvas;
    if (locked) {
      lockedAt = performance.now();
      lockBroken = false;
      hud.hintText("");
      if (paused) resume();
    } else if (playing() && !paused) {
      pause();
    }
  });
  // browsers whose requestPointerLock returns a promise report through it (and retry without
  // unadjustedMovement); older ones only fire this event
  document.addEventListener("pointerlockerror", () => {
    if (!lockByPromise) noteLockBroken();
  });
  window.addEventListener("keydown", (e) => {
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    if (e.code === "Escape" || e.code === "KeyP") {
      if (paused && performance.now() - pausedAt < 400) return;
      if (paused) {
        resume();
        requestLock();
      } else if (playing()) {
        releaseLock();
        pause();
      }
      return;
    }
    if (e.code === "KeyM" && !e.repeat) {
      sfx.setMuted(!sfx.muted);
      if (hud && state !== "attract") hud.toast(sfx.muted ? "Sound off" : "Sound on");
      return;
    }
    if (paused || !playing()) {
      if ((e.code === "Enter" || e.code === "Space") && state === "break" && stateT > 1.2) startRound();
      return;
    }
    keys.add(e.code);
    if (e.repeat) return;
    if (e.code === "KeyV") view = view === "first" ? "third" : "first";
    if (e.code === "KeyF") {
      playerBreak();
      holdClock.dig = 0;
    }
    if (e.code === "KeyE") {
      playerPlace();
      holdClock.place = 0;
    }
  });
  window.addEventListener("keyup", (e) => keys.delete(e.code));
  window.addEventListener("blur", () => {
    keys.clear();
    mouse.left = mouse.right = false;
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause();
  });
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("mousedown", (e) => {
    sfx.unlock();
    canvas.focus();
    if (!playing() || paused) return;
    if (!locked && !lockBroken) {
      requestLock();
      return;
    }
    if (e.button === 0) {
      mouse.left = true;
      playerAttack();
    } else if (e.button === 2) {
      mouse.right = true;
      playerPlace();
      holdClock.place = 0;
    }
  });
  window.addEventListener("mouseup", (e) => {
    if (e.button === 0) mouse.left = false;
    if (e.button === 2) mouse.right = false;
  });
  window.addEventListener("mousemove", (e) => {
    if (!playing() || paused) return;
    if (!locked && !lockBroken) return;
    const mx = e.movementX || 0;
    const my = e.movementY || 0;
    // Chrome can report one huge jump when the lock engages; no hand moves 300 px in one event
    if (Math.abs(mx) > 300 || Math.abs(my) > 300 || performance.now() - lockedAt < 120) return;
    const sens = 0.0024;
    you.yaw -= mx * sens;
    you.pitch = Math.max(-1.5, Math.min(1.5, you.pitch - my * sens));
  });
}

function playerAttack() {
  if (state !== "fight" || !you.alive) return;
  if (!you.canSwing()) {
    if (you.cooldown < 0.15) mouse.bufferedAttack = T;
    return;
  }
  if (!you.onGround) round.airSwings += 1;
  you.swing();
  hand.swing();
  const look = lookOf(you.yaw, you.pitch);
  if (aimedHit(you, jev, world, look)) doHit(you, jev);
}

function targetBlock() {
  return world.raycast(you.eye, lookOf(you.yaw, you.pitch), COMBAT.BLOCK_REACH);
}

function playerPlace() {
  if (state !== "fight" || !you.alive) return;
  const hit = targetBlock();
  if (!hit) return;
  if (placeBlock(you, hit.x + hit.nx, hit.y + hit.ny, hit.z + hit.nz)) hand.jab();
  else if (you.blocks <= 0) hud.toast("No blocks left: break some with F", "warn");
}

function playerBreak() {
  if (state !== "fight" || !you.alive) return;
  const hit = targetBlock();
  if (hit && breakBlock(you, hit.x, hit.y, hit.z)) hand.swing();
}

function playerMove(dt) {
  if (state !== "fight" || !you.alive) {
    you.wish.set(0, 0, 0);
    you.guard = false;
    return;
  }
  const k = (c) => (keys.has(c) ? 1 : 0);
  const turn = k("ArrowLeft") - k("ArrowRight");
  const tilt = k("ArrowUp") - k("ArrowDown");
  you.yaw += turn * 2.6 * dt;
  you.pitch = Math.max(-1.5, Math.min(1.5, you.pitch + tilt * 1.8 * dt));
  const f = k("KeyW") - k("KeyS");
  const s = k("KeyD") - k("KeyA");
  const fx0 = Math.sin(you.yaw);
  const fz0 = Math.cos(you.yaw);
  // your right, seen from behind you, is (-fz, fx)
  let mx = fx0 * f + -fz0 * s;
  let mz = fz0 * f + fx0 * s;
  const len = Math.hypot(mx, mz);
  if (len > 1) {
    mx /= len;
    mz /= len;
  }
  you.wish.set(mx, 0, mz);
  you.guard = keys.has("ShiftLeft") || keys.has("ShiftRight");
  if (keys.has("Space")) you.jumpRequest = true;
  if (mouse.bufferedAttack > 0 && you.canSwing() && T - mouse.bufferedAttack < 0.25) {
    mouse.bufferedAttack = -1;
    playerAttack();
  }
  holdClock.place += dt;
  holdClock.dig += dt;
  if ((mouse.right || keys.has("KeyE")) && holdClock.place > 0.22) {
    holdClock.place = 0;
    playerPlace();
  }
  if (keys.has("KeyF") && holdClock.dig > 0.25) {
    holdClock.dig = 0;
    playerBreak();
  }
}

// ---------------------------------------------------------------- the loop

let last = performance.now();
let frames = 0;
let fpsClock = 0;
let fps = 0;

function frame(now) {
  requestAnimationFrame(frame);
  const real = Math.min(0.25, Math.max(0, (now - last) / 1000));
  last = now;
  frames++;
  fpsClock += real;
  if (fpsClock >= 1) {
    fps = frames / fpsClock;
    frames = 0;
    fpsClock = 0;
  }
  try {
    const t0 = performance.now();
    update(paused ? 0 : real, real);
    const t1 = performance.now();
    render(real);
    const t2 = performance.now();
    perf.update += t1 - t0;
    perf.render += t2 - t1;
    perf.n++;
    watchQuality(real);
  } catch (e) {
    errors.push(String(e && e.stack ? e.stack : e));
    throw e;
  }
}

function update(dtReal, real) {
  stateT += dtReal;
  const dt = dtReal * (state === "roundEnd" ? slowmo : 1);
  const nowMs = performance.now();
  if (state === "attract") {
    jevBrain.tick(nowMs, dt, true);
    youBrain.tick(nowMs, dt, true);
  } else if (jevBrain) {
    jevBrain.tick(nowMs, dt, state === "fight" && !paused);
    if (hud) hud.thinking(jevBrain.thinking && state === "fight");
  }
  let rem = dt;
  while (rem > 1e-6) {
    const h = Math.min(1 / 60, rem);
    simulate(h);
    rem -= h;
  }
  if (state === "countdown" && !paused) {
    const left = MATCH.COUNTDOWN - stateT;
    const n = Math.ceil(left);
    if (n !== countdownShown && n > 0) {
      countdownShown = n;
      hud.bigText(String(n), "", 700);
      sfx.play("beep");
    }
    if (left <= 0) beginFight();
  }
  if (state === "roundEnd" && stateT > 1.9) {
    slowmo = 1;
    if (matchOver()) endMatch();
    else showBreak();
  }
  if (state === "break") {
    const answered = breakInfo && breakInfo.coachAt != null;
    const until = answered ? Math.max(MATCH.BREAK_MIN, breakInfo.coachAt + 3.5) : MATCH.BREAK_MAX;
    const left = Math.max(0, until - stateT);
    $("break-count").textContent = `Next round in ${Math.ceil(left)}s`;
    if (left <= 0) startRound();
  }
  if (state === "attract") {
    const down = !you.alive || !jev.alive;
    if (down) {
      if (!enterAttract.downAt) enterAttract.downAt = stateT;
      if (stateT - enterAttract.downAt > 2.2) {
        enterAttract.downAt = 0;
        world.reset();
        worldMesh.update();
        resetFighters();
        jevBrain.newRound(1);
        youBrain.newRound(1);
      }
    }
  }
  if (world) worldMesh.update();
  if (fx) fx.update(dt, world);
  if (sky) sky.update(real, performance.now() / 1000, camera.position);
  hurtVignette = Math.max(0, hurtVignette - real * 1.6);
  fovKick = Math.max(0, fovKick - real * 12);
}

function simulate(h) {
  T += h;
  if (state === "attract") {
    jevCtl.update(h, true);
    youCtl.update(h, true);
    you.step(h, T);
    jev.step(h, T);
    separate();
    return;
  }
  if (state === "countdown") {
    you.wish.set(0, 0, 0);
    jev.wish.set(0, 0, 0);
    jevCtl.update(h, false);
    you.step(h, T);
    jev.step(h, T);
    playerLook(h);
    return;
  }
  if (state === "fight") {
    playerMove(h);
    jevCtl.update(h, true);
    you.step(h, T);
    jev.step(h, T);
    separate();
    round.time += h;
    round.timeLeft -= h;
    round.distSum += Math.hypot(you.pos.x - jev.pos.x, you.pos.z - jev.pos.z) * h;
    round.edgeClock += h;
    if (round.edgeClock > 0.25) {
      round.edgeClock = 0;
      let near = false;
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (world.voidDistance(you.pos.x, you.pos.z, you.pos.y, a, b, 3) < 2.5) near = true;
      if (near) round.edgeTime += 0.25;
    }
    // a short grace for the round's last second before time decides
    if (round.timeLeft <= 0) {
      const a = you.hp;
      const b = jev.hp;
      endRound(Math.abs(a - b) < 0.05 ? "draw" : a > b ? "you" : "jev", "time");
    }
    return;
  }
  if (state === "roundEnd") {
    you.wish.set(0, 0, 0);
    you.guard = false;
    jevCtl.update(h, false);
    you.step(h, T);
    jev.step(h, T);
    return;
  }
}

function playerLook(h) {
  const k = (c) => (keys.has(c) ? 1 : 0);
  you.yaw += (k("ArrowLeft") - k("ArrowRight")) * 2.6 * h;
  you.pitch = Math.max(-1.5, Math.min(1.5, you.pitch + (k("ArrowUp") - k("ArrowDown")) * 1.8 * h));
}

// fighters do not pass through each other
function separate() {
  const dx = jev.pos.x - you.pos.x;
  const dz = jev.pos.z - you.pos.z;
  const d = Math.hypot(dx, dz);
  const min = PHYS.HALF_W * 2;
  if (d < min && Math.abs(jev.pos.y - you.pos.y) < PHYS.HEIGHT && you.alive && jev.alive) {
    const push = (min - d) / 2;
    const ux = d > 1e-4 ? dx / d : 1;
    const uz = d > 1e-4 ? dz / d : 0;
    tryShift(jev, ux * push, uz * push);
    tryShift(you, -ux * push, -uz * push);
  }
}

function tryShift(f, x, z) {
  const p = f.pos.clone();
  p.x += x;
  p.z += z;
  const hw = PHYS.HALF_W;
  for (let y = Math.floor(p.y + 0.01); y <= Math.floor(p.y + PHYS.HEIGHT - 0.01); y++) {
    for (const [cx, cz] of [[p.x - hw, p.z - hw], [p.x + hw, p.z - hw], [p.x - hw, p.z + hw], [p.x + hw, p.z + hw]]) {
      const h = world.height(Math.floor(cx), y, Math.floor(cz));
      if (h && p.y < y + h - 0.01) return;
    }
  }
  f.pos.copy(p);
}

// ---------------------------------------------------------------- rendering

const tmpV = new THREE.Vector3();
const tmpW = new THREE.Vector3();
const shakeOff = new THREE.Vector3();

function render(real) {
  const firstPerson = view === "first" && (state === "fight" || state === "countdown");
  you.group.visible = !firstPerson;
  if (you.label) you.label.sprite.visible = state === "attract";
  you.animate(real, camera.position);
  jev.animate(real, camera.position);

  if (state === "attract") {
    orbitCamera(real, 0.07, 21, 13, true);
  } else if (state === "roundEnd" || state === "break" || state === "end") {
    orbitCamera(real, 0.16, 11, 5, false);
  } else {
    const eye = you.eye;
    const look = lookOf(you.yaw, you.pitch, tmpV);
    const moving = you.onGround ? Math.min(1, Math.hypot(you.vel.x, you.vel.z) / PHYS.SPEED) : 0;
    if (firstPerson) {
      camera.position.copy(eye);
      camera.position.y += Math.sin(you.walkPhase * 2) * 0.035 * moving - 0.02 * moving;
      camera.rotation.set(you.pitch, you.yaw + Math.PI, 0);
    } else {
      const back = tmpW.copy(look).multiplyScalar(-3.6);
      const right = new THREE.Vector3(-Math.cos(you.yaw), 0, Math.sin(you.yaw));
      back.addScaledVector(right, 0.55);
      back.y += 0.45;
      const dist = back.length();
      const dir = back.clone().normalize();
      const hit = world.raycast(eye, dir, dist);
      const d = hit ? Math.max(0.3, hit.t - 0.25) : dist;
      camera.position.copy(eye).addScaledVector(dir, d);
      camera.lookAt(eye.clone().addScaledVector(look, 8));
    }
    const roll = fx.shakeOffset(real, shakeOff);
    camera.translateX(shakeOff.x);
    camera.translateY(shakeOff.y);
    camera.rotation.z += roll;
    camMode.init = false;
  }
  const fov = 75 + fovKick;
  if (Math.abs(camera.fov - fov) > 0.01) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }

  // block highlight and the crosshair's "Jev in reach" hint
  let onTarget = false;
  highlight.visible = false;
  if (state === "fight" && firstPerson) {
    const look = lookOf(you.yaw, you.pitch, tmpV);
    const t = rayFighter(you.eye, look, jev);
    onTarget = t >= 0 && t <= COMBAT.REACH;
    const hit = world.raycast(you.eye, look, COMBAT.BLOCK_REACH);
    if (hit && !(t >= 0 && t < hit.t)) {
      const slab = DEF[hit.id] && DEF[hit.id].slab;
      highlight.visible = true;
      highlight.position.set(hit.x + 0.5, hit.y + (slab ? 0.25 : 0.5), hit.z + 0.5);
      highlight.scale.set(1, slab ? 0.5 : 1, 1);
    }
  }

  renderer.info.reset();
  renderer.clear();
  renderer.render(scene, camera);
  hand.visible = firstPerson;
  if (firstPerson) {
    hand.update(real, { speed: Math.hypot(you.vel.x, you.vel.z), onGround: you.onGround, guard: you.guard, hurt: you.hurtFlash > 0 });
    hand.render(renderer);
  }

  hudClock += real;
  if (hud && match && (state === "fight" || state === "countdown" || state === "roundEnd") && hudClock > 0.06) {
    hudClock = 0;
    hud.bars(you.hp, jev.hp);
    hud.round(match.round, Math.max(3, match.round), round ? round.timeLeft : 0, match.wins);
    hud.blocksLeft(you.blocks);
    hud.cooldown(you.cooldown / COMBAT.COOLDOWN);
    hud.damage(hurtVignette + (you.hp <= 5 && state === "fight" ? 0.25 + 0.15 * Math.sin(performance.now() / 180) : 0));
    document.getElementById("crosshair").classList.toggle("on-target", onTarget);
    if (MODE === "live") hud.spent(jevBrain.stats.spend > 0 ? `$${jevBrain.stats.spend.toFixed(5)} spent` : "");
    else hud.spent(MODE === "mock" ? "mock: $0" : "");
  }
}

function orbitCamera(real, speed, radius, height, offsetLeft) {
  const a0 = you.out ? jev.pos : you.pos;
  const b0 = jev.out ? you.pos : jev.pos;
  const mid = tmpV.set((a0.x + b0.x) / 2, Math.max(WORLD.GROUND - 2, Math.min(a0.y, b0.y)), (a0.z + b0.z) / 2);
  let jump = false;
  if (!camMode.init) {
    attractMid.copy(mid);
    const fresh = camera.position.lengthSq() < 1;
    camMode.angle = fresh ? 0.9 : Math.atan2(camera.position.x - mid.x, camera.position.z - mid.z);
    camMode.init = true;
    jump = fresh;
  }
  attractMid.lerp(mid, Math.min(1, real * 2));
  camMode.angle += real * speed;
  const a = camMode.angle;
  const target = tmpW.set(attractMid.x + Math.sin(a) * radius, attractMid.y + height, attractMid.z + Math.cos(a) * radius);
  if (jump) camera.position.copy(target);
  else camera.position.lerp(target, Math.min(1, real * 2.5));
  const look = attractMid.clone();
  look.y += 1;
  if (offsetLeft && window.innerWidth > 900) {
    // keep the fight in the right half, next to the start card
    const dir = look.clone().sub(camera.position).normalize();
    const right = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
    look.addScaledVector(right, -radius * 0.32);
  }
  camera.lookAt(look);
}

// ---------------------------------------------------------------- debug and tests

function exposeDebug() {
  window.__arena = {
    get mode() {
      return MODE;
    },
    get errors() {
      return errors.slice();
    },
    state() {
      return {
        mode: MODE,
        state,
        paused,
        fps: Math.round(fps),
        quality,
        msUpdate: perf.n ? +(perf.update / perf.n).toFixed(2) : null,
        msRender: perf.n ? +(perf.render / perf.n).toFixed(2) : null,
        drawCalls: renderer.info.render.calls,
        triangles: renderer.info.render.triangles,
        round: match ? match.round : 0,
        wins: match ? { ...match.wins } : null,
        timeLeft: round ? Math.round(round.timeLeft * 10) / 10 : null,
        you: { x: +you.pos.x.toFixed(2), y: +you.pos.y.toFixed(2), z: +you.pos.z.toFixed(2), yaw: +you.yaw.toFixed(3), pitch: +you.pitch.toFixed(3), hp: you.hp, hits: you.stats.hits, swings: you.stats.swings, blocks: you.blocks, placed: you.stats.placed, broken: you.stats.broken, onGround: you.onGround },
        lock: { locked, lockBroken },
        jev: { x: +jev.pos.x.toFixed(2), y: +jev.pos.y.toFixed(2), z: +jev.pos.z.toFixed(2), hp: jev.hp, hits: jev.stats.hits, swings: jev.stats.swings, action: jevCtl.action, blocks: jev.blocks, placed: jev.stats.placed, broken: jev.stats.broken },
        decision: { ...jevDecision, probabilities: undefined },
        brain: jevBrain
          ? {
              calls: jevBrain.stats.calls,
              answers: jevBrain.stats.answers,
              applied: jevBrain.stats.applied,
              dropped: jevBrain.stats.dropped,
              errors: jevBrain.stats.errors,
              local: jevBrain.stats.local,
              avg: jevBrain.avgLatency,
              perMinute: jevBrain.perMinute,
              lastBytes: jevBrain.stats.lastBytes,
              lastError: jevBrain.stats.lastError,
              inflight: jevBrain.inflight.size,
            }
          : null,
        coach: coach ? { ...coach.current, calls: coach.calls, answers: coach.answers, errors: coach.errors } : null,
        hudDecision: document.getElementById("jev-action").textContent + " " + document.getElementById("jev-ms").textContent,
      };
    },
    lastObservation() {
      return jevBrain && jevBrain.stats.lastState ? jevBrain.stats.lastState : observeNow();
    },
    attack() {
      const before = you.stats.hits;
      playerAttack();
      return you.stats.hits > before;
    },
    aimAtJev() {
      const e = you.eye;
      const c = jev.chest;
      you.yaw = Math.atan2(c.x - e.x, c.z - e.z);
      you.pitch = Math.atan2(c.y - e.y, Math.hypot(c.x - e.x, c.z - e.z));
    },
    face(yaw, pitch = 0) {
      you.yaw = yaw;
      you.pitch = pitch;
    },
    setView(v) {
      view = v;
    },
    forceEndRound(winner, how = "knockout") {
      endRound(winner, how);
    },
    skipBreak() {
      if (state === "break") startRound();
    },
    teleport(who, x, y, z) {
      (who === "jev" ? jev : you).pos.set(x, y, z);
    },
    hurt(who, hp) {
      (who === "jev" ? jev : you).hp = hp;
    },
  };
}

function observeNow() {
  return observe({
    world,
    me: jev,
    foe: you,
    now: T,
    round: match ? match.round : 1,
    rounds: 3,
    timeLeft: round ? round.timeLeft : 60,
    wins: match ? { jev: match.wins.jev, you: match.wins.you } : { jev: 0, you: 0 },
    tactic: coach ? { line: coach.current.line, stance: coach.current.stance } : { line: "fight well", stance: "rush" },
    doing: jevCtl.action,
    doingFor: jevCtl.doingFor,
    hits: { mine: lastHitAt.jev, theirs: lastHitAt.you },
  });
}

boot();
