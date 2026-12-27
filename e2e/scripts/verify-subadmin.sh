#!/usr/bin/env bash
# Local-only API guardrail check for DISTRICT_SUB_ADMIN capability scoping.
set -euo pipefail
[[ "${LOCAL_E2E_MODE:-}" == "true" ]] || { echo "[subadmin] LOCAL_E2E_MODE=true required" >&2; exit 1; }
GATEWAY_URL="${GATEWAY_URL:-http://127.0.0.1:28080}"
case "$GATEWAY_URL" in
  http://127.0.0.1:*|http://localhost:*) ;;
  *) echo "[subadmin] GATEWAY_URL must be loopback" >&2; exit 1 ;;
esac
set -a; source e2e/artifacts/e2e-roles.env; set +a

login() {
  curl -s -X POST "$GATEWAY_URL/auth/portal/login" -H 'Content-Type: application/json' \
    -d "$(jq -n --arg e "$1" --arg p "$E2E_ROLE_PASSWORD" '{email:$e,password:$p}')" | jq -r .accessToken
}
code() { curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $1" "$GATEWAY_URL$2"; }

S="$(login "$E2E_DISTRICT_SUB_SCOPED_EMAIL")"
Z="$(login "$E2E_DISTRICT_SUB_ZERO_EMAIL")"
[[ -n "$S" && "$S" != "null" && -n "$Z" && "$Z" != "null" ]] || { echo "[subadmin] login failed" >&2; exit 1; }

fail=0
check() {
  local want="$1" got="$2" label="$3"
  if [[ "$got" == "$want" ]]; then echo "ok   $label ($got)"; else echo "FAIL $label (want $want, got $got)" >&2; fail=1; fi
}
check 200 "$(code "$S" /admin/orders)" "scoped sub-admin orders"
check 200 "$(code "$S" /admin/analytics/financials)" "scoped sub-admin analytics"
check 403 "$(code "$S" /admin/portal-users)" "scoped sub-admin super-admin route"
check 403 "$(code "$Z" /admin/orders)" "zero-baseline sub-admin orders"
check 403 "$(code "$Z" /admin/analytics/financials)" "zero-baseline sub-admin analytics"
exit "$fail"
