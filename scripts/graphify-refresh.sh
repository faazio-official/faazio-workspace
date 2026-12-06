#!/usr/bin/env bash
# Rebuild the local Graphify code graph (AST-only; no LLM, no API key, no token cost).
# Usage: scripts/graphify-refresh.sh [--full]
#   default: incremental update when a graph exists, full code-only extract otherwise
#   --full:  force a full code-only re-extract (still AST-only)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if ! command -v graphify >/dev/null 2>&1; then
  echo "graphify not found. Install it with: pipx install graphifyy" >&2
  exit 1
fi

if [ "${1:-}" = "--full" ] || [ ! -f graphify-out/graph.json ]; then
  graphify extract . --code-only
else
  graphify update .
fi

# Regenerate GRAPH_REPORT.md without an LLM (keeps "Community N" placeholders).
graphify cluster-only . --no-label --no-viz

echo "Graph refreshed: $ROOT/graphify-out/graph.json"
