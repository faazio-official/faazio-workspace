# Faazio — one gate for "done". `make verify` must exit 0 before a change is reported complete:
# it is exactly what the three jobs of `.github/workflows/verify.yml` run, so a local run and a CI run
# cannot drift. This Makefile is the only home for build/test commands — never add a helper `.sh` that
# duplicates a target (AGENTS.md -> "CI and file boundaries").
SHELL := /bin/bash
.DEFAULT_GOAL := verify

# Detected stack: Go 1.22 (`server/gateway`), Node 22 + npm for the Next.js portal
# (`client/web/platform`) and the bare React Native app (`client/mobile`), and Node 22 + Bun for the
# public landing page (`client/web/landingpage`, lockfile `bun.lock`).
GATEWAY := server/gateway
WEB     := client/web/platform
MOBILE  := client/mobile
LANDING := client/web/landingpage

.PHONY: verify verify-all gen-types contracts test-backend test-backend-race test-frontend test-landing \
        verify-probe verify-migrations verify-go verify-web verify-mobile verify-db verify-e2e graphify

# The whole gate: generated types + contracts in sync -> backend -> frontend -> landing page -> e2e.
verify: gen-types contracts test-backend test-frontend test-landing verify-e2e

# Backwards-compatible alias — `README.md`, `CLAUDE.md`, `docs/` and `.opencode/` still say this name.
verify-all: verify

# 0) Which verification runner is this harness? TERMINAL = the toolchain is here, so run
# `make verify` before reporting done. REMOTE = no node/go/make here (a phone or web chat agent):
# push and read the `Verify` workflow instead — never fake a local pass (see AGENTS.md).
verify-probe:
	@ok=1; for c in go node npx; do command -v "$$c" >/dev/null 2>&1 || ok=0; done; \
	if [ "$$ok" = 1 ]; then \
		echo "TERMINAL: run 'make verify' before reporting done"; \
	else \
		echo "REMOTE: do not run the gate here — push and read the 'Verify' run"; \
	fi

# 1) Generated types must match their source of truth. The portal's capability list is generated
# from the gateway registry (`server/gateway/internal/platform/auth/capabilities.json`) into
# `client/web/platform/src/lib/auth/capabilities.generated.ts` — the one generated seam in this repo.
# Changing the registry without regenerating (or hand-editing the output) silently changes the
# portal's permission model, so any diff after regeneration fails here. An OpenAPI/contract
# generator would slot in as one more line once such a tool exists; none is installed today.
gen-types:
	@cd $(WEB) && node scripts/gen-capabilities.mjs
	@if ! git diff --quiet -- $(WEB)/src/lib/auth/capabilities.generated.ts; then \
		echo "gen-types FAILED: $(WEB)/src/lib/auth/capabilities.generated.ts is out of sync with $(GATEWAY)/internal/platform/auth/capabilities.json." >&2; \
		echo "--- regenerated diff (what the generator wants) ---" >&2; \
		git --no-pager diff -- $(WEB)/src/lib/auth/capabilities.generated.ts | head -60 >&2; \
		echo "Run 'make gen-types' and commit the regenerated file." >&2; \
		exit 1; \
	fi
	@echo "gen-types OK"

# The gateway wire contract (shared/generated/gateway-contracts.ts) is generated from the Go wire
# structs by cmd/contractgen — the second generated seam. A drift (struct changed, TS not
# regenerated, or a hand edit) fails here, exactly like gen-types above.
contracts:
	@cd $(GATEWAY) && go run ./cmd/contractgen --check
	@echo "contracts OK"

# 2) Backend: migration-prefix uniqueness, then the Go build, vet, tests and boundary lint. The
# schema gate is the separate `verify-db` target on purpose: `cmd/dbcheck` asserts the
# migrated-but-unseeded state (0196 requires every non-deleted product to carry variant_group_id,
# which the seed's catalogue rows do not), so CI runs `make verify-db` between "apply migrations"
# and "seed", and `make test-backend` after the seed.
test-backend: verify-migrations verify-go

# Every migration file has a unique numeric prefix; a duplicate means two changes race the same slot.
verify-migrations:
	@dups="$$(ls server/supabase/migrations/ | sed 's/_.*//' | sort | uniq -d)"; \
	if [ -n "$$dups" ]; then \
		echo "verify-migrations FAILED: duplicate prefix(es): $$dups" >&2; \
		exit 1; \
	fi
	@echo "verify-migrations OK"

