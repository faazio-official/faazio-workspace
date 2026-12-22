---
name: faazio-verify-stack
description: "Use when you need to verify a change in the Faazio repo — running the right make/area gate, reading real exit status, and reporting pass/fail/skip honestly. Triggers: 'run tests', 'verify', 'make verify', 'check the build', 'is CI green', or before claiming any change is done."
---

# Faazio verify stack

Pick the smallest gate that covers the files you changed, run it in the foreground, read the real
exit status, then report what ran. `Makefile` is the single source of truth; CI
(`.github/workflows/verify.yml`) runs the same targets in five jobs: `types`, `backend`,
`frontend`, `landing`, `e2e`.

## 1. Settle the runner first

```bash
make verify-probe     # prints TERMINAL or REMOTE
```

- **TERMINAL** (this dev machine): run targets locally, repo root.
- **REMOTE** (no shell/toolchain): never simulate the gate. Push an `ai/<task-name>` branch (never
  `main`), read the `Verify` run via `gh run watch` / `gh run view --log-failed` or the harness check
  tool, fix from the log, report `verified in CI: Verify <green|red> — run <id/link>`.

## 2. Choose the target

| You changed | Run |
|---|---|
| Anything, before done | `make verify` (gen-types → contracts → test-backend → test-frontend → test-landing → verify-e2e) |
| `server/gateway/**` | `make verify-go` (build, vet, named contract packages, `go test ./...`, `tools/importlint`) |
| `server/supabase/**` | `make verify-migrations`; with `DATABASE_URL`: `make verify-db` (before seed) then `make test-backend` |
| `client/mobile/**` | `make verify-mobile` (`npm run ts:check` + `check:boundaries`); full: `make test-frontend` (adds jest) |
| `client/web/platform/**` | `make verify-web` (`tsc --noEmit`); full: `make test-frontend`; build: `npx next build` in `client/web/platform` (needs `NEXT_PUBLIC_GATEWAY_URL`) |
| `client/web/landingpage/**` | `make test-landing` (bun install, typecheck, `check:theme`, vitest, build) |
| `e2e/**` | `make verify-e2e` (`./scripts/verify-e2e.sh`) |
| generated capabilities | `make gen-types` (fails on drift after regeneration) |
| gateway contracts | `make contracts` (fails on drift from `cmd/contractgen`) |

## 3. Exact single checks (when a target is too broad)

```bash
cd server/gateway && go build ./... && go vet ./... && go test -count=1 ./...
cd server/gateway && go test -count=1 ./internal/catalog/...
cd client/web/platform && npx tsc --noEmit && npm run test && npm run lint && npm run check:theme
cd client/mobile && npm run ts:check && npm run check:boundaries && npm test -- --ci
cd e2e && npx playwright test tests/<spec>.spec.ts
```

## 4. Reporting rules

- Keep the runner's exit status: no `| tail` without `set -o pipefail`, no `; echo $?`, no `|| true`.
- Name the target you ran and its real result. A skip (missing `DATABASE_URL`, missing `bun`,
  `node_modules` absent, CI run not watched) is **not** a pass — say what was skipped and why.
- A failing check is fixed in code, never by widening, skipping, deleting or `|| true`ing a target.
- Native Android/iOS builds are CI-only (`android-debug.yml`, `release-apk.yml`, `ios-release.yml`).
  Never run Gradle locally.
- Full failure/triage notes: `references/troubleshooting.md`.
