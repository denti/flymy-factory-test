# Shard 2 Flagship: Multimodal AI Studio (`denis8/vg-s2-multimodal-flagship`)

Reference migration of a multi-route Vercel AI SDK multimodal SaaS app onto FlyMy.AI Headless Cloud using declarative `flymy.yaml` (`flymy.ai/v1alpha1`).

## Capabilities Declared
- **Vision VLM (`inspect`)**: `gemini-3.8-flash` (`capabilities: [vision]`, `thinking_level: low`, `max_request_kb: 2048`)
- **Audio Multimodal (`transcribe`)**: `gemini-3.8-flash` (`audio_data_url`, `thinking_level: medium`, `max_request_kb: 2048`)
- **Typed Decision Triage (`triage`)**: `typesafe/jev-1.13` (`capabilities: [typed_decision]`, `choice` + `noul` questions)
- **Image Generation (`generate`)**: `flymyai/nano-banana-2` (`capabilities: [image_generation]`, `reserve_usd: "0.071"`)
- **Encrypted Per-Viewer Storage (`vault`)**: `flymy/private-storage@^1` (`scope: viewer`, `retention: 30d`)
- **Static Site Bridge (`web`)**: `flymy/site-bridge@^1` calling `window.flymy.callWithMeta(...)` with `rate_limit: { per_minute: 20, per: viewer }` and sponsor pool caps (`per_day_usd: "0.50"`, `per_visitor_day_usd: "0.10"`, `then: stop`).

## Deployment Lifecycle
1. `apps_plan(environment="preview")`
2. `apps_apply(environment="preview")`
3. `projects_preview(project_id="app:denis8/vg-s2-multimodal-flagship")` -> HTTP `200 OK`
4. `projects_promote(project_id="app:denis8/vg-s2-multimodal-flagship", environment="prod")`
5. Observability via `projects_logs`, `projects_traces`, `projects_trace_get`, `projects_get`, `projects_health`, and `projects_agent`.
