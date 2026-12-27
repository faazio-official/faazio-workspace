#!/usr/bin/env bash
# Live place-to-accept replay against the local E2E stack:
#   customer places a COD order -> seller accepts + packs -> auto-dispatch assigns a rider ->
#   rider accepts -> asserts order/job/COD reservation/notification state in Postgres.
# Stops immediately after the rider ACCEPTS (no pickup, drop-off, settlement or calls).
#
# Requires the world built by reset-and-boot.sh plus the E2E seller/rider/product created live
# (see docs/flows/changes/e2e-place-to-accept/delta.md). Reads local credentials from
# e2e/artifacts/test-env.sh, e2e/artifacts/live.env and client/web/platform/.env.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# Local-only guard: run as `LOCAL_E2E_MODE=true bash e2e/scripts/run-live-place-to-accept.sh`.
# shellcheck source=e2e/scripts/guard-local.sh
source "$ROOT/e2e/scripts/guard-local.sh"

ART="$ROOT/e2e/artifacts"
GW="${GATEWAY_URL:-http://127.0.0.1:28080}"

[ -f "$ART/test-env.sh" ] && source "$ART/test-env.sh"
[ -f "$ART/live.env" ] && source "$ART/live.env"

FIREBASE_KEY="${NEXT_PUBLIC_FIREBASE_API_KEY:-$(grep -E '^NEXT_PUBLIC_FIREBASE_API_KEY=' "$ROOT/client/web/platform/.env" | head -1 | cut -d= -f2- | tr -d '"')}"
: "${E2E_SA_EMAIL:?run reset-and-boot.sh first (test-env.sh missing E2E_SA_EMAIL)}"
: "${E2E_SA_PW:?run reset-and-boot.sh first (test-env.sh missing E2E_SA_PW)}"
: "${E2E_SELLER_EMAIL:?set E2E_SELLER_EMAIL in e2e/artifacts/live.env}"
: "${E2E_SELLER_PASSWORD:?set E2E_SELLER_PASSWORD in e2e/artifacts/live.env}"
: "${E2E_PRODUCT_ID:?set E2E_PRODUCT_ID in e2e/artifacts/live.env}"
: "${FIREBASE_KEY:?NEXT_PUBLIC_FIREBASE_API_KEY missing}"
CUSTOMER_PHONE="${E2E_CUSTOMER_PHONE:-+919000000001}"
RIDER_PHONE="${E2E_RIDER_PHONE:-+919876543210}"
H3_CELL="${E2E_H3_CELL:-8760368d9ffffff}"
DISTRICT="${E2E_DISTRICT_CODE:-TTC}"
# Lalgudi zone centroid from delivery.zones (10.9655, 78.8796, login radius 250 m).
RIDER_LAT="${E2E_RIDER_LAT:-10.9655}"
RIDER_LNG="${E2E_RIDER_LNG:-78.8796}"
CUSTOMER_LAT="${E2E_CUSTOMER_LAT:-10.9663}"
CUSTOMER_LNG="${E2E_CUSTOMER_LNG:-78.8803}"

COMPOSE=(docker compose -f "$ROOT/e2e/docker-compose.e2e.yml" -p faazio-e2e)
psql_e2e() { "${COMPOSE[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA "$@"' _ "$@"; }
die() { printf '[live-e2e] ERROR: %s\n' "$*" >&2; exit 1; }

otp_session() {
  curl -sf -X POST "https://identitytoolkit.googleapis.com/v1/accounts:sendVerificationCode?key=$FIREBASE_KEY" \
    -H 'Content-Type: application/json' -d "{\"phoneNumber\":\"$1\"}" | jq -r '.sessionInfo'
}
sign_in_phone() {
  local sid
  sid="$(otp_session "$1")"
  [ -n "$sid" ] && [ "$sid" != "null" ] || die "no Firebase session for $1"
  curl -sf -X POST "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPhoneNumber?key=$FIREBASE_KEY" \
    -H 'Content-Type: application/json' -d "{\"sessionInfo\":\"$sid\",\"code\":\"123456\"}" | jq -r '.idToken'
}

echo "[live-e2e] auth: super admin / customer / rider / seller"
SA_TOKEN="$(curl -sf -X POST "$GW/auth/portal/login" -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg e "$E2E_SA_EMAIL" --arg p "$E2E_SA_PW" '{email:$e,password:$p}')" | jq -r '.accessToken')"
CUSTOMER_TOKEN="$(sign_in_phone "$CUSTOMER_PHONE")"
RIDER_TOKEN="$(sign_in_phone "$RIDER_PHONE")"
SELLER_TOKEN="$(curl -sf -X POST "$GW/auth/portal/login" -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg e "$E2E_SELLER_EMAIL" --arg p "$E2E_SELLER_PASSWORD" '{email:$e,password:$p}')" | jq -r '.accessToken')"

echo "[live-e2e] operational config: weather override for $H3_CELL"
curl -sf -X PUT "$GW/admin/weather/override" -H "Authorization: Bearer $SA_TOKEN" -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg c "$H3_CELL" '{cellId:$c,raining:false}')" >/dev/null

echo "[live-e2e] rider online + heartbeat (face check must already be fresh)"
curl -sf -X POST "$GW/delivery/heartbeat" -H "Authorization: Bearer $RIDER_TOKEN" -H 'Content-Type: application/json' \
  -d "{\"latitude\":$RIDER_LAT,\"longitude\":$RIDER_LNG}" >/dev/null
