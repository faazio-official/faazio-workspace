# QA verification evidence

Consolidated evidence log for the runtime verification work (2026-12-18). Every row names an
executable test and the persisted outcome it asserts against real PostgreSQL and Valkey — no mocks
for persistence. The full journal is [IMPLEMENTATION_PROGRESS.md](IMPLEMENTATION_PROGRESS.md).

## Commands

```bash
cd server/gateway
export PATH="$HOME/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.24.0.linux-amd64/bin:$PATH"
export TEST_DATABASE_URL="postgres://postgres:faazio@127.0.0.1:55432/faazio?sslmode=disable"
export TEST_VALKEY_URL="redis://127.0.0.1:56379/0"
go test -count=1 ./internal/server/ ./internal/checkout/... ./internal/notifications/...
```

Environment: migrated + seeded throwaway Postgres 16 (pgvector) on `127.0.0.1:55432` and Valkey 8 on
`127.0.0.1:56379`. External providers are local stubs (Weather Union `httptest`, one routes-matrix
leg seeded in Valkey with a dummy key) so nothing leaves the machine.

## Cross-application simulations (production router + middleware)

| Workflow | Apps touched | Test | Persisted outcome asserted |
| --- | --- | --- | --- |
| Food order: place → COD → rider online → seller accept/pack (auto-dispatch) → rider accept → pickup OTP → collected → COD gate → handover OTP → complete | customer, seller, delivery partner | `internal/server/food_simulation_integration_test.go` `TestFoodCrossAppSimulation` | `checkout.orders.status = Delivered`, `delivery.delivery_orders.status = ROUTE_COMPLETE`, `payment_received = true`, >=1 `checkout.payments` row `PAID`, >=1 `delivery.delivery_payouts` row |
| Seller rejection with refund: customer order → COD payment → seller `PUT /seller/orders/{id}/reject` | customer, seller | `internal/server/qa_flows_integration_test.go` `TestSellerRejectRefundsPaidOrder` | `checkout.orders.status = REJECTED` with `rejection_reason`, exactly the paid payment rows moved to `REFUNDED`, none left `PAID` |
| Rider job rejection/release: pack → auto-dispatch → rider `POST /delivery/{id}/reject` | customer, seller, delivery partner | `TestRiderRejectReleasesDispatchJob` | rejecting rider recorded in `excluded_rider_ids`, `dailyRejectCount >= 1`, job either `REJECTED` (held) or `ASSIGNED` to a different rider with `dispatch_attempts` incremented |
| Admin control-plane writes: app-config upsert, rider order-block | admin, delivery partner | `TestAdminMutationsPersistBusinessState` | row persisted in `admins.app_config` (`category`, JSON `value`), `delivery.delivery_boys.order_blocked_until` set |
| Role × route access: anonymous, shopper, SELLER, DISTRICT_ADMIN, DISTRICT_SUB_ADMIN, SUPER_ADMIN over settlements, admin seller payouts, payout invoices, delivery boys, delivery payout settings, app config | admin, seller, delivery, customer | `internal/server/authorization_matrix_test.go` | 401 for anonymous, 403 for un-granted role/capability, 2xx for granted role; delegated `*_SUB_ADMIN` falls back to the authz capability map |

## Checkout / ordering invariants

| Scenario | Test | Assertion |
| --- | --- | --- |
| Concurrent same-idempotency-key orders (with and without Valkey lock) | `internal/checkout/place_order_integration_test.go` `TestPlaceOrderConcurrentSameKeyWritesOneOrder` | exactly one order row committed; the loser replays the winner |
| Commit-time re-check after price pass (store paused / stock off / selling window closed from a second connection) | `TestCommitRecheckRefusesAvailabilityChangedAfterPricePass` | commit refuses with `ErrStoreClosed` / `false` / `ItemUnavailableError` |
| COD order transaction, payment receipt + cache invalidation, repeated payment idempotency, validation, out-of-stock rollback | existing tests in `internal/checkout/*_test.go` | rows persisted in `checkout.orders/order_items/payments/idempotency_keys`, stock rolled back |
| Notification audience targeting with self-seeded districts | `internal/notifications/repo_audience_test.go` | audience rows resolved from DB |

## Defects confirmed and fixed with regression coverage

- **Order idempotency race without cache** — `InsertOrderTx` claimed the
  `checkout.idempotency_keys` row with `ON CONFLICT DO NOTHING RETURNING order_id` and
  `ErrIdempotencyConflict` replay in the service, so concurrent same-key orders with Valkey
  unavailable no longer commit twice (`internal/checkout/repo.go`, `service.go`).
- **Cross-app simulation without Valkey** — the simulation now calls `testenv.RequireCache` so it
  skips loudly when Valkey is not configured instead of failing misleadingly.
- Earlier session fixes recorded in [DEFECT_REGISTER.md](DEFECT_REGISTER.md) and
  [IMPLEMENTATION_PROGRESS.md](IMPLEMENTATION_PROGRESS.md): rider `user_id` provisioning (RISK-1),
  multi-store dispatch (RISK-2) revalidated, availability re-check, payment duplicate guard.

## Open gaps (tracked in DEFECT_REGISTER / TEST_COVERAGE_MATRIX)

- Admin mutations beyond the ones simulated above (seller approval/rejection of applications,
  payout settlement approve/pay) have no cross-app persisted-outcome simulation yet.
- Delivery failure-at-door / failed-stop recovery and customer-initiated cancel/refund lack
  end-to-end tests.
- Maestro mobile flows are not run in CI; Razorpay/FCM/Maps/R2 suites stay
  `BLOCKED_EXTERNAL_CONFIGURATION` without repository secrets.
- `TestVendorRatingGate` was observed failing once (`item_unavailable`) and passed on rerun —
  suspected time-of-day dependency in its seeded availability window; not fixed.
