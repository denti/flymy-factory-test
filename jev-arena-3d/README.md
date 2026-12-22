> Imported engineering notes. Historical measurements and rollout statements below belong to the source snapshot; see the repository BUILD_LOG for current verification.

# You vs Jev

A 1v1 duel in a floating block arena, in the browser (three.js). You fight Jev, the fast typed-decision model `typesafe/jev-1.13`: about twice a second the page asks Jev for its next move, and between rounds a coach agent (Claude Haiku 4.5) rewrites Jev's tactic. Best of 3 short rounds; knock Jev out, or knock it off the edge into the void. Jev decides in tens of milliseconds, you react in about 200.

Inspired by Hao AI Lab's "We let Jev play Minecraft" (2026-09-27). Everything here is original: the game, the arena, the fighters, the pixel font and the sounds are made in code.

| In `flymy.yaml` | What it is |
| --- | --- |
| `modules.coach` (`flymy/embedded-agent`) | the coach: `agents/coach.md` with `agents/coach.input.json` and `agents/coach.output.json`, frozen and published as an embedded deployment, `budget: {}` |
| `modules.web` (`flymy/site-bridge`) | the page in `site/` and its two calls: `decide` (Jev with `questions/decide.yaml`, 120 a minute per viewer, 4 KB) and `coach` (the agent, async, 6 a minute per viewer, 4 KB) |
| `resources.jev` | `typesafe/jev-1.13` from the catalog |
| `access`, `billing` | private, and the owner pays per call (today's contract for a page with calls) |

The compiler accepts it as is (`OK flymy/jev-arena ['coach'] ['web']`).

## How Jev is wired (the warm loop)

1. The page writes one compact text observation from Jev's point of view, about 600 bytes: round and time, the coach's tactic and stance, Jev's health, guard, attack cooldown and blocks, the distance to the void ahead, behind, left and right, the player's health, distance (in or out of reach), bearing, height, closing speed, whether they are swinging, guarding or falling, how close the player is to the void, the last hits, and a 5x5 map with row 1 toward the player.
2. It calls `flymy.call("decide", { state })`, exactly as the other templates do. The questions are fixed in `questions/decide.yaml`, never sent by the page: one choice from ten moves, `approach`, `attack`, `jump` (a hit on the way down is critical), `block`, `retreat`, `strafe_left`, `strafe_right`, `circle`, `place_block_between`, `dig_down`, each with its criteria.
3. Jev answers `{ answers: { action: { choice, confidence, probabilities } }, charge_usd }`. The HUD shows `Jev decision: attack - 180 ms` (the full round trip through FlyMyAI), the top three probabilities, a latency sparkline against a dashed 200 ms human line, the rolling average, decisions per minute and a "thinking" pulse while a call is out.
4. Pacing: a token bucket keeps the page under 115 calls a minute (the route allows 120). A call goes out every 520 ms, or after 240 ms when something happens (you swing or jump, a hit lands); at most two are in flight. An answer older than 1.6 s, older than the one already applied, or from a finished round is dropped.
5. The game loop never waits. A local controller plays the current move every frame until the next one arrives, with reflexes of its own: it faces you, never walks into the void (knockback still can throw it off), hops up a block or slides around a wall when stuck, and strikes when a move naturally ends in a hit (the end of an approach, a counter out of guard, a flank hit while circling). Jev's arm rises 180 ms before its hit lands: a tell a fast human can read and step out of.
6. When Jev is not answering (opened outside FlyMyAI, a failed call, a sign-in or balance prompt, the rate limit), local rules (`site/src/policy.js`) read the same observation and play every 300 ms, and the HUD says "local rules" instead of "Jev 1.13 via FlyMyAI".

## How the coach is wired (the cold loop)

After each round the page calls `flymy.call("coach", {...})` with flat fields: the round, the score, how it ended, hits on both sides, a one-line read of how you fought ("jumps before most swings, guards rarely, fights close ...") and Jev's move mix. The agent answers `{ tactic, stance, read }`: one tactic line for Jev (shown at the top of the screen and put into every observation Jev reads next round), a stance (`rush`, `counter`, `kite`, `edge_push`) that also tunes the local rules, and a short read addressed to you, shown on the break screen. The break lasts 6 to 14 s; an answer that lands during the next round is applied there, a later one is dropped. The route is async like every agent route; the host polls it.

## Controls

WASD move, mouse look (pointer lock), Space jump (hit while falling for a critical), left click hit, right click or E place a block, F break a block, Shift guard (60% less damage, half the knockback, you cannot hit), V first or third person, M sound, Esc pause. Health comes back slowly after 4 s without damage. Phones get a short Jev vs Jev pixel preview and a "play on a computer" note, without horizontal scroll.

## Balance

Hits deal 1.6 (2.4 while falling, 60% less into a guard), health is 20, reach is 3 blocks, a swing recharges in 0.5 s. The original development harness (not included in this source snapshot) played duels without a browser: against a scripted player who sees Jev 200 ms late and swings whenever in reach, Jev (with the local rules standing in for the model) wins about 3 rounds in 4 with nearly equal hit counts, rounds last about 16 s, and in hundreds of rounds it never walked into the void, got stuck or produced a NaN. The two knobs that move the balance most are `COMBAT.AI_WINDUP` and `COMBAT.DAMAGE` in `site/src/config.js`.

## Cost of a match

- Jev: $0.042 per million input tokens, output free. One decision is about 650 input tokens (the questions about 450, the observation about 200): about $0.00004 on production (2026-10-13). At the page's pace that is about $0.005 a minute of fighting; a best-of-3 match has 1 to 3 minutes of fighting, so $0.005 to $0.015.
- Coach: one embedded Haiku run after every round but the last, about $0.02 each on FlyMyAI production (2026-10-13): $0.02 to $0.04.
- A match: about $0.02 to $0.06. The end screen shows the Jev charge the platform reported and the coach estimate. The rate limits bound one viewer at about $0.0035 a minute for Jev and 6 coach runs a minute.

## Cloud deployment

The exported config uses public visibility and a bounded sponsor pool. Confirm the target environment supports and enforces these limits with apps_catalog and apps_plan before applying. Local play remains available without cloud calls.

## Try it locally

```bash
cd site && python3 -m http.server 8000
# http://localhost:8000/?mock=1   the bridge mocked: local rules answer as Jev 20-300 ms late, the coach 1.5-4 s late
# http://localhost:8000/          as opened outside FlyMyAI: local rules, labelled
```

`site/flymy-mock.js` does nothing without `?mock=1`. With it, it replaces `window.flymy` and enforces the routes' limits (120 and 6 a minute, 4 KB, four calls in flight, the coach input types). More flags: `mockfail=0.2` fails a share of decide calls, `quality=low|medium|high` pins the graphics (otherwise they step down on their own below 45 fps), `roundsec=30`, `phone=1`, `desktop=1`, `seed=7`.

The original developer used a Playwright and balance-simulation harness. Those test files were not present in the captured template, so this export does not advertise them as runnable commands.

## Files

- `flymy.yaml`, `questions/decide.yaml`, `agents/coach.md`, `agents/coach.input.json`, `agents/coach.output.json`
- `site/index.html`, `site/style.css`, `site/flymy-site.js` (the page SDK, the same file as every template), `site/flymy-mock.js`
- `site/src/`: `main.js` (match, input, camera, screens), `jev.js` (observation, the decide loop, the controller), `policy.js` (local rules), `coach.js`, `world.js` (arena, meshing, rays), `fighter.js` (physics, models, hits), `textures.js` (pixel art and the title font), `hud.js`, `fx.js`, `audio.js`, `hand.js`, `sky.js`, `preview.js` (the phone preview), `config.js`
- `site/vendor/three.module.min.js` (three.js r170, MIT, license in `site/vendor/three-LICENSE.txt`). Nothing else is loaded: no CDN, no fonts, no images; the only way out of the page is `flymy.call`.

The game code is MIT.
