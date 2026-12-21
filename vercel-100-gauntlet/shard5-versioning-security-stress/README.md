# Shard 5 Flagship - Zero-Downtime Versioning, Security & Stress Gauntlet

App ID: `denis8/vg-s5-versioned-flagship` (`app:denis8/vg-s5-versioned-flagship`)

## Architecture
- **Frontend (`modules.web`)**: `flymy/site-bridge@^1` hosting `./site` with `vision` server call route (`max_request_kb: 64`, `payer: visitor`, `rate_limit: 10/min per viewer`).
- **GPU Backend (`modules.gpu_srv`)**: `flymy/rented-server@^1` running `flymy/stack-vllm@1` (`Qwen/Qwen2.5-VL-7B-Instruct`) on RTX 4090 via GPU broker, deployed **parked at `$0/h`** (`power.policy: manual`).
- **Private Storage (`resources.app_data`)**: `kind: Storage`, `type: files`, `scope: app`, `retention: 30d`.
- **Secrets (`secrets.FLAGSHIP_SIGNING_KEY`)**: Auto-generated 32-char secret, plus runtime secret verification via `apps_secrets_generate`.

## Covered Gauntlet Cases (C081-C100)
- **Part A (C081-C088)**: Preview v1 deploy -> Prod promote -> Preview v2 isolation -> Prod v2 promotion (stable URL) -> Instant rollback to v1 with storage/secret continuity -> Immutable snapshot comparison -> Optimistic locking & idempotency -> Version-scoped logs & traces.
- **Part B (C089-C095)**: Anonymous visitor wake guard -> Sponsor cap fail-closed check -> Oversized payload (>64 KB) rejection -> Path traversal & invalid app names -> Google Drive single-link `projects_share` 404/200/404 contract -> Budget edge validation -> Secret non-leakage audit.
- **Part C (C096-C100)**: `projects_health` + `projects_errors` -> Multi-filter & cursor-paginated `projects_logs` -> `projects_traces` + `projects_trace_get` (including unknown trace 404) -> `projects_set_budget` + `projects_rename` round-trip -> Bounded concurrent MCP load test (`c=10`, `N=40`).
