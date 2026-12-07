# Faazio — one gate for "done". `make verify-all` must exit 0 before a change is reported complete.
SHELL := /bin/bash

.PHONY: verify-all verify-migrations verify-go verify-web verify-mobile verify-db graphify

verify-all: verify-migrations verify-go verify-web verify-mobile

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
