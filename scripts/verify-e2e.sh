#!/usr/bin/env bash
# E2E gate: Playwright specs under e2e/ against the real landing page and the real gateway.
# Called only from the Makefile `verify-e2e` target — never inline in YAML.
#
# When E2E_GATEWAY_URL names a gateway, the specs talk to it (staging only — never production,
# docs/qa/CI_TEST_STRATEGY.md rule 1). When it is unset and docker is available, this starts the
# throwaway stack in docker-compose.test.yml (pgvector Postgres running every migration then the
# seed, Valkey, Mongo and the real gateway image on 127.0.0.1:8080), so the gateway-backed probe
# really runs in CI instead of skipping, and tears it down on exit.
set -euo pipefail
cd "$(dirname "$0")/../e2e"

compose() {
  docker compose -f ../docker-compose.test.yml "$@"
}

stack_started=0
cleanup() {
  if [ "$stack_started" = 1 ]; then
    compose down -v >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [ -z "${E2E_GATEWAY_URL:-}" ] && command -v docker >/dev/null 2>&1; then
  echo "== e2e: starting the throwaway gateway stack (docker-compose.test.yml) =="
  # Start the dependencies first: the Postgres entrypoint answers its compose healthcheck on the
  # Unix socket while it is still applying the migrations (its temporary init server listens on the
  # socket only), so a gateway started at that moment exits on `db: ping postgres ... connection
  # refused`. Wait for the real TCP server, then start the gateway against the seeded database.
  compose up -d --build postgres valkey mongo
  stack_started=1
  pg_ready=0
  for _ in $(seq 1 150); do
    if compose exec -T postgres pg_isready -h 127.0.0.1 -U postgres -d faazio >/dev/null 2>&1; then
      pg_ready=1
      break
    fi
    sleep 2
  done
  if [ "$pg_ready" != 1 ]; then
    echo "e2e: the compose Postgres never accepted TCP connections on 5432" >&2
    compose logs postgres >&2 || true
    exit 1
  fi
  compose up -d gateway
  # The gateway image has no compose healthcheck (distroless: no curl to run one), so wait on its
  # own /health probe instead of a sleep.
  ready=0
  for _ in $(seq 1 60); do
    if curl -fsS http://127.0.0.1:8080/health >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 2
  done
  if [ "$ready" != 1 ]; then
    echo "e2e: the gateway stack never answered /health on http://127.0.0.1:8080" >&2
    compose logs gateway >&2 || true
    exit 1
  fi
  export E2E_GATEWAY_URL="http://127.0.0.1:8080"
  # POST /public/sellers claims one PUBLIC image/avif DRAFT per shop photo (media.assets), so the
  # probe needs a real, unclaimed asset row: one per run, named after the run, so a re-run never
  # collides with the row an earlier run promoted to ACTIVE.
  E2E_SHOP_PHOTO_ID="e2e-photo-$(date +%s)-${RANDOM}"
  export E2E_SHOP_PHOTO_ID
  compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d faazio -c \
    "insert into media.assets (id, owner_type, owner_id, kind, bucket, r2_key, mime, bytes, hash, status, created_by)
     values ('${E2E_SHOP_PHOTO_ID}', 'SHOP', '', 'PUBLIC', 'faazio-public',
             'e2e/${E2E_SHOP_PHOTO_ID}.avif', 'image/avif', 1024, '${E2E_SHOP_PHOTO_ID}', 'DRAFT', '')" \
    >/dev/null
fi

if [ ! -d node_modules ]; then
  npm install --no-audit --no-fund
fi
npx playwright install chromium --with-deps >/dev/null 2>&1 || npx playwright install chromium
npx playwright test "$@"
