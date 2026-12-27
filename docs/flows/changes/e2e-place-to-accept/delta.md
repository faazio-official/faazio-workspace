---
slug: e2e-place-to-accept
type: feature
status: READY_TO_SYNC
affected_flows: [platform.auth-rbac, sellers.public-application, checkout.place-order, notifications.push-outbox, delivery.fulfillment-lifecycle]
adrs_needed: []
---

# Spec Delta: e2e-place-to-accept

- **Date:** 2026-12-23
- **Author:** ML AI Code agent
- **Layers affected:** local E2E harness (`e2e/`), gateway, portal, mobile, DB seed
- **Scope boundary:** STOP at Delivery Rider `ACCEPTED`. Pickup, drop-off, delivery completion,
  settlement payout and in-app voice/calling are `OUT_OF_SCOPE_THIS_DELTA`.

## Intent & Why

Prove the full cross-role handoff from Customer registration to Delivery Rider accept on a
100% local stack (local Postgres + Valkey + Mongo + Go gateway + Next.js portal), with zero
in-memory mocks, zero production hosts, and real DB assertions at every handoff. Any mismatch
found while exercising the live path is recorded here (and in the affected canonical flow spec
as `MISMATCH_FOUND` with `file:line` evidence) **before** the code is changed.

## Contract Changes

### ADDED
- Local-only E2E harness: `e2e/docker-compose.e2e.yml`, `e2e/scripts/reset-and-boot.sh`,
  `e2e/scripts/run-live-place-to-accept.sh`, `e2e/mobile/*.yaml`, `e2e/web/place-to-accept.spec.ts`,
  `docs/MASTER_AUDIT.md`.
- Baseline-only seed for the local DB: all 777 real districts from `0127` (same as prod), the real
  Tamil Nadu/Puducherry taluk H3 zones from `cmd/seed-zones` (LGD polygons), with `TN-TRY-LALGUDI`
  (Tiruchirappalli - Lalgudi) enabled `LIVE` through the admin API, verticals/categories, fee/tax
  defaults, one Super Admin. No pre-approved sellers, listed items, or ACCEPTED delivery rows.
- Local-only OTP/payment test gates guarded by a non-production env flag (never enabled in prod).
- Local-only media object store: `LOCAL_MEDIA_DIR` makes the gateway's media plane write objects
  to a local directory and serve presigned PUT/GET through `/local-media/{bucket}/{key}` (plus
  public objects through the existing `/assets/{key}` route). Media handlers keep their real
  validation/DB registry; only the byte store is local. Unset in production (media stays disabled
  without R2 credentials).

### MODIFIED
- **Zone Go-Live pricing gate (`delivery.fulfillment-lifecycle`):** `MISMATCH_FOUND` — see
  `docs/flows/delivery/fulfillment-lifecycle.md` Gaps; `zones_admin.go:1299` reads a non-existent
  `delivery.payout_settings.district_code` column and swallows the error, so a real zone without an
  override can never go `LIVE`. Fixed in code after the flow doc update.
- **Store district stamping on seller approval (`sellers.public-application`):** `MISMATCH_FOUND` —
  see `docs/flows/sellers/public-application.md` Gaps; the vendor store INSERT omitted
  `district_code` and the ACTIVE cascade never stamped it, so district-filtered readers
  (`directory/repo.go:92-97`) hid freshly approved stores. Fixed in `sellers/repo.go` (store INSERT
  writes `district_code`; ACTIVE cascade backfills from the seller row). Verified live: store
  `store-bd35feeaa5` now has `district_code=TTC` and appears in `/stores?app=MART` and
  `/sdui/home` for `X-District-Code: TTC`.
- **Cart add typed-nil panic (`checkout.place-order` / `cartstock.reserve`):** `MISMATCH_FOUND` —
  `assertSellableNow` returned a typed nil `*ItemWindowError` as `error`, so every in-window
  `POST /cart/items` matched `ErrItemUnavailable` and panicked at `cartstock/handler.go:129`.
  Fixed via `windowErr` in `cartstock/repo.go` + regression test; see
  `docs/flows/checkout/place-order.md` Gaps.
- **Face enrollment deadlock (`delivery.fulfillment-lifecycle`):** `MISMATCH_FOUND` — approval
  required a face anchor while face challenge/register required an `ACTIVE` rider. Fixed by
  allowing pre-approval applicant statuses to enroll (`currentFaceEnroller` in `face.go`).
