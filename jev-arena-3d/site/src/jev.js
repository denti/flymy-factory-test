// Jev's side of the fight, in three parts:
//  - observe(): the compact text Jev reads, from Jev's point of view;
//  - Brain: the warm loop. It sends `decide` calls through flymy.call (a token bucket keeps it under
//    the route's per-minute limit), applies the newest answer, drops late ones, and lets local
//    rules fill in while Jev is not answering;
//  - Controller: plays the current move every frame until the next decision arrives, with reflexes
//    of its own (face the player, never walk into the void, hop up a block when stuck).
import * as THREE from "three";
import { JEV, COMBAT, PHYS, WORLD } from "./config.js";
import { ACTIONS, localDecide } from "./policy.js";
import { angleDiff, distanceToBox, facingHit } from "./fighter.js";

const fmt = (v) => (Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1));

function cellChar(world, x, y0, z) {
  const h0 = world.height(x, y0, z);
  const h1 = world.height(x, y0 + 1, z);
  if (h0 >= 1 && h1 > 0) return "#";
  if (h0 >= 1) return "^";
  if (h0 > 0) return ".";
  const g = world.groundBelow(x + 0.5, z + 0.5, y0, 4);
  if (g === null) return "_";
  if (g < y0 - 0.6) return "v";
  return ".";
}

// The observation, about 600 bytes. Jev reads only this: every fact the questions refer to is here.
export function observe(o) {
  const { world, me, foe, now, round, rounds, timeLeft, wins, tactic, doing, doingFor, hits } = o;
  const dx = foe.pos.x - me.pos.x;
  const dz = foe.pos.z - me.pos.z;
  const flat = Math.hypot(dx, dz) || 0.001;
  const fx = dx / flat;
  const fz = dz / flat;
  const rx = -fz;
  const rz = fx;
  const reachD = distanceToBox(me.eye, foe);
  const inReach = reachD <= COMBAT.REACH;
  const bear = angleDiff(me.yaw, Math.atan2(dx, dz));
  const deg = Math.round(Math.abs(bear) * 57.3);
  const bearing = deg < 8 ? "straight ahead" : deg > 150 ? "behind" : `${deg} deg to the ${bear > 0 ? "left" : "right"}`;
  const dy = foe.pos.y - me.pos.y;
  const level = Math.abs(dy) < 0.4 ? "same level" : dy > 0 ? `${dy.toFixed(1)} higher` : `${(-dy).toFixed(1)} lower`;
  const closingSpeed = -((foe.vel.x - me.vel.x) * fx + (foe.vel.z - me.vel.z) * fz);
  const closing = closingSpeed > 0.5 ? `closing ${closingSpeed.toFixed(1)} b/s` : closingSpeed < -0.5 ? `backing off ${(-closingSpeed).toFixed(1)} b/s` : "holding distance";
  const swinging = now - foe.lastSwingAt < 0.35;
  const airborne = foe.onGround ? "no" : foe.vel.y < -0.5 ? "yes (falling, crit danger)" : "yes";
  const vd = (x, z) => {
    const d = world.voidDistance(me.pos.x, me.pos.z, me.pos.y, x, z, 15);
    return d >= 15 ? "15+" : fmt(d);
  };
  const pvb = world.voidDistance(foe.pos.x, foe.pos.z, foe.pos.y, fx, fz, 15);
  const ago = (t) => (t > -1e8 ? `${(now - t).toFixed(1)}s ago` : "never");
  const rows = [];
  const y0 = Math.floor(me.pos.y + 0.01);
  const pcx = Math.floor(foe.pos.x);
  const pcz = Math.floor(foe.pos.z);
  for (let i = 0; i < 5; i++) {
    let row = "";
    for (let j = 0; j < 5; j++) {
      const a = 2 - i;
      const b = j - 2;
      const cx = Math.floor(me.pos.x + fx * a + rx * b);
      const cz = Math.floor(me.pos.z + fz * a + rz * b);
      if (i === 2 && j === 2) row += "J";
      else if (cx === pcx && cz === pcz) row += "P";
      else row += cellChar(world, cx, y0, cz);
    }
    rows.push(row);
  }
  return [
    `round ${round} of ${rounds} | ${Math.max(0, Math.ceil(timeLeft))}s left | rounds won: jev ${wins.jev}, player ${wins.you}`,
    `coach tactic (${tactic.stance}): ${tactic.line}`,
    `jev: hp ${fmt(me.hp)}/20 | ${me.onGround ? "on ground" : "airborne"} | guard ${me.guard ? "on" : "off"} | ${me.cooldown <= 0 ? "attack ready" : `attack in ${me.cooldown.toFixed(1)}s`} | blocks ${me.blocks} | doing ${doing} for ${doingFor.toFixed(1)}s`,
    `jev void distance: ahead ${vd(fx, fz)} | behind ${vd(-fx, -fz)} | left ${vd(-rx, -rz)} | right ${vd(rx, rz)}`,
    `player: hp ${fmt(foe.hp)}/20 | dist ${reachD.toFixed(1)} (${inReach ? "in reach" : "out of reach"}) | ${bearing} | ${level} | ${closing} | swinging ${swinging ? "yes" : "no"} | guarding ${foe.guard ? "yes" : "no"} | airborne ${airborne} | ${foe.cooldown <= 0 ? "attack ready" : `attack in ${foe.cooldown.toFixed(1)}s`}`,
    `player void behind: ${pvb >= 15 ? "15+" : fmt(pvb)}`,
    `last hits: jev hit player ${ago(hits.mine)} | player hit jev ${ago(hits.theirs)}`,
    "map, row 1 toward the player (J jev, P player, # wall, ^ step up, v drop, _ void, . floor):",
    ...rows,
  ].join("\n");
}

