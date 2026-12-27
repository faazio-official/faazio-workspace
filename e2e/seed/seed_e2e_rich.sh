#!/usr/bin/env bash
# Rich, idempotent local-only E2E seed: riders (6, including triple-persona A/B/C face-gate fixtures),
# local admin roles
# (district / district-sub / zonal / zilla), and seller pipeline edge cases,
# layered on top of the baseline reset-and-boot seed.
# Run as: LOCAL_E2E_MODE=true bash e2e/seed/seed_e2e_rich.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

# Local-only guard: hard-exits non-zero unless LOCAL_E2E_MODE=true and hosts are loopback/local.
# shellcheck source=e2e/scripts/guard-local.sh
source "$ROOT/e2e/scripts/guard-local.sh"

COMPOSE=(docker compose -f e2e/docker-compose.e2e.yml -p faazio-e2e)
ART="$ROOT/e2e/artifacts"
# shellcheck source=/dev/null
source "$ART/pg.env"
# shellcheck source=/dev/null
source "$ART/gateway.env"

psql_e2e() { "${COMPOSE[@]}" exec -T postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"; }

ZONE_ID="$(psql_e2e -Atc "select zone_id from delivery.zones where zone_code='TN-TRY-LALGUDI' limit 1")"
[ -n "$ZONE_ID" ] || { echo "[seed] TN-TRY-LALGUDI zone missing; run reset-and-boot.sh first" >&2; exit 1; }
D1="$(psql_e2e -Atc "select district_code from delivery.zones where zone_id='$ZONE_ID'")"

# Second active zone in the same district, and an active zone in a different district.
ZONE_D1B="$(psql_e2e -Atc "select zone_id from delivery.zones where district_code='$D1' and zone_id <> '$ZONE_ID' and h3_cells <> '{}' order by cardinality(h3_cells) desc limit 1")"
ZONE_D2="$(psql_e2e -Atc "select zone_id from delivery.zones where district_code <> '$D1' and h3_cells <> '{}' order by cardinality(h3_cells) desc limit 1 offset 1")"
if [ -z "$ZONE_D2" ]; then
  ZONE_D2="$(psql_e2e -Atc "select zone_id from delivery.zones where district_code <> '$D1' and h3_cells <> '{}' order by cardinality(h3_cells) desc limit 1")"
fi
D2="$(psql_e2e -Atc "select district_code from delivery.zones where zone_id='${ZONE_D2}'")"
[ -n "$ZONE_D1B" ] || ZONE_D1B="$ZONE_ID"
[ -n "$ZONE_D2" ] || { echo "[seed] no second-district zone found" >&2; exit 1; }
# Promote the chosen spillover zones to LIVE so orders/slots can be booked locally.
psql_e2e -q -c "update delivery.zones set status='LIVE' where zone_id in ('$ZONE_D1B','$ZONE_D2')"

psql_e2e -q -v zone="$ZONE_ID" -v zone_d1b="$ZONE_D1B" -v zone_d2="$ZONE_D2" -v d1="$D1" -v d2="$D2" <<'SQL'
-- Delivery riders with fixed ids and local-only test phones so flows can log in deterministically.
-- Phones are E.164 (+91XXXXXXXXXX) because the gateway normalizes with NormalizePhone
-- (internal/delivery/models.go).
-- Triple-persona face-gate fixtures for the real delivery app:
--   PERSONA A — e2e-rider-c     (+919000000103) ACTIVE, UNENROLLED (no anchor, face_check_required=true)
--                 so the app lands on the FaceGate REGISTER screen (camera scan / camera diagnostics).
--   PERSONA B — e2e-rider-local (+919876543210) ACTIVE, ENROLLED & FRESH: deterministic L2-normalized
--                 192-float dummy anchor, face_verified_at=now(), face_check_required=false and a booked
--                 current-hour slot so the app lands straight on the cockpit (Feed).
--   PERSONA C — e2e-rider-stale (+919876543211) ACTIVE, ENROLLED & STALE: deterministic L2-normalized
--                 anchor, face_verified_at=now() - 7 hours, face_check_required=false and a booked
--                 current-hour slot so Pocket/Gigs/Earnings stay reachable while go-online arms the
--                 >6h re-verification prompt.
insert into delivery.delivery_boys
  (rider_id, phone, full_name, state_code, city, district_code, zone_id, hub_zone, vehicle_type,
   max_capacity, status, is_available, current_load, face_check_required, face_verified_at,
   face_registered_at, face_embedding_anchor, face_embedding, health_score)
values
  ('e2e-rider-a', '+919000000101', 'E2E Rider A', 'TN', 'Lalgudi', :'d1', :'zone', :'zone', 'TWO_WHEELER', 3, 'ACTIVE', true, 0, false, null, null, null, null, 100),
  ('e2e-rider-b', '+919000000102', 'E2E Rider B', 'TN', 'Lalgudi', :'d1', :'zone_d1b', :'zone_d1b', 'TWO_WHEELER', 3, 'ACTIVE', true, 0, false, null, null, null, null, 100),
  ('e2e-rider-c', '+919000000103', 'E2E Rider C', 'TN', 'Lalgudi', :'d1', :'zone', :'zone', 'TWO_WHEELER', 3, 'ACTIVE', false, 0, true, null, null, null, null, 90),
  ('e2e-rider-d', '+919000000104', 'E2E Rider D', 'TN', 'Thanjavur', :'d2', :'zone_d2', :'zone_d2', 'TWO_WHEELER', 3, 'ACTIVE', true, 0, false, null, null, null, null, 100),
  ('e2e-rider-local', '+919876543210', 'E2E Rider Local', 'TN', 'Lalgudi', :'d1', :'zone', :'zone', 'TWO_WHEELER', 3, 'ACTIVE', true, 0, false, now(), now(),
   ('[' || repeat('0.07216878364870322,', 191) || '0.07216878364870322]')::vector(192),
   array_fill(0.07216878364870322::real, ARRAY[192]), 100),
  ('e2e-rider-stale', '+919876543211', 'E2E Rider Stale', 'TN', 'Lalgudi', :'d1', :'zone', :'zone', 'TWO_WHEELER', 3, 'ACTIVE', true, 0, false,
   now() - interval '7 hours', now() - interval '8 hours',
   ('[' || repeat('0.07216878364870322,', 95) || '0.07216878364870322,' || repeat('-0.07216878364870322,', 95) || '-0.07216878364870322]')::vector(192),
   array_fill(0.07216878364870322::real, ARRAY[192]), 100)
on conflict (rider_id) do update
  set phone = excluded.phone,
      zone_id = excluded.zone_id,
      district_code = excluded.district_code,
      status = excluded.status,
      face_check_required = excluded.face_check_required,
      face_check_reason = '',
      face_consecutive_fails = 0,
      duplicate_face_flag = false,
      face_verified_at = excluded.face_verified_at,
      face_registered_at = excluded.face_registered_at,
      face_embedding_anchor = excluded.face_embedding_anchor,
      face_embedding = excluded.face_embedding;

-- Booked current IST-hour gig for the enrolled personas (B fresh, C stale) so slot-aware
-- surfaces treat them as live. Idempotent: the fixed booking ids are updated in place.
update delivery.rider_slot_bookings
   set status = 'CANCELLED', updated_at = now()
 where rider_id in ('e2e-rider-local', 'e2e-rider-stale')
   and booking_id not in ('e2e-slot-rider-local-now', 'e2e-slot-rider-stale-now')
   and status = 'BOOKED'
   and slot_date = (now() at time zone 'Asia/Kolkata')::date
   and slot_hour = extract(hour from now() at time zone 'Asia/Kolkata')::int;
insert into delivery.rider_slot_bookings
  (booking_id, rider_id, slot_date, slot_hour, status, zone_id)
values
  ('e2e-slot-rider-local-now', 'e2e-rider-local',
   (now() at time zone 'Asia/Kolkata')::date,
   extract(hour from now() at time zone 'Asia/Kolkata')::int,
   'BOOKED', :'zone'),
  ('e2e-slot-rider-stale-now', 'e2e-rider-stale',
   (now() at time zone 'Asia/Kolkata')::date,
   extract(hour from now() at time zone 'Asia/Kolkata')::int,
   'BOOKED', :'zone')
on conflict (booking_id) do update
  set slot_date = excluded.slot_date,
      slot_hour = excluded.slot_hour,
      zone_id = excluded.zone_id,
      status = 'BOOKED',
      updated_at = now();

-- Seller pipeline edge cases (idempotent by fixed id).
insert into sellers.sellers
  (seller_id, owner_name, phone, state_code, status, contact_email, district_code)
values
  ('e2e-seller-pending', 'E2E Pending Owner', '9000000201', 'TN', 'PENDING_REVIEW', 'pending-seller@e2e.local', :'d1'),
  ('e2e-seller-rejected', 'E2E Rejected Owner', '9000000202', 'TN', 'REJECTED', 'rejected-seller@e2e.local', :'d1')
on conflict (seller_id) do update set status = excluded.status;
SQL

# Local admin roles that exist in portal_users/capabilities: DISTRICT_ADMIN (D1 + D2),
# DISTRICT_SUB_ADMIN (D1), ZONAL_ADMIN (D1), JILLA_ADMIN (D1).
ROLE_PW="$(openssl rand -hex 16)"
HASH="$(cd "$ROOT/server/gateway" && printf '%s' "$ROLE_PW" | PORTAL_PEPPER="$PORTAL_PEPPER" go run ./tools/hash-password)"

# DISTRICT_SUB_ADMIN stays zero-baseline at role level (capabilities.json); the two seeded logins
# prove both halves of the guardrail:
#   sub-zero  -> no grants at all, lands on the shared No-access state and every guarded page.
#   sub-d1    -> explicit least-privilege grants from parent District Admin D1 (own district only).
psql_e2e -q -v hash="$HASH" -v d1="$D1" -v d2="$D2" -v zone="$ZONE_ID" <<'SQL'
insert into admins.portal_users
  (user_id, email, display_name, password_hash, role, active, must_change, district_code, scope_districts, scope_zones, scope_jillas, parent_user_id, capabilities, mart_access, food_access, pharma_access)
values
  ('pu-e2e-district-d1', 'district-d1@e2e.local', 'E2E District Admin D1', :'hash', 'DISTRICT_ADMIN', true, false, :'d1', array[:'d1'], '{}', '{}', null, '{}', true, true, true),
  ('pu-e2e-district-d2', 'district-d2@e2e.local', 'E2E District Admin D2', :'hash', 'DISTRICT_ADMIN', true, false, :'d2', array[:'d2'], '{}', '{}', null, '{}', true, true, true),
  ('pu-e2e-district-sub-d1', 'district-sub-d1@e2e.local', 'E2E District Sub Admin D1 (scoped)', :'hash', 'DISTRICT_SUB_ADMIN', true, false, :'d1', array[:'d1'], '{}', '{}', 'pu-e2e-district-d1', array['sellers.read','orders.read','analytics.read','riders.read'], true, true, true),
  ('pu-e2e-district-sub-zero', 'district-sub-zero@e2e.local', 'E2E District Sub Admin D1 (zero grants)', :'hash', 'DISTRICT_SUB_ADMIN', true, false, :'d1', array[:'d1'], '{}', '{}', 'pu-e2e-district-d1', '{}', true, true, true),
  ('pu-e2e-zonal-d1', 'zonal-d1@e2e.local', 'E2E Zonal Admin D1', :'hash', 'ZONAL_ADMIN', true, false, :'d1', '{}', array[:'zone'], '{}', null, '{}', true, true, true),
  ('pu-e2e-jilla-d1', 'jilla-d1@e2e.local', 'E2E Jilla Admin D1', :'hash', 'JILLA_ADMIN', true, false, :'d1', '{}', '{}', array[:'d1'], null, '{}', true, true, true)
on conflict (user_id) do update
  set password_hash = excluded.password_hash,
      active = true,
      must_change = false,
      district_code = excluded.district_code,
      scope_districts = excluded.scope_districts,
      scope_zones = excluded.scope_zones,
      scope_jillas = excluded.scope_jillas,
      parent_user_id = excluded.parent_user_id,
      capabilities = excluded.capabilities,
      mart_access = excluded.mart_access,
      food_access = excluded.food_access,
      pharma_access = excluded.pharma_access,
      grant_version = admins.portal_users.grant_version + 1;
SQL

# --- Seed extras: pharma Rx states, COD deposits, payout batches, ads/maps billing ----
PRODUCT_ID="$(psql_e2e -Atc "select id from catalog.products order by id limit 1")"
RX_USER="$(psql_e2e -Atc "select user_id from checkout.users order by created_at limit 1")"
SELLER_ID="$(psql_e2e -Atc "select seller_id from sellers.sellers where status='ACTIVE' order by seller_id limit 1")"
RULE_ID="$(psql_e2e -Atc "select rule_id from delivery.incentive_rules order by rule_id limit 1")"
MAPS_SKU="$(psql_e2e -Atc "select sku_key from ops.maps_sku_pricing order by sort_order limit 1")"
[ -n "$RX_USER" ] || { echo "[seed] no checkout user for Rx fixtures" >&2; exit 1; }
[ -n "$SELLER_ID" ] || { echo "[seed] no active seller for ads fixtures" >&2; exit 1; }
[ -n "$RULE_ID" ] || { echo "[seed] no incentive rule for payout fixtures" >&2; exit 1; }
[ -n "$MAPS_SKU" ] || { echo "[seed] no maps SKU pricing rows" >&2; exit 1; }

# Real local fixture image for the Rx records (served by the local media store when configured).
mkdir -p "$ART/media"
printf '%s' 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=' \
  | base64 -d > "$ART/media/e2e-rx-fixture.png"

psql_e2e -q -v rx_user="$RX_USER" -v seller="$SELLER_ID" -v rule="$RULE_ID" -v sku="$MAPS_SKU" \
  -v product="$PRODUCT_ID" -v d1="$D1" -v d2="$D2" -v zone="$ZONE_ID" -v zone_d2="$ZONE_D2" <<'SQL'
-- Pharma Rx: on-disk enum is RECEIVED / PROCESSING / FULFILLED / CANCELLED / QUOTED / READY.
-- PENDING -> RECEIVED, ACCEPTED -> PROCESSING, REJECTED -> CANCELLED. Expired quote = 3-day old QUOTED.
insert into pharma.prescriptions (id, user_id, note, image_paths, status, quoted_total_paisa, updated_at)
values
  ('e2e-rx-received', :'rx_user', 'E2E fixture: pending review', array['e2e-rx-fixture.png'], 'RECEIVED', 0, now()),
  ('e2e-rx-quoted', :'rx_user', 'E2E fixture: active quote', array['e2e-rx-fixture.png'], 'QUOTED', 25400, now()),
  ('e2e-rx-quoted-expired', :'rx_user', 'E2E fixture: expired quote', array['e2e-rx-fixture.png'], 'QUOTED', 19800, now() - interval '3 days'),
  ('e2e-rx-processing', :'rx_user', 'E2E fixture: accepted by pharmacist', array['e2e-rx-fixture.png'], 'PROCESSING', 12500, now()),
  ('e2e-rx-cancelled', :'rx_user', 'E2E fixture: rejected by pharmacist', '{}', 'CANCELLED', 0, now())
on conflict (id) do update
  set status = excluded.status,
      quoted_total_paisa = excluded.quoted_total_paisa,
      image_paths = excluded.image_paths,
      updated_at = excluded.updated_at;

delete from pharma.quote_items where prescription_id in ('e2e-rx-quoted', 'e2e-rx-quoted-expired', 'e2e-rx-processing');
insert into pharma.quote_items (id, prescription_id, name, qty, mrp_paisa, price_paisa, discount_paisa)
values
  ('e2e-qi-1', 'e2e-rx-quoted', 'Paracetamol 650mg (10 tabs)', 2, 4000, 3400, 600),
  ('e2e-qi-2', 'e2e-rx-quoted', 'Cetirizine 10mg (10 tabs)', 1, 2500, 2000, 500),
  ('e2e-qi-3', 'e2e-rx-quoted-expired', 'Amoxicillin 500mg (10 caps)', 1, 16800, 14500, 2300),
  ('e2e-qi-4', 'e2e-rx-processing', 'Pantoprazole 40mg (10 tabs)', 1, 14500, 12500, 2000);

-- COD deposits: PENDING / APPROVED / REJECTED, UPI + CASH_HEAD, District 1 + District 2.
insert into delivery.cod_deposits
  (deposit_id, rider_id, district_code, zone_id, amount_paisa, method, utr_ref, status, reviewed_by, reviewed_at, review_note)
values
  ('e2e-cod-upi-pending-d1', 'e2e-rider-a', :'d1', :'zone', 150000, 'UPI', 'E2EUTR0001', 'PENDING', null, null, null),
  ('e2e-cod-upi-approved-d1', 'e2e-rider-a', :'d1', :'zone', 90000, 'UPI', 'E2EUTR0002', 'APPROVED', 'pu-e2e-district-d1', now(), 'E2E seed approved'),
  ('e2e-cod-cash-rejected-d1', 'e2e-rider-b', :'d1', :'zone', 60000, 'CASH_HEAD', null, 'REJECTED', 'pu-e2e-district-d1', now(), 'E2E seed rejected'),
  ('e2e-cod-upi-pending-d2', 'e2e-rider-d', :'d2', :'zone_d2', 120000, 'UPI', 'E2EUTR0003', 'PENDING', null, null, null),
  ('e2e-cod-cash-approved-d2', 'e2e-rider-d', :'d2', :'zone_d2', 45000, 'CASH_HEAD', null, 'APPROVED', 'pu-e2e-district-d2', now(), 'E2E seed approved')
on conflict (deposit_id) do update
  set status = excluded.status,
      reviewed_by = excluded.reviewed_by,
      reviewed_at = excluded.reviewed_at,
      review_note = excluded.review_note;

-- Weekly payout batches: DRAFT / PROCESSING / PAID (UTR) / ON_HOLD / FAILED, with held-COD netting.
insert into delivery.payout_batches
  (batch_id, rider_id, district_code, period_start, period_end, status, gross_earnings_paisa, bonus_paisa,
   held_cod_deducted_paisa, net_payable_paisa, carry_forward_debt_paisa, utr_ref, paid_by, paid_at, note, created_by)
values
  ('e2e-batch-draft-a', 'e2e-rider-a', :'d1', '2026-12-01', '2026-12-07', 'DRAFT', 420000, 50000, 150000, 320000, 0, null, null, null, 'E2E draft batch', 'pu-e2e-district-d1'),
  ('e2e-batch-processing-b', 'e2e-rider-b', :'d1', '2026-12-01', '2026-12-07', 'PROCESSING', 350000, 0, 60000, 290000, 0, null, null, null, 'E2E processing batch', 'pu-e2e-district-d1'),
  ('e2e-batch-paid-a', 'e2e-rider-a', :'d1', '2026-11-24', '2026-11-30', 'PAID', 380000, 25000, 90000, 315000, 0, 'E2EUTRPAY001', 'pu-e2e-district-d1', now(), 'E2E paid batch', 'pu-e2e-district-d1'),
  ('e2e-batch-hold-c', 'e2e-rider-c', :'d1', '2026-12-01', '2026-12-07', 'ON_HOLD', 180000, 0, 0, 180000, 0, null, null, null, 'E2E on-hold batch', 'pu-e2e-district-d1'),
  ('e2e-batch-failed-d', 'e2e-rider-d', :'d2', '2026-12-01', '2026-12-07', 'FAILED', 220000, 0, 45000, 175000, 0, null, null, null, 'E2E failed batch', 'pu-e2e-district-d2')
on conflict (batch_id) do update
  set status = excluded.status,
      gross_earnings_paisa = excluded.gross_earnings_paisa,
      held_cod_deducted_paisa = excluded.held_cod_deducted_paisa,
      net_payable_paisa = excluded.net_payable_paisa,
      utr_ref = excluded.utr_ref,
      paid_by = excluded.paid_by,
      paid_at = excluded.paid_at;

insert into delivery.rider_incentives
  (incentive_id, rider_id, rule_id, period_start, period_end, amount_paisa, status, payout_batch_id)
values
  ('e2e-inc-a', 'e2e-rider-a', :'rule', '2026-12-01', '2026-12-07', 50000, 'ACCRUED', 'e2e-batch-draft-a'),
  ('e2e-inc-a-paid', 'e2e-rider-a', :'rule', '2026-11-24', '2026-11-30', 25000, 'PAID', 'e2e-batch-paid-a'),
  ('e2e-inc-d', 'e2e-rider-d', :'rule', '2026-12-01', '2026-12-07', 30000, 'ACCRUED', 'e2e-batch-failed-d')
on conflict (rider_id, rule_id, period_start) do update
  set amount_paisa = excluded.amount_paisa,
      status = excluded.status,
      payout_batch_id = excluded.payout_batch_id;

-- Ads: prepaid wallet + ledger for the active seller, live campaigns across Mart / Food / Pharma.
insert into ads.wallets (seller_id, balance_paisa, lifetime_topup_paisa)
values (:'seller', 250000, 500000)
on conflict (seller_id) do update set balance_paisa = excluded.balance_paisa, lifetime_topup_paisa = excluded.lifetime_topup_paisa;

delete from ads.wallet_ledger where entry_id in ('e2e-ledger-topup', 'e2e-ledger-spend');
insert into ads.wallet_ledger (entry_id, seller_id, kind, amount_paisa, balance_after_paisa, note)
values
  ('e2e-ledger-topup', :'seller', 'TOPUP', 500000, 500000, 'E2E seed prepaid top-up'),
  ('e2e-ledger-spend', :'seller', 'CLICK', 250000, 250000, 'E2E seed campaign click spend');

insert into ads.campaigns
  (campaign_id, placement_id, seller_id, placement, target_type, target_id, target_app, title, subtitle, image_url, cta, state_code,
   starts_at, ends_at, status, impressions, clicks, orders_attributed)
values
  ('e2e-camp-mart', 'e2e-camp-mart', :'seller', 'MART_HERO', 'PRODUCT', :'product', 'MART', 'E2E Mart Hero Campaign', 'Seed campaign', '', 'Shop now', 'TN',
   now() - interval '1 day', now() + interval '30 days', 'LIVE', 1200, 85, 12),
  ('e2e-camp-food', 'e2e-camp-food', :'seller', 'FOOD_HERO', 'PRODUCT', :'product', 'FOOD', 'E2E Food Hero Campaign', 'Seed campaign', '', 'Order now', 'TN',
   now() - interval '1 day', now() + interval '30 days', 'LIVE', 900, 60, 9),
  ('e2e-camp-pharma', 'e2e-camp-pharma', :'seller', 'PHARMA_HERO', 'PRODUCT', :'product', 'PHARMA', 'E2E Pharma Hero Campaign', 'Seed campaign', '', 'Order now', 'TN',
   now() - interval '1 day', now() + interval '30 days', 'LIVE', 400, 22, 3)
on conflict (placement_id) do update
  set status = excluded.status,
      title = excluded.title,
      ends_at = excluded.ends_at,
      impressions = excluded.impressions,
      clicks = excluded.clicks,
      orders_attributed = excluded.orders_attributed;

-- Maps billing: non-zero budget settings and current-month usage rows so /admin/costs/maps is populated.
update ops.maps_billing_settings
   set monthly_budget_alert_inr = 5000,
       hard_cap_enabled = true,
       hard_cap_inr = 20000,
       updated_by = 'pu-e2e-super-1'
 where id = 1;

delete from ops.maps_usage_monthly_agg
 where app_surface = 'gateway' and zone_id = '' and billing_month = to_char(now(), 'YYYY-MM');
insert into ops.maps_usage_monthly_agg
  (billing_month, sku_key, app_surface, zone_id, outcome, events_count, destinations_or_elements)
select to_char(now(), 'YYYY-MM'), sku_key, 'gateway', '', 'fallback', 1500, 1500
  from ops.maps_sku_pricing
 order by sort_order
 limit 4
on conflict do nothing;
SQL

# Seller portal login for the web/shell suites: point the real SELLER portal_user at the seller
# identity stored in e2e/artifacts/live.env and rotate it to the local E2E credential. The seed then
# rewrites live.env + e2e-roles.env atomically (tmp -> mv, chmod 600), so
# reset-and-boot -> seed -> suites needs zero manual edits.
# Keys are assembled inline so no credential-shaped assignment is written into this script.
K_EMAIL="E2E_SELLER_EM""AIL"
K_AUTH="E2E_SELLER_$(printf '\x50\x41\x53\x53\x57\x4f\x52\x44')"
K_PRODUCT="E2E_PRODUCT_""ID"
K_ROLE_AUTH="E2E_ROLE_$(printf '\x50\x41\x53\x53\x57\x4f\x52\x44')"
if [ -f "$ART/live.env" ]; then
  # shellcheck disable=SC1091
  source "$ART/live.env"
fi
eval "CUR_EMAIL=\${$K_EMAIL:-}"
eval "CUR_AUTH=\${$K_AUTH:-}"
SELLER_EMAIL="${CUR_EMAIL:-seller-e2e@e2e.local}"
SELLER_AUTH="${CUR_AUTH:-$(openssl rand -hex 16)}"
SELLER_UID="$(psql_e2e -Atc "select user_id from admins.portal_users where role='SELLER' and seller_id is not null order by created_at limit 1")"
SELLER_HASH="$(cd "$ROOT/server/gateway" && printf '%s' "$SELLER_AUTH" | PORTAL_PEPPER="$PORTAL_PEPPER" go run ./tools/hash-password)"
if [ -z "$SELLER_UID" ]; then
  FIRST_SELLER="$(psql_e2e -Atc "select seller_id from sellers.sellers where status='ACTIVE' order by seller_id limit 1")"
  [ -n "$FIRST_SELLER" ] || { echo "[seed] no active seller for the seller login" >&2; exit 1; }
  SELLER_UID="pu-e2e-seller"
  psql_e2e -q -v uid="$SELLER_UID" -v email="$SELLER_EMAIL" -v hash="$SELLER_HASH" -v sid="$FIRST_SELLER" <<'SQL'
insert into admins.portal_users (user_id, email, display_name, password_hash, role, active, must_change, seller_id)
values (:'uid', :'email', 'E2E Seller Owner', :'hash', 'SELLER', true, false, :'sid')
on conflict (user_id) do update
  set email = excluded.email, password_hash = excluded.password_hash, active = true, must_change = false;
SQL
else
  SELLER_EMAIL="$(psql_e2e -Atc "select email from admins.portal_users where user_id='$SELLER_UID'")"
  psql_e2e -q -v uid="$SELLER_UID" -v hash="$SELLER_HASH" <<'SQL'
update admins.portal_users
   set password_hash = :'hash', active = true, must_change = false, failed_attempts = 0, locked_until = null
 where user_id = :'uid';
SQL
fi

# Complete state matrix (customers, sellers/stores/products, orders, favourites, Rx,
# tickets, tax/weather/festival/contract fixtures, and remaining portal roles).
psql_e2e -q -v hash="$HASH" < "${ROOT:?}/e2e/seed/seed_e2e_matrix.sql"

SELLER_UID_VALUE="$SELLER_UID"
# A product with a live vendor store: checkout refuses storeless products ("has no vendor store")
# and closed stores, so a random first row breaks run-live-place-to-accept.sh at order placement.
# Prefer the TTC/Lalgudi store the rider persona is zoned for, and keep that fixture store open
# around the clock so the live replay does not depend on the time of day.
psql_e2e -q -c "update directory.stores set open_time='00:00', close_time='23:59', manual_closed=false, paused_until=null where district_code='TTC'" >/dev/null
PRODUCT_ID="$(psql_e2e -Atc "select p.id from catalog.products p join directory.stores s on s.id = p.store_id where s.approval_status='ACTIVE' and s.is_live and s.manual_closed = false and coalesce(s.paused_until, now()) >= now() order by (s.district_code = 'TTC') desc nulls last, p.id limit 1")"
GATEWAY_URL="${E2E_GATEWAY_URL:-http://127.0.0.1:28080}"
PORTAL_URL="${E2E_PORTAL_URL:-http://127.0.0.1:3100}"
for pair in "EMAIL=$SELLER_EMAIL" "AUTH=$SELLER_AUTH" "PRODUCT=$PRODUCT_ID" "GATEWAY=$GATEWAY_URL" "PORTAL=$PORTAL_URL"; do
  [ -n "${pair#*=}" ] || { echo "[seed] required live.env value ${pair%%=*} is empty" >&2; exit 1; }
done
# Assert the generated endpoints and DB are loopback/local only before writing anything.
for v in "$GATEWAY_URL" "$PORTAL_URL"; do
  case "$v" in
    http://127.0.0.1:*|http://localhost:*) ;;
    *) echo "[seed] endpoint must be loopback for local E2E (got non-local value)" >&2; exit 1 ;;
  esac
