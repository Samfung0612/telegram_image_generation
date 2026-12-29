#!/usr/bin/env bash
set -euo pipefail

# One-command deploy script for Serv00 (FreeBSD) — Pull-only mode by default.
# Uses SSH ControlMaster so you only enter your key passphrase ONCE.

SSH_USER_HOST="${SERV00_HOST:-samfung0612@s2.serv00.com}"
SSH_KEY="${SERV00_SSH_KEY:-$HOME/.ssh/serv00_ed25519}"
REMOTE_DIR="${SERV00_REMOTE_DIR:-~/tg-monkey-serv00}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "==> 1/4 Building serv00 runner locally (avoids heavy tsc RAM usage on Serv00)..."
npm run build

CONTROL_PATH="/tmp/ssh-serv00-%r@%h:%p"
SSH_OPTS=(
  -i "$SSH_KEY"
  -o IdentitiesOnly=yes
  -o ControlMaster=auto
  -o ControlPersist=120
  -o ControlPath="$CONTROL_PATH"
)

cleanup() {
  ssh "${SSH_OPTS[@]}" -O exit "$SSH_USER_HOST" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "==> 2/4 Connecting to $SSH_USER_HOST and preparing $REMOTE_DIR..."
ssh "${SSH_OPTS[@]}" "$SSH_USER_HOST" "mkdir -p $REMOTE_DIR"

echo "==> 3/4 Uploading dist/, package.json, package-lock.json, keepalive.sh, .env.example..."
tar -czf - dist package.json package-lock.json keepalive.sh .env.example README.md \
  | ssh "${SSH_OPTS[@]}" "$SSH_USER_HOST" "tar -xzf - -C $REMOTE_DIR"

echo "==> 4/4 Installing production deps & configuring Pull-only .env on Serv00..."
ssh "${SSH_OPTS[@]}" "$SSH_USER_HOST" bash -s -- "$REMOTE_DIR" <<'REMOTE_EOF'
set -euo pipefail
REMOTE_DIR="$1"
eval cd "$REMOTE_DIR"

NODE_BIN="$(command -v node22 || command -v node20 || command -v node)"
NPM_BIN="$(command -v npm22 || command -v npm20 || command -v npm)"
echo "Using Node: $NODE_BIN ($($NODE_BIN -v))"

chmod +x keepalive.sh
"$NPM_BIN" ci --omit=dev

if [ ! -f .env ]; then
  cp .env.example .env
  sed -i '' 's/^NODE_ID=.*/NODE_ID=serv00-s2/' .env 2>/dev/null || sed -i 's/^NODE_ID=.*/NODE_ID=serv00-s2/' .env
  sed -i '' 's/^ENABLE_HTTP_SERVER=.*/ENABLE_HTTP_SERVER=false/' .env 2>/dev/null || sed -i 's/^ENABLE_HTTP_SERVER=.*/ENABLE_HTTP_SERVER=false/' .env
  echo "Created Pull-only .env from template. Edit $PWD/.env with your real CF_WORKER_URL, SERV00_SHARED_SECRET, and R2 keys."
else
  echo "Keeping existing $PWD/.env"
fi

echo ""
echo "Serv00 deployment finished at: $PWD"
echo "Next steps on Serv00:"
echo "  1) Edit $PWD/.env (set CF_WORKER_URL, SERV00_SHARED_SECRET, R2_* keys, IMAGE_PROVIDER)"
echo "  2) Test run: cd $PWD && $NODE_BIN dist/index.js"
echo "  3) Auto-restart via cron (crontab -e):"
echo "     */5 * * * * $PWD/keepalive.sh"
REMOTE_EOF