// ---------------------------------------------------------------- the warm loop

export class Brain {
  constructor({ mode, observe: obs, apply, onError, name = "jev" }) {
    this.mode = mode; // live | mock | local
    this.name = name;
    this.observe = obs;
    this.apply = apply;
    this.onError = onError || (() => {});
    this.tokens = JEV.BUCKET;
    this.lastRefill = performance.now();
    this.starts = [];
    this.inflight = new Map();
    this.seq = 0;
    this.appliedSeq = 0;
    this.lastStart = -1e9;
    this.lastFresh = -1e9;
    this.lastLocal = -1e9;
    this.backoffUntil = 0;
    this.hardStop = null;
    this.consecutive = 0;
    this.pendingEvent = false;
    this.roundToken = 0;
    this.active = false;
    this.clock = 0; // seconds of fighting, for decisions per minute
    this.lastTick = null;
    this.thinking = false;
    this.stats = {
      calls: 0,
      answers: 0,
      applied: 0,
      dropped: 0,
      errors: 0,
      local: 0,
      spend: 0,
      charged: 0,
      recent: [], // the last 40 round trips, ms
      sum: 0,
      count: 0,
      min: Infinity,
      appliedAt: [], // fight clock of each applied Jev decision
      lastBytes: 0,
      lastError: null,
    };
  }

  get networked() {
    return this.mode !== "local" && !this.hardStop;
  }

  event() {
    this.pendingEvent = true;
  }

  newRound(token) {
    this.roundToken = token;
    this.pendingEvent = true;
    this.tokens = Math.min(this.tokens, 1); // no burst at the bell: the pace is the steady one
    this.lastFresh = performance.now();
    this.lastLocal = -1e9;
  }

  tick(now, dt, fighting) {
    this.active = fighting;
    if (!fighting) {
      this.lastTick = null;
      return;
    }
    // seconds of fighting on the wall clock: the pace Jev is held to is a wall-clock one
    if (this.lastTick != null) this.clock += Math.min(1, (now - this.lastTick) / 1000);
    this.lastTick = now;
    this.tokens = Math.min(JEV.BUCKET, this.tokens + ((now - this.lastRefill) * JEV.PER_MINUTE) / 60000);
    this.lastRefill = now;
    while (this.starts.length && now - this.starts[0] > 60000) this.starts.shift();
    if (this.networked && now >= this.backoffUntil) {
      const since = now - this.lastStart;
      const due = since >= JEV.MIN_GAP_MS || (this.pendingEvent && since >= JEV.EVENT_GAP_MS);
      let oldest = now;
      for (const t of this.inflight.values()) oldest = Math.min(oldest, t);
      const slot = this.inflight.size === 0 || (this.inflight.size < JEV.MAX_INFLIGHT && now - oldest > JEV.OVERLAP_AFTER_MS);
      if (due && slot && this.tokens >= 1 && this.starts.length < JEV.PER_MINUTE) this.request(now);
    }
    this.thinking = this.inflight.size > 0;
    const quiet = !this.networked || now < this.backoffUntil || now - this.lastFresh > JEV.STALE_MS;
    if (quiet && now - this.lastLocal >= JEV.LOCAL_EVERY_MS) {
      this.lastLocal = now;
      const d = localDecide(this.observe());
      this.stats.local++;
      this.apply(d.choice, { source: "local", probabilities: d.probabilities, confidence: d.confidence, latency: null });
    }
  }