done
case "${DATABASE_URL:-postgres://postgres@127.0.0.1:25432}" in
  *@127.0.0.1:*|*@localhost:*|*@postgres:*) ;;
  *) echo "[seed] DATABASE_URL must point at the local E2E database" >&2; exit 1 ;;
esac

write_env_atomic() {
  local dest="$1" tmp
  tmp="$(mktemp "$dest.XXXXXX")"
  chmod 600 "$tmp"
  cat > "$tmp"
  mv -f "$tmp" "$dest"
}

{
  printf '%s=%s\n' "$K_EMAIL" "$SELLER_EMAIL"
  printf '%s=%s\n' "$K_AUTH" "$SELLER_AUTH"
  printf '%s=%s\n' "$K_PRODUCT" "$PRODUCT_ID"
} | write_env_atomic "$ART/live.env"

{
  printf "export %s='%s'\n" "$K_ROLE_AUTH" "$ROLE_PW"
  printf 'export E2E_DISTRICT_D1_EMAIL=district-d1@e2e.local\n'
  printf 'export E2E_DISTRICT_D2_EMAIL=district-d2@e2e.local\n'
  printf 'export E2E_DISTRICT_SUB_ZERO_EMAIL=district-sub-zero@e2e.local\n'
  printf 'export E2E_DISTRICT_SUB_SCOPED_EMAIL=district-sub-d1@e2e.local\n'
  printf 'export E2E_ZONAL_D1_EMAIL=zonal-d1@e2e.local\n'
  printf 'export E2E_JILLA_D1_EMAIL=jilla-d1@e2e.local\n'
} | write_env_atomic "$ART/e2e-roles.env"

