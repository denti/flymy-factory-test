# RAG Full-Stack AI SaaS (Round 2 Flagship)

**App:** `denis8/vg-r2-rag-fullstack`
**Project ID:** `app:denis8/vg-r2-rag-fullstack`
**Canonical Project URL:** `https://app.flymy.ai/projects/denis8/vg-r2-rag-fullstack`
**Prod Site ID:** `01a296ba-6997-cf25-d7e2-306e2aafdf2b`

## 7-Primitive Architecture

1. **Static Frontend + Gateway Bridge (`flymy/site-bridge@^1`)**: `site/index.html`, `site/app.js`, `site/styles.css` with 3 declared routes (`inspect_doc`, `triage_query`, `gpu_chat`).
2. **Vision VLM (`ModelAccess`)**: `gemini-3.8-flash` (`capabilities: [vision]`, `thinking_level: low`).
3. **Typed Query Router (`ModelAccess`)**: `typesafe/jev-1.13` (`capabilities: [typed_decision]`, `choice` + `noul` questions).
4. **Private KV Storage (`flymy/private-storage@^1`)**: `session_kv.storage` (`scope: app`, `retention: 30d`).
5. **Files Storage (`kind: Storage`)**: `corpus_files` (`type: files`, `scope: app`, `retention: 30d`).
6. **Python Batch/Webhook Flow (`kind: Flow`)**: `rag_indexer` (`engine: flymy/code@1`, `runtime: python-core`, `flows/rag_indexer.py`) with HMAC-SHA256 webhook trigger (`${secrets.RAG_WEBHOOK_SECRET}`).
7. **Managed Secrets + Parked RTX 4090 GPU (`flymy/rented-server@^1`)**: `RAG_WEBHOOK_SECRET`, `RAG_SIGNING_TOKEN`, and `gpu_srv` (`flymy/stack-vllm@1`, `rtx-4090`, `placement.backend: broker`, `power.policy: manual`, `$0/h` parked).

## Verification State

- Deployed `preview`-first, verified storage write/read, secrets, `flow_run(preview)`, and `projects_preview` (`200 OK`).
- Promoted `v1 -> prod`, deployed `v2 -> preview`, promoted `v2 -> prod`, rolled back `prod -> v1`.
- Parked GPU verified `state: off`, `usd_per_hour: 0.000000` (active compute servers: `0`).