  request(now) {
    const seq = ++this.seq;
    const token = this.roundToken;
    this.tokens -= 1;
    this.starts.push(now);
    this.lastStart = now;
    this.pendingEvent = false;
    this.inflight.set(seq, now);
    this.stats.calls++;
    const state = this.observe();
    this.stats.lastBytes = state.length;
    this.stats.lastState = state;
    let p;
    try {
      p = window.flymy.call(JEV.ROUTE, { state });
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then(
      (out) => {
        const t = performance.now();
        const latency = t - now;
        this.inflight.delete(seq);
        this.stats.answers++;
        const charge = Number(out && out.charge_usd);
        if (Number.isFinite(charge) && charge > 0) {
          this.stats.spend += charge;
          this.stats.charged++;
        }
        const a = out && out.answers && out.answers.action;
        if (!a || !ACTIONS.includes(a.choice)) {
          this.stats.errors++;
          this.stats.lastError = "bad_answer";
          return;
        }
        this.consecutive = 0;
        this.pushLatency(latency);
        if (token !== this.roundToken || seq < this.appliedSeq || latency > JEV.LATE_MS || !this.active) {
          this.stats.dropped++;
          return;
        }
        this.appliedSeq = seq;
        this.lastFresh = t;
        this.stats.applied++;
        this.stats.appliedAt.push(this.clock);
        if (this.stats.appliedAt.length > 400) this.stats.appliedAt.splice(0, 100);
        this.apply(a.choice, {
          source: this.mode === "mock" ? "mock" : "jev",
          probabilities: a.probabilities || null,
          confidence: a.confidence != null ? a.confidence : null,
          latency,
          seq,
        });
      },
      (err) => {
        this.inflight.delete(seq);
        const code = (err && err.code) || "call_failed";
        this.stats.errors++;
        this.stats.lastError = code;
        const now2 = performance.now();
        if (["sign_in_required", "consent_required", "payment_required", "not_declared", "not_framed", "input_too_large"].includes(code)) {
          this.hardStop = code;
        } else if (code === "rate_limited") {
          this.backoffUntil = now2 + 3000;
        } else if (code === "busy") {
          this.backoffUntil = now2 + 400;
        } else {
          this.consecutive++;
          this.backoffUntil = now2 + Math.min(8000, 800 * this.consecutive);
        }
        this.onError(code, err);
      }
    );
  }

  pushLatency(ms) {
    const s = this.stats;
    s.recent.push(ms);
    if (s.recent.length > 40) s.recent.shift();
    s.sum += ms;
    s.count += 1;
    s.min = Math.min(s.min, ms);
  }

  get avgLatency() {
    const r = this.stats.recent.slice(-20);
    return r.length ? r.reduce((a, b) => a + b, 0) / r.length : null;
  }

  get matchAvgLatency() {
    return this.stats.count ? this.stats.sum / this.stats.count : null;
  }

  // the pace over the last minute of fighting: gaps between applied decisions, not a burst
  get perMinute() {
    const c = this.clock;
    const from = c - 60;
    const inWindow = this.stats.appliedAt.filter((t) => t > from);
    if (inWindow.length < 6) return null;
    const span = inWindow[inWindow.length - 1] - inWindow[0];
    if (span < 5) return null;
    return ((inWindow.length - 1) * 60) / span;
  }
}

// ---------------------------------------------------------------- the local controller

const TURN = 10; // rad/s

export class Controller {
  constructor(me, foe, world, hooks) {
    this.me = me;
    this.foe = foe;
    this.world = world;
    this.hooks = hooks;
    this.seed = Math.random() * 10;
    this.reset();
  }

  reset() {
    this.action = "approach";
    this.meta = { source: "local", probabilities: null, latency: null };
    this.since = 0;
    this.sub = {};
    this.circleDir = Math.random() < 0.5 ? 1 : -1;
    this.flipAt = 0;
    this.stuckSide = 1;
    this.time = 0;
  }

  setDecision(action, meta) {
    const changed = action !== this.action;
    this.meta = meta;
    if (!changed) return false;
    this.action = action;
    this.since = this.time;
    this.sub = {};
    return true;
  }

  get doingFor() {
    return this.time - this.since;
  }

