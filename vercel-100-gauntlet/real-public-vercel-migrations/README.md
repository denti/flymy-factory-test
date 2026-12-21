# Real Public Vercel Repositories Migration Suite (12 Repos + 4 Live E2E Deployments)

This directory contains the converted `flymy.yaml` manifests, configs, and source files for 4 real public GitHub Vercel repositories migrated and verified live end-to-end on FlyMy.AI (`https://mcp-agents.flymy.ai/mcp`):

1. [`01-vite-spa/`](./01-vite-spa/) - Real Vite + React SPA (`vercel/examples/framework-boilerplates/vite-react` live in `prod` at `denis8/vg-real-vite-migrated`, plus `satnaing/shadcn-admin` 17.4k★ build + artifact size-limit audit).
2. [`02-astro-static/`](./02-astro-static/) - Real Astro site (`vercel/examples/framework-boilerplates/astro`) migrated from `output: 'server'` + `@astrojs/vercel` to `output: 'static'` and verified live in `preview`.
3. [`03-vercel-cron-flow/`](./03-vercel-cron-flow/) - Real Vercel Cron + `@vercel/kv` app (`vercel/examples/solutions/cron`, 7 cron schedules) migrated to FlyMy.AI scheduled `kind: Flow` (`python-core`) + `flymy/private-storage@^1`, tested via `flow_test(fixture_dry_run)` and run live via `flow_run` + `execution_trace`.
4. [`04-alt-tag-generator-vision/`](./04-alt-tag-generator-vision/) - Real Vercel + Replicate AI app (`vercel/examples/solutions/alt-tag-generator`) migrated to zero-key FlyMy.AI `site-bridge@^1` + `ModelAccess(gemini-3.8-flash, vision)` live in `prod` at `denis8/vg-real-alttag-migrated`.

Full structured results for all 12 real public repos and all 4 live deployments: `../results/real_vercel_repos_e2e.json`.
