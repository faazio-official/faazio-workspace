#!/usr/bin/env bash
# Run a local verification command with env guards: refuse hosted/prod DSNs and URLs
# coming from .env files or the current shell unless explicitly overridden.
# Usage: scripts/verify-local.sh [command ...]   (default: make verify)
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$ROOT"

DB_VARS=(DATABASE_URL OTP_STORE_DSN VALKEY_URL VALKEY_ADDR REDIS_URL MONGO_URI MONGO_URL MONGODB_URI MONGODB_URL SUPABASE_DB_URL DB_DSN DB_MAINT_DSN)
URL_VARS=(SUPABASE_URL GATEWAY_URL NEXT_PUBLIC_GATEWAY_URL VITE_GATEWAY_URL PUBLIC_BASE_URL PORTAL_PUBLIC_URL WEB_PORTAL_URL API_INTERNAL_URL NEXT_PUBLIC_API_URL VITE_API_URL BASE_URL API_URL)
HOSTED_MARKERS='supabase|neon\.tech|aiven|onrender\.com|render\.com|pooler\.|rds\.amazonaws\.com|rediss://|upstash|\.cloud|prod'
LOOPBACK_HOSTS='localhost|127\.0\.0\.1|::1|\[::1\]'

fail=0
report() { echo "verify-local: $1" >&2; fail=1; }

is_hosted() { printf '%s' "$1" | grep -Eqi "$HOSTED_MARKERS"; }

is_db_local() {
  local val="$1" host
  # Unix sockets are local.
  if printf '%s' "$val" | grep -Eqi "=%2F|/var/run|\.sock"; then
    return 0
  fi
  # Extract host: drop scheme, userinfo, path/query, port.
  host="$val"
  host="${host#*://}"
  host="${host##*@}"
  host="${host%%/*}"
  host="${host%%\?*}"
  host="${host%%#*}"
  if [[ "$host" == \[*\]* ]]; then
    host="${host#\[}"; host="${host%%\]*}"
  else
    host="${host%%:*}"
  fi
  case "${host,,}" in
    localhost|127.0.0.1|::1) return 0 ;;
    *) return 1 ;;
  esac
}

check_var() {
  local name="$1" val="$2" kind="$3" src="$4"
  [[ -z "$val" ]] && return 0
  if is_hosted "$val"; then
    report "$name from $src points at a hosted/prod host (blocked)"
    return 0
  fi
  if [[ "$kind" == db ]] && ! is_db_local "$val"; then
    report "$name from $src is not loopback (blocked)"
  fi
}

# Loopback default exported over a hosted .env value so child processes see a local target.
local_default() {
  local name="$1"
  case "$name" in
    VALKEY_URL|REDIS_URL) echo "redis://127.0.0.1:6379" ;;
    VALKEY_ADDR) echo "127.0.0.1:6379" ;;
    MONGO_URI|MONGO_URL|MONGODB_URI|MONGODB_URL) echo "mongodb://127.0.0.1:27017/app" ;;
    SUPABASE_URL) echo "http://127.0.0.1:54321" ;;
    DATABASE_URL|OTP_STORE_DSN|DB_DSN|DB_MAINT_DSN|SUPABASE_DB_URL) echo "postgres://localhost:5432/faazio" ;;
    *) echo "http://127.0.0.1:3000" ;;
  esac
}

# Returns 0 when a .env value is unsafe (hosted or non-loopback DB).
is_unsafe() {
  local val="$1" kind="$2"
  [[ -z "$val" ]] && return 1
  if is_hosted "$val"; then return 0; fi
  if [[ "$kind" == db ]] && ! is_db_local "$val"; then return 0; fi
  return 1
}

# 1) Inspect repo .env files (values never printed).
for file in \
  server/gateway/.env \
  security/.env \
  .env \
  client/web/platform/.env.local \
  client/web/platform/.env \
  client/web/landingpage/.env.local \
  client/web/landingpage/.env \
  client/mobile/.env.android.customer \
  client/mobile/.env.android.delivery; do
  [[ -f "$file" ]] || continue
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^[[:space:]]*# ]] && continue
    [[ "$line" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"
    val="${BASH_REMATCH[2]}"
    # Strip surrounding quotes.
    val="${val%\"}"; val="${val#\"}"; val="${val%\'}"; val="${val#\'}"
    # An explicit shell/override value wins over the .env file.
    if [[ -n "${!key:-}" ]]; then
      continue
    fi
    for v in "${DB_VARS[@]}"; do
      if [[ "$key" == "$v" ]] && is_unsafe "$val" db; then
        safe="$(local_default "$key")"
        export "$key=$safe"
        echo "verify-local: overriding hosted/non-local $key from $file -> $safe" >&2
      fi
    done
    for v in "${URL_VARS[@]}"; do
      if [[ "$key" == "$v" ]] && is_unsafe "$val" url; then
        safe="$(local_default "$key")"
        export "$key=$safe"
        echo "verify-local: overriding hosted/non-local $key from $file -> $safe" >&2
      fi
    done
  done < "$file"
done

# 2) Inspect current environment overrides.
for v in "${DB_VARS[@]}"; do
  [[ -n "${!v:-}" ]] && check_var "$v" "${!v}" db "environment"
done
for v in "${URL_VARS[@]}"; do
  [[ -n "${!v:-}" ]] && check_var "$v" "${!v}" url "environment"
done

if [[ "${ALLOW_REMOTE:-0}" == "1" && "$fail" == 1 ]]; then
  echo "verify-local: ALLOW_REMOTE=1 set — continuing despite warnings" >&2
  fail=0
fi

if [[ "$fail" != 0 ]]; then
  echo "verify-local: refusing to run. Override the offending vars in your shell with loopback/local values (or set ALLOW_REMOTE=1 for an intentional remote run)." >&2
  exit 1
fi

if [[ $# -eq 0 ]]; then
  set -- make verify
fi
echo "verify-local: running $*" >&2
exec "$@"
