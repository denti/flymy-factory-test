# SkyDive Camera - Live Visual Narrator on FlyMy.AI

Real customer demo deployed 100% through FlyMy.AI Agents MCP (`apps_plan` -> `apps_apply`):

- **Camera + Mic bridge (`flymy.media-bridge/v1`)**: declares `access.permissions: [camera, microphone, autoplay]` and captures live `640x480` camera frames via `window.flymy.camera.start()` + `nextFrame()`, plus live microphone audio via `window.flymy.microphone.start()`.
- **Zero-idle Cloud Vision (`page_call:model`)**: declares `ModelAccess` for `gemini-3.8-flash` (`capabilities: [vision]`) and calls `window.flymy.call("inspect", { image_data_url, prompt })` - `$0` in idle, 24/7 live, pays only per frame analyzed.
- **Optional GPU Compute Relay mode**: switchable in the UI Engine modal to stream against any live `flymy/stack-vllm@1` (`Qwen/Qwen3-VL-4B-Instruct`) GPU Workload via SSE.
- **Object Reticle + Voice Narration**: parses normalized bounding boxes `[x1, y1, x2, y2]` + `(x, y)` onto an interactive HUD overlay and reads descriptions aloud with instant barge-in interruption.
