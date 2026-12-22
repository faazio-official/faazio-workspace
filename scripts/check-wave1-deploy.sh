#!/usr/bin/env bash
# Read-only Wave 1 deployment sanity check. Never prints env values or secrets.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

fail=0
pass() { printf 'PASS      %s\n' "$1"; }
skip() { printf 'SKIPPED   %s\n' "$1"; }
bad()  { printf 'FAIL      %s\n' "$1"; fail=1; }

# 1. google-services.json presence + package-name match
gs_chk() {
  local file="$1" want="$2" label="$3"
  if [[ ! -f "$file" ]]; then
    bad "$label: $file missing"
    return
  fi
  local pkg
  pkg="$(python3 - "$file" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1]))
    print(",".join(c.get("client_info", {}).get("android_client_info", {}).get("package_name", "") for c in d.get("client", [])))
except Exception as e:
    print("PARSE_ERROR")
PY
)"
  if [[ "$pkg" == *"$want"* ]]; then
    pass "$label: $file present, package_name includes $want"
  else
    bad "$label: package_name mismatch ($pkg, want $want)"
  fi
}
gs_chk "client/mobile/android/app/google-services.json" "com.faazio.customer" "customer google-services"
[[ -f "client/mobile/android/app/src/delivery/google-services.json" ]] && gs_chk "client/mobile/android/app/src/delivery/google-services.json" "com.faazio.deliverypartner" "delivery google-services"
[[ -f "client/mobile/android/app/src/seller/google-services.json" ]] && gs_chk "client/mobile/android/app/src/seller/google-services.json" "com.faazio.sellerpartner" "seller google-services"

# 2. Required gateway env var NAMES present and non-empty (values never printed)
ENV_FILE="server/gateway/.env"
if [[ ! -f "$ENV_FILE" ]]; then
  bad "gateway env: $ENV_FILE missing"
else
  for name in FCM_PROJECT_ID FCM_SERVICE_ACCOUNT_JSON SELLER_ACCEPT_AUTO_CANCEL_MINUTES; do
    line="$(grep -E "^${name}=" "$ENV_FILE" | tail -1 || true)"
    if [[ -z "$line" ]]; then
      bad "gateway env: $name not present in $ENV_FILE"
    elif [[ -z "${line#*=}" || "${line#*=}" == '""' || "${line#*=}" == "''" ]]; then
      bad "gateway env: $name present but empty in $ENV_FILE"
    else
      pass "gateway env: $name present and non-empty (value hidden)"
    fi
  done
fi

# 3. Seller-ignore auto-cancel wiring
if grep -q 'envOptionalInt("SELLER_ACCEPT_AUTO_CANCEL_MINUTES"' server/gateway/internal/platform/config/config.go; then
  pass "auto-cancel: config reads SELLER_ACCEPT_AUTO_CANCEL_MINUTES"
else
  bad "auto-cancel: config.go does not read SELLER_ACCEPT_AUTO_CANCEL_MINUTES"
fi
if grep -q 'WithAutoCancelAfter' server/gateway/internal/server/router.go; then
  pass "auto-cancel: router wires WithAutoCancelAfter"
else
  bad "auto-cancel: router does not wire WithAutoCancelAfter"
fi

# 4. No maplibre-gl / OSM embed regressions in the web platform
if grep -q '"maplibre-gl"' client/web/platform/package.json || grep -rq 'maplibre-gl' client/web/platform/src client/web/platform/app 2>/dev/null; then
  bad "maps: maplibre-gl regression found in client/web/platform"
else
  pass "maps: no maplibre-gl in client/web/platform"
fi
if grep -rq 'openstreetmap.org/export/embed.html' client/web/platform/src client/web/platform/app 2>/dev/null; then
  bad "maps: openstreetmap.org/export/embed.html regression found in client/web/platform"
else
  pass "maps: no openstreetmap.org/export/embed.html in client/web/platform"
fi

# 5. app.faazio.com build/commit SHA header (if reachable)
if command -v curl >/dev/null 2>&1; then
  headers="$(curl -sS -m 10 -D - -o /dev/null https://app.faazio.com 2>/dev/null || true)"
  if [[ -z "$headers" ]]; then
    skip "app.faazio.com unreachable from this machine"
  else
    sha_line="$(printf '%s\n' "$headers" | grep -iE '^[a-z0-9-]*(commit|sha|version)[a-z0-9-]*:' | head -1 || true)"
    if [[ -n "$sha_line" ]]; then
      pass "app.faazio.com exposes build header: $(printf '%s' "$sha_line" | tr -d '\r' | cut -d: -f1)"
    else
      bad "app.faazio.com reachable but returns no identifiable build/commit SHA header"
    fi
  fi
else
  skip "curl not installed; cannot probe app.faazio.com"
fi

exit "$fail"