  update(dt, enabled = true) {
    this.time += dt;
    const me = this.me;
    const foe = this.foe;
    const world = this.world;
    if (!me.alive || !enabled) {
      me.wish.set(0, 0, 0);
      me.guard = false;
      me.windup = 0;
      return;
    }
    const dx = foe.pos.x - me.pos.x;
    const dz = foe.pos.z - me.pos.z;
    const dist = Math.hypot(dx, dz) || 0.001;
    const fx = dx / dist;
    const fz = dz / dist;
    const rx = -fz;
    const rz = fx;
    // reflex: always face the opponent
    const want = Math.atan2(dx, dz);
    const turn = angleDiff(me.yaw, want);
    me.yaw += Math.max(-TURN * dt, Math.min(TURN * dt, turn));
    const dy = foe.pos.y + 1.2 - (me.pos.y + PHYS.EYE);
    me.pitch = Math.max(-1.2, Math.min(1.2, Math.atan2(dy, dist)));

    const reachD = distanceToBox(me.eye, foe);
    const keep = (target) => Math.max(-0.7, Math.min(0.7, (dist - target) * 0.7));
    let mx = 0;
    let mz = 0;
    let guard = false;
    let wantSwing = false;
    const sub = this.sub;
    const ready = me.cooldown <= 0;
    const inReach = reachD <= COMBAT.REACH - 0.15;
    const justSwung = foe.now - foe.lastSwingAt < 0.3;
    switch (this.action) {
      case "approach":
        if (dist > 1.4) {
          mx = fx;
          mz = fz;
        }
        // an approach ends in a strike: engage the moment the player is in reach
        if (inReach && ready) wantSwing = true;
        break;
      case "attack": {
        if (!ready && me.cooldown < COMBAT.COOLDOWN - 0.05) {
          // hit and run: sidestep while the swing recharges, so the counter-swing misses
          const side = Math.sin(this.time * 3 + this.seed) > 0 ? 1 : -1;
          mx = rx * side * 0.6 - fx * 0.35;
          mz = rz * side * 0.6 - fz * 0.35;
        } else if (reachD > 2.6) {
          mx = fx;
          mz = fz;
        } else if (dist < 1.1) {
          mx = -fx * 0.6;
          mz = -fz * 0.6;
        } else {
          const w = Math.sin(this.time * 7 + this.seed) * 0.55;
          mx = rx * w + fx * 0.15;
          mz = rz * w + fz * 0.15;
        }
        wantSwing = true;
        break;
      }
      case "jump": {
        if (reachD > 4.3 && !sub.jumped) {
          mx = fx;
          mz = fz;
          break;
        }
        mx = fx * (dist > 1.3 ? 1 : 0);
        mz = fz * (dist > 1.3 ? 1 : 0);
        if (!sub.jumped && me.onGround) {
          me.jumpRequest = true;
          sub.jumped = true;
          sub.jumpAt = this.time;
        }
        if (sub.jumped && !me.onGround && me.vel.y < -0.4) wantSwing = true;
        if (sub.jumped && me.onGround && this.time - sub.jumpAt > 0.35) wantSwing = true;
        break;
      }
      case "block":
        guard = true;
        if (dist < 2.2) {
          mx = -fx * 0.5;
          mz = -fz * 0.5;
        }
        // counter: the player just swung into the guard; drop it and strike back
        if (justSwung && inReach && ready && this.doingFor > 0.15) {
          guard = false;
          wantSwing = true;
        }
        break;
      case "retreat":
        mx = -fx;
        mz = -fz;
        if (dist > 7) {
          mx = rx * this.circleDir;
          mz = rz * this.circleDir;
        }
        if (justSwung && inReach && ready) wantSwing = true;
        break;
      case "strafe_left":
        mx = -rx + fx * keep(2.8);
        mz = -rz + fz * keep(2.8);
        if (inReach && ready && !foe.guard) wantSwing = true;
        break;
      case "strafe_right":
        mx = rx + fx * keep(2.8);
        mz = rz + fz * keep(2.8);
        if (inReach && ready && !foe.guard) wantSwing = true;
        break;
      case "circle": {
        if (this.time > this.flipAt) {
          this.circleDir *= -1;
          this.flipAt = this.time + 1.1 + Math.random() * 0.8;
        }
        mx = rx * this.circleDir + fx * keep(3.0);
        mz = rz * this.circleDir + fz * keep(3.0);
        // strike from the flank when the player is not squared up
        const facing = Math.abs(angleDiff(foe.yaw, Math.atan2(-dx, -dz)));
        if (inReach && ready && (facing > 0.6 || !foe.guard)) wantSwing = true;
        break;
      }
      case "place_block_between": {
        if (!sub.plan) sub.plan = this.planWall(fx, fz, rx, rz);
        if (sub.plan && sub.plan.length && this.time - (sub.last || -1) > 0.09) {
          const [x, y, z] = sub.plan.shift();
          if (this.hooks.place(me, x, y, z)) sub.placed = (sub.placed || 0) + 1;
          sub.last = this.time;
        }
        if (!sub.plan || !sub.plan.length) {
          mx = -fx * 0.5;
          mz = -fz * 0.5;
          guard = dist < 3;
        }
        break;
      }
      case "dig_down": {
        if (!sub.tried) {
          sub.tried = true;
          const x = Math.floor(me.pos.x);
          const z = Math.floor(me.pos.z);
          const y = Math.floor(me.pos.y - 0.5);
          if (me.onGround && world.breakable(x, y, z) && world.solid(x, y - 1, z)) {
            sub.dug = this.hooks.dig(me, x, y, z);
          }
        }
        guard = true;
        if (!sub.dug) {
          // nothing to dig here: step off the edge line instead
          mx = rx * this.circleDir;
          mz = rz * this.circleDir;
        } else if (justSwung && inReach && ready) {
          guard = false;
          wantSwing = true;
        }
        break;
      }
      default:
        break;
    }

    // reflex: never walk into the void (knockback can still throw Jev off)
    [mx, mz] = this.safe(mx, mz);
    // reflex: hop up one block, or slide around a wall, when stuck
    const m = Math.hypot(mx, mz);
    if (m > 0.05 && me.onGround && me.stuckTime > 0.18) {
      const ux = mx / m;
      const uz = mz / m;
      const ax = Math.floor(me.pos.x + ux * 0.75);
      const az = Math.floor(me.pos.z + uz * 0.75);
      const y0 = Math.floor(me.pos.y + 0.01);
      if (world.height(ax, y0, az) > 0 && !world.solid(ax, y0 + 1, az) && !world.solid(ax, y0 + 2, az) && !world.solid(Math.floor(me.pos.x), y0 + 2, Math.floor(me.pos.z))) {
        me.jumpRequest = true;
      } else {
        const ang = 1.2 * this.stuckSide;
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        [mx, mz] = this.safe((ux * c - uz * s) * m, (ux * s + uz * c) * m);
        if (me.stuckTime > 0.8) {
          this.stuckSide *= -1;
          me.stuckTime = 0.2;
        }
      }
    }
    const len = Math.hypot(mx, mz);
    if (len > 1) {
      mx /= len;
      mz /= len;
    }
    me.wish.set(mx, 0, mz);
    me.guard = guard;

    // swing with a short wind-up: the tell a fast human can still read
    if (me.windup > 0) {
      me.windup -= dt;
      if (me.windup <= 0) {
        me.windup = 0;
        me.swing();
        if (facingHit(me, foe, world, 0.6)) this.hooks.hit(me, foe);
      }
    } else if (wantSwing && me.canSwing() && facingHit(me, foe, world, 0.4)) {
      me.windup = COMBAT.AI_WINDUP;
    }
  }

