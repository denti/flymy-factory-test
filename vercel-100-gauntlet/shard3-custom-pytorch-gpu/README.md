# Custom PyTorch GPU Microservice (`denis8/vg-s3-pytorch-flagship`)

Reference migration of a custom PyTorch FastAPI inference service + interactive web frontend onto FlyMy.AI using `flymy/rented-server@^1` (`flymy/stack-pytorch@1`) and `flymy/site-bridge@^1`.

## Live Deployment Status (Verified `$0.00` Spend)

- **Project ID**: `app:denis8/vg-s3-pytorch-flagship`
- **URL**: `https://app.flymy.ai/projects/denis8/vg-s3-pytorch-flagship`
- **Preview**: `version_number: 1`, `gpu_srv` parked (`state: "off"`, `power_policy: "manual"`, `spent_usd: "0"`), private preview frame URL verified `HTTP 200` (`3659` bytes).
- **Prod**: `version_number: 2`, `gpu_srv` parked (`state: "off"`, `power_policy: "manual"`, `spent_usd: "0"`).

## Architecture

- **GPU Backend (`gpu_srv`)**: `flymy/stack-pytorch@1` on `rtx-4090` (`count: 1`, `placement: { backend: broker }`), `readiness: { http: /ping, startup_timeout: 5m }`, `power: { policy: manual }`, `ttl: 30m`, `idle_stop: 15m`, `max_usd_per_hour: "2.00"`.
- **Gateway Route (`infer`)**: Proxies `POST /infer` through `flymy/site-bridge@^1` with `max_request_kb: 512`, `rate_limit: { per_minute: 20, per: viewer }`, `payer: visitor`.
- **Zero Idle Spend**: Deploys parked at `$0.000000/h` in both `preview` and `prod` while the site frontend remains immediately online.

## Production Platform Findings Discovered During Migration

1. **Custom `files:` Catch-22 on `stack-pytorch@1` (P0)**: Omitting `placement: { backend: broker }` (as documented in `docs.flymy.ai/agents/guides/custom-ai-pipelines.md` Pattern 2) fails with `400 runpod_not_configured` (`COMPUTE_RUNPOD_API_KEY is not set`), while setting `placement: { backend: broker }` rejects `files:` with `400 broker_files_unsupported`. The live `flymy.yaml` uses `placement: { backend: broker }` + `command:` as a workaround while preserving canonical `server/start.sh` and `server/app.py` in `./server/`.
2. **`access: private` rejected opaquely on `stack-pytorch@1` (P1)**: Setting `access: private` on `flymy/stack-pytorch@1` returns `400 config_invalid` (`"gpu_srv: the config has errors"`) with no field detail (even though `docs.flymy.ai` Pattern 2 sets `access: private`). Omitting `access` allows `apps_plan` to succeed.
3. **`projects_promote` vs `apps_apply(prod)` inconsistency (P1)**: Promoting preview -> prod via `projects_promote` over API key fails with `409 ack_required` (`ack_url: null`, requiring owner web JWT), whereas `apps_apply(environment="prod")` succeeds directly with the same API key.

## Files

- `flymy.yaml` - Live-deployed manifest (`preview` + `prod` parked at `$0/h`)
- `server/start.sh` - UID 10001-safe bootstrap for `/app/start.sh` (when `files:` injection is enabled)
- `server/app.py` - FastAPI + PyTorch GPU microservice (`/ping` 204/200/503, `/health`, `/metrics`, `/infer`)
- `site/index.html` - Browser UI wired to `flymy-site.js` (`resourceStatus`, `callWithMeta`)
