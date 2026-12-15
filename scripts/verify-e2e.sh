#!/usr/bin/env bash
# E2E gate: Playwright specs under e2e/ against the real landing page (and, when E2E_GATEWAY_URL is
# set, the real gateway). Called only from the Makefile `verify-e2e` target — never inline in YAML.
set -euo pipefail
cd "$(dirname "$0")/../e2e"

if [ ! -d node_modules ]; then
  npm install --no-audit --no-fund
fi
npx playwright install chromium --with-deps >/dev/null 2>&1 || npx playwright install chromium
exec npx playwright test "$@"
