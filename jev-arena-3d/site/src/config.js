// Tunables for You vs Jev. Everything the platform fixes (the Jev questions, the coach prompt,
// the models, the rate limits) lives in flymy.yaml and its files, never here.

const params = new URLSearchParams(location.search);

function num(name, fallback, min, max) {
  const raw = params.get(name);
  const value = raw === null ? NaN : Number(raw);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export const FLAGS = {
  mock: params.get("mock") === "1",
  phone: params.get("phone") === "1",
  desktop: params.get("desktop") === "1",
  debug: params.get("debug") === "1",
  roundSec: num("roundsec", 60, 10, 180),
  quality: ["low", "medium", "high"].includes(params.get("quality")) ? params.get("quality") : "auto",
  seed: num("seed", 7, 1, 1e9),
};

export const WORLD = {
  W: 40,
  H: 28,
  D: 40,
  GROUND: 10, // top of the arena floor: fighters stand at y = 10
  CENTER: 20,
  BASE_Y: 7, // blocks at or below this y are the island's core and cannot be broken
  VOID_Y: -4, // below this a fighter is out of the round
};

export const PHYS = {
  GRAVITY: 30,
  JUMP_V: 9.0,
  SPEED: 5.0,
  GUARD_SPEED: 2.3,
  ACCEL_GROUND: 48,
  ACCEL_AIR: 11,
  TERMINAL: 42,
  STEP: 0.55,
  HALF_W: 0.3,
  HEIGHT: 1.8,
  EYE: 1.62,
};

export const COMBAT = {
  HP: 20,
  REACH: 3.0,
  DAMAGE: 1.6,
  CRIT: 1.5,
  GUARD_FACTOR: 0.4,
  COOLDOWN: 0.5,
  KB_H: 7.2,
  KB_V: 5.6,
  HITSTUN: 0.32,
  INVULN: 0.35,
  REGEN_DELAY: 4,
  REGEN_EVERY: 2.5,
  BLOCKS: 12,
  MAX_BLOCKS: 32,
  AI_WINDUP: 0.18, // Jev's arm rises this long before its hit lands: a tell a fast human can read
  BLOCK_REACH: 5,
};

export const MATCH = {
  ROUND_SEC: FLAGS.roundSec,
  WINS: 2,
  MAX_ROUNDS: 5,
  COUNTDOWN: 3,
  BREAK_MIN: 6,
  BREAK_MAX: 14,
};

// The warm loop. The route allows 120 calls a minute per viewer (flymy.yaml); the page keeps
// under 115 with a token bucket so a burst of events never meets a 429.
export const JEV = {
  ROUTE: "decide",
  PER_MINUTE: 115,
  BUCKET: 3,
  MIN_GAP_MS: 520, // a call at least this often while nothing happens
  EVENT_GAP_MS: 240, // sooner when something happens (a swing, a jump, a hit, entering reach)
  MAX_INFLIGHT: 2,
  OVERLAP_AFTER_MS: 900, // a second call may start while the first is this late
  LATE_MS: 1600, // answers older than this are dropped: the fight has moved on
  LOCAL_EVERY_MS: 300, // local rules decide this often while Jev is not answering
  STALE_MS: 1400, // no fresh Jev answer for this long: local rules take over until one arrives
};

export const COACH = {
  ROUTE: "coach",
  DEADLINE_MS: 60000,
};

// Estimates for the cost line when the platform does not report a charge (mock and local runs,
// and the agent coach whose charge is settled after its run). Jev is billed per input token
// ($0.042 per million, output free): about 650 tokens a decision with the questions included.
// An embedded Haiku coach run measured about $0.02 on FlyMyAI production (2026-10-13).
export const COST = {
  JEV_PER_CALL_USD: 0.00004,
  COACH_PER_CALL_USD: 0.02,
};

export { ACTIONS } from "./policy.js";

export const ACTION_LABEL = {
  approach: "approach",
  attack: "attack",
  jump: "jump strike",
  block: "block",
  retreat: "retreat",
  strafe_left: "strafe left",
  strafe_right: "strafe right",
  circle: "circle",
  place_block_between: "build a wall",
  dig_down: "dig in",
};

export const COLORS = {
  jev: "#8b5cf6",
  jevDeep: "#6d28d9",
  you: "#2dd4bf",
  youDeep: "#0f9f8f",
  gold: "#fbbf24",
  danger: "#ef4444",
};
