#!/usr/bin/env bash
# Local-only E2E preflight. Fails fast with the exact repair command before Playwright times out.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ART="$ROOT/e2e/artifacts"
mkdir -p "$ART"

log() { printf '[preflight] %s\n' "$*"; }
die() { printf '[preflight] ERROR: %s\n' "$*" >&2; exit 1; }

[ "${LOCAL_E2E_MODE:-}" = "true" ] || die "LOCAL_E2E_MODE=true is required; run: LOCAL_E2E_MODE=true bash e2e/scripts/preflight.sh"

PG_PORT=25432
VALKEY_PORT=6379
GW_PORT=28080
PORTAL_PORT=3100
GW_URL="http://127.0.0.1:$GW_PORT"
PORTAL_URL="http://127.0.0.1:$PORTAL_PORT"

# ── Postgres 127.0.0.1:25432 ──────────────────────────────────────────────────
(exec 3<>"/dev/tcp/127.0.0.1/$PG_PORT") 2>/dev/null || die "Postgres $PG_PORT is not accepting TCP; run: bash e2e/scripts/reset-and-boot.sh"
[ -f "$ART/pg.env" ] || die "missing $ART/pg.env; run: bash e2e/scripts/reset-and-boot.sh"
# shellcheck disable=SC1091
set -a; source "$ART/pg.env"; set +a
PG_CONTAINER="$(docker ps --filter "publish=$PG_PORT" --format '{{.Names}}' | head -1)"
[ -n "$PG_CONTAINER" ] || die "no docker container publishes $PG_PORT; run: bash e2e/scripts/reset-and-boot.sh"
psql_e2e() { docker exec "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"; }

# Latest migration 0270 adds support.tickets.rider_id and delivery.delivery_boys.avatar_url.
latest_ok="$(psql_e2e -Atc "select count(*) from information_schema.columns where (table_schema='support' and table_name='tickets' and column_name='rider_id') or (table_schema='delivery' and table_name='delivery_boys' and column_name='avatar_url')")"
[ "$latest_ok" = "2" ] || die "latest migration 0270 is not applied (markers=$latest_ok); run: bash e2e/scripts/reset-and-boot.sh"

# ── Valkey 127.0.0.1:6379 ─────────────────────────────────────────────────────
(exec 3<>"/dev/tcp/127.0.0.1/$VALKEY_PORT") 2>/dev/null || die "Valkey $VALKEY_PORT is not reachable; start the E2E valkey container: docker compose -f e2e/docker-compose.e2e.yml up -d valkey"

# ── Gateway /health ───────────────────────────────────────────────────────────
health_code="$(curl -sS -o "$ART/preflight-gateway.json" -w '%{http_code}' "$GW_URL/health" 2>/dev/null || true)"
[ "$health_code" = "200" ] || die "gateway /health returned '$health_code' (expected 200); run: docker compose -f e2e/docker-compose.e2e.yml up -d gateway"
grep -q '"status":"ok"' "$ART/preflight-gateway.json" || die "gateway /health did not report status=ok; see $ART/preflight-gateway.json"
grep -q '"db":true' "$ART/preflight-gateway.json" || die "gateway /health reports db=false; check DATABASE_URL in e2e/artifacts/gateway.env"

# ── Portal on 127.0.0.1:3100 (boot cleanly if down) ───────────────────────────
portal_code() { curl -sS -o /dev/null -w '%{http_code}' "$PORTAL_URL/" 2>/dev/null || true; }
code="$(portal_code)"
if [ "$code" != "200" ] && [ "$code" != "307" ] && [ "$code" != "302" ]; then
  log "portal is down (HTTP ${code:-000}); starting Next dev on 127.0.0.1:$PORTAL_PORT"
  if [ -f "$ART/preflight-portal.pid" ] && kill -0 "$(cat "$ART/preflight-portal.pid")" 2>/dev/null; then
    kill "$(cat "$ART/preflight-portal.pid")" 2>/dev/null || true
  fi
  (
    cd "$ROOT/client/web/platform"
    NEXT_PUBLIC_GATEWAY_URL="$GW_URL" PORT="$PORTAL_PORT" \
      nohup npx next dev -H 127.0.0.1 -p "$PORTAL_PORT" > "$ART/preflight-portal.log" 2>&1 &
    echo $! > "$ART/preflight-portal.pid"
  )
  for _ in $(seq 1 90); do
    code="$(portal_code)"
    if [ "$code" = "200" ] || [ "$code" = "307" ] || [ "$code" = "302" ]; then break; fi
    sleep 1
  done
  code="$(portal_code)"
  [ "$code" = "200" ] || [ "$code" = "307" ] || [ "$code" = "302" ] || die "portal did not answer on $PORTAL_URL (HTTP ${code:-000}); see $ART/preflight-portal.log"
fi
log "portal OK $PORTAL_URL (HTTP $code)"

# ── ADB device + reverse tunnel ───────────────────────────────────────────────
if command -v adb >/dev/null 2>&1; then
  adb start-server >/dev/null 2>&1 || true
  device_count="$(adb devices | awk 'NR>1 && $2=="device"' | wc -l | tr -d ' ')"
  if [ "$device_count" -gt 0 ]; then
    adb reverse "tcp:$GW_PORT" "tcp:$GW_PORT" >/dev/null
    adb reverse "tcp:$PORTAL_PORT" "tcp:$PORTAL_PORT" >/dev/null
    adb reverse --list | grep -q "tcp:$GW_PORT tcp:$GW_PORT" || die "adb reverse $GW_PORT failed; run: adb reverse tcp:$GW_PORT tcp:$GW_PORT"
    log "adb device attached ($device_count); reverse tcp:$GW_PORT and tcp:$PORTAL_PORT ready"
  else
    log "no adb device attached; skipping adb reverse"
  fi
else
  log "adb not installed; skipping device checks"
fi

log "READY gateway=$GW_URL portal=$PORTAL_URL postgres=127.0.0.1:$PG_PORT valkey=127.0.0.1:$VALKEY_PORT"