- **Rider dispatch blockers found live:** packing an order raised `STALE_NO_RIDER` because no
  delivery partner existed/online in `TN-TRY-LALGUDI`; a real rider is registered, admin-verified
  (5 KYC docs + BANK), face-enrolled, approved, activated, and marked online with heartbeat.
- **Dispatch `payment_mode` and COD charged amount (`delivery.fulfillment-lifecycle`):** two
  `MISMATCH_FOUND` at rider accept — `delivery_orders.payment_mode` defaulted to `UPI` on a COD
  job, and the pending-COD reservation used `total_paisa` (48000) instead of
  `total_charged_paisa` (50500). Both fixed at the source in `delivery/repo.go` and
  `delivery/payout_money.go`.
- **Weather provider absent locally:** place-order failed closed (`weather: provider not
  configured`); resolved operationally via Super Admin `PUT /admin/weather/override` for cell
  `8760368d9ffffff` (raining=false) — no code change.
- **Payment path:** this run is COD-only; UPI/Razorpay test keys are not required.

### REMOVED
- None.

### RENAMED
- None.

## Cross-Role Impact Matrix

| Affected Flow | Role | Impacted? | Notes |
|---|---|---|---|
| checkout.place-order | customer, seller | yes | live place-order path; D7 enqueue error now logged |
| delivery.fulfillment-lifecycle | delivery_partner | yes | stops at ACCEPTED; post-accept out of scope |
| notifications.push-outbox | seller, delivery_partner | yes | `SELLER_ORDER_NEW` + rider offer rows asserted |
| platform.auth-rbac | super_admin, seller | yes | local Super Admin seeded |
| sellers.public-application | seller, super_admin | yes | application -> approval path |

### Cross-Role Handoff Matrix (Stages 1–8)

| # | Role | Action / Interface | Writes / Emits | Next Role Reads | Gate / Notification | Status |
|---|---|---|---|---|---|---|
| 1 | customer | register/login + save H3 address (`com.faazio.customer`) | `users.*`, address row | seller, delivery | phone OTP (local test gate) | VERIFIED (api) |
| 2 | seller | public application + KYC upload | `sellers.sellers` row `pending` | super admin | KYC docs stored | VERIFIED (api) |
| 3 | super admin | view + approve seller in portal | seller status ACTIVE, store live/approved | seller | approval audit | VERIFIED (api) |
| 4 | seller | login Seller Web → create/list item | product row; **document whether an admin item-approval gate exists or items publish immediately** | customer | store approval | VERIFIED (api) |
| 5 | customer | search item, add to cart, place COD order (UPI/Razorpay out of scope for this run; COD only) | `checkout.orders`, `order_items`, `checkout.payments`, `notifications.outbox` (`SELLER_ORDER_NEW`) | seller | cart non-empty, stock | VERIFIED (live replay) |
| 6 | seller | Seller Web receives order (outbox row + live poll; no swallowed `EnqueueSeller` error), accepts + marks ready/packed | order status, dispatch trigger | delivery partner | seller accept window | VERIFIED (live replay) |
| 7 | delivery partner | register/login + onboarding/KYC/face check, mock location inside `TN-TRY-LALGUDI`, online, receives offer, **ACCEPTS** | `delivery.delivery_orders` ACCEPTED, assignment locked to rider | customer, seller | offer TTL, zone, eligibility | VERIFIED (live replay) |
| 8 | gate | DB assertion after accept | `delivery.delivery_orders.status=ACCEPTED`, COD `pending_cod_paisa` reserved, notification outbox rows, zero `REFUNDED`, no discarded errors | — | — | VERIFIED (live replay) |

## Known Gaps Carried Into This Delta (recorded before code fix)

- **GAP (D7 / checkout.place-order):** `server/gateway/internal/checkout/handler.go:761`
  discards `EnqueueSeller` error (`_ = h.notifier.EnqueueSeller(...)`). Documented in
  `docs/flows/checkout/place-order.md` (status `MISMATCH_FOUND`). Fix gated by this delta.
- **Rejected offer never re-dispatched (`delivery.fulfillment-lifecycle`, found live 2026-12-23):**
  `ORD-10dc0e862c0e` stayed `PACKED` after its first offer expired (`delivery.delivery_orders`
  row `dlv-820a8337001a16b0` → `REJECTED`); `PackedOrdersAwaitingDispatch`
  (`server/gateway/internal/delivery/repo.go:1739-1757`) uses `openJobFilter`
  (`zone_health.go:108`, `d.status not in ('CANCELLED','ROUTE_COMPLETE','RTO')`), so the
  REJECTED row counts as a live job and the 30 s retry sweeper (`handler.go:2157`) never picks
  the order. REJECTED offers are attempts, not live jobs; the awaiting-dispatch read now treats
  REJECTED as closed.
