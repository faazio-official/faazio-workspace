# AGENTS.md — server/

Scope: `server/gateway` (Go Chi modular monolith, production) + `server/supabase` (migrations, seed).
Root `AGENTS.md` still applies; this file adds what a server change needs.

## Commands (from `server/gateway/`)
```bash
go build ./... && go vet ./... && go test -count=1 ./...   # or: make verify-go from the repo root
go run ./cmd/dbcheck                              # schema/data assertions, exits 1 on any mismatch
go run ./tools/importlint                         # sibling-context import ban
```
`cmd/dbcheck` is a gate, not a report: every probe asserts an expected value and the process exits 1
when one fails. Add a probe for every structural change a migration makes (column, index, enum label,
guard function, backfilled invariant) in the same change.

## Migrations (`server/supabase/migrations/`)
- One file per change, `NNNN_snake_case.sql`, **unique numeric prefix**, strictly increasing. Never
  reuse or renumber a prefix that already shipped — a rename after apply loses the only record of
  what ran.
- Idempotent where possible (`if not exists`, `create or replace`, `do $$ … exception when
  duplicate_object`), because the same file may be replayed.
- Apply from a dev terminal only: `server/supabase/apply-migration.sh` (reads `DATABASE_URL` from
  `server/gateway/.env`). Render never migrates. See `docs/RUNBOOKS/DATABASE_MIGRATIONS.md`.
- Any data assertion a migration guarantees (no duplicate active phone, no NULL variant group,
  backfilled asset ids) gets a matching `cmd/dbcheck` probe.

## Contract changes
Changing a table/column/index/route/event/enum label is a cross-package change: grep the repo for the
SQL object name, the route path, the JSON field and the enum string before editing, and update
`docs/architecture/monolith-breakdown.md` §1 and `docs/architecture/db-schema.md` in the same change.

## Data
No hardcoded returns, no in-memory seed as runtime origin, no fake latency. Every read/write goes to
Supabase Postgres/MongoDB through the gateway. Seed files bootstrap only.
