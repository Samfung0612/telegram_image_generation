#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
NODE_BIN="$(command -v node22 || command -v node20 || command -v node)"
LOG_FILE="$APP_DIR/runner.log"

if pgrep -f "$APP_DIR/dist/index.js" >/dev/null 2>&1; then
  exit 0
fi

cd "$APP_DIR"
nohup "$NODE_BIN" "$APP_DIR/dist/index.js" >> "$LOG_FILE" 2>&1 &
