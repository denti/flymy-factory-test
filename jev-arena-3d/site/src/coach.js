// The cold loop: between rounds a coach agent (claude-haiku-4-5, an embedded FlyMyAI agent) reads a
// short summary of the round and writes Jev one tactic line for the next one. The call is async:
// the break screen shows it when it lands, a late answer is applied in the next round, and an
// answer after that round is dropped. Opened outside FlyMyAI, local rules write the line.
import { COACH } from "./config.js";

export const OPENERS = [
  { tactic: "take the center fast and strike first", stance: "rush" },
  { tactic: "open at distance 3, strike the moment the player commits", stance: "counter" },
  { tactic: "circle wide, turn the player's back to the void, then push", stance: "edge_push" },
];

// The same input the agent gets, answered by simple rules (also the offline mock's coach).
export function localCoach(input) {
  const style = String(input.player_style || "");
  const behind = Number(input.jev_hits || 0) < Number(input.player_hits || 0);
  if (/jumps a lot|jumps before/.test(style)) {
    return { tactic: "keep distance 3, strike when the player lands a jump", stance: "counter", read: "You jump before you swing. Jev noticed." };
  }
  if (/guards often/.test(style)) {
    return { tactic: "circle the guard and jump-strike from the side", stance: "rush", read: "Solid guard. Jev will go around it." };
  }
  if (/near the edge/.test(style)) {
    return { tactic: "stay central and knock the player toward the void", stance: "edge_push", read: "You live near the edge. Brave." };
  }
  if (/built/.test(style)) {
    return { tactic: "go around walls, never trade hits through a gap", stance: "rush", read: "Walls will not save you twice." };
  }
  if (behind) {
    return { tactic: "back off to 3, swing only when the attack is ready", stance: "kite", read: "You won the trades. Jev is adjusting." };
  }
  return { tactic: "press the center, crit on the way down", stance: "rush", read: "Jev liked that round. Did you?" };
}

function withDeadline(promise, ms) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error("late"), { code: "timeout" })), ms))]);
}

export class Coach {
  constructor(mode) {
    this.mode = mode; // live | mock | local
    const o = OPENERS[Math.floor(Math.random() * OPENERS.length)];
    this.current = { line: o.tactic, stance: o.stance, read: "", source: "opening" };
    this.calls = 0;
    this.answers = 0;
    this.errors = 0;
    this.lastError = null;
    this.pending = null;
  }

  // Returns a promise of {line, stance, read, source}; never rejects.
  ask(input) {
    const started = performance.now();
    const token = {};
    this.pending = token;
    let p;
    if (this.mode === "local" || !(window.flymy && window.flymy.available)) {
      p = new Promise((resolve) => setTimeout(() => resolve(localCoach(input)), 700)).then((o) => ({ ...o, source: "local" }));
    } else {
      this.calls++;
      p = withDeadline(window.flymy.call(COACH.ROUTE, input), COACH.DEADLINE_MS)
        .then((raw) => {
          // the agent's structured result; tolerate it arriving as JSON text or wrapped once
          let o = raw;
          if (typeof o === "string") {
            try {
              o = JSON.parse(o);
            } catch (e) {
              o = null;
            }
          }
          if (o && typeof o.tactic !== "string") o = o.result || o.output || o.data || o;
          if (!o || typeof o.tactic !== "string" || !o.tactic.trim()) throw Object.assign(new Error("empty"), { code: "bad_answer" });
          this.answers++;
          return {
            tactic: o.tactic.trim().slice(0, 90),
            stance: ["rush", "counter", "kite", "edge_push"].includes(o.stance) ? o.stance : "rush",
            read: typeof o.read === "string" ? o.read.trim().slice(0, 90) : "",
            source: this.mode === "mock" ? "mock" : "agent",
          };
        })
        .catch((e) => {
          this.errors++;
          this.lastError = (e && e.code) || "call_failed";
          return { ...localCoach(input), source: "local", error: this.lastError };
        });
    }
    return p.then((o) => ({
      line: o.tactic,
      stance: o.stance,
      read: o.read || "",
      source: o.source,
      error: o.error || null,
      ms: performance.now() - started,
      token,
    }));
  }
}
