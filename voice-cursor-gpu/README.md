# FlyMy.AI Open Voice Cursor GPU - Realtime Demo

Customer-deployed GPU web application inspired by [voice-cursor/open-voice-cursor](https://github.com/voice-cursor/open-voice-cursor), deployed 100% via FlyMy.AI Agents MCP (`apps_plan` -> `apps_apply`).

## Architecture (`flymy.yaml`)
1. **Live GPU Workload (`modules.vllm`)**: `flymy/rented-server@^1.10.0` running `flymy/stack-vllm@1` with `Qwen/Qwen3-VL-4B-Instruct` (`--enable-prefix-caching`, `placement.backend: broker`, RTX 4090 / L40S / L4, `access: private`, `ttl: 30m`, `idle_stop: 10m`).
2. **Interactive Site (`modules.web`)**: `flymy/site-bridge@^1.3.0` with `access.permissions: [camera, microphone, autoplay]` and a private server route `calls.vision -> /v1/chat/completions`. The FlyMy.AI backend injects the private GPU access key server-side; zero credentials reach the browser.

## Three Realtime Modes
- **Speed Grid 4x4**: Continuous autonomous Voice Cursor loop sending live frames to RTX 4090 and clicking the green target cell with live latency, median turn time, tok/s, and hit-rate metrics.
- **2048 Arena**: Autonomous GPU agent playing 2048 live in the browser via rapid vision moves.
- **Live Camera**: Streams live `640x480` frames from your Mac/phone webcam (`window.flymy.camera`) + live Mic VAD (`window.flymy.microphone`) to `Qwen/Qwen3-VL-4B-Instruct` with animated cursor reticle and spoken Russian/English descriptions.

## Files Pushed via Agents MCP
- `flymy.yaml`
- `site/index.html`
- `site/styles.css`
- `site/app.js`
