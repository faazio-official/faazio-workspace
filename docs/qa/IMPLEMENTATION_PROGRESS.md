# Implementation progress journal

Read this first when resuming. Update it before ending any session.

## Session 2026-02 — discovery + foundations

**Environment:** no shell in this chat. Nothing below was executed; every status is
`VERIFIED_STATIC` on files read. Run `make verify-probe`, then `make verify`.

### Completed

- Phase 1 (discovery): re-read the checkout payment path, the payments schema (0012), the delivery
  notification path, the auto-dispatch path, the Makefile, `verify.yml`, the Playwright config and
  spec, and the existing Go integration harness. Confirmed DEF-001, DEF-003, DEF-004, DEF-005,
  DEF-008; recorded RISK-1…RISK-6 in [DEFECT_REGISTER.md](DEFECT_REGISTER.md).
- Docs written under `docs/qa/`:
  `QA_MASTER_INDEX.md`, `FEATURE_INVENTORY.md`, `END_TO_END_FLOW_CATALOG.md`, `DEFECT_REGISTER.md`,
  `TESTABILITY_MATRIX.md`, `TEST_COVERAGE_MATRIX.md`, `CI_TEST_STRATEGY.md`, `QA_EXECUTION_GUIDE.md`,
  `KNOWN_TEST_LIMITATIONS.md`, `IMPLEMENTATION_PROGRESS.md`.
- Phase 2 (foundations): `make test-backend-race` target; `.github/workflows/qa.yml` (nightly race
  gate + manual dispatch).
- Phase 3 (first critical defect, DEF-001): `Repo.PaidPaymentForOrder`
  (`server/gateway/internal/checkout/repo.go`), idempotent early return in `payOrder`
  (`internal/checkout/handler.go`), and the test rewritten as `TestPayOrderRepeatedIsIdempotent`
  (`internal/checkout/place_order_integration_test.go`).

### Files changed

- `server/gateway/internal/checkout/repo.go` — new `PaidPaymentForOrder`.
- `server/gateway/internal/checkout/handler.go` — `payOrder` returns the existing receipt.
- `server/gateway/internal/checkout/place_order_integration_test.go` — test updated to assert a
  single PAID row and a stable receipt id.
- `Makefile` — `test-backend-race`.
- `.github/workflows/qa.yml` — new.
- `.github/workflows/verify.yml` — the e2e job now reads `vars.E2E_GATEWAY_URL` instead of the
  hardcoded production `https://api.faazio.com` (DEF-003).
- `docs/qa/*.md` — new.

### Session 2026-02b — DEF-004 and DEF-005 (second sequential step)

- `payOrder` now answers `400 bad_request` on a malformed body (an empty body is still a valid
  switch-to-COD), and writes nothing (DEF-004).
- `Repo.InsertPaymentPaid` writes the receipt row and `payment_status = 'PAID'` in ONE
  transaction; `payOrder` uses it and no longer discards the gate-write error on the replay path
  (DEF-005).
- New tests in `server/gateway/internal/checkout/payment_ledger_test.go`:
  `TestPayOrderMalformedBodyRejected`, `TestInsertPaymentPaidIsAtomic`.
- `docs/qa/DEFECT_REGISTER.md` updated; both defects are `FIXED_PENDING_RUNTIME`.

### Session 2026-02c — DEF-002 (third sequential step)

- Migration `server/supabase/migrations/0251_payments_one_paid_per_order.sql` adds
  `payments_one_paid_per_order_uidx` — a partial unique index on `checkout.payments (order_id)`
  where `status = 'PAID'`. It warns and skips the index (never aborts a deploy) when duplicates
  already exist, so it is safe to re-run after reconciling them.
- `payOrder` catches the 23505 from `InsertPaymentPaid` and answers with the receipt that
  committed instead of a 500.
- New test `TestPayOrderConcurrentRetryRecordsOnePayment` in `payment_ledger_test.go`: two
  concurrent POSTs, one PAID row, both 201 with the same receipt id.
- `docs/qa/DEFECT_REGISTER.md` DEF-002 updated (`FIXED_PENDING_RUNTIME`; the migration itself is
  `UNVERIFIED` until it is applied).

### Tests executed

None. **Tests written:** 4 (one rewritten, three new) + 1 Makefile target. **Passed/failed:** unknown.

### Next action (exact)

1. Set the repository variable `E2E_GATEWAY_URL` to the staging gateway under
   Settings → Secrets and variables → Actions → Variables (the workflow now reads it; without it
   the gateway-backed envelope probe reports a skip, not a pass).
2. In a terminal, run:
   `cd server/gateway && go build ./... && go vet ./... && go test -count=1 -run 'PayOrder|PlaceOrder|InsertPaymentPaid' ./internal/checkout/...`
   against a migrated + seeded throwaway database. The 0251 migration must be applied first or
   `TestPayOrderConcurrentRetryRecordsOnePayment` fails on `PAID rows = 2`.
3. Red/green check for DEF-001/DEF-004/DEF-005/DEF-002: revert `handler.go` + `repo.go` only,
   confirm the `payOrder` tests fail, restore, confirm they pass. Then drop the index
   (`drop index checkout.payments_one_paid_per_order_uidx;`) and confirm the concurrency test
   fails again — that is the migration's proof.
4. Before the 0251 migration reaches production, run the duplicate query it names:
   `select order_id, count(*) from checkout.payments where status = 'PAID' group by order_id
   having count(*) > 1;` — a row means the index was skipped and the duplicate needs reconciling.

### Not done (in priority order)

- DEF-006: two-buyer concurrency test for the last unit of stock.
- Cross-application Food simulation (Phase 6): one Go integration test that registers the checkout
  and delivery handlers and drives customer → seller → rider → completion.
- Authorization matrix test (role × route).
- Maestro in CI (DEF-007); customer and seller flows; visual regression baselines.
- Revalidate RISK-1 (rider `user_id` provisioning) and RISK-2 (multi-store dispatch) by reading
  the rider registration handler and the delivery dispatch path.

### Blockers

- No command execution in this chat: every runtime claim needs a terminal or CI run.
- Razorpay, FCM/APNs, Maps, R2 credentials are not in the tree: those suites must report
  `BLOCKED_EXTERNAL_CONFIGURATION` until provided as repository secrets.
