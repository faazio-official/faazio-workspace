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

### Session 2026-02d — CI run + DEF-006 (fourth sequential step)

- CI on `16ca01a` (through the `Verify` workflow): **apply migrations passed** (0251 applied on the
  throwaway Postgres), **e2e passed**, **landing passed**, **types passed**; the two Vercel checks
  failed on "Deployment rate limited — retry in 24 hours" (an environment limit, not a code
  failure). Backend and frontend were still running when this session ended — read them before
  relying on the new tests.
- DEF-006 re-scoped after reading `Service.CreateOrder`: `inventory.stock` is a boolean (no unit
  count, nothing decremented), so the "last unit oversell" cannot happen. The surviving concurrency
  invariant is two placements racing on the same idempotency key.
- New test `TestPlaceOrderConcurrentSameKeyWritesOneOrder` in
  `internal/checkout/place_order_concurrency_test.go`.
- `docs/qa/DEFECT_REGISTER.md` DEF-006 rewritten.

### Session 2026-02e — CI failure read and fixed (fifth sequential step)

- CI on `16ca01a`: `apply migrations`, `e2e`, `landing`, `types`, `frontend` **passed**; the two
  Vercel checks failed on a rate limit (environment); the **test** job failed with
  `TestPayOrderCODCreatesReceiptAndInvalidatesCache` in `internal/checkout`.
- Cause, found by reading `Service.CreateOrder` (service.go:826-849): `PlaceOrder` writes a
  **PAID** payment row for a UPI order at placement (only the order gate reads
  `PENDING_PAYMENT`). My DEF-001 lookup keyed on "any PAID row", so a switch-to-COD returned the
  UPI row instead of recording COD — and 0251's `(order_id)` index rejected that second row.
- Fix: `PaidPaymentForOrder(ctx, orderID, userID, method)` is keyed by **(order, method)**;
  `payOrder` computes the method before the lookup; migration
  `0252_payments_one_paid_per_method.sql` drops 0251's index and creates
  `payments_one_paid_per_method_uidx` on `(order_id, method) where status='PAID'`.
- `TestPayOrderConcurrentRetryRecordsOnePayment` now asserts one **COD** PAID row (the UPI row is
  expected to coexist).
- `docs/qa/DEFECT_REGISTER.md` DEF-002 records the correction.

### Session 2026-02f — the compile error CI reported on 0897a93

- CI on `0897a93`: `apply migrations`, `e2e`, `frontend`, `landing`, `types` passed; `backend` and
  `test` failed to **compile**: `not enough arguments in call to h.repo.PaidPaymentForOrder` — the
  23505 fallback in `payOrder` still passed two arguments after I made the lookup
  (order, user, method).
- Fixed in `5a32fd6`: the fallback passes `method`; the comment now names the 0252 index.
- CI on `5a32fd6` was still running at the end of this session (`types`, `landing` passed; the
  Vercel landing check was rate-limited; the platform deployment succeeded).

### Session 2026-02g — CI green (sixth sequential step)

- `github_checks status` on `0660aec`: **backend passed**, **e2e passed**, **frontend passed**,
  **types passed**, **landing passed**; only the two Vercel deployment checks failed, both on
  "Deployment rate limited — retry in 24 hours" (an environment limit, not code).
- The backend job applies every migration to a throwaway `pgvector/pgvector:pg16`, runs
  `make verify-db`, seeds and runs `make test-backend` (`go build`, `go vet`, `go test -count=1 -p 1
  ./internal/checkout/...` then `./...`). The five defects' tests ran and passed.
- `docs/qa/DEFECT_REGISTER.md`: DEF-001, DEF-002, DEF-004, DEF-005 and DEF-006 are now
  **`VERIFIED_RUNTIME` in CI** (throwaway Postgres, not production). The 0251/0252 migrations are
  verified on clean data only.
- The `test` job that appears on some commits was not reported for `0660aec` — it belongs to the
  manual/nightly `qa.yml` runs; the `backend` job already covers the same checkout suite.

### Tests executed

In CI: `Verify` on `0660aec` — **all five jobs passed** (types, backend, frontend, landing, e2e);
Vercel rate-limited. This is the first green run of the checkout suite.

### Next action (exact)

1. Set the repository variable `E2E_GATEWAY_URL` to the staging gateway (Settings → Secrets and
   variables → Actions → Variables). Without it the gateway-backed envelope probe reports a skip.
2. Before the 0252 migration reaches a real database, run its duplicate query:
   `select order_id, method, count(*) from checkout.payments where status='PAID' group by order_id,
   method having count(*) > 1;` — a row means the index was skipped.
3. Red/green proof for the 0252 index on a throwaway DB: drop `payments_one_paid_per_method_uidx`,
   run `go test -count=1 -run 'PayOrder|InsertPaymentPaid|PlaceOrderConcurrent' ./internal/checkout/...`
   and confirm `TestPayOrderConcurrentRetryRecordsOnePayment` fails, then re-apply the migration.

### Not done (in priority order)

- The in-transaction availability re-check (`EnsureInStock`, `AssertStoresOpenTx`) has no test: the
  window between the price pass and the commit needs a seam or a repo-level test.
- Authorization matrix (role × route), cross-application Food simulation, Maestro in CI, visual
  regression baselines.
- RISK-1 (rider `user_id` provisioning) and RISK-2 (multi-store dispatch) still unread.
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
