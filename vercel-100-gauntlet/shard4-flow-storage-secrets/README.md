# Shard 4 Flagship: Batch/Cron/Webhook AI Flow, Private Storage & Secrets (`denis8/vg-s4-flow-flagship`)

Reference migration project for the 100-Case Vercel-to-FlyMy.AI Customer Gauntlet (Shard 4: Cases C061-C080).

## What this app demonstrates

- **Deterministic Python-core Flow (`kind: Flow`, `engine: flymy/code@1`)**: Multi-step `normalize -> classify -> aggregate` batch ETL pipeline (`flows/batch_etl.py`) with bounded `limits`, hard `budget` caps, and zero-egress `fixture_dry_run` testability before deployment.
- **Cron Schedule (`schedules.nightly_digest`)**: Native 5-field cron schedule with explicit UTC timezone, `prewarm_seconds`, and per-run budget cap.
- **Authenticated Webhook Trigger (`triggers.inbound_hook`)**: HMAC-verified async webhook wired to `${secrets.WEBHOOK_SIGNING_KEY}` with IP rate limiting and daily USD budget caps.
- **Private Storage (`flymy/private-storage@^1` + `kind: Storage`, `type: files`)**: Encrypted app-scoped KV plus file storage supporting ETag/SHA-256 optimistic concurrency (`if_match`), prefix + cursor pagination, and binary base64 integrity.
- **Managed Secrets (`secrets.*`)**: Write-only secret gate (`needs_secret`), server-side random generation (`apps_secrets_generate`), metadata-only listing (`apps_secrets_list`), and secret-free portable archive export (`apps_export_plan` / `apps_export_apply`).

## Files

- `flymy.yaml` - Declarative FlyMy.AI app manifest.
- `flows/batch_etl.py` - Pure Python deterministic multi-step Flow entrypoint (`run(ctx, items)`).
