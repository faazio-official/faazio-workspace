# Faazio — one gate for "done". `make verify-all` must exit 0 before a change is reported complete.
# A harness without this toolchain runs the same gate as `.github/workflows/verify.yml` — see AGENTS.md.
SHELL := /bin/bash

.PHONY: verify-all verify-probe verify-migrations verify-go verify-web verify-mobile verify-db graphify

verify-all: verify-migrations verify-go verify-web verify-mobile

# 0) Which verification runner is this harness? TERMINAL = the toolchain is here, so run
# verify-all before reporting done. REMOTE = no node/go/make here (a phone or web chat agent):
# push and read the `Verify` workflow instead — never fake a local pass (see AGENTS.md).
verify-probe:
	@ok=1; for c in go node npx; do command -v "$$c" >/dev/null 2>&1 || ok=0; done; \
	if [ "$$ok" = 1 ]; then \
		echo "TERMINAL: run 'make verify-all' before reporting done"; \
	else \
		echo "REMOTE: do not run the gate here — push and read the 'Verify' run"; \
	fi

# 1) Every migration file has a unique numeric prefix; a duplicate means two changes race the same slot.
verify-migrations:
	@dups="$$(ls server/supabase/migrations/ | sed 's/_.*//' | sort | uniq -d)"; \
	if [ -n "$$dups" ]; then \
		echo "verify-migrations FAILED: duplicate prefix(es): $$dups" >&2; \
		exit 1; \
	fi
	@echo "verify-migrations OK"

# 2) Go: build, vet, test every package, then enforce the sibling-context import ban.
verify-go:
	cd server/gateway && go build ./... && go vet ./... && go test -count=1 ./... && go run ./tools/importlint

# 3) Web platform typecheck (App Router under client/web/platform).
verify-web:
	cd client/web/platform && npx tsc --noEmit

# 4) Mobile typecheck + dependency boundaries.
verify-mobile:
	cd client/mobile && npm run ts:check && npm run check:boundaries

# Optional schema gate: needs server/gateway/.env with DATABASE_URL and every migration applied.
# CI runs this against a throwaway Postgres; locally it exits 1 on any probe mismatch.
verify-db:
	@cd server/gateway && { set -a; [ -f .env ] && . ./.env >/dev/null 2>&1; set +a; }; \
	if [ -z "$$DATABASE_URL" ]; then \
		echo "verify-db SKIPPED: DATABASE_URL unset — not a pass"; \
	else \
		go run ./cmd/dbcheck; \
	fi

graphify:
	graphify update .
