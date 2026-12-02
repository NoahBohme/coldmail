#!/bin/bash
# Double-click this file to start Coldmail (Mac). On Linux, run ./start.sh
#
# Coldmail needs Node.js 22.13 or newer. If this computer doesn't have it,
# a private copy is downloaded into the ".node" folder next to this file.
# Nothing is installed system-wide.
cd "$(dirname "$0")" || exit 1

NODE_VERSION="v26.14.0"
PRIVATE_NODE="$PWD/.node"

fail() {
  echo ""
  echo "  $1"
  echo ""
  read -r -p "  Press Enter to close."
  exit 1
}

node_ok() {
  "$1" -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)" >/dev/null 2>&1
}

download_node() {
  case "$(uname -s)" in
    Darwin) os="darwin" ;;
    Linux) os="linux" ;;
    *) fail "This computer is not supported. Install Node.js 22 or newer from https://nodejs.org" ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) arch="arm64" ;;
    x86_64|amd64) arch="x64" ;;
    *) fail "This computer is not supported. Install Node.js 22 or newer from https://nodejs.org" ;;
  esac

  name="node-$NODE_VERSION-$os-$arch"
  base="https://nodejs.org/dist/$NODE_VERSION"
  tmp="$(mktemp -d)"
  echo "  Downloading Node.js for Coldmail (only the first time, about 50 MB)..."
  curl -fL --progress-bar -o "$tmp/$name.tar.gz" "$base/$name.tar.gz" || fail "Download failed. Check your internet connection and try again."
  curl -fsSL -o "$tmp/SHASUMS256.txt" "$base/SHASUMS256.txt" || fail "Download failed. Check your internet connection and try again."

  expected="$(grep " $name.tar.gz\$" "$tmp/SHASUMS256.txt" | awk '{print $1}')"
  if command -v shasum >/dev/null 2>&1; then actual="$(shasum -a 256 "$tmp/$name.tar.gz" | awk '{print $1}')"
  else actual="$(sha256sum "$tmp/$name.tar.gz" | awk '{print $1}')"; fi
  [ -n "$expected" ] && [ "$expected" = "$actual" ] || fail "The download was damaged. Please try again."

  tar -xzf "$tmp/$name.tar.gz" -C "$tmp" || fail "Could not unpack Node.js."
  rm -rf "$PRIVATE_NODE"
  mv "$tmp/$name" "$PRIVATE_NODE"
  rm -rf "$tmp"
  # A new Node.js may need the packages rebuilt.
  rm -rf node_modules
}

# Use this computer's Node.js if it is new enough, otherwise our own copy.
if command -v node >/dev/null 2>&1 && node_ok node; then
  :
else
  if [ ! -x "$PRIVATE_NODE/bin/node" ] || ! node_ok "$PRIVATE_NODE/bin/node"; then
    download_node
  fi
  export PATH="$PRIVATE_NODE/bin:$PATH"
fi

if [ ! -d node_modules ] || [ package.json -nt node_modules ]; then
  echo "  Setting up (only the first time, takes a minute)..."
  npm install --omit=dev --no-audit --no-fund || fail "Setup failed. Check your internet connection and try again."
  touch node_modules
fi

npm start --silent
