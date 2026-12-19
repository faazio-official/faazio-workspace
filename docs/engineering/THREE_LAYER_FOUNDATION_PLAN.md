# Three-layer engineering foundation — Batch 0 preparation & Batch 1 plan

Status: **planning document only — no application code changed.** Branch:
`ai/three-layer-engineering-foundation` (created from `main` @ `5832f3a`, up to date with
`origin/main`).

Working tree carried over uncommitted from the previous task: `.gitignore`, `.graphifyignore`,
`AGENTS.md`, `CLAUDE.md`, untracked `.github/workflows/graphify.yml`.

## Revalidated findings / mismatches with the request

- The domain is Faazio hyperlocal commerce, not student/guide/college. Actual roles: anonymous,
  customer (Firebase phone OTP, `checkout.users`), SELLER, DISTRICT_SUB_ADMIN, DISTRICT_ADMIN,
  SUPER_SUB_ADMIN, SUPER_ZONAL_ADMIN, SUPER_ADMIN (`docs/architecture/admin-hierarchy.md`),
  delivery rider (`delivery.delivery_boys`, phone identity). JILLA/ZONAL roles are documented as
  dormant.
- "Introduce Vitest / 10 web test files": already done — `client/web/platform` has 26 vitest files,
  `vitest.config.ts`, `npm test = vitest run` and runs in `make test-frontend`; the landing page
  has 7 vitest files in `make test-landing`. Batch 3 verifies and extends, it does not bootstrap.
- "Empty gen-types target": not empty — `make gen-types` checks capabilities drift
  (`capabilities.json` → `capabilities.generated.ts`); `make contracts` checks `cmd/contractgen` →
  `shared/generated/gateway-contracts.ts`. Batch 3 evaluates extending, not creating.
- E2E exists: `e2e/tests/sell-with-us-form.spec.ts` (always-on landing form) and
  `seller-application-envelope.spec.ts` (skips unless `E2E_GATEWAY_URL` is set; staging-only rule
  in `docs/qa/CI_TEST_STRATEGY.md`). Already in `make verify-e2e` and the `verify.yml` `e2e` job;
  nightly `qa.yml` runs `test-backend-race` only.
- OTP/payment mock risks to flag separately, without changing behaviour: `__DEV__` mock login
  fallback (`LoginScreen.tsx:457-461`), hardcoded UPI VPA `faazio@razorpay` (`paymentData.ts:8`),
  client-asserted payment method vs webhook HMAC verify (`razorpaypay/pay.go:121`), preview mock
  gateway (`delivery-partner/preview/previewGateway.ts`). Payment idempotency is now fixed on main
  (`handler.go:814` `PaidPaymentForOrder` + `0252` unique index; `VerifyWebhook`) — the older
  `docs/engineering/QA_DISCOVERY.md` contradicts `docs/qa/DEFECT_REGISTER.md` (stale).
- RLS: policies exist across many migrations, but there is no RLS test suite; `cmd/dbcheck` asserts
  RLS enabled for 0234 only. Policies rely on Supabase `auth.uid()`/`auth.jwt()`; CI uses plain
  pgvector Postgres, so RLS tests need an auth shim or a Supabase-targeted job.
- Authorization: `internal/server/authorization_matrix_test.go` covers HTTP role × route only.
- Cross-app simulation exists: `TestFoodCrossAppSimulation`, `TestSellerRejectRefundsPaidOrder`,
  `TestRiderRejectReleasesDispatchJob`, `TestAdminMutationsPersistBusinessState` (QA docs).
- Graphify: `graphify-out/` is absent in the current tree (the workflow has not run yet); the skill
  marker is `0.9.127`; the CLI install cannot be verified without a shell.
  `docs/RUNBOOKS/CODE_GRAPH.md` still says local-only/gitignored (stale vs the new committed-graph
  workflow). The `.opencode` plugin/agent, `.mlai` MCP and `scripts/graphify-mcp.sh` exist.

## Batch 1 plan (docs only — awaiting approval)

Create (additive, no duplication):

- `docs/architecture/adr/README.md` + template + initial ADRs (graphify CI pre-build, capability
  registry authz, generated contracts, RLS/auth boundary, payment idempotency, OTP/payment mock risk).
- `docs/architecture/api-contracts.md` — endpoint ↔ mobile `GatewayClient` ↔ portal/landing ↔
  generated contracts ↔ DB table map, with verified vs inferred labels.
- `docs/architecture/error-handling.md` — error envelope, failure/degradation workflows, skip rules.
- `docs/engineering/RISKS_AND_LIMITATIONS.md` — consolidates QA risks, mock seams, unverified areas.
- `docs/engineering/DOCUMENTATION_MAINTENANCE.md` — ownership, sync rule, freshness checks.

Update:

- `docs/README.md` index + `AGENTS.md` docs map/hard rules (already carries the protocol).
- `docs/RUNBOOKS/CODE_GRAPH.md` to the committed-graph policy.
- `docs/engineering/QA_DISCOVERY.md` / `docs/qa/DEFECT_REGISTER.md` stale items (annotate, not rewrite).
- `docs/user-interaction-workflow/KNOWN_GAPS.md` where a flow page is missing (favourites).

Not in scope: application code, migrations, payment/OTP behaviour.

## Batch 2–4 outline

- **Batch 2:** genuine graph via the workflow, reconcile graphify docs, annotations for inferred
  edges, refresh policy (commit graph? review gitignore policy), OpenCode explore/MCP wiring.
- **Batch 3:** portal/landing vitest verification and expansion; RLS regression tests with an auth
  shim; contract generation extension + drift gate; E2E for real user journeys (seller onboarding,
  order, admin review, publishing) with the staging-only rule.
- **Batch 4:** CI doc/freshness checks, mandatory change reporting, merge gate.
