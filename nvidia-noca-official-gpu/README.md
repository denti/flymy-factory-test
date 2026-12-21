# Official NVIDIA/NOCA Runtime on FlyMy.AI GPU

This app deploys and runs the **actual unmodified upstream [`NVIDIA/NOCA`](https://github.com/NVIDIA/NOCA)** codebase (Apache-2.0, pinned commit `532a0fc983640b6540d47e6d6e0007792c27620c`) on FlyMy.AI exclusively through public customer surfaces (`flymy.yaml` + Agents MCP).

## Live Deployment (`denis8`)

- **Project:** https://app.flymy.ai/projects/denis8/nvidia-noca-official-gpu
- **Live Operator Console:** https://app.flymy.ai/sites/01a299b3-08fe-dfbc-0d4f-99547fde86e9
- **Upstream Code:** https://github.com/NVIDIA/NOCA/commit/532a0fc983640b6540d47e6d6e0007792c27620c (Apache-2.0)

## Architecture

1. **`vllm` (`flymy/rented-server@^1.11.0`, `flymy/stack-vllm@1`, GPU Broker, `access: private`, `power.policy: manual`):**
   - Serves `Qwen/Qwen2.5-7B-Instruct-AWQ` on 16-20 GB GPU (`rtx-2000-ada` / `rtx-a4000` / `rtx-a4500`) with `--enable-auto-tool-choice --tool-call-parser hermes` for Pydantic-AI structured tool calls.
   - Parked at `$0/h` when idle.
2. **`noca_runtime` (`flymy/rented-server@^1.11.0`, `flymy/stack-python@1`, Python 3.12, `performance-1x-2048mb`, `power.policy: manual`):**
   - Downloads the official pinned `NVIDIA/NOCA` tarball and installs the real `agent/` wheel (`noca-agent==0.1.0`) + controller runtime deps into an isolated Python 3.12 virtualenv.
   - Generates a fresh TLS CA, `127.0.0.1` SAN server certificate, and bearer token following `controllers/docs/deployment.md`.
   - Launches NVIDIA's real **`controllers/terminal_controller/run_server.py`** over authenticated HTTPS TLS on `https://127.0.0.1:8002`.
   - Exposes a local OpenAI-compatible bridge on `http://127.0.0.1:8009/v1/chat/completions` that forwards `noca-agent` model requests to the private GPU `vllm` server via FlyMy.AI's scoped server SDK (`/flymy/flymy_server.py`, zero API keys in `env`).
   - Runs real `noca-agent --config agent.toml run / status / events / respond / resume / result` commands and streams live SQLite task events over HTTP + SSE (`/rpc`, `/stream`).
3. **`web` (`flymy/site-bridge@^1.3.0`):**
   - Live NVIDIA NOCA Operator Console with task launcher, human-in-the-loop Approval Gate (`Approve & Resume` / `Deny`), live `noca-agent` event stream, GPU vLLM probe, and real target workspace file inspector.

## Files

- `flymy.yaml` - Declarative FlyMy.AI app manifest (`vllm` + `noca_runtime` + `web`).
- `runtime/server.py` - Python 3.12 runtime host that installs and orchestrates official `NVIDIA/NOCA` (`noca-agent` + `controllers/terminal_controller`) + OpenAI-to-FlyMy GPU bridge + SSE API.
- `site/index.html` - Operator Console UI wired through `/flymy-site.js`.
