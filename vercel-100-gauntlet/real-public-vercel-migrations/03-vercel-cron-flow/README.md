# 03 - Real Public Vercel Cron -> FlyMy.AI Scheduled `kind: Flow`

## Upstream Source
- `vercel/examples` -> `solutions/cron` (`vercel.json` with 7 cron jobs + `pages/api/cron/[cron].ts` + `@vercel/kv`).

## What Changed From Vercel
- `apps_migration_inspect` flagged `vercel_kv_dependency` (`@vercel/kv`) and `vercel_crons_detected` (7 crons in `vercel.json`).
- Replaced `@vercel/kv` with `flymy/private-storage@^1` (`scope: app`, `retention: 7d`).
- Converted `pages/api/cron/[cron].ts` into `flows/cron_job.py` (`kind: Flow`, `engine: flymy/code@1`, `runtime: python-core`, `http.allow_hosts: ["hacker-news.firebaseio.com"]`) with explicit `schedules` (`cron_10m`, `cron_1h`, `cron_12h`, `cron_1d`, `cron_1w`, `cron_1mo`).
- Bonus probe: verified `apps_plan` also accepts 1-minute Vercel cron (`* * * * *`).

## Live Verification (`denis8/vg-real-cron-migrated`, Cleaned Up After Verification)
- `flow_test(mode="fixture_dry_run")` -> `status: passed`, 0 lint diagnostics.
- `apps_plan(preview)` -> `apps_apply(preview)` -> `flow_run(preview)` -> `execution_id: gsn-siwm-eoi`.
- `execution_trace(execution_id="gsn-siwm-eoi", environment="preview", include_payloads=True)` -> `status: completed`, `total_cost_usd: "0.000020"`.
- Deleted after verification via `projects_delete(confirm=True)`.
