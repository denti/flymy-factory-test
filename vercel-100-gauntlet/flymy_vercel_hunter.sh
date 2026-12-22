#!/usr/bin/env bash
set -euo pipefail

GAUNTLET_DIR="/Users/denti/Projects/FlyMyAI/flymy-factory-test/vercel-100-gauntlet"
CSV_FILE="$GAUNTLET_DIR/flymy_vercel_parity_all_cases_and_demos.csv"
WORKSPACE="/Users/denti/Projects/FlyMyAI"

BATCH=""
WITH_GPU="false"
EFFORT="high"
DRY_RUN="false"

usage() {
  cat <<'EOF'
flymy-vercel-hunter - Open an interactive Antigravity (agy) chat in iTerm
pre-loaded with the full 184-case FlyMy.AI vs Vercel CSV + live `flymy-vercel-bench`
runner so you can brainstorm, invent new hard cases, and test them live together.

Usage in iTerm:
  flymy-vercel-hunter                    # Open interactive chat pre-loaded with context (default)
  flymy-vercel-hunter --with-gpu         # Interactive chat with bounded live GPU testing enabled
  flymy-vercel-hunter --batch 10         # Open interactive chat and immediately run 10 new cases first
  flymy-vercel-hunter --effort xhigh     # Higher reasoning effort (medium|high|xhigh|max)
  flymy-vercel-hunter --dry-run          # Preview command & prompt without launching

Tip: To resume your last hunter chat later in iTerm, run: agy -c
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -n|--batch) BATCH="$2"; shift 2 ;;
    --with-gpu) WITH_GPU="true"; shift ;;
    --effort) EFFORT="$2"; shift 2 ;;
    --dry-run) DRY_RUN="true"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1"; usage; exit 1 ;;
  esac
done

GPU_RULE="Keep GPU spend at \$0.00 unless Denis explicitly approves live GPU spend in chat; always clean up temporary servers."
if [[ "$WITH_GPU" == "true" ]]; then
  GPU_RULE="Bounded live GPU/Sandbox testing is allowed (< \$1.00 per run). Always stop temporary GPU/CPU servers after testing and verify compute_list(active=True) is empty."
fi

if [[ -n "$BATCH" ]]; then
  FIRST_TURN="Start by running \`flymy-vercel-bench --quick\`, reading \`$CSV_FILE\`, then invent and execute $BATCH new complex Vercel-parity cases (C152+) live, append results to the CSV, and stay in interactive chat for my next ideas."
else
  FIRST_TURN="Read the summary of \`$CSV_FILE\` (184 existing cases/demos) and check that \`flymy-vercel-bench\` is ready. Reply briefly in Russian with what's already covered (C001-C151, OSS repos, benchmarks, demos) + 5 fresh ideas for the next hardest Vercel-parity / AI / GPU cases we could attack, and wait for me to pick or toss my own ideas in chat!"
fi

PROMPT=$(cat <<EOF
You are my ongoing interactive FlyMy.AI vs Vercel Parity & Performance Red-Team partner.

Workspace & Assets:
- Master CSV (all 184 cases, OSS Vercel migrations, load benchmarks & demos): \`$CSV_FILE\`
- One-command live benchmark CLI: \`flymy-vercel-bench\` (supports \`--quick\`, \`--with-gpu\`, \`--suites platform,frontend,backend,agents,load,gpu\`)
- Gauntlet repo & reports: \`$GAUNTLET_DIR/\`

Working rules for our chat session:
- Execute every test 100% LIVE exclusively through public customer surfaces (Agents MCP \`https://mcp-agents.flymy.ai/mcp\`, public REST \`https://backend.flymy.ai/api/v1/agents/...\`, AI Gateway \`https://api.flymy.ai\`, hosted sites). Zero mocks, zero DB backdoors.
- Measure both platform onboarding ("занос на платформу": plan/apply/promote/rollback/import) AND live app runtime perf (frontend Edge RPS/p50/p95, backend/Flows/Storage/Secrets, AI Gateway/GPU SSE TTFT & tok/s, error rate, logs/traces).
- $GPU_RULE
- Whenever we finish a new test case or benchmark, append it directly into \`$CSV_FILE\` (sequentially starting after the highest C-number) so our master CSV stays up to date.

First step right now:
$FIRST_TURN
EOF
)

if [[ "$DRY_RUN" == "true" ]]; then
  echo "CMD: cd $WORKSPACE && agy --mode auto --effort $EFFORT -i \"<prompt>\""
  echo "--- PROMPT ---"
  echo "$PROMPT"
  exit 0
fi

cd "$WORKSPACE"
exec agy --mode auto --effort "$EFFORT" -i "$PROMPT"
