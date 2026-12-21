# 04 - Real Public Vercel AI Alt-Tag Generator (`denis8/vg-real-alttag-migrated`)

## Upstream Source
- `vercel/examples` -> `solutions/alt-tag-generator` (Next.js Pages Router + Replicate `salesforce/blip` requiring `REPLICATE_API_TOKEN`).

## What Changed From Vercel
- Eliminated `REPLICATE_API_TOKEN` and the Next.js serverless API route (`pages/api/generate.ts`) completely.
- Migrated to zero-key FlyMy.AI `flymy/site-bridge@^1` + `ModelAccess(model: gemini-3.8-flash, capabilities: [vision])` with sponsor budget caps (`per_day_usd: "0.10"`, `per_visitor_day_usd: "0.02"`).
- Note: `flymy/site-bridge` enforces `max_output_tokens` in `[256, 4096]` (`120` is cleanly rejected at `apps_plan` time with a clear validation message).

## Live Verification (`denis8/vg-real-alttag-migrated`, Kept Live)
- `preview`: `apps_plan` -> `apps_apply` -> `projects_preview` -> `200 OK` on `/`, `/app.js`, `/styles.css`.
- `prod`: `projects_promote` (2-step plan + apply) -> `site_id=01a296db-91f9-f5c4-7b99-b8d84cd83376` -> verified `200 OK` on:
  - `/` (`2,515 B`, `text/html; charset=utf-8`)
  - `/app.js` (`3,843 B`, `text/javascript; charset=utf-8`)
  - `/styles.css` (`3,450 B`, `text/css; charset=utf-8`)
