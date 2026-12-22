# AGENTS.md — server/

Scope: `server/gateway` (Go Chi modular monolith, production) + `server/supabase` (migrations, seed).
Root `AGENTS.md` still applies; this file adds what a server change needs.

## Commands (from `server/gateway/`)
```bash
go build ./... && go vet ./... && go test -count=1 ./...   # or: make verify-go (repo root)
go run ./cmd/dbcheck                                      # schema gate; exits 1 on mismatch
go run ./tools/importlint                                 # sibling-context import ban
```
`make test-backend` (= `verify-migrations` + `verify-go`) does **not** run `cmd/dbcheck`;
`make verify-db` is the schema gate and CI runs it before seed (needs `DATABASE_URL`).
`cmd/dbcheck` asserts rather than reports: add a probe for every structural change a migration
makes (column, index, enum label, guard function, backfilled invariant) in the same change.

## Migrations (`server/supabase/migrations/`)
- One file per change, `NNNN_snake_case.sql`, **unique numeric prefix**, strictly increasing.
  Never reuse or renumber a shipped prefix.
- Idempotent where possible (`if not exists`, `create or replace`, safe `do $$ … exception`),
  because the same file may be replayed.
- Apply from a dev terminal via `server/supabase/apply-migration.sh` (reads `DATABASE_URL` from
  `server/gateway/.env`). Render never migrates; CI applies on merge to `main`
  (`deploy-migrations.yml`). See `docs/RUNBOOKS/DATABASE_MIGRATIONS.md`.
- Any data invariant a migration guarantees gets a matching `cmd/dbcheck` probe.

## Contract changes
A table/column/index/route/event/enum change is a cross-package change: grep the repo for the SQL
object name, route path, JSON field and enum string before editing, and update
`docs/architecture/monolith-breakdown.md` §1 and `docs/architecture/db-schema.md` in the same change.

## Data
No hardcoded returns, no in-memory seed as runtime origin, no fake latency. Every read/write goes
through the gateway to Supabase Postgres/MongoDB; seed files bootstrap only.
