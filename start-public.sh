#!/usr/bin/env bash
set -euo pipefail

export PATH="/data/user/0/com.agy/files/usr/bin:$PATH"
export HOME="/data/user/0/com.agy/files"
export GODEBUG=netdns=cgo

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "🚀 Memulakan Pelayan PantauAnak di port 3080..."
node "$SCRIPT_DIR/server/src/index.js" &
SERVER_PID=$!

trap "kill $SERVER_PID 2>/dev/null || true" EXIT

sleep 2
echo "🌐 Membuka pautan HTTPS awam melalui Cloudflare Tunnel..."
cloudflared tunnel --url http://127.0.0.1:3080 --no-autoupdate
