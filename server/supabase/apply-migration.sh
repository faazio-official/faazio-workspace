#!/usr/bin/env bash
#
# apply-migration.sh — apply Supabase SQL from a developer terminal or CI.
#
# Credentials come from DATABASE_URL in the process environment (CI secret) or the git-ignored
# server/gateway/.env (developer). SQL is applied by `server/gateway/cmd/migrate` (pgx, no psql,
# no Docker). Render never applies migrations (distroless); see docs/RUNBOOKS/DATABASE_MIGRATIONS.md.
#
# Usage:
#   server/supabase/apply-migration.sh <file.sql> [more.sql ...]   # apply explicit files, in order
#   server/supabase/apply-migration.sh --from 0046 [--seed]        # apply migrations >= 0046
#   server/supabase/apply-migration.sh --all [--seed]              # fresh DB: all migrations (+seed)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
MIGRATIONS_DIR="$SCRIPT_DIR/migrations"
SEED_FILE="$SCRIPT_DIR/seed/0001_seed.sql"
ENV_FILE="$ROOT/server/gateway/.env"
GATEWAY_DIR="$ROOT/server/gateway"

usage() {
  sed -n '2,12p' "${BASH_SOURCE[0]}" | sed -E 's/^# ?//'
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

# DATABASE_URL may come from the process environment (CI: GitHub Actions secret) or from the
# git-ignored .env on a developer machine. Only require the file when neither is available.
if [[ -z "${DATABASE_URL:-}" && ! -f "$ENV_FILE" ]]; then
  echo "error: DATABASE_URL unset and $ENV_FILE not found" >&2
  exit 1
fi

FILES=()
DO_ALL=0
DO_SEED=0
FROM=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --all) DO_ALL=1; shift ;;
    --seed) DO_SEED=1; shift ;;
    --from)
      FROM="${2:-}"
      [[ -n "$FROM" ]] || { echo "error: --from needs a migration number (e.g. 0046)" >&2; exit 1; }
      shift 2
      ;;
    --*)
      echo "error: unknown option $1" >&2
      usage
      exit 1
      ;;
    *)
      # Resolve to an absolute path now: the migrator is invoked from $GATEWAY_DIR (below), so a
      # relative arg would otherwise be looked up from the wrong directory.
      FILES+=("$(cd "$(dirname "$1")" && pwd)/$(basename "$1")")
      shift
      ;;
  esac
done

if [[ $DO_ALL -eq 1 ]]; then
  mapfile -t FILES < <(find "$MIGRATIONS_DIR" -maxdepth 1 -name '*.sql' | sort)
elif [[ -n "$FROM" ]]; then
  mapfile -t FILES < <(
    find "$MIGRATIONS_DIR" -maxdepth 1 -name '*.sql' | sort |
      awk -F/ -v from="$FROM" '{ n = $NF; if (n + 0 >= from + 0) print }'
  )
elif [[ ${#FILES[@]} -eq 0 ]]; then
  echo "error: nothing to apply (pass a file, --from NNNN, or --all)" >&2
  usage
  exit 1
fi

if [[ $DO_SEED -eq 1 ]]; then
  FILES+=("$SEED_FILE")
fi

for f in "${FILES[@]}"; do
  [[ -f "$f" ]] || { echo "error: no such file: $f" >&2; exit 1; }
done

echo "→ applying ${#FILES[@]} file(s) via server/gateway/cmd/migrate"
(cd "$GATEWAY_DIR" && go run ./cmd/migrate -env "$ENV_FILE" "${FILES[@]}")