# 02 - Real Public Astro Static Site Migration

## Upstream Source
- `vercel/examples` -> `framework-boilerplates/astro` (Astro 5.1.1).

## What Changed From Vercel
- Upstream `astro.config.ts` shipped with `output: 'server'` and `adapter: vercel({ imageService: true, webAnalytics: { enabled: true } })`, which `apps_migration_inspect` accurately flagged with blocker `astro_ssr_requires_workload`.
- Switching `astro.config.ts` to `output: 'static'` (removing `@astrojs/vercel`) produced a clean 6-file, 32 KB `dist/` build (4 static HTML pages + optimized WebP `/_astro/logo.BkoXBp-T_1y4pcE.webp` + `favicon.ico`).

## Live Verification (`denis8/vg-real-astro-migrated`, Cleaned Up After Verification)
- `apps_artifact_upload(framework="astro", spa_fallback=False)` -> `artifact=6f892a5e-d8c6-497f-bae7-a87cf25be7ef`.
- `apps_plan(preview)` -> `apps_apply(preview)` -> `projects_preview`:
  - `/` -> `200 OK` (`4,761 B`, `text/html; charset=utf-8`)
  - `/_astro/logo.BkoXBp-T_1y4pcE.webp` -> `200 OK` (`1,276 B`, `image/webp`)
  - `/favicon.ico` -> `200 OK` (`4,286 B`, `image/x-icon`)
  - `/image/index.html` -> `200 OK` (`153 B`, `text/html; charset=utf-8`)
  - `/ssr/index.html` -> `200 OK` (`34 B`, `text/html; charset=utf-8`)
- Deleted after verification via `projects_delete(confirm=True)`.
