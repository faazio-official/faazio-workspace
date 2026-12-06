#!/usr/bin/env bash
# Start the Graphify MCP server over stdio for this repo's local graph.
# Portable: resolves the repo root from this script, so no absolute path is committed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GRAPH="$ROOT/graphify-out/graph.json"

if ! command -v graphify-mcp >/dev/null 2>&1; then
  echo "graphify-mcp not found. Install it with: pipx install graphifyy" >&2
  exit 1
fi

if [ ! -f "$GRAPH" ]; then
  echo "graphify-mcp: missing $GRAPH — run scripts/graphify-refresh.sh first" >&2
  exit 1
fi

exec graphify-mcp "$GRAPH" "$@"
