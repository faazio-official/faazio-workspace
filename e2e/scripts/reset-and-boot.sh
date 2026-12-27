#!/usr/bin/env bash
# Reset the isolated local E2E world and boot the stack:
#   fresh Postgres -> all migrations (0001..latest) -> baseline seed -> local Super Admin
#   -> gateway (docker, 127.0.0.1:28080) -> portal (next dev, 127.0.0.1:3100) -> adb reverse.
# Nothing here touches production/staging hosts, the developer's dev databases, or real secrets.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

# Local-only guard: run as `LOCAL_E2E_MODE=true bash e2e/scripts/reset-and-boot.sh`.
# shellcheck source=e2e/scripts/guard-local.sh
source "$ROOT/e2e/scripts/guard-local.sh"

COMPOSE=(docker compose -f e2e/docker-compose.e2e.yml -p faazio-e2e)
ART="$ROOT/e2e/artifacts"
mkdir -p "$ART"
mkdir -p "$ART/media"
find "$ART/media" -mindepth 1 -delete

PG_USER=postgres
PG_DB=faazioe2e
GW_PORT=28080
PORTAL_PORT=3100
LANDING_PORT=3210
SA_EMAIL="${E2E_SUPERADMIN_EMAIL:-superadmin@e2e.local}"

log() { printf '[e2e] %s\n' "$*"; }
die() { printf '[e2e] ERROR: %s\n' "$*" >&2; exit 1; }
rand() { openssl rand -hex 24; }

# --- local-only generated env files (gitignored) --------------------------------
PG_PASS="$(rand)"
cat > "$ART/pg.env" <<EOF
POSTGRES_USER=$PG_USER
POSTGRES_PASSWORD=$PG_PASS
POSTGRES_DB=$PG_DB
EOF
FIREBASE_PROJECT_ID="$(awk -F'`' '/Firebase project \| all apps/ {print $2; exit}' "$ROOT/docs/RUNBOOKS/FIREBASE_AUTH.md")"
SUPABASE_JWT_SECRET="$(rand)"
PORTAL_JWT_SECRET="$(rand)"
PORTAL_PEPPER="$(rand)"
SA_PW="${E2E_SUPERADMIN_PASSWORD:-}"
if [ -z "$SA_PW" ]; then SA_PW="$(rand)"; fi

cat > "$ART/gateway.env" <<EOF
GATEWAY_ADDR=:8080
DATABASE_URL=postgres://$PG_USER:$PG_PASS@postgres:5432/$PG_DB?sslmode=disable
VALKEY_URL=redis://valkey:6379/0
MONGO_URI=mongodb://mongo:27017
MONGO_DATABASE=faazioe2e
SUPABASE_JWT_SECRET=$SUPABASE_JWT_SECRET
PORTAL_JWT_SECRET=$PORTAL_JWT_SECRET
PORTAL_PEPPER=$PORTAL_PEPPER
PORTAL_PUBLIC_URL=http://127.0.0.1:$PORTAL_PORT
PUBLIC_BASE_URL=http://127.0.0.1:$GW_PORT
ALLOWED_ORIGINS=http://127.0.0.1:$PORTAL_PORT,http://localhost:$PORTAL_PORT,http://127.0.0.1:$LANDING_PORT,http://localhost:$LANDING_PORT
FIREBASE_PROJECT_ID=$FIREBASE_PROJECT_ID
SELLER_ACCEPT_AUTO_CANCEL_MINUTES=10
DELIVERY_OFFER_TTL_SECONDS=120
EOF
chmod 600 "$ART/pg.env" "$ART/gateway.env"

# Local test harness reads these (never logged). Generated fresh on every reset.
cat > "$ART/test-env.sh" <<EOF
export E2E_GATEWAY_URL=http://127.0.0.1:$GW_PORT
export E2E_PORTAL_URL=http://127.0.0.1:$PORTAL_PORT
export E2E_SUPABASE_JWT_SECRET=$SUPABASE_JWT_SECRET
export E2E_PORTAL_SECRET=$PORTAL_JWT_SECRET
export E2E_SA_EMAIL=$SA_EMAIL
export E2E_SA_PW='$SA_PW'
EOF
chmod 600 "$ART/test-env.sh"

# --- stop only our own stack (and its volumes) -----------------------------------
log "stopping previous faazio-e2e stack"
"${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true

log "starting postgres, valkey, mongo"
"${COMPOSE[@]}" up -d --wait postgres valkey mongo

