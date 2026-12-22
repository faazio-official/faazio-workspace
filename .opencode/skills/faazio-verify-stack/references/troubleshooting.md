# verify-stack troubleshooting notes

- **`make verify-db` needs `DATABASE_URL`**: it reads `server/gateway/.env`. Without it the schema
  gate skips (never call that a pass). CI runs it between "apply migrations" and "seed".
- **`cmd/dbcheck` is not part of `make test-backend`**: `test-backend` = `verify-migrations` +
  `verify-go`. Run `make verify-db` explicitly for the migrated-but-unseeded schema gate.
- **`next build` in CI**: the `frontend` job runs `npx next build` after `make test-frontend` and
  needs `NEXT_PUBLIC_GATEWAY_URL`; a typecheck alone does not catch Next-only prerender failures.
- **`make test-landing` without bun**: the target installs and builds with bun and skips loudly if
  `bun` is missing — report the skip, do not count it as green.
- **Playwright (`make verify-e2e`)**: uses `./scripts/verify-e2e.sh`; the gateway-backed envelope
  probe runs against `E2E_GATEWAY_URL` when set, else against the throwaway `docker-compose.test.yml`
  stack on `127.0.0.1:8080`, and skips loudly only when neither exists. A skip is not a pass.
- **Gradle / native build fails locally with SIGKILL**: `systemd-oomd` kills local Gradle builds.
  Native builds are CI-only (`android-debug.yml`, `release-apk.yml`, `ios-release.yml`). See
  `docs/RUNBOOKS/TROUBLESHOOTING.md`.
- **Generated drift**: `make gen-types` and `make contracts` regenerate and compare; never hand-edit
  `client/web/platform/src/lib/auth/capabilities.generated.ts` or
  `shared/generated/gateway-contracts.ts`.
- **Migration prefix duplicates**: `make verify-migrations` fails on duplicate numeric prefixes; a
  new migration needs the next unique `NNNN_` prefix.
- **Exit status hygiene**: use `set -o pipefail` before piping; never append `; echo $?` or `|| true`.
- **Runner probe**: `make verify-probe` prints TERMINAL or REMOTE; on REMOTE push an `ai/<task>`
  branch and read the `Verify` workflow (`gh run watch`, `gh run view --log-failed`).
