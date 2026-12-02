#!/bin/bash
# Double-click this file to start Coldmail (Mac). On Linux, run ./start.sh
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  Coldmail needs Node.js. Opening the download page..."
  echo "  Install the LTS version, then double-click start again."
  echo ""
  (open https://nodejs.org 2>/dev/null || xdg-open https://nodejs.org 2>/dev/null) &
  read -r -p "  Press Enter to close."
  exit 1
fi

if ! node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"; then
  echo ""
  echo "  Your Node.js is too old ($(node -v)). Install the LTS version from https://nodejs.org"
  echo ""
  read -r -p "  Press Enter to close."
  exit 1
fi

if [ ! -d node_modules ] || [ package.json -nt node_modules ]; then
  echo "  Installing (only the first time, takes a minute)..."
  npm install --omit=dev --no-audit --no-fund || { read -r -p "  Install failed. Press Enter to close."; exit 1; }
  touch node_modules
fi

npm start --silent
