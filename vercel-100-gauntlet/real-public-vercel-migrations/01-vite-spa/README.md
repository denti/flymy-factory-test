# 01 - Real Public Vite SPA Migration (`denis8/vg-real-vite-migrated`)

## Upstream Sources Tested
- **Deployed Live (`prod`)**: `vercel/examples` -> `framework-boilerplates/vite-react` (Vite 5.4.21 + React 18 + TypeScript, 5 built files, 160 KB `dist/`).
- **Build & Upload Limit Probe**: `satnaing/shadcn-admin` (17.4k★, Vite 8.4 + React + TanStack Router, 75 built files, 3.4 MiB `dist/` / 3,664 KB JSON).

## Key Migration Finding
- `satnaing/shadcn-admin/dist/` (75 files, 3.4 MiB — well under the documented 199 files / 8 MiB MCP limit) failed `apps_artifact_upload` (`POST /agents/apps/artifacts/`) with a raw Django HTML `400 Bad Request` (`DATA_UPLOAD_MAX_MEMORY_SIZE` ~2.5 MiB default).
- `vercel/examples/framework-boilerplates/vite-react/dist/` (5 files, 160 KB) uploaded cleanly via `apps_artifact_upload(framework="vite", spa_fallback=True)` (`artifact=5cb0e142-9465-4d0e-8973-26e8c35fad3d`).

## Live Verification (`denis8/vg-real-vite-migrated`, Kept Live)
- `preview`: `apps_plan` -> `apps_apply` -> `projects_preview` -> `200 OK` on `/`, `/assets/index-c9bXaRvi.js`, `/assets/index-Ca74PG3G.css`, and `/dashboard/demo` (`spa_fallback: true`).
- `prod`: `projects_promote` (2-step plan + apply) -> `site_id=01a296db-20ee-1ebd-271c-780805429295` -> verified `200 OK` on:
  - `/` (`464 B`, `text/html; charset=utf-8`)
  - `/assets/index-c9bXaRvi.js` (`143,198 B`, `text/javascript; charset=utf-8`)
  - `/assets/index-Ca74PG3G.css` (`1,391 B`, `text/css; charset=utf-8`)
  - `/dashboard/demo` (`464 B`, `text/html; charset=utf-8` via `spa_fallback: true`)
  - `/vite.svg` (`1,497 B`, `image/svg+xml`)