# Go: build, vet, the availability/checkout contract subset by name (so a store-pause or catalogue
# regression fails in its own line instead of somewhere inside `./...`), every package, then the
# sibling-context import ban.
verify-go:
	cd $(GATEWAY) && go build ./...
	cd $(GATEWAY) && go vet ./...
	cd $(GATEWAY) && go test -count=1 -p 1 ./internal/directory/... ./internal/checkout/... ./internal/sdui/... ./internal/ads/... ./internal/catalog/... ./internal/cartstock/...
	cd $(GATEWAY) && go test -count=1 -p 1 ./...
	cd $(GATEWAY) && go run ./tools/importlint

# 2b) Race/retry gate (docs/qa/CI_TEST_STRATEGY.md Level 2): the financial and state-machine
# packages re-run under the race detector, which is what an idempotency or a duplicate-row defect
# (DEF-001/DEF-002) shows up in and a plain `go test` does not. Same harness, same throwaway stack.
test-backend-race: verify-migrations
	cd $(GATEWAY) && go test -race -count=1 -p 1 ./internal/checkout/... ./internal/delivery/... ./internal/cartstock/... ./internal/rewards/... ./internal/tax/...

# Schema gate: `cmd/dbcheck` asserts the migrated-but-unseeded schema and data invariants, so CI
# runs it between "apply migrations" and "seed" (see test-backend above). Needs a migrated database;
# exits 0 with a loud skip message when DATABASE_URL is unset — a skip is never a pass.
verify-db:
	@cd $(GATEWAY) && { set -a; [ -f .env ] && . ./.env >/dev/null 2>&1; set +a; }; \
	if [ -z "$$DATABASE_URL" ]; then \
		echo "verify-db SKIPPED: DATABASE_URL unset — not a pass"; \
	else \
		go run ./cmd/dbcheck; \
	fi

# 3) Frontend: strict typecheck + dependency boundaries + unit tests, both clients. `next build` is
# deliberately NOT here: its `prebuild` env guard needs NEXT_PUBLIC_GATEWAY_URL, so CI runs it as its
# own step and this target stays runnable on a machine with no build environment.
test-frontend:
	@echo "== mobile: ts:check =="
	cd $(MOBILE) && npm run ts:check
	@echo "== mobile: check:boundaries =="
	cd $(MOBILE) && npm run check:boundaries
	@echo "== mobile: jest =="
	cd $(MOBILE) && npm test -- --ci
	@echo "== portal: tsc --noEmit =="
	cd $(WEB) && npx tsc --noEmit
	@echo "== portal: vitest =="
	cd $(WEB) && npm test

# 4) Landing page: the public seller application (`/sell-with-us`) calls the same gateway endpoints
# the app does, so its strict typecheck, theme contract, unit tests and production build are part of
# the gate. Bun is its package manager (the lockfile is `bun.lock`); a machine without Bun skips
# loudly, like `verify-db` without a database — a skip is never a pass.
test-landing:
	@if ! command -v bun >/dev/null 2>&1; then \
		echo "test-landing SKIPPED: bun not installed — not a pass"; \
		exit 0; \
	fi
	cd $(LANDING) && bun install --frozen-lockfile
	@echo "== landing: typecheck =="
	cd $(LANDING) && bun run typecheck
	@echo "== landing: check:theme =="
	cd $(LANDING) && bun run check:theme
	@echo "== landing: vitest =="
	cd $(LANDING) && bun run test
	@echo "== landing: build =="
	cd $(LANDING) && bun run build

# One area at a time, for a quick loop while editing (CI still runs the whole gate).
verify-web:
	cd $(WEB) && npx tsc --noEmit

verify-mobile:
	cd $(MOBILE) && npm run ts:check && npm run check:boundaries

# E2E (Playwright, e2e/): the landing-page seller application always runs. The gateway-backed
# envelope probe runs against E2E_GATEWAY_URL when set, else against the throwaway stack
# docker-compose.test.yml starts on 127.0.0.1:8080 (migrations + seed, Valkey, Mongo, the gateway
# image); it skips loudly only when neither exists — never a pass, never production.
verify-e2e:
	./scripts/verify-e2e.sh

graphify:
	graphify update .
