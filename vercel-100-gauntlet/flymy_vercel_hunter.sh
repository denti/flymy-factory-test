#!/usr/bin/env bash
set -euo pipefail

GAUNTLET_DIR="/Users/denti/Projects/FlyMyAI/flymy-factory-test/vercel-100-gauntlet"
CSV_FILE="$GAUNTLET_DIR/flymy_vercel_parity_all_cases_and_demos.csv"
WORKSPACE="/Users/denti/Projects/FlyMyAI"

COUNT=10
MODE="interactive"   # interactive | headless
WITH_GPU="false"
FOCUS="all"          # all | frontend | backend | agents | gpu | vercel-repos | security
EFFORT="high"
DRY_RUN="false"

usage() {
  cat <<'EOF'
flymy-vercel-hunter - Launch an autonomous Antigravity (agy) agent that invents,
deploys, benchmarks, and audits NEW complex Vercel-parity & AI/GPU cases on FlyMy.AI,
then appends all measured metrics directly into the master CSV.

Usage:
  flymy-vercel-hunter [options]

Options:
  -n, --count N          Number of NEW complex cases to invent & run (default: 10)
  -f, --focus AREA       Focus area: all | frontend | backend | agents | gpu | vercel-repos | security (default: all)
      --with-gpu         Allow bounded live GPU / Sandbox CUDA tests (auto-cleaned to $0/h after)
      --headless         Run non-interactively via `agy -p` (great for cron/CI; default is interactive TUI)
      --effort LEVEL     Reasoning effort: medium | high | xhigh | max (default: high)
      --dry-run          Print the exact `agy` command & prompt without launching
  -h, --help             Show this help

Examples in iTerm:
  flymy-vercel-hunter                              # Interactive agent: baseline bench + 10 new hard cases
  flymy-vercel-hunter -n 20 --effort xhigh         # Deep hunt: 20 new hard cases across all layers
  flymy-vercel-hunter -f vercel-repos -n 15        # Hunt 15 new real public GitHub Vercel repos
  flymy-vercel-hunter --with-gpu -n 10 --headless  # Headless run incl. GPU streaming & sandbox perf
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -n|--count) COUNT="$2"; shift 2 ;;
    -f|--focus) FOCUS="$2"; shift 2 ;;
    --with-gpu) WITH_GPU="true"; shift ;;
    --headless) MODE="headless"; shift ;;
    --effort) EFFORT="$2"; shift 2 ;;
    --dry-run) DRY_RUN="true"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1"; usage; exit 1 ;;
  esac
done

GPU_RULE="Keep GPU spend at \$0.00 (use compute_plan dry-runs for GPU cases and never leave any paid server running)."
BENCH_CMD="flymy-vercel-bench"
if [[ "$WITH_GPU" == "true" ]]; then
  GPU_RULE="Live GPU/Sandbox tests are authorized with strict bounded spend (< \$1.00 total). ALWAYS stop/destroy every temporary GPU/CPU server before finishing and verify compute_list(active=True) is empty."
  BENCH_CMD="flymy-vercel-bench --with-gpu"
fi

PROMPT=$(cat <<EOF
You are the autonomous FlyMy.AI vs Vercel Parity & Performance Red-Team Engineer.

Mission:
1. Run the baseline benchmark first: \`$BENCH_CMD\` and inspect its freshly generated CSV/JSON metrics.
2. Read the master history CSV at \`$CSV_FILE\` (currently 184 rows covering C001-C151, OSS-01..12, MIG-01..04, BENCH-01..09, DEMO-01..08) so you NEVER duplicate an existing case.
3. Invent and execute **$COUNT brand-new, genuinely hard, adversarial Vercel-parity & AI-platform cases** (numbered sequentially starting after the highest existing C-number in the CSV; focus area: \`$FOCUS\`). Cover:
   - Platform onboarding ("занос на платформу"): real public GitHub Vercel repos, complex vercel.json/Next.js/Astro/Remix/Hono/FastAPI monorepos, build/plan/apply/promote/rollback latency, secret/env/preview parity.
   - Frontend Edge perf & correctness: deep SPA routes, cache headers, Range/ETag/CSP/COOP/COEP, concurrent load (p50/p95/p99, RPS, 0% errors), zero-downtime cutover.
   - Backend / Flows / Storage / Sandboxes: optimistic-locking CAS races, large/binary/Unicode payloads, cron/webhooks, logs & trace fidelity, multi-tenant isolation.
   - AI Agents & Neural Networks: streaming SSE TTFT, decode tok/s, AbortController cancel, concurrent bursts, multimodal vision/audio, multilingual tool search.
4. HARD RULES:
   - Execute 100% LIVE exclusively through public customer surfaces (Agents MCP \`https://mcp-agents.flymy.ai/mcp\`, public REST \`https://backend.flymy.ai/api/v1/agents/...\`, AI Gateway \`https://api.flymy.ai\`, hosted sites). Zero mocks, zero DB backdoors.
   - $GPU_RULE
   - Clean up all temporary test projects/servers when done.
5. Output & Persistence:
   - Append every new case (with real measured \`latency_p50_or_ttft_ms\`, \`latency_p95_or_total_ms\`, \`throughput_rps_or_tps\`, \`error_rate_pct\`, \`bugs_found_or_fixed\`, \`evidence_summary\`) directly into \`$CSV_FILE\`.
   - Save a timestamped Markdown audit report in \`$GAUNTLET_DIR/bench_runs/\` listing any newly discovered P0/P1/P2 bugs with exact repro payloads and comparison against Vercel.
   - Commit the updated CSV & report in \`/Users/denti/Projects/FlyMyAI/flymy-factory-test\`.
EOF
)

if [[ "$DRY_RUN" == "true" ]]; then
  echo "=== MODE: $MODE | EFFORT: $EFFORT | COUNT: $COUNT | FOCUS: $FOCUS | GPU: $WITH_GPU ==="
  if [[ "$MODE" == "headless" ]]; then
    echo "CMD: cd $WORKSPACE && agy -p --mode auto --effort $EFFORT \"<prompt>\""
  else
    echo "CMD: cd $WORKSPACE && agy --mode auto --effort $EFFORT -i \"<prompt>\""
  fi
  echo "--- PROMPT ---"
  echo "$PROMPT"
  exit 0
fi

cd "$WORKSPACE"
if [[ "$MODE" == "headless" ]]; then
  exec agy -p --mode auto --effort "$EFFORT" "$PROMPT"
else
  exec agy --mode auto --effort "$EFFORT" -i "$PROMPT"
fi