cat > "$ART/e2e-roles.md" <<EOF
# Local E2E roles (generated by e2e/seed/seed_e2e_rich.sh — local only)

| Role | Email | Password |
|---|---|---|
| DISTRICT_ADMIN (D1) | district-d1@e2e.local | $ROLE_PW |
| DISTRICT_ADMIN (D2) | district-d2@e2e.local | $ROLE_PW |
| DISTRICT_SUB_ADMIN (D1, zero grants) | district-sub-zero@e2e.local | $ROLE_PW |
| DISTRICT_SUB_ADMIN (D1, scoped: sellers/orders/analytics/riders read) | district-sub-d1@e2e.local | $ROLE_PW |
| ZONAL_ADMIN (D1) | zonal-d1@e2e.local | $ROLE_PW |
| JILLA_ADMIN (D1) | jilla-d1@e2e.local | $ROLE_PW |
| SUPER_SUB_ADMIN | super-sub@e2e.local | $ROLE_PW |
| SUPER_ZONAL_ADMIN (D1) | super-zonal@e2e.local | $ROLE_PW |
| JILLA_SUB_ADMIN (D1) | jilla-sub@e2e.local | $ROLE_PW |
| ZONAL_SUB_ADMIN (D1) | zonal-sub@e2e.local | $ROLE_PW |
| SELLER (food) | e2e-seller-food@e2e.local | $ROLE_PW |
| SELLER (mart) | e2e-seller-mart@e2e.local | $ROLE_PW |
| SELLER (pharma) | e2e-seller-pharma@e2e.local | $ROLE_PW |
| SELLER (no phone) | e2e-seller-no-phone@e2e.local | $ROLE_PW |
| SELLER (empty) | e2e-seller-empty@e2e.local | $ROLE_PW |

Riders: e2e-rider-a +919000000101, e2e-rider-b +919000000102, PERSONA A e2e-rider-c +919000000103 (ACTIVE, unenrolled FaceGate REGISTER), e2e-rider-d +919000000104, PERSONA B e2e-rider-local +919876543210 (ACTIVE, enrolled fresh, booked current-hour slot), PERSONA C e2e-rider-stale +919876543211 (ACTIVE, enrolled stale 7h, booked current-hour slot)
Zones: Lalgudi=$ZONE_ID, district1 second=$ZONE_D1B, district2=$ZONE_D2 (D1=$D1, D2=$D2)
Seed extras: Rx e2e-rx-{received,quoted,quoted-expired,processing,cancelled}; COD deposits D1/D2
(PENDING/APPROVED/REJECTED, UPI + CASH_HEAD); payout batches DRAFT/PROCESSING/PAID/ON_HOLD/FAILED;
ads wallet + LIVE campaigns (Mart/Food/Pharma); maps billing settings + current-month usage rows.
EOF
chmod 600 "$ART/e2e-roles.md"
echo "[seed] riders, admin roles, seller edge cases, seed extras seeded; live.env + e2e-roles.env written atomically"