  safe(mx, mz) {
    const me = this.me;
    const m = Math.hypot(mx, mz);
    if (m < 0.01) return [0, 0];
    const ux = mx / m;
    const uz = mz / m;
    const ok = (ax, az) => {
      for (const d of [0.55, 1.1]) if (this.world.isVoid(me.pos.x + ax * d, me.pos.z + az * d, me.pos.y)) return false;
      return true;
    };
    if (ok(ux, uz)) return [mx, mz];
    for (const ang of [0.6, -0.6, 1.2, -1.2, 1.6, -1.6]) {
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      const ax = ux * c - uz * s;
      const az = ux * s + uz * c;
      if (ok(ax, az)) return [ax * m * 0.8, az * m * 0.8];
    }
    return [0, 0];
  }

  // A small wall between Jev and the player: two blocks high in the middle, one on each side.
  planWall(fx, fz, rx, rz) {
    const me = this.me;
    if (me.blocks < 2) return [];
    const d = Math.min(1.7, Math.max(1.3, distanceToBox(me.eye, this.foe) * 0.5));
    const cx = me.pos.x + fx * d;
    const cz = me.pos.z + fz * d;
    const y0 = Math.floor(me.pos.y + 0.01);
    const cells = [
      [Math.floor(cx), y0, Math.floor(cz)],
      [Math.floor(cx), y0 + 1, Math.floor(cz)],
      [Math.floor(cx + rx), y0, Math.floor(cz + rz)],
      [Math.floor(cx - rx), y0, Math.floor(cz - rz)],
    ];
    const seen = new Set();
    return cells.filter(([x, y, z]) => {
      const k = `${x},${y},${z}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return y > WORLD.BASE_Y;
    });
  }
}
