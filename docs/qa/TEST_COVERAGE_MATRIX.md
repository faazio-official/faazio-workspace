# Test coverage matrix

Maps every feature inventoried in [FEATURE_INVENTORY.md](FEATURE_INVENTORY.md) to the tests that
exist for it, the level they run at, and the status. `NONE` means no test was found in the files
inspected — it is not proof that none exists elsewhere in the 100+ Go test files or the ~60 JS
test files.

Legend: `GO-INT` Go integration (Postgres), `GO-UNIT` Go unit, `JEST`, `VITEST`, `PW`
Playwright, `MAESTRO`, `NONE`.

| Feature | Existing tests (level) | Status |
| --- | --- | --- |
| Place order COD (rows in one transaction) | `TestPlaceOrderCODHappyPathTransaction` (GO-INT) | Covered |
| Place-order idempotency (replay) | `TestPlaceOrderIdempotencyReplay` (GO-INT) | Covered, sequential only |
| Place-order idempotency lock held | `TestPlaceOrderIdempotencyLockHeld` (GO-INT) | Covered |
| Place order validation (empty items, address, coupon, discount card) | 4 tests in the same file (GO-INT) | Covered |
| Out-of-stock rollback | `TestPlaceOrderOutOfStockRollsBack` (GO-INT) | Covered, single buyer only |
| Concurrent last-unit purchase | `NONE` | **Gap** (DEF-006) |
| Record payment + cache invalidation + gate | `TestPayOrderCODCreatesReceiptAndInvalidatesCache` (GO-INT) | Covered |
| Payment retry idempotency | `TestPayOrderRepeatedIsIdempotent` (GO-INT, **new this session**) | Written, not executed |
| Concurrent payment duplicate | `NONE` | **Gap** (DEF-002) |
| Razorpay order/webhook | `internal/checkout/razorpay_handler_test.go`, `internal/platform/razorpaypay/pay_test.go` (GO-UNIT/INT) | Partial — signature/replay path not read here |
| Seller accept/reject | not read in this session | **Unknown** |
| Packed → dispatch hand-off | `internal/checkout/dispatch_test.go` (GO-INT) | Partial — background goroutine not asserted end to end |
| Delivery assignment/expiry | `internal/delivery/dispatch_test.go`, `handover_test.go`, `payout_test.go` (GO-INT) | Partial — mobile call chain absent |
| Rider offer push | `NONE` | **Gap** (RISK-1) |
| Rider mobile flows | `.maestro/rider/01…06` (MAESTRO) | Written, **never executed in CI** |
| Customer mobile screens | `__tests__` files: cart availability/utils, food search, menu, order feedback, add-to-cart, otpError, distance, theme, i18n, sdui hero/header (JEST) | Partial — no screen-level navigation test |
| Seller portal pages | Vitest files present under `client/web/platform` (`npm test`) | Not enumerated here |
| Seller onboarding (public) | `seller-registration.test.ts` (VITEST), `sell-with-us-form.spec.ts` (PW), `seller-application-envelope.spec.ts` (PW) | Covered in form; envelope probe runs against production |
| Seller claim/identity binding | `internal/sellers/enterprise_identity_test.go`, `deletion_test.go` (GO-INT) | Covered |
| SDUI layout | `internal/sdui/{handler,service,db_integration,upgrade,normalize_kinds,variant_fold,rail_fill}_test.go` (GO-UNIT+INT) | Covered |
| Search | `internal/search/handler_test.go` (GO-INT) | Covered |
| Cart stock | `internal/cartstock/{repo,window}_test.go` (GO-INT) | Partial — no concurrency |
| Rewards / coins | `internal/rewards/repo_test.go`, `internal/checkout/service_coins_test.go` (GO-INT) | Partial — no single-debit assertion |
| Blood donor | `internal/blood/{manage,repo,sweeper,alert_recipients}_test.go` (GO-INT) | Partial |
| Pharma / prescription | `internal/pharma/handler.go`; no test file read here | **Unknown** |
| Admin hierarchy / districts | `internal/hierarchy/rules_test.go`, `internal/districts/*_test.go`, `internal/admins/*_test.go` (GO-INT) | Covered |
| Authorization (roles → routes) | `internal/platform/auth/{auth,grantstate}_test.go`, `internal/server/middleware_test.go` (GO-UNIT+INT) | Partial — no role × route matrix |
| Schema invariants | `cmd/dbcheck` via `make verify-db` | Covered, pre-seed only |
| Migration hygiene | `make verify-migrations` (duplicate prefix check) | Covered |
| Generated contracts | `make contracts`, `make gen-types` | Covered |
| Cross-application workflows | `NONE` | **Gap** — highest priority |

**No feature above may be reported as complete while `NONE`, `Partial` or `Unknown` stands
against it.**
