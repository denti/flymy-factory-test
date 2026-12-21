# NVIDIA NOCA Fleet Control Plane on FlyMy.AI (`denis8/vg-noca-fleet-gpu`)

A customer-grade reproduction and deep architectural audit of [NVIDIA NOCA (`NVIDIA/NOCA`)](https://github.com/NVIDIA/NOCA) built on FlyMy.AI GPU + Flows + Site Bridge + Private Storage, evaluated exclusively through public customer MCP surfaces (`https://mcp-agents.flymy.ai/mcp`) at `$0.00` GPU spend.

## 1. Architecture Map: NVIDIA NOCA -> FlyMy.AI

| NVIDIA NOCA Component | Upstream NOCA Implementation | FlyMy.AI Primitive in `denis8/vg-noca-fleet-gpu` | Status |
| --- | --- | --- | --- |
| **CLI / Bubbletea TUI** | Go/Cobra CLI + Bubbletea 8-sandbox TUI | `web` (`flymy/site-bridge@^1.3.0`) 8-pane operator dashboard (`sb-1`..`sb-8`) + `flymy-site.js` SDK (`resourceStatus`, `wake`, `callWithMeta`) | Reproduced (Web UI + MCP) |
| **Split Model Router (`noca/planning` + `noca/general`)** | Host Go HTTP proxy (`host.openshell.internal:8090/v1`) separating credentials from sandboxes | Cloud `planner_vlm` (`kind: ModelAccess`, `gemini-3.8-flash`) + private GPU `executor_gpu` (`flymy/rented-server@^1.11.0`, `flymy/stack-vllm@1`, `Qwen/Qwen3-VL-4B-Instruct`) | Reproduced |
| **Orchestrator + 5 Security Controls** | Python `noca_agent` (`orchestrator.py`, `store.py`, `ledger.py`) on SQLite | Deterministic `kind: Flow` (`engine: flymy/code@1`, `runtime: python-core`): `noca_verifier` (`$0` pure-Python gate) + `noca_controller` (`requires: [executor]`, `resource_wait_seconds: 1200`) | Reproduced (deterministic outside LLM) |
| **Trajectory & Audit Store (`traj.jsonl`)** | Sandbox SQLite + artifact directory (`~/.noca-agent`) | `traces_store` (`kind: Storage`, `type: files`, `scope: app`, `retention: 30d`) | Declared & provisioned in preview; preview `apps_storage_*` blocked by BUG-S6-01 |
| **Controller Authority Secret** | Host-held bearer tokens + VM CA never exposed to sandbox | `secrets.TARGET_CONTROLLER_TOKEN` (`apps_secrets_generate`, never injected into agent payloads) | Provisioned (`version: 1`) |
| **OpenShell Linux/GUI Sandboxes** | NVIDIA OpenShell `v0.1.4` + Cosign-verified container + Landlock write guard | `flymy/sandbox@^1` (`module:flymy/sandbox`, v1.1.0) | **GAP**: `off_in_environment` (`tool:sandbox: false`) |
| **Target Controllers (Computer/Browser/Terminal)** | 3 FastAPI HTTPS services (`:8000`, `:8001`, `:8002`) on Multipass/BYOVM | `flymy/stack-python@1` CPU service | **GAP**: `fly_not_configured` (0/18 CPU sizes available) |
| **Mid-Run Native Exact-Call Approvals** | Interactive `noca task respond --decision approve` pause/resume in SQLite | Top-level `approvals:` section in `flymy.yaml` | **GAP**: `unsupported` (`approvals are not available yet`); implemented deterministically in Flow |
| **8 Parallel Sandboxes / Multi-Agent Fleet** | 8 Multipass VMs + 8 OpenShell sandboxes running concurrently | `kind: Fleet` (`max_parallel: 8`) or 8 `rented-server` modules | **PARTIAL GAP**: `kind: Fleet` restricted to Anthropic/OpenAI models (rejects Gemini & open-weights Qwen3-VL); account cap `gpus: max 2`, `servers: max 5` |

## 2. Auto-Measured Parameters (`compute_catalog` Live Snapshot)

Measured live from `compute_catalog({})` on `2026-12-21T00:42Z` before `apps_plan`:

- **GPU class**: `rtx-4090` (`24 GB VRAM`, `available: true`, `$0.890000/h` at 0% markup) -> set `max_usd_per_hour: "1.10"` for headroom.
- **Broker max TTL**: `broker_max_ttl_seconds: 1800` -> set `ttl: 30m`, `idle_stop: 15m`, `placement: { backend: broker }`.
- **Parked power policy**: `power: { policy: manual }` -> `apps_plan` & `apps_apply` confirmed `usd_per_hour: "0.000000"` and `spent_usd: "0"`.
- **Payload limit**: `max_request_kb: 512` on `executor` GPU route (fits compressed desktop observation frames + JSON prompt without 413s) and `1024` on `planner` VLM route.
- **Cold-GPU Flow waiting**: `noca_controller` declares `requires: [executor]` and `limits.resource_wait_seconds: 1200` so the Flow parks at `$0` compute while the RTX 4090 boots.
- **CPU capacity**: `0/18` CPU sizes available (`available: false`, `cpu_stack_registry: false`).

## 3. Five NOCA Security Controls (Deterministic Verification)

Implemented outside the LLM in [`flows/noca_verifier.py`](./flows/noca_verifier.py) and [`flows/noca_controller.py`](./flows/noca_controller.py) and verified live via both `flow_test(mode="fixture_dry_run")` and `flow_run(environment="preview")` (`execution_id: jkp-suwr-qeb`, `status: completed`, `duration: 2.89s`, `cost: $0.000014`, identical audit digest `sha256:a80aa2d4bdb8aa90521c63de98b96c02b0586ff63b47ec492aefbdab15e8c930`):

1. **Separation of Authority (`act-1-secret-leak`)**: Rejected (`secret_in_action_payload`) when `TARGET_CONTROLLER_TOKEN` or `access_token` leaked into `terminal.exec` args.
2. **Observation-Bound Actions (`act-2-stale-obs`)**: Rejected (`stale_observation`) when `computer.click` cited `sha256:screen-STALE-000` against live screen `sha256:screen-live-001`.
3. **Reconciliation Instead of Replay (`act-3-reconcile`)**: Returned `reconciled_noop` (`effect_already_observed`) for `booking:train:leg1-confirmed`, preventing duplicate side effects.
4. **Exact-Call Approvals (`act-4a`, `act-4b`, `act-4c`)**:
   - Unapproved `terminal.exec` paused with `awaiting_approval` and exact `required_call_hash`.
   - Exact approved `kicad.route_pcb` (`sha256:fe0ccd86...`) returned `approved_and_dispatched` and consumed the single-use approval.
   - Mutated `kicad.route_pcb` args (`GND_POUR` / `B.Cu`) returned `awaiting_approval`, proving prior approvals cannot authorize modified arguments.
5. **Evidence-Gated Completion (`act-5a`, `act-5b`)**:
   - `task.complete` citing missing `obs-NONEXISTENT` rejected with `assessment_evidence_invalid`.
   - `task.complete` citing eligible `obs-41` and `obs-42` for all requirements returned `succeeded` (`completion_verified`).

## 4. Honest Capability & Gap Matrix: NVIDIA NOCA vs FlyMy.AI vs Vercel

| Dimension | NVIDIA NOCA (Self-Hosted) | FlyMy.AI (`denis8/vg-noca-fleet-gpu`) | Vercel (Serverless + Fluid) |
| --- | --- | --- | --- |
| **Private Open-Weights VLM GPU** | BYO GPU / NVCF API via Go router | **Native** (`flymy/stack-vllm@1`, RTX 4090 @ `$0.89/h`, 0% markup, parked `$0/h`, `idle_stop`) | None (requires external RunPod/Modal/Together) |
| **Cloud Planner + Local Executor Split** | Native (`router.yaml` aliases) | **Native** (`ModelAccess` + `rented-server` in one `flymy.yaml`) | Glue code across external API keys |
| **Isolated Linux/Desktop Sandboxes** | **Native** (OpenShell v0.1.4 + Multipass/BYOVM + noVNC) | **Gap** (`tool:sandbox` off in env; `CPU` 0/18 available) | **Partial** (Vercel Sandbox microVMs for CLI code, no GUI desktop/VNC) |
| **Deterministic Security Control Flows** | Native in-sandbox Python orchestrator + SQLite | **Native** (`kind: Flow` `python-core`, `requires:` GPU wait, `$0.000014/run`, traceable) | Serverless functions (no GPU resource waiting or Flow journaling) |
| **Mid-Run Exact-Call Approvals** | **Native** (SQLite pause/respond/resume) | **Gap** (`approvals:` unsupported; must emulate in Flow state; `409 ack_required` is deploy-time only) | None native (DIY workflow engine) |
| **8x Parallel Fleet Execution** | **Native** (8 VMs + 8 sandboxes) | **Partial** (`kind: Fleet` supports `max_parallel: 8` for Anthropic/OpenAI only; GPU account cap `2 GPUs / 5 servers`) | Stateless HTTP fan-out (no stateful GPU/desktop fleet) |
| **Preview Rollouts & Observability** | Local SQLite + CLI logs | **Strong** (`preview` env, signed `frame_url`, `projects_logs`/`projects_traces`), **minus** preview-only bugs in `apps_storage_*` and `projects_health` | **Strong** (instant preview deploys + edge logs, but no GPU lifecycle traces) |
