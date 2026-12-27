#!/usr/bin/env bash
# Replay any local E2E suite. Always local-only (LOCAL_E2E_MODE=true + guard-local.sh).
# Usage: LOCAL_E2E_MODE=true bash e2e/scripts/run-all-suites.sh --suite=<name|all>
#   suites: customer-mart | customer-food | customer-pharma | seller-mart | seller-food | seller-pharma
#           | super-admin | district-admin | rider | web-record | all
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
# shellcheck source=e2e/scripts/guard-local.sh
source "$ROOT/e2e/scripts/guard-local.sh"
SUITE="all"
for arg in "$@"; do
  case "$arg" in
    --suite=*) SUITE="${arg#--suite=}" ;;
    *) echo "unknown flag: $arg" >&2; exit 2 ;;
  esac
done

# shellcheck source=/dev/null
source "$ROOT/e2e/artifacts/test-env.sh"
# shellcheck source=/dev/null
source "$ROOT/e2e/artifacts/live.env"

record_web() {
  export ROLE_PW="$(grep 'district-d1@e2e.local' e2e/artifacts/e2e-roles.md | awk -F'|' '{gsub(/ /,"",$4); print $4}')"
  LOCAL_E2E_MODE=true node e2e/scripts/record-web-suites.mjs
}

case "$SUITE" in
  seed)
    bash e2e/seed/seed_e2e_rich.sh ;;
  web-record|super-admin|district-admin)
    record_web ;;
  customer-mart|customer-food|customer-pharma|seller-mart|seller-food|seller-pharma|rider|all)
    echo "[suites] place-to-accept live replay (phone + web) for $SUITE:"
    echo "  adb -s \${ANDROID_SERIAL:-$ANDROID_SERIAL} reverse tcp:28080 tcp:28080 && adb -s \${ANDROID_SERIAL:-$ANDROID_SERIAL} reverse tcp:3100 tcp:3100"
    echo "  bash e2e/scripts/run-live-place-to-accept.sh"
    echo "[suites] physical-phone-only suites (customer app, seller shell, rider app) need the USB phone"
    echo "  attached; live view: scrcpy -s \${ANDROID_SERIAL:-$ANDROID_SERIAL} --no-playback"
    ;;
  *)
    echo "unknown suite: $SUITE" >&2; exit 2 ;;
esac
