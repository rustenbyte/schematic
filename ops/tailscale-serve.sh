#!/bin/bash
# Puts the hub on your tailnet, and only there: https://<this machine>.<tailnet>.ts.net. Tailscale Serve (not Funnel)
# is reachable by your own devices alone, and tells the hub who is asking, which config.json's allowedLogins checks.
# Each project's app, shown on a port of its own, is served on that port too. APP_PORTS overrides 4410-4419.
set -euo pipefail

PORT="${1:-4400}"
command -v tailscale >/dev/null || { echo "tailscale is missing" >&2; exit 1; }
if ! tailscale status >/dev/null 2>&1; then
  echo "Tailscale is not connected: run 'tailscale up' first, and turn on MagicDNS and HTTPS certificates" >&2
  echo "in the admin console (DNS page)." >&2
  exit 1
fi
tailscale serve --bg --https=443 "http://127.0.0.1:$PORT"
# The project's apps, each on a port of its own (config.json's appPorts): https://<this machine>.<tailnet>.ts.net:4410.
APP_PORTS="${APP_PORTS:-$(seq 4410 4419)}"
for port in $APP_PORTS; do
  tailscale serve --bg --https="$port" "http://127.0.0.1:$port"
done
tailscale serve status
echo
echo "Your login, for allowedLogins in ~/.schematic/config.json:"
tailscale status --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const u=j.User?.[j.Self?.UserID];console.log("  "+(u?.LoginName??"(unknown)"))})'