GO_ONLINE="$(curl -sf -X POST "$GW/delivery/go-online" -H "Authorization: Bearer $RIDER_TOKEN" -H 'Content-Type: application/json' \
  -d "{\"latitude\":$RIDER_LAT,\"longitude\":$RIDER_LNG}")"
[ "$(jq -r '.status' <<<"$GO_ONLINE")" = "READY" ] && [ "$(jq -r '.online' <<<"$GO_ONLINE")" = "true" ] \
  || die "go-online did not reach READY: $GO_ONLINE"
# Heartbeat again now that the rider is available: repo.Heartbeat only touches is_available=true
# rows, so the pre-go-online ping left last_heartbeat_at stale and the ghost sweep took the rider
# offline while the dispatch wait was still running.
curl -sf -X POST "$GW/delivery/heartbeat" -H "Authorization: Bearer $RIDER_TOKEN" -H 'Content-Type: application/json' \
  -d "{\"latitude\":$RIDER_LAT,\"longitude\":$RIDER_LNG}" >/dev/null

echo "[live-e2e] customer places COD order"
ORDER_RESP="$(curl -sS -X POST "$GW/orders" -H "Authorization: Bearer $CUSTOMER_TOKEN" -H "X-District-Code: $DISTRICT" \
  -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg pid "$E2E_PRODUCT_ID" --arg key "$(date +%s)-$RANDOM" \
        --argjson lat "$CUSTOMER_LAT" --argjson lng "$CUSTOMER_LNG" \
        '{items:[{productId:$pid,qty:1}],fulfillment:"DELIVERY",paymentMethod:"COD",stateCode:"TN",
          idempotencyKey:$key,deliveryLocation:{latitude:$lat,longitude:$lng}}')" \
  -w $'\n%{http_code}')"
ORDER_CODE="${ORDER_RESP##*$'\n'}"
ORDER="${ORDER_RESP%$'\n'*}"
case "$ORDER_CODE" in 200|201) ;; *) die "place order failed ($ORDER_CODE): $ORDER" ;; esac
ORDER_ID="$(jq -r '.id' <<<"$ORDER")"
[ -n "$ORDER_ID" ] && [ "$ORDER_ID" != "null" ] || die "place order failed: $ORDER"
CHARGED="$(jq -r '.totalChargedPaisa' <<<"$ORDER")"
echo "[live-e2e] placed $ORDER_ID (charged ${CHARGED} paise, $(jq -r '.paymentMode' <<<"$ORDER"))"

echo "[live-e2e] seller accepts + packs $ORDER_ID"
curl -sf -X PUT "$GW/seller/orders/$ORDER_ID/accept" -H "Authorization: Bearer $SELLER_TOKEN" \
  -H 'Content-Type: application/json' -d '{}' >/dev/null
curl -sf -X PUT "$GW/seller/orders/$ORDER_ID/pack" -H "Authorization: Bearer $SELLER_TOKEN" \
  -H 'Content-Type: application/json' -d '{}' >/dev/null

echo "[live-e2e] waiting for auto-dispatch (<= 90s, offer expires at 120s)"
DLV_ID=""
for _ in $(seq 1 30); do
  DLV_ID="$(psql_e2e -c "select order_id from delivery.delivery_orders where customer_order_id='$ORDER_ID' and status='ASSIGNED' limit 1")"
  [ -n "$DLV_ID" ] && break
  sleep 3
done
[ -n "$DLV_ID" ] || die "no rider assigned to $ORDER_ID (check rider online in zone TN-TRY-LALGUDI)"
echo "[live-e2e] dispatched $DLV_ID"

echo "[live-e2e] rider accepts $DLV_ID"
curl -sf -X POST "$GW/delivery/$DLV_ID/accept" -H "Authorization: Bearer $RIDER_TOKEN" \
  -H 'Content-Type: application/json' -d '{}' >/dev/null

echo "[live-e2e] asserting state (stop here: no pickup/drop-off)"
ROWS="$(psql_e2e <<SQL
select d.status || '|' || d.payment_mode || '|' || d.payment_method || '|' || d.payment_required || '|' ||
       (d.accepted_at is not null) || '|' || d.zone_id || '|' ||
       coalesce((select sum(coalesce(c.total_charged_paisa, c.total_paisa, 0))
                 from delivery.delivery_orders x join checkout.orders c on c.order_id = x.customer_order_id
                 where x.rider_id = d.rider_id and x.status = 'ACCEPTED' and not x.payment_received
                   and coalesce(c.payment_mode::text,'') = 'COD_CASH'), 0)
from delivery.delivery_orders d where d.order_id = '$DLV_ID';
SQL
)"
IFS='|' read -r ST PM PAYMETHOD PAYREQ ACCEPTED ZONE PENDING <<<"$ROWS"
[ "$ST" = "ACCEPTED" ] || die "job status=$ST (want ACCEPTED)"
[ "$PM" = "COD_CASH" ] || die "delivery payment_mode=$PM (want COD_CASH)"
[ "$ACCEPTED" = "true" ] || die "accepted_at missing"
[ -n "$ZONE" ] || die "job has no zone_id"
[ "$PENDING" -ge "$CHARGED" ] || die "pending COD $PENDING < charged $CHARGED"
NOTIFS="$(psql_e2e -c "select count(*) from notifications.outbox where created_at > now() - interval '10 minutes'")"
[ "$NOTIFS" -ge 3 ] || die "expected recent notification outbox rows, found $NOTIFS"
echo "[live-e2e] OK $ORDER_ID $DLV_ID status=ACCEPTED payment_mode=$PM pendingCOD=$PENDING charged=$CHARGED notifs=$NOTIFS"
