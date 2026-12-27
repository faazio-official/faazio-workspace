#!/usr/bin/env bash
# Hard guard for every local E2E helper/seed script: LOCAL_E2E_MODE=true is mandatory and any
# prod/staging-looking host or non-loopback service URL fails closed before touching anything.
# Source this file near the top of a helper, after computing ROOT.

if [ "${LOCAL_E2E_MODE:-}" != "true" ]; then
  echo "[e2e] ERROR: LOCAL_E2E_MODE=true is required (refusing to run against anything else)" >&2
  exit 1
fi

for var in GATEWAY_URL E2E_GATEWAY_URL E2E_PORTAL_URL PORTAL_URL API_BASE_URL NEXT_PUBLIC_GATEWAY_URL DATABASE_URL; do
  val="${!var:-}"
  case "$val" in
    *faazio.com*|*supabase.co*|*staging*|*production*|*prod.*)
      echo "[e2e] ERROR: $var looks like a production/staging host; refusing to run local E2E" >&2
      exit 1
      ;;
  esac
done

for var in GATEWAY_URL E2E_GATEWAY_URL E2E_PORTAL_URL PORTAL_URL; do
  val="${!var:-}"
  case "$val" in
    ""|http://127.0.0.1:*|http://localhost:*|http://0.0.0.0:*) ;;
    *)
      echo "[e2e] ERROR: $var must point at loopback (127.0.0.1/localhost) for local E2E" >&2
      exit 1
      ;;
  esac
done
