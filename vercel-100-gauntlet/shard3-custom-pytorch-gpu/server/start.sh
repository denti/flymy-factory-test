#!/usr/bin/env bash
set -euo pipefail

export HOME="${HOME:-/home/flymy}"
export PATH="${HOME}/.local/bin:${PATH}"

if ! python3 -c "import fastapi, uvicorn" >/dev/null 2>&1; then
  pip install --user --no-cache-dir fastapi==0.115.6 uvicorn==0.34.0
fi

cd /app
exec python3 -m uvicorn app:app --host 0.0.0.0 --port "${PORT:-8000}" --workers 1
