#!/bin/bash
# Double-click to run Church Control in Emulate mode on this Mac. No Mac mini, Dante or devices needed.
# The first time, macOS may say it can't verify the developer: right-click this file → Open → Open.
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"   # Finder starts with a short PATH
echo ""
echo "  Church Control · Emulator"
echo "  ─────────────────────────"
if ! command -v node >/dev/null 2>&1; then
  echo "  Node.js isn't installed yet. Opening the download page: install the LTS version,"
  echo "  then double-click this file again."
  open "https://nodejs.org/en/download"
  read -n 1 -s -r -p "  Press any key to close."; exit 1
fi
if [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  echo "  This needs Node.js 20 or newer (you have $(node -v)). Opening the download page."
  open "https://nodejs.org/en/download"; read -n 1 -s -r -p "  Press any key to close."; exit 1
fi
if ! xcode-select -p >/dev/null 2>&1; then
  echo "  Audio processing needs Apple's free command-line tools. A window will offer to install them"
  echo "  (about 5 minutes). Everything else works now; audio starts working next time you open this."
  xcode-select --install 2>/dev/null
fi
if [ ! -d node_modules ]; then
  echo "  First run: setting up (about a minute)…"
  npm install --no-fund --no-audit --loglevel=error || { read -n 1 -s -r -p "  Setup failed. Press any key to close."; exit 1; }
elif [ ! -f engine/build/ccaudio ] && xcode-select -p >/dev/null 2>&1; then
  echo "  Building the audio engine…"; npm run build-audio --silent
fi
PORT=$(node -e "try{console.log(JSON.parse(require('fs').readFileSync('data-emulator/config.json','utf8')).control.httpPort)}catch{console.log(8088)}")
( for i in $(seq 1 60); do sleep 0.5; if curl -s "http://localhost:$PORT/api/info" >/dev/null 2>&1; then open "http://localhost:$PORT/designer/"; break; fi; done ) &
echo "  Starting. The designer opens in your browser at http://localhost:$PORT/designer/"
echo "  The touch panel is at http://localhost:$PORT/p/Booth"
echo "  To stop the emulator, close this window."
echo ""
exec node server/index.js --emulate
