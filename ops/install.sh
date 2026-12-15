#!/bin/bash
# Installs claude-interface on this Mac: checks what it needs, builds the web app, writes a first config and starts the
# hub as a launchd agent of this user. Run it again after pulling changes; it keeps your config.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
DATA="$HOME/.claude-interface"
PLIST="$HOME/Library/LaunchAgents/com.claude-interface.hub.plist"
LABEL="com.claude-interface.hub"

fail() { echo "install: $*" >&2; exit 1; }

NODE="$(command -v node || true)"
[ -n "$NODE" ] || fail "node is missing (Node 24.15 or later)"
"$NODE" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>24||(a===24&&b>=15)?0:1)' \
  || fail "node $("$NODE" --version) is too old: the hub needs 24.15 or later"
command -v tmux >/dev/null || fail "tmux is missing: brew install tmux"
[ -x "$HOME/.local/bin/claude" ] || command -v claude >/dev/null || fail "claude is missing"

command -v uv >/dev/null || fail "uv is missing (for schematic, the map engine): brew install uv"

echo "Setting up schematic"
(cd "$REPO/schematic" && uv sync --no-dev)

echo "Building the web app"
(cd "$REPO/web" && npm ci --no-audit --no-fund && npm run build)

mkdir -p "$DATA"
chmod 700 "$DATA"
if [ ! -f "$DATA/config.json" ]; then
  cat >"$DATA/config.json" <<'EOF'
{
  "roots": ["~/dev/projects"],
  "pinned": [],
  "allowedLogins": []
}
EOF
  echo "Wrote $DATA/config.json: add your Tailscale login to allowedLogins to use it from your phone"
fi

sed -e "s#@REPO@#$REPO#g" -e "s#@HOME@#$HOME#g" -e "s#@NODE@#$NODE#g" "$REPO/ops/com.claude-interface.hub.plist" >"$PLIST"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "The hub runs: http://127.0.0.1:4400 (log: $DATA/hub.log)"
echo "For your phone: ops/tailscale-serve.sh"
