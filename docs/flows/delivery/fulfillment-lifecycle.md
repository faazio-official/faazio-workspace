---
id: delivery.fulfillment-lifecycle
title: Delivery partner accepts, picks up, and handovers an order
domain: delivery
tier: spine
status: VERIFIED
evidence: VERIFIED_RUNTIME
roles: [delivery_partner, seller, customer]
entities: [delivery.delivery_orders, delivery.delivery_stops, delivery.delivery_payouts, checkout.orders]
statuses_events: [ACCEPTED, PICKED_UP, OUT_FOR_DELIVERY, DELIVERED, RTO]
contracts:
  - server/gateway/internal/delivery/handler.go
  - server/gateway/internal/delivery/repo.go
  - server/gateway/internal/delivery/parity_gate.go
  - server/gateway/internal/delivery/parity_money.go
  - server/gateway/internal/delivery/slots_meta.go
  - server/supabase/migrations/0194_delivery_pickup_otp_rto.sql
  - server/supabase/migrations/0269_delivery_partner_parity.sql
source_globs:
  - server/gateway/internal/delivery/*.go
tests:
  - server/gateway/internal/delivery/dispatch_test.go
  - server/gateway/internal/delivery/offer_window_test.go
  - server/gateway/internal/delivery/handover_integration_test.go
  - server/gateway/internal/delivery/payout_test.go
  - server/gateway/internal/delivery/parity_test.go
  - server/gateway/internal/delivery/lifecycle_hardening_test.go
adrs: []
last_reviewed: 2026-12-24
---

# Delivery partner accepts, picks up, and handovers an order

## Purpose & Scope

End-to-end rider fulfillment: offer/accept, pickup verification, in-transit stops, customer
handover OTP, proof of drop, RTO, and payout accrual. Out of scope: order pricing and refunds.

## Preconditions & Permissions (RBAC / Auth / Scoping)

- Rider must be authenticated, available, and in the order's zone; routes live under
  `/delivery/...` with `auth.Require`.
- Customer handover code is sent only to the customer of the order, never returned to the rider.

## Intended Contract

- **Given** a dispatched order offer, **When** the rider accepts via
  `POST /delivery/{orderId}/accept`, **Then** the assignment is locked to that rider so a second
  rider cannot also accept it (offer window enforced).
- **Invariant:** pickup verification and customer handover require the correct OTP; resend
  re-mints the customer handover code and is the only resend path.
- **Invariant:** status/stops advance only in valid order; RTO is an explicit branch, not a
  silent drop.
- **Side effect:** completed deliveries produce rider payout rows/ledger entries.

## Canonical State Transitions & Machine Contracts

| From | Event / Action | To | Trigger Role | Guard | Side Effect |
|---|---|---|---|---|---|
| offered | `POST /delivery/{orderId}/accept` | `ACCEPTED` | delivery_partner | offer window open, rider eligible | assignment bound to rider |
| accepted | pickup verify | `PICKED_UP` | delivery_partner | pickup OTP valid | stop advanced |
| picked up | stop complete | `OUT_FOR_DELIVERY` | delivery_partner | route order | customer notified |
| arrived | handover OTP verify | `DELIVERED` | delivery_partner | customer code valid | payout accrued |
| in flight | RTO initiate/returned | `RTO` | delivery_partner/system | guard | return flow |

Migration `0194_delivery_pickup_otp_rto.sql` defines the pickup/handover/RTO columns.
Pickup handover is OTP-only: the retired 0088 HMAC QR and its
`GET /seller/orders/{orderID}/pickup-qr` alias are removed; the seller reads
`GET /seller/orders/{orderID}/pickup-otp` and the rider verifies via
`POST /delivery/pickup/verify` with the 4-digit code.

## Cross-Role Handoff Table

| Step | Role | Action / Interface | Writes / Emits | Next Role Reads | Gate / Notification | Code vs Contract |
|---|---|---|---|---|---|---|
| 1 | seller | order ready triggers dispatch | assignment offer | delivery_partner | zone/availability | MATCH |
| 2 | delivery_partner | accept/reject routes | `delivery.delivery_orders` | customer | offer window | MATCH |
| 3 | delivery_partner | pickup / handover OTP | `delivery.delivery_stops` | customer | OTP check | MATCH |
| 4 | system | payout accrual | `delivery.delivery_payouts` | delivery_partner | payout batch | MATCH |
| 5 | delivery_partner | stop complete (`repo.go`) | `checkout.orders` status `OUT_FOR_DELIVERY` | customer | shared with `checkout.place-order` | MATCH |

## Actual Code Today vs. Contract (Gaps Only)

- `MISMATCH_FOUND` (zone Go-Live pricing gate, found 2026-12-23 during `e2e-place-to-accept`):
  `adminZonesStatus` (`server/gateway/internal/delivery/zones_admin.go:569`) blocks `LIVE` when
  `DistrictPricingExists` returns false; that reader queries
  `delivery.payout_settings.district_code` (`zones_admin.go:1299-1306`), a column that does not
  exist on the singleton `delivery.payout_settings` table (`server/supabase/migrations/0052_delivery_payout.sql:12`),
  and discards the scan error. Real taluk zones made by `cmd/seed-zones` have no override, so every
  `LIVE` transition is blocked forever. Intended: inherit the global rate card
  (`tax.delivery_fee_settings` id=1, `server/supabase/migrations/0154_order_pricing_settings.sql`).

- `MISMATCH_FOUND` (face enrollment blocked before approval, found live 2026-12-23 during
  `e2e-place-to-accept`): `ApproveProfile` (`server/gateway/internal/delivery/repo.go:908-918`)
  rejects `PENDING_REVIEW -> VERIFIED` until `face_embedding_anchor` is set, but
  `faceChallenge`/`registerFace` (`face.go:1001,1047`) gate on `currentRider`
  (`handler.go:2617`), which only accepts `ACTIVE`. The only way to reach `ACTIVE` is admin
  `SetStatus` from `VERIFIED`/`SUSPENDED`, so a fresh applicant can never enroll a face and can
  never be approved — the two gates deadlock. Intended: face enrollment is a pre-approval
  applicant action (allowed for `APPLIED`/`PENDING_REVIEW`/`CHANGES_REQUESTED`/`VERIFIED`/
  `ACTIVE`), while `verifyFace` stays `ACTIVE`-only for going online.

- `MISMATCH_FOUND` (dispatch never writes `delivery_orders.payment_mode`, found live 2026-12-23
  during `e2e-place-to-accept`): migration 0221 added `delivery.delivery_orders.payment_mode`
  (default `'UPI'`), but `DispatchOrder` (`server/gateway/internal/delivery/repo.go:1157-1175`)
  only writes the legacy `payment_method` (`'COD'`). A COD order's delivery job therefore carries
  `payment_method='COD', payment_mode='UPI'`; `zone_health.go:409` counts COD cash by
  `d.payment_mode='COD_CASH'`, so collections from these jobs never enter the zone COD figure.
  Intended: copy the customer order's `payment_mode` (`COD_CASH`/`COD_UPI`/`UPI`) onto the job.

- `MISMATCH_FOUND` (COD reservation ignores charged total, found live 2026-12-23): the rider's
  pending-COD reservation reads `checkout.orders.total_paisa` (`payout_money.go:109,206,221`),
  which excludes tax/delivery/tip, while the door collection (payments row and
  `total_charged_paisa`) is the full charged amount — live order reserved 48000 while the rider
  must collect 50500. Intended: use `coalesce(total_charged_paisa, total_paisa, 0)`.

- `MISMATCH_FOUND` (seller rider-ETA query reads a non-existent column, found live 2026-12-23
  during the recorded `e2e-place-to-accept` run): `SellerRiderNextStop`
  (`server/gateway/internal/delivery/seller_eta.go:55`) selects `coalesce(b.name, '')` from
  `delivery.delivery_boys`, but that table has `full_name` (migration `0042_delivery.sql:66`; every
  other reader uses `b.full_name`). `GET /delivery/seller/orders/{orderID}/rider-eta` therefore
  returns `500 eta_unavailable` for every order, so the Seller Web orders list shows no rider ETA.
  Intended: read `b.full_name`.

## Direct Contact Calling (direct `tel:`)

Active calling is direct native `tel:` (no in-app voice / masked PSTN; see
`docs/future-ref/calling-and-masking.md`). Contacts are projected by the gateway through
`internal/platform/contact` and never fall back to another number:

- Rider → seller: `shopPhone` / `shopContact` (store phone) on the pickup stop for the whole
  assigned leg — `ACCEPTED` (pickup and in transit / `OUT_FOR_DELIVERY`) and active `RTO` hand-back;
  empty store phone is `SHOP_PHONE_UNAVAILABLE`, never the owner's personal phone. Withheld for
  unassigned offers (`ASSIGNED`), other riders' jobs and terminal states.
- Rider → customer: `customerPhone` / `customerContact` on the drop stop while the assigned rider's
  job is `ACCEPTED` and the stop is not `DELIVERED`/`FAILED`; isolated per order and per stop on
  stacked routes, cleared on reassignment and completion.
- Seller → customer: customer login phone while the order is `ACCEPTED`/`PACKED`/`OUT_FOR_DELIVERY`.
- Seller → rider: assigned rider's phone while the delivery job is `ACCEPTED` or active `RTO`;
  hidden on `ASSIGNED` offers and terminal states (`ROUTE_COMPLETE`, `CANCELLED`, `REJECTED`).
- Customer → seller: shop phone (`SHOP_PHONE_UNAVAILABLE` if empty) from `ACCEPTED` through
  delivery. Customer → rider: rider phone only while `OUT_FOR_DELIVERY` with an `ACCEPTED` job.
- Call routes under `/delivery/*/call` return `501 FEATURE_DISABLED` while calling flags are off.
- Tests: `internal/platform/contact/contact_test.go`, `internal/delivery/phone_visibility_test.go`,
  `internal/checkout/phone_visibility_test.go`.

## Partner Parity Surfaces (migration 0269)

Additive, config-driven partner modules on the same `/delivery/...` auth scope:

- Go-online gate `POST /delivery/go-online`: strict precedence SUSPENDED → NO_ACTIVE_GIG →
  OUTSIDE_GEOFENCE → FACE_CHECK_REQUIRED → READY; returns distance, base-store
  coordinates, and optional localized audio URL. Zone QR check-in (`QR_SCAN_REQUIRED`) is
  deprecated — the historical `qr_scan_required`/`qr_token_hash` columns remain but are no longer
  read, written, or gating. `GET/PUT /delivery/preferences` store rider
  preferences (dark cockpit, languages, alert sound).
- Availability: `PUT /delivery/availability` refuses `available: true` with
  `409 use_go_online_gate`; `available: false` still closes the shift. Offline with an active
  order keeps heartbeat/trip tracking (dispatch filters `is_available`); the ghost sweep skips
  `ASSIGNED`, `ACCEPTED` and `RTO`.
- Presence and sign-out: mobile reconciles `/delivery/me` on foreground, heartbeat failure and
  throttled after beats; delivery sign-out is refused while `ASSIGNED`/`ACCEPTED`/`RTO` exist.
- Slots: `GET /delivery/slots` carries tier, no-min-hours, break minutes, unlock time, estimates
  and disclaimer; `GET /delivery/slots/booked` lists the rider's booked slots.
- Money: `GET /delivery/earnings` buckets IST day/week/month with the invariant
  `orderEarning + incentive + otherEarnings - deductions == totalNetPaisa`; `GET /delivery/pocket`,
  `POST /delivery/pocket/withdraw` (row-locked, idempotency key, configurable threshold), pocket /
  deduction / tips statements, and gigs/trips history.
- Content: `GET /delivery/partner/content`, `/assets`, `/agreements` are config-driven; benefits
  ship disabled until enabled in admin data. Notification rows expose `category`.

## Verification & Linked Tests

- `server/gateway/internal/delivery/dispatch_test.go`
- `server/gateway/internal/delivery/offer_window_test.go`
- `server/gateway/internal/delivery/handover_integration_test.go`
- `server/gateway/internal/delivery/payout_test.go`
- `server/gateway/internal/delivery/parity_test.go`
- `server/gateway/internal/delivery/lifecycle_hardening_test.go`
- Verify: `cd server/gateway && go test -count=1 ./internal/delivery/`
- Executed 2026-12-23 against a seeded local Postgres (263 migrations + seed) and Valkey with Go 1.24.6: exit `0` (136 tests passed).

## Open Questions & Decisions

- Multi-stop ordering and COD collection reconciliation across batches.
