# Shard 1 Flagship: Vercel Vite React SPA Migration (`denis8/vg-s1-spa-flagship`)

Live deployed reference SPA for the 100-Case Vercel-to-FlyMy.AI Customer Gauntlet (Shard 1, cases C001-C020).

## Live Deployment
- **App ID:** `app:denis8/vg-s1-spa-flagship`
- **Project URL:** https://app.flymy.ai/projects/denis8/vg-s1-spa-flagship
- **Live Site URL:** https://app.flymy.ai/sites/01a29607-8a14-b71e-b662-e8d6486ba3cd
- **Site Module:** `flymy/site-bridge@^1` (`path: ./dist`, `entry: index.html`, `spa_fallback: true`)
- **Verified Live Routes:** `/` (`200 OK`), `/assets/app.js` (`200 OK`), `/assets/style.css` (`200 OK`), `/assets/logo.svg` (`200 OK`), deep SPA route `/dashboard/billing/42` (`200 OK` returning `index.html` on both `preview` and `prod`).

## Vercel Migration Notes
- Original Vercel configuration (`vercel.json`) used a catch-all rewrite `/(.*) -> /index.html`.
- On FlyMy.AI, client-side SPA routing maps directly to `spa_fallback: true` inside `flymy/site-bridge@^1` (or `spa_fallback=True` on `apps_artifact_upload`).
- Asset references in `dist/index.html` use relative `./assets/...` paths so assets resolve cleanly inside FlyMy.AI versioned site URLs (as advised by `apps_artifact_upload`'s `relative_base_hint`).
- Lifecycle tested end-to-end via public MCP tools: isolated `preview` deploy -> `projects_preview` -> `projects_promote` (`preview` -> `prod`) -> v2 `preview` deploy while `prod` stayed on v1 -> promote v2 -> `prod` -> rollback to v1 via `projects_promote(version_number=1)` -> `spa_fallback: true` update promoted to `prod`.

## Key Platform Bugs Surfaced in Shard 1
1. **Artifact + Preview Catch-22 (`P0` / C011):** `apps_artifact_upload(environment="preview")` fails with `400 preview_unavailable ("Only prod is available.")`, while uploading with default environment and calling `apps_plan(app=..., artifact=<uuid>, environment="preview")` fails with `404 artifact_not_found`. Prebuilt artifacts currently cannot be deployed to `preview` at all (only `prod`), whereas `files=[flymy.yaml, ...]` deploys cleanly to `preview`.
2. **Reserved-slot collision quarantine gap (`P1` / C017):** `apps_artifact_upload` accepts `flymy-site.js` and `flymy.site.json` without error despite documenting a reserved slot for `flymy.site.json`. `apps_plan` then passes `flymy-site.js` straight through (`2 files`) and silently drops `flymy.site.json` (`1 files`) rather than failing closed at upload time.
3. **Draft manifest gaps in `apps_import_vercel` (`P2` / C002 & C008):** `apps_import_vercel` omits `spa_fallback: true` when `vercel.json` has a catch-all `/(.*) -> /index.html` SPA rewrite (C002), and still emits a static `flymy/site-bridge@^1` `draft_manifest` even when `target` is `workload` with cron/function/edge-middleware blockers (C008).
