# Defect register

Every entry below is grounded in a file read in this session. No entry is runtime verified —
none of these tests or handlers was executed here. Evidence class is `VERIFIED_STATIC` unless
marked otherwise. "Dependent apps" lists what else breaks when the defect fires.

## Confirmed defects

### DEF-001 — `POST /orders/{id}/payments` was not idempotent: every retry inserted another PAID row
- Application: gateway (`server/gateway`), feature: customer payment recording.
- Source: `internal/checkout/handler.go` `payOrder` (was: always `newPaymentID()` +
  `InsertPayment`); table `checkout.payments` (`server/supabase/migrations/0012_payments_pickup.sql`
  has no unique constraint on an order's PAID row).
- Evidence: the existing test `TestPayOrderRepeatedRecordsSecondPayment_KNOWN_GAP` documented the
  flaw and asserted `payments == before + 2` after two retries.
- Expected: a retry returns the existing receipt and leaves one PAID row.
- Actual (before this session): a second PAID row per retry — duplicate ledger rows, double
  revenue reporting, and a seller payable/earnings reconciliation that counts money twice.
- Severity: **Critical** (money). Dependent: seller payouts, rider earnings, finance reporting.
- Fix applied this session: `Repo.PaidPaymentForOrder` + an early return in `payOrder`; test
  renamed to `TestPayOrderRepeatedIsIdempotent` asserting one PAID row and the same receipt id.
- Verification: `make test-backend-race` (or `go test -run PayOrder ./internal/checkout/...`)
  against the seeded throwaway Postgres. Not run here — status `FIXED_PENDING_RUNTIME`.

### DEF-002 — Nothing in the database prevents two PAID rows for one order (concurrency)
- Application: database (`server/supabase/migrations/0012_payments_pickup.sql`).
- Evidence: only `payments_order_idx` and `payments_user_created_idx` existed; no unique index on
  `(order_id)` where `status = 'PAID'`.
- Expected: the idempotency guarantee holds under concurrency, not only sequentially.
- Actual (before this session): two simultaneous `payOrder` calls passed the existence check
  together and both inserted.
- Severity: **High** (money under double-tap / retry race). Dependent: all of DEF-001's list.
- Fix applied: migration `server/supabase/migrations/0251_payments_one_paid_per_order.sql` creates
  `payments_one_paid_per_order_uidx` (partial unique index on `order_id` where `status='PAID'`);
  `payOrder` catches the 23505 and answers with the receipt that committed instead of a 500.
  The migration warns and skips the index when the database already holds duplicates (find them
  with `select order_id, count(*) from checkout.payments where status = 'PAID' group by order_id
  having count(*) > 1;`) — it never aborts a deploy, and it is idempotent so it can be re-run.
- Verification: `TestPayOrderConcurrentRetryRecordsOnePayment` (two goroutines, same order; one
  PAID row, both 201 with the same receipt id). Not run here — `FIXED_PENDING_RUNTIME`; the
  migration itself is `UNVERIFIED` until it is applied to a database.

### DEF-003 — The E2E gate runs its gateway-backed spec against production
- Application: CI (`e2e/`), feature: seller-application envelope probe.
- Source: `.github/workflows/verify.yml` (e2e job) sets `E2E_GATEWAY_URL: https://api.faazio.com`;
  `e2e/tests/seller-application-envelope.spec.ts` posts real applications there.
- Evidence: line 178 of `verify.yml`; the spec POSTs `/public/sellers` with a per-run phone/email.
- Expected: automated runs target a dedicated staging/test gateway with synthetic data.
- Actual: every push to an `ai/**`/`main` branch creates real seller-application rows in
  production. Severity: **High** (production data pollution; violates rule 4).
- Fix applied this session: the job now reads `vars.E2E_GATEWAY_URL` (a repository variable that
  must point at staging); the spec still skips loudly when it is unset.
- Verification: the `Verify` run's e2e job log must show the variable's value (or the skip line).
  **Not run here.** Action for the owner: set the variable to the staging gateway.

### DEF-004 — `payOrder` discards a malformed request body
- Source: `internal/checkout/handler.go` `payOrder`: was `_ = httpx.Decode(r, &body)`.
- Evidence: the decode error was assigned to `_`, so a malformed JSON body was treated as
  `{method:"", coinsRedeemed:0}` and recorded as a `COINS` payment of the full amount instead of
  a 400. Severity: **Medium** (money; silently wrong method).
- Dependent: seller payable reporting (`method`), customer receipts.
- Fix applied: an empty body (`io.EOF`) is still a valid switch-to-COD, any other decode error
  now answers `400 bad_request` and writes nothing.
- Verification: `TestPayOrderMalformedBodyRejected` in
  `internal/checkout/payment_ledger_test.go`. Not run here — `FIXED_PENDING_RUNTIME`.

### DEF-005 — `payOrder` ignores the order-gate write, so a PAID ledger can leave the order gated
- Source: `internal/checkout/handler.go` `payOrder`: was `_ = h.repo.SetOrderPaymentStatus(ctx, orderID, "PAID")`.
- Evidence: the error was discarded and 201 returned. The seller packing gate
  (`payment_pending` conflict in `handler.go`) and `autoDispatch` both read
  `orders.payment_status`, so the order stayed blocked with no error surfaced.
- Expected: the ledger row and the order gate are one transaction, or the failure is returned.
- Severity: **High** (order stall). Dependent: `autoDispatch`, seller pack, rider assignment.
- Fix applied: `Repo.InsertPaymentPaid` writes the receipt row and `payment_status = 'PAID'` in
  one transaction; `payOrder` uses it, and the replay path now returns the gate-write error
  instead of discarding it.
- Verification: `TestInsertPaymentPaidIsAtomic` (a duplicate payment id fails the insert and the
  gate must stay unchanged). Not run here — `FIXED_PENDING_RUNTIME`.

### DEF-006 — No test covers two customers buying the last unit concurrently
- Source: `internal/cartstock/repo.go` + `internal/checkout/service.go` (stock is asserted and
  decremented inside the placement transaction).
- Evidence: the available tests are `cartstock/repo_test.go` and `window_test.go`, which are not
  concurrency tests; `TestPlaceOrderOutOfStockRollsBack` only covers a pre-existing out-of-stock row.
- Expected: the second buyer gets `out_of_stock` and no partial order.
- Severity: **High** (overselling). Verification: two parallel `POST /orders` for qty 1 on a
  `available = 1` product; assert one 201, one 409, and `stock >= 0`.

### DEF-007 — Rider Maestro flows exist but no workflow runs them
- Source: `.maestro/rider/01…06*.yaml` (6 flows); the workflows under `.github/workflows/` are
  `android-debug`, `delivery-preview-apk`, `deploy-migrations`, `ios-release`, `qa`, `release-apk`,
  `server-gateway`, `verify` — none invokes Maestro.
- Evidence: file listing and the Makefile (`verify` = gen-types, contracts, test-backend,
  test-frontend, test-landing, verify-e2e).
- Severity: **Medium** (the rider surface has no automated execution anywhere).
- Verification: a workflow that boots an Android emulator and runs `maestro test .maestro/rider`.

### DEF-008 — `payOrder` truncates the whole-rupee amount
- Source: `internal/checkout/handler.go`: `amount := paidPaisa / coinsPerRupee` (`coinsPerRupee`
  = 100 in `service.go:25`) — integer division loses up to 99 paise on the wire field while the
  ledger column keeps `amount_paisa` exact.
- Severity: **Low** (display only, as long as every consumer reads `amount_paisa`).
- Verification: a test asserting `amount * 100 <= amount_paisa` for an odd total.

## Revalidation log (against `docs/engineering/QA_DISCOVERY.md`)

| Carried-forward claim | Re-check result |
| --- | --- |
| Payments not idempotent | **Confirmed** → DEF-001, now fixed in the working tree |
| Rider rows never linked to `user_id`, so `notifyRider` no-ops | **Partially confirmed**: `notifyRider` returns early on `rider.UserID == ""` (`internal/delivery/handler.go`) — but the code that provisions a rider was **not read**, so whether `user_id` is left empty is **UNVERIFIED** → RISK-1 |
| Auto-dispatch refuses multi-store orders via a `len(StoreIDs) != 1` guard | **Not found**: the guard searched for does not exist in `internal/checkout/handler.go`; `autoDispatch` only skips when `len(dc.StoreIDs) == 0`. The claim is **unconfirmed**; whether the delivery dispatch path itself rejects multi-store orders was not traced → RISK-2 |
| Admin console actions are toast-only | **Not re-verified** in this session (portal pages were listed, not read) → RISK-3 |
| Razorpay capture/signature verification incomplete | **Not re-verified**; the webhook is HMAC-verified in `handler.go` and idempotent, so the earlier claim needs a second look → RISK-4 |

## Risks requiring runtime verification

- **RISK-1** — rider provisioning may leave `user_id` empty → no offer push (read the rider
  registration handler next).
- **RISK-2** — multi-store dispatch behaviour is unknown; splitting works, dispatch not proven.
- **RISK-3** — admin console writes claimed toast-only; read the `page.client.tsx` files.
- **RISK-4** — Razorpay capture signature verification; needs a contract test with a test key.
- **RISK-5** — `autoDispatch` runs in a background goroutine, so its failure leaves an order
  stuck with no operator signal (design observation, not proven a defect).
- **RISK-6** — the `Verify` e2e job's gateway probe skips when the variable is unset; a skip in
  the log can be mistaken for a pass.