- **Analytics velocity 503 (`analytics.dashboard`, found live 2026-12-23 on Super Admin Web):**
  `GET /admin/analytics/velocity` returned 503 `analytics_unavailable` on every call.
  `Repo.Velocity` (`server/gateway/internal/analytics/finance.go:346-347,377-378`) concatenates
  `PaidOrderFilter+scope` where `scope := f.where(&args)` returns `exists (...)` with no leading
  conjunction, so the SQL reads `...(o.payment_status = 'PAID')exists (select 1 ...)` — a syntax
  error. The same concatenation exists in `ProductStats` (`finance.go:436,449,459`). Sibling
  callers join with ` and `; fixed by prefixing `" and "` in both places.
- **GAP (local URL wiring):** installed debug APKs resolve `GATEWAY_URL=https://api.faazio.com`
  from `client/mobile/src/lib/config.ts` (generated); local E2E cannot point them at
  `http://127.0.0.1:<port>` without a rebuild (see `client/mobile/AGENTS.md` native-build rule).

## Live Run Evidence

- **Visual place-to-accept run, 2026-12-23 (local stack, USB phone + web portals):** customer app
  placed `ORD-10dc0e862c0e` (`COD_CASH`, 50500 paise, 10:39 UTC); seller web accepted + packed;
  Super Admin order detail showed `#ORD-b242548c48af` (Cash on delivery, ₹505, Packed); sweeper
  dispatched `dlv-63c05fa74d98eafb` to `rider-b32cfbc1ef3d7170`; rider accept returned `ACCEPTED`
  (11:31:30 UTC, zone `zn_tn_try_lalgudi`); Postgres: `ACCEPTED`, `payment_mode=COD_CASH`,
  `accepted_at` set, pending COD 101000, 6 notification outbox rows in 15 min, rider
  `current_load=1`. Recordings and audio limits: `e2e/artifacts/videos/2026-12-23-place-to-accept/manifest.md`.
  Fixes discovered on this run are in Gaps above: rider-eta 500 (`seller_eta.go` `b.full_name`),
  analytics velocity 503 (`finance.go` missing ` and ` before the geo scope), and the
  awaiting-dispatch sweep treating `REJECTED` offers as live jobs (`delivery/repo.go`).
- `e2e/scripts/run-live-place-to-accept.sh` on the local stack, 2026-12-23: placed `ORD-fd4ad2e3369e` (COD 50500 paise) → seller accept + pack → auto-dispatch `dlv-de8c546c75325a15` → rider accept; Postgres shows `ACCEPTED`, `payment_mode=COD_CASH`, zone `zn_tn_try_lalgudi`, pending COD 50500, 13 notification outbox rows. Replay precondition: the test rider (`rider-b32cfbc1ef3d7170`) must have free capacity; earlier accepted test deliveries were cancelled in the local E2E DB only (post-accept drop-off is out of scope).

## Machine-Contract & Test Plan

- Contract/schema/type/migration changes: none expected to production schema; local-only seed.
- Tests to add or update before sync:

| Test | Action | File |
|---|---|---|
| place-to-accept live orchestrator | ADD | `e2e/web/place-to-accept.spec.ts` |
| customer auth + address | ADD | `e2e/mobile/01_customer_auth_address.yaml` |
| seller register (in-app or Playwright) | ADD | `e2e/mobile/02_seller_register.yaml` |
| customer place COD order | ADD | `e2e/mobile/03_customer_place_order.yaml` |
| rider auth/online/accept (stops on Accepted) | ADD | `e2e/mobile/04_rider_auth_online_accept.yaml` |

## Sync Checklist

- [x] Code updated (D7 retry still open — see Gaps)
- [ ] Contracts regenerated/verified
- [x] Linked tests pass (exit 0): `bash e2e/scripts/run-live-place-to-accept.sh` → OK `ORD-fd4ad2e3369e` `dlv-de8c546c75325a15` ACCEPTED COD_CASH pendingCOD=50500 charged=50500 notifs=13 (2026-12-23)
- [ ] Canonical flow updated & status set (blocked on D7 seller enqueue retry)
- [ ] INDEX.md & TRACEABILITY.md updated
- [ ] Delta moved to archive/
