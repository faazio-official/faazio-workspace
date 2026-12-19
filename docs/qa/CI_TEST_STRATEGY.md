# CI test strategy

Three levels, one home for every command (the `Makefile`). Workflows are thin wrappers over make
targets, as `verify.yml` already documents.

## Level 1 — pull request (`.github/workflows/verify.yml`, exists)

`types` (`make gen-types`), `backend` (migrations → `make verify-db` → seed → `make test-backend`),
`frontend` (mobile `ts:check` + `check:boundaries` + jest, portal `tsc` + vitest, then
`next build`), `landing` (`make test-landing`), `e2e` (`make verify-e2e`). Do not duplicate any
of these in another workflow.

Change made this session: the e2e job no longer defaults `E2E_GATEWAY_URL` to
`https://api.faazio.com` (DEF-003), and the gateway-backed probe no longer skips on every run:
`scripts/verify-e2e.sh` starts the throwaway stack in `docker-compose.test.yml` (pgvector
Postgres running every migration then the seed, Valkey, Mongo and the real gateway image on
127.0.0.1:8080), seeds one unclaimed DRAFT shop-photo asset per run and runs the probe against
it. `vars.E2E_GATEWAY_URL` still overrides the stack with a staging gateway; only when neither
exists does the probe report itself as a skip.

## Level 2 — nightly and agent-branch pushes (`.github/workflows/qa.yml`)

`schedule` (20:30 IST) and every push to an agent branch (`ai/**`, `feat/**`, `fix/**`) run the
`backend-race` job: throwaway pgvector Postgres + Valkey, migrations, `make verify-db`, seed, then
`make test-backend-race` (`go test -race -count=1` over `internal/checkout`, `internal/delivery`,
`internal/cartstock`, `internal/rewards`, `internal/tax`). This is where duplicate-row and race
defects surface; a plain `go test` does not run the race detector. The same push already runs the
full Verify gate, so every suite executes on an agent branch.

Not yet automated (Level 2 gaps, see [KNOWN_TEST_LIMITATIONS.md](KNOWN_TEST_LIMITATIONS.md)):
customer and rider mobile E2E, seller portal E2E, cross-application simulations, visual
regression, the authorization matrix, the configuration matrix.

## Level 3 — manual dispatch (`.github/workflows/qa.yml`, new)

`workflow_dispatch` with a `suite` choice: `backend-race`, `e2e-dispatch` (runs `make verify-e2e`
as it is: the landing-page spec plus the envelope probe on the throwaway compose stack) or `full`.
Pushes to an agent branch already run both `backend-race` and the full Verify gate, so a manual
dispatch is only needed for a re-run.

## Rules

1. No automated suite may point at `api.faazio.com` or any production endpoint. Staging only.
2. An isolated throwaway database per run: the service containers in `qa.yml` exist so a run
   cannot touch shared or production data.
3. A skip is never a pass: every skip prints why (`test.skip(cond, reason)`, `t.Skipf`).
4. Secrets: none in the workflow files. Provider credentials come from repository secrets, and
   a suite that needs one it lacks reports `BLOCKED_EXTERNAL_CONFIGURATION`.
5. Visual regression and mobile E2E need an emulator/simulator: document that dependency rather
   than silently skipping (iOS also needs a macOS runner).
6. Every new check is a Makefile target first, then a workflow line.

## Authoring conventions

- Go: reuse `testenv.Pool(t)` / `Cache(t)`, inject identity with `authtest.Middleware()`, drive
  the real router over `httptest`, and assert database rows, never only the status code.
- Playwright: assert the persisted outcome (a second read), not only a UI state.
- Maestro: give every screen a `testID`; never assert on copy that can be localized.
