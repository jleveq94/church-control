#!/usr/bin/env bash
# Starts Church Control automatically when the Mac mini's user logs in, and restarts it if it stops.
# Usage: bash scripts/install-macos-service.sh        (run from the church-control folder)
#        bash scripts/install-macos-service.sh remove
set -euo pipefail
LABEL="org.faithchurch.control"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node)"

if [ "${1:-}" = "remove" ]; then
  launchctl unload "$PLIST" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Removed $LABEL"
  exit 0
fi

mkdir -p "$HOME/Library/LaunchAgents" "$DIR/data/logs"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$DIR/server/index.js</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$DIR/data/logs/runtime.log</string>
  <key>StandardErrorPath</key><string>$DIR/data/logs/runtime.log</string>
</dict>
</plist>
EOF
launchctl unload "$PLIST" 2>/dev/null || true
launchctl load "$PLIST"
echo "Installed. Church Control now starts at login. Log: $DIR/data/logs/runtime.log"
echo "Tip: System Settings > Users & Groups > Automatically log in as this user, so it starts after a power cut."
