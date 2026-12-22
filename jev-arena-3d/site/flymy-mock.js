// flymy-mock.js - an offline stand-in for the FlyMyAI page bridge, for local tests only.
//
// It does nothing unless the page URL has ?mock=1. Then it replaces window.flymy with a fake
// that answers the two routes this page declares, the way the platform would:
//   decide -> { answers: { action: { type, choice, confidence, probabilities } }, charge_usd }
//             from the page's own local rules, 20-300 ms late on purpose;
//   coach  -> { tactic, stance, read } from local rules, 1.5-4 s late.
// It also enforces the route limits of flymy.yaml (120 decide calls a minute, 6 coach calls a
// minute, 4 KB inputs), the host's four calls in flight and the coach input types, so the page's
// own limiter and error paths are exercised. ?mock=1&mockfail=0.1 fails 10% of decide calls.
(function () {
  "use strict";
  var params = new URLSearchParams(window.location.search);
  if (params.get("mock") !== "1") return;
  var failRate = Math.min(1, Math.max(0, Number(params.get("mockfail")) || 0));
  var policy = import("./src/policy.js");
  var coachRules = import("./src/coach.js");
  var starts = { decide: [], coach: [] };
  var limits = { decide: 120, coach: 6 };
  var inFlight = 0;
  var COACH_TYPES = {
    round: "integer", rounds_to_win: "integer", jev_wins: "integer", player_wins: "integer",
    result: "string", jev_hits: "integer", player_hits: "integer", player_style: "string",
    jev_moves: "string", tactic: "string",
  };

  function fail(code, message) {
    return Object.assign(new Error(message || code), { code: code });
  }
  function wait(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }
  function latency() {
    var u = Math.random();
    if (u < 0.7) return 20 + Math.random() * 90;
    if (u < 0.93) return 110 + Math.random() * 110;
    return 220 + Math.random() * 80;
  }

  async function call(name, input) {
    if (inFlight >= 4) throw fail("busy", "Too many calls at once. Wait for one to finish.");
    if (!(name in limits)) throw fail("not_declared", "this version of the site declares no call " + name);
    var now = Date.now();
    var list = starts[name];
    while (list.length && now - list[0] > 60000) list.shift();
    if (list.length >= limits[name]) throw fail("rate_limited", "this call takes " + limits[name] + " requests a minute");
    list.push(now);
    var size = new TextEncoder().encode(JSON.stringify(input || {})).length;
    if (size > 4000) throw fail("input_too_large", "the input has " + size + " bytes; this call takes at most 4000");
    inFlight++;
    try {
      if (name === "decide") {
        var keys = Object.keys(input || {});
        if (keys.length !== 1 || keys[0] !== "state" || typeof input.state !== "string" || !input.state) {
          throw fail("invalid_input", "a jev call takes {state} and nothing else");
        }
        var p = await policy;
        await wait(latency());
        if (Math.random() < failRate) throw fail("call_failed", "mock failure");
        var d = p.localDecide(input.state);
        return {
          answers: { action: { type: "choice", choice: d.choice, confidence: d.confidence, probabilities: d.probabilities } },
          charge_usd: "0",
        };
      }
      for (var key in input) {
        if (!(key in COACH_TYPES)) throw fail("invalid_input", "the input does not fit the agent: " + key);
        var want = COACH_TYPES[key];
        var ok = want === "integer" ? Number.isInteger(input[key]) : typeof input[key] === want;
        if (!ok) throw fail("invalid_input", "the input does not fit the agent: " + key + " must be " + want);
      }
      if (!("round" in input) || !("result" in input)) throw fail("invalid_input", "round and result are required");
      var c = await coachRules;
      await wait(1500 + Math.random() * 2500);
      return c.localCoach(input);
    } finally {
      inFlight--;
    }
  }

  window.flymy = Object.freeze({ call: call, available: true, version: "1", mock: true });
})();
