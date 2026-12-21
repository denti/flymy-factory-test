# Open Voice Cursor Web (FlyMy.AI GPU)

A realtime browser analog of [voice-cursor/open-voice-cursor](https://github.com/voice-cursor/open-voice-cursor), deployed on [FlyMy.AI](https://flymy.ai) via Agents MCP (`https://mcp-agents.flymy.ai/mcp`) using `Qwen/Qwen3-VL-4B-Instruct` on an RTX 4090 GPU.

## Architecture

Maps the core ideas from `voice-cursor/open-voice-cursor` to a browser + private GPU server with zero keys in the client:

- **Private RTX 4090 vLLM server (`gpu_srv`)**: runs `Qwen/Qwen3-VL-4B-Instruct` via `flymy/stack-vllm@1` on the FlyMy.AI GPU Broker (`placement: { backend: broker }`).
- **Parked at `$0/h` by default (`power: { policy: manual }`)**: the site deploys and stays online immediately while the GPU is off. Wake or stop the GPU on demand from the UI (`flymy.wake("vision")`) or via MCP (`projects_start` / `projects_stop` with `resource: "gpu_srv"`).
- **Visitor self-pay (`payer: visitor`)**: anonymous visitors receive `401 sign_in_required` without waking any GPU; signed-in FlyMy.AI visitors pay from their own wallet.
- **Action-line loop + `LiveGate` cancellation**: captures a compact JPEG canvas frame (`640x400`), sends it through `flymy.callWithMeta("vision", ...)`, parses Open Voice Cursor-style commands (`click x y`, `key <dir>`, `answer <text>`, `done`), verifies bounds before executing, tracks latency & `traceId`, and cancels stale callbacks immediately on **Esc / Stop** or new voice/text commands.
- **Three built-in arenas**:
  1. **Speed Grid (8x8)** - Open Voice Cursor's benchmark target-clicking test with median ms between hits.
  2. **2048 Arena** - multi-action arrow-key turns per screenshot.
  3. **Live Camera** - optional webcam frame capture (`video: true, audio: false`) for realtime object Q&A.

## Auto-measured config parameters

All technical manifest fields in `flymy.yaml` were measured before `apps_plan`:

- `gpu.class: rtx-4090` & `max_usd_per_hour: "1.10"` - from live `compute_catalog({})` (`rtx-4090` available at `$0.89/h`, 24 GB VRAM).
- `placement.backend: broker` & `ttl: 30m` - from live `compute_catalog({})` `gpu_status` (`recommended_placement_backend: "broker"`, `broker_max_ttl_seconds: 1800`).
- `max_request_kb: 256` - measured from worst-case base64 JPEG canvas frame (`640x400`, quality `0.72`, ~45-70 KB base64) + prompt/ledger JSON (< 4 KB) with ~3x headroom.
- `environment: "preview"` first - deployed and verified in `preview` before promoting to `prod`.

## Deploy from Claude Code / any MCP client

Connect FlyMy.AI Agents MCP (`https://mcp-agents.flymy.ai/mcp`) and run:

1. `compute_catalog({})` - verify live GPU price and broker TTL.
2. `apps_plan({"files": [...], "environment": "preview"})` - inspect diff and confirm `usd_per_hour: "0.000000"` while parked.
3. `apps_apply({"files": [...], "environment": "preview", "plan_token": "...", "operation_key": "..."})` - deploy immutable preview version.
4. `projects_preview({"project_id": "app:denis8/open-voice-cursor-web"})` - get a 5-minute owner preview URL.
5. `projects_promote({"project_id": "app:denis8/open-voice-cursor-web"})` - promote to `prod` once verified.
