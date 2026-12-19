# QA execution guide

Every command below is a `Makefile` target, run from the repository root.

| Goal | Command |
| --- | --- |
| Everything the PR gate runs | `make verify` |
| Race/retry gate (needs Postgres + Valkey) | `make test-backend-race` |
| Backend (build, vet, tests, boundary lint) | `make test-backend` |
| Schema assertions (migrated, unseeded DB) | `make verify-db` |
| Migration prefix hygiene | `make verify-migrations` |
| Generated types / wire contracts drift | `make gen-types` / `make contracts` |
| Mobile + portal | `make test-frontend` |
| Landing page | `make test-landing` |
| Playwright | `make verify-e2e` |
| Which runner am I? | `make verify-probe` |

## Backend integration prerequisites

Start throwaway services (matching the `verify.yml` service containers):

```bash
docker run -d --name qa-pg -e POSTGRES_PASSWORD=faazio -e POSTGRES_DB=faazio -p 5432:5432 \
  pgvector/pgvector:pg16
docker run -d --name qa-valkey -p 6379:6379 valkey/valkey:8-alpine
export DATABASE_URL="postgres://postgres:faazio@127.0.0.1:5432/faazio?sslmode=disable"
export TEST_DATABASE_URL="$DATABASE_URL"
export TEST_VALKEY_URL="redis://127.0.0.1:6379/0"
```

Then, in order (the order matters — the schema gate asserts the migrated-but-unseeded state):

```bash
for f in server/supabase/migrations/*.sql; do
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"
done
make verify-db
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f server/supabase/seed/0001_seed.sql
make test-backend-race
```

A `testenv.Pool(t)` test skips loudly when `TEST_DATABASE_URL` is unset — a skip is not a pass.

## E2E

```bash
cd e2e && npm install && npx playwright install chromium
# landing-page spec + the gateway envelope probe on the throwaway docker compose stack:
make verify-e2e
# override the stack with a STAGING gateway (never production):
E2E_GATEWAY_URL=https://<staging-gateway> make verify-e2e
```

Without `E2E_GATEWAY_URL` and without docker the envelope probe skips loudly (a skip is never a
pass). The probe needs a real shop photo: the script seeds one unclaimed DRAFT `media.assets` row
per run and passes it as `E2E_SHOP_PHOTO_ID`.

## Rules for test data

- One run identifier per run; every synthetic actor (customer, seller, rider, admin) carries it.
- Clean up by that identifier only; a broad `delete from checkout.orders` is forbidden.
- Never point a suite at production or use production customer data.
- Delete the service containers afterwards (`docker rm -f qa-pg qa-valkey`).
