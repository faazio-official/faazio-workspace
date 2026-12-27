---
id: checkout.cancel-refund
title: Cancel an order and refund the customer
domain: checkout
tier: spine
status: VERIFIED
evidence: VERIFIED_RUNTIME
roles: [customer, platform, gateway]
entities: [checkout.orders, checkout.payments, checkout.payment_refunds]
statuses_events: [CANCELLED, REFUND_PENDING, REFUNDED, REFUND_FAILED]
contracts:
  - server/gateway/internal/checkout/cancel.go
  - server/gateway/internal/checkout/refunds.go
source_globs:
  - server/gateway/internal/checkout/cancel.go
  - server/gateway/internal/checkout/refunds.go
  - server/gateway/internal/checkout/handler.go
tests:
  - server/gateway/internal/checkout/refunds_test.go
  - server/gateway/internal/checkout/reverse_cod_test.go
  - server/gateway/internal/checkout/payment_ledger_test.go
  - server/gateway/internal/checkout/razorpay_handler_test.go
adrs: []
last_reviewed: 2026-12-23
---

# Cancel an order and refund the customer

## Purpose & Scope

Cancel an order by the allowed role and move any captured money through a tracked refund
lifecycle. Out of scope: returns/RTO (owned by `delivery.fulfillment-lifecycle`).

## Preconditions & Permissions (RBAC / Auth / Scoping)

- Customer may cancel only own eligible orders within the allowed window; admin/owner rules
  apply for post-dispatch cancellation.
- Refund transitions are system/gateway-driven, never client-set.

## Intended Contract

- **Given** a cancellable order, **When** a cancel request is accepted, **Then** the order
  transitions to `CANCELLED` and stock/payment effects are reversed consistently.
- **Invariant:** a paid order triggers a refund row in `REFUND_PENDING`; gateway success moves it
  to `REFUNDED`; permanent failure leaves `REFUND_FAILED` and notifies/records the failure — never
  silently dropped.
- **Invariant:** refund state transitions are idempotent per payment/order.
- **Handoff:** refund failure surfaces as an alert/outbox event (`REFUND_FAILED`) for platform ops.
- **Schema note:** `checkout.refunds` is legacy schema-history naming only; the table does not
  exist in `server/supabase/migrations/*.sql` and no runtime refund writes target that name.
  The live refund table is `checkout.payment_refunds` (migration
  `0260_refund_outbox_cancel_adjustments.sql`, durable refund outbox; written by
  `server/gateway/internal/checkout/refunds.go`).

## Canonical State Transitions & Machine Contracts

| From | Event / Action | To | Trigger Role | Guard | Side Effect |
|---|---|---|---|---|---|
| placed | cancel request | `CANCELLED` | customer/platform | eligible status/window | release stock; open refund if paid |
| paid | refund initiated | `REFUND_PENDING` | system | refund needed | gateway refund call |
| `REFUND_PENDING` | gateway success | `REFUNDED` | gateway webhook | signature valid | ledger updated |
| `REFUND_PENDING` | gateway failure | `REFUND_FAILED` | system | permanent failure | alert/outbox event |

## Cross-Role Handoff Table

| Step | Role | Action / Interface | Writes / Emits | Next Role Reads | Gate / Notification | Code vs Contract |
|---|---|---|---|---|---|---|
| 1 | customer/platform | cancel handler (`cancel.go`) | orders status | gateway/refunds | auth + eligibility | MATCH |
| 2 | gateway | Razorpay webhook (`handler.go`) | `checkout.payment_refunds` status | customer, ops | webhook signature | MATCH |
| 3 | system | refund failure mark (`refunds.go`) | `REFUND_FAILED` | platform ops | outbox | MATCH |

## Actual Code Today vs. Contract (Gaps Only)

None confirmed in static review; runtime tests executed 2026-12-23.

## Verification & Linked Tests

- `server/gateway/internal/checkout/refunds_test.go`
- `server/gateway/internal/checkout/reverse_cod_test.go`
- `server/gateway/internal/checkout/payment_ledger_test.go`
- `server/gateway/internal/checkout/razorpay_handler_test.go`
- Verify: `cd server/gateway && go test -count=1 ./internal/checkout/`
- Executed 2026-12-23 against a seeded local Postgres (263 migrations + seed) and Valkey with Go 1.24.6: exit `0` (5 tests passed).

## Open Questions & Decisions

- Partial refunds and COD reversal edge cases beyond existing tests.