psql_e2e() { "${COMPOSE[@]}" exec -T postgres psql -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$PG_DB" "$@"; }

log "applying migrations"
n=0
for f in "$ROOT"/server/supabase/migrations/*.sql; do
  psql_e2e -q -f - < "$f" >/dev/null
  n=$((n + 1))
done
log "applied $n migrations"

log "applying baseline seed (server/supabase/seed/0001_seed.sql)"
psql_e2e -q -f - < "$ROOT/server/supabase/seed/0001_seed.sql" >/dev/null

log "seeding real Tamil Nadu / Puducherry taluk zones (LGD H3 polygons)"
(cd "$ROOT/server/gateway" && \
  DATABASE_URL="postgres://$PG_USER:$PG_PASS@127.0.0.1:25432/$PG_DB?sslmode=disable" \
  go run ./cmd/seed-zones -apply >/dev/null)

log "seeding local Super Admin ($SA_EMAIL)"
HASH="$(cd "$ROOT/server/gateway" && printf '%s' "$SA_PW" | PORTAL_PEPPER="$PORTAL_PEPPER" go run ./tools/hash-password)"
psql_e2e -q -v ON_ERROR_STOP=1 -v email="$SA_EMAIL" -v hash="$HASH" <<'SQL'
insert into admins.portal_users (user_id, email, display_name, password_hash, role, active, must_change)
values ('pu-e2e-super-1', :'email', 'E2E Super Admin', :'hash', 'SUPER_ADMIN', true, false)
on conflict (user_id) do update
  set email = excluded.email,
      password_hash = excluded.password_hash,
      active = true,
      must_change = false;
SQL

log "building and starting gateway on 127.0.0.1:$GW_PORT"
"${COMPOSE[@]}" up -d --build --wait gateway >/dev/null

for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$GW_PORT/health" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "http://127.0.0.1:$GW_PORT/health" >/dev/null || die "gateway /health not answering"

log "enabling TN-TRY-LALGUDI (Tiruchirappalli - Lalgudi) via Super Admin API"
SA_TOKEN="$(curl -fsS -X POST "http://127.0.0.1:$GW_PORT/auth/portal/login" -H 'Content-Type: application/json' \
  --data "$(jq -n --arg e "$SA_EMAIL" --arg p "$SA_PW" '{email:$e,password:$p}')" | jq -r '.accessToken // empty')"
[ -n "$SA_TOKEN" ] || die "Super Admin login failed"
ZONE_ID="$(curl -fsS "http://127.0.0.1:$GW_PORT/admin/zones?bbox=78.5,10.5,79.2,11.2&zoom=10" \
  -H "Authorization: Bearer $SA_TOKEN" | jq -r '.zones[]? | select(.zoneCode=="TN-TRY-LALGUDI") | .zoneId' | head -1)"
[ -n "$ZONE_ID" ] || die "TN-TRY-LALGUDI zone not found after seed-zones"
curl -fsS -X PATCH "http://127.0.0.1:$GW_PORT/admin/zones/$ZONE_ID/controls" \
  -H "Authorization: Bearer $SA_TOKEN" -H 'Content-Type: application/json' \
  --data '{"zoneCashHeadId":"e2e-lalgudi-cash-head","zoneCashHeadName":"E2E Lalgudi Zone Cash Head","zoneCashHeadPhone":"9000000001","zoneCashHeadUpi":"lalgudi.cash@e2e"}' >/dev/null
curl -fsS -X PATCH "http://127.0.0.1:$GW_PORT/admin/zones/$ZONE_ID/status" \
  -H "Authorization: Bearer $SA_TOKEN" -H 'Content-Type: application/json' \
  --data '{"status":"LIVE","reason":"E2E place-to-accept simulation enablement"}' >/dev/null

# --- portal (next dev) ------------------------------------------------------------
if [ -f "$ART/portal.pid" ] && kill -0 "$(cat "$ART/portal.pid")" 2>/dev/null; then
  kill "$(cat "$ART/portal.pid")" 2>/dev/null || true
  sleep 1
fi
log "starting portal on 127.0.0.1:$PORTAL_PORT"
(
  cd "$ROOT/client/web/platform"
  NEXT_PUBLIC_GATEWAY_URL="http://127.0.0.1:$GW_PORT" \
  PORT="$PORTAL_PORT" \
  nohup npx next dev -H 127.0.0.1 -p "$PORTAL_PORT" > "$ART/portal.log" 2>&1 &
  echo $! > "$ART/portal.pid"
)
for _ in $(seq 1 90); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORTAL_PORT/" || true)"
  if [ "$code" = "200" ] || [ "$code" = "307" ] || [ "$code" = "302" ]; then break; fi
  sleep 1
done
code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORTAL_PORT/" || true)"
[ "$code" = "200" ] || [ "$code" = "307" ] || [ "$code" = "302" ] || die "portal not answering (HTTP $code); see $ART/portal.log"

# --- USB phone: point device loopback at this host's gateway, portal and Metro ---------------
# adb reverse entries are lost whenever the adb daemon restarts; restore them and prove the exact
# endpoints the app fetches (gateway health + Metro status + the lazy sub-app bundle) answer 200
# from the device's own loopback before any phone flow starts.
if command -v adb >/dev/null 2>&1 && [ "$(adb devices | awk 'NR>1 && $2=="device"' | wc -l)" -gt 0 ]; then
  for p in "$GW_PORT" "$PORTAL_PORT" 8081; do
    adb reverse "tcp:$p" "tcp:$p" || true
  done
  rev="$(adb reverse --list | tr '\n' ' ')"
  log "adb reverse: $rev"
  # Android 9 has no curl/wget/nc on the device, so probe from the host side and assert the
  # reverse mappings themselves exist (a dropped reverse is the BUG-E2E-14 failure mode).
  missing=0
  for p in "$GW_PORT" "$PORTAL_PORT" 8081; do
    case "$rev" in *"tcp:$p tcp:$p"*) ;; *) log "FAIL adb reverse missing for tcp:$p"; missing=1 ;; esac
  done
  if curl -fsS "http://127.0.0.1:8081/status" >/dev/null 2>&1; then
    for url in "http://127.0.0.1:$GW_PORT/health" "http://127.0.0.1:8081/status" \
               "http://127.0.0.1:8081/src/features/sub-app/SubAppScreen.bundle?platform=android&dev=true"; do
      code="$(curl -s -o /dev/null -w '%{http_code}' "$url" || true)"
      log "phone preflight $url -> ${code:-unknown}"
      [ "$code" = "200" ] || missing=1
    done
  else
    log "Metro not answering on 127.0.0.1:8081; phone lazy sub-app bundle preflight skipped"
  fi
  [ "$missing" -eq 0 ] || die "phone preflight failed (adb reverse or Metro bundle not 200)"
else
  log "no USB device attached; skipping adb reverse"
fi

log "READY  gateway=http://127.0.0.1:$GW_PORT  portal=http://127.0.0.1:$PORTAL_PORT"
