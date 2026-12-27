---
id: checkout.place-order
title: Customer places an order
domain: checkout
tier: spine
status: MISMATCH_FOUND
evidence: VERIFIED_RUNTIME
roles: [customer, seller]
entities: [checkout.orders, checkout.order_items, checkout.payments, inventory.carts]
statuses_events: [SELLER_ORDER_NEW, OUT_FOR_DELIVERY]
contracts:
  - server/gateway/internal/checkout/handler.go
  - shared/generated/gateway-contracts.ts
source_globs:
  - server/gateway/internal/checkout/*.go
tests:
  - server/gateway/internal/checkout/place_order_integration_test.go
  - server/gateway/internal/checkout/place_order_concurrency_test.go
  - server/gateway/internal/checkout/service_coins_test.go
adrs: []
last_reviewed: 2026-12-23
---

# Customer places an order

## Purpose & Scope

Convert the customer's cart into a durable order with payment intent/record, stock reservation,
and seller notification. Out of scope: delivery dispatch, discounts/promo evaluation, refunds.

## Preconditions & Permissions (RBAC / Auth / Scoping)

- Actor must be an authenticated customer; cart items resolve to active, in-scope vendors.
- Seller-facing notifications target only the order's `vendor_store_ids` (never all sellers).

## Intended Contract

- **Given** a valid non-empty customer cart and a supported payment method,
  **When** the customer submits `POST /orders`,
  **Then** exactly one `checkout.orders` row, its `order_items`, and one payment record are created
  atomically and the response returns the order id and totals.
- **Invariant:** totals are computed server-side from current prices; client-supplied prices are ignored.
- **Invariant:** duplicate submission for the same cart/payment intent must not create two orders.
- **Invariant:** concurrent updates to shared stock cannot oversell (`stock_reservations` enforced
  in the same transaction).
- **Side effect:** sellers of affected stores receive a `SELLER_ORDER_NEW` notification via the
  notifications outbox (see `notifications.push-outbox`).

## Canonical State Transitions & Machine Contracts

| From | Event / Action | To | Trigger Role | Guard | Side Effect |
|---|---|---|---|---|---|
| draft cart | `POST /orders` | order placed | customer | cart non-empty, items valid | order + items + payment committed; `SELLER_ORDER_NEW` enqueued |

Contracts enforcing this: `server/gateway/internal/checkout/handler.go`,
`shared/generated/gateway-contracts.ts`, checkout SQL migrations.

## Cross-Role Handoff Table

| Step | Role | Action / Interface | Writes / Emits | Next Role Reads | Gate / Notification | Code vs Contract |
|---|---|---|---|---|---|---|
| 1 | customer | `POST /orders` (`handler.go`) | `checkout.orders`, `order_items`, payments | seller | auth + order validation | MATCH |
| 2 | backend | enqueue seller notification | `notifications.outbox` (`SELLER_ORDER_NEW`) | seller | outbox worker drain | MISMATCH (enqueue error logged, still not retried) |
| 3 | delivery_partner | delivery stop complete (`delivery/repo.go`) | `checkout.orders` status `OUT_FOR_DELIVERY` | customer | delivery handoff | MATCH (owned by `delivery.fulfillment-lifecycle`) |

## Actual Code Today vs. Contract (Gaps Only)

- **GAP (D7):** Seller notification enqueue failure is no longer silently discarded.
  `server/gateway/internal/checkout/handler.go:761` now logs the `EnqueueSeller` error with the
  order id; if the outbox insert fails, the order still commits and no `SELLER_ORDER_NEW` event
  is recorded or retried, violating the Side effect above. Spec sync stays open until the live
  place-to-accept acceptance test passes.

- **MISMATCH (typed-nil `*ItemWindowError` panics cart add, found live 2026-12-23):**
  `cartstock/repo.go:352-358` `assertSellableNow` returns `itemWindowError(...)` (`*ItemWindowError`)
  directly as `error`; when the item is sellable that is a typed nil inside a non-nil interface.
  The handler's `errors.Is(err, ErrItemUnavailable)` (via the typed receiver's `Unwrap`) then
  matches, and `cartstock/handler.go:129` dereferences `win.Name` on the nil pointer — every
  in-window add returned HTTP 500 (live `POST /cart/items`). Fix: return an untyped `nil` from
  `assertSellableNow` when the window allows the sale.

## Verification & Linked Tests

- `server/gateway/internal/checkout/place_order_integration_test.go`
- `server/gateway/internal/checkout/place_order_concurrency_test.go`
- `server/gateway/internal/checkout/service_coins_test.go`
- Verify: `cd server/gateway && go test -count=1 ./internal/checkout/`
- Executed 2026-12-23 against a seeded local Postgres (263 migrations + seed) and Valkey with Go 1.24.6: exit `0` (13 tests passed).
- Live place-to-accept acceptance (`e2e/scripts/run-live-place-to-accept.sh`, 2026-12-23): exit `0` — COD order `ORD-fd4ad2e3369e` placed, seller accepted + packed, rider accepted `dlv-de8c546c75325a15`; `SELLER_ORDER_NEW` and delivery outbox rows present (13). Spec sync still blocked on GAP (D7) above.
- `TestPlaceOrderOutOfStockRollsBack` needs a seeded out-of-stock product in an open store; the seed opens stores at 09:00 IST and has none out of stock by default, so it skips unless both are present.

## Open Questions & Decisions

- Whether payment capture and order creation are fully atomic for every gateway method.
