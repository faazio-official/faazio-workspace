# AGENTS.md — Faazio SuperApp

Single waypoint map for every agent harness. `CLAUDE.md` imports this file; OpenCode adds
`.opencode/instructions.md` (runner declaration). Per-surface rules live in nested `AGENTS.md`
files; repeatable multi-step workflows live in `.opencode/skills/` (3-level: `SKILL.md` +
`references/*.md`). Read this file, then the nested file for the directory you are changing.

## Session resume (`continue`)

When the user writes `continue` (or resumes in a fresh session) and `SCRATCHPAD.md` + `TODOS.md` exist, read both first and execute only the single next `[ ]`/`[~]` clip from the `TODOS.md` Active Story Queue.

## Mandate

Build **lightweight, fast, secure**. No dead code, no unused deps, no secrets/PII in logs; tokens
via `react-native-keychain`; prescriptions and payments never in plain logs.

## Shipping surfaces

| Path | What | Status |
|---|---|---|
| `client/mobile/` | Bare React Native 0.86 SuperApp — Android flavors `customer` / `delivery` / `seller`, iOS customer only | **Shipping** (see `client/mobile/AGENTS.md`) |
| `client/web/platform/` | Next.js App Router Partner Portal (`app.faazio.com`) | **Shipping** (see `client/web/platform/AGENTS.md`) |
| `client/web/landingpage/` | Marketing site + seller application, TanStack Start + Nitro, Bun, Vercel | **Shipping** (see `client/web/landingpage/AGENTS.md`) |
| `client/web/vite-reference/` | Vite/TanStack reference snapshot | **REFERENCE ONLY — non-shipping; do not edit as production code** |
| `client/web/seller app vite reference/` | Seller Vite reference snapshot | **REFERENCE ONLY — non-shipping; do not edit as production code** |
| `client/web/Delivery app vite Reference./` | Delivery Vite reference snapshot | **REFERENCE ONLY — non-shipping; do not edit as production code** |
| `server/gateway/` | Go Chi modular monolith (production API) | **Shipping** (see `server/AGENTS.md`) |
| `server/supabase/` | Postgres migrations + seed | **Shipping** (see `server/AGENTS.md`) |
| `data/` | SDUI source of truth (`@data/*`), ownership in `data/DATA_CONTROL.md` | — |
| `docs/` | Architecture, `MASTER_AUDIT.md` (single living audit), `flows/`, `RUNBOOKS/`, `UI_DESIGN_SYSTEM.md` | — |
| `.opencode/skills/` | Canonical project skills (graphify, e2e-flow-verifier, forensic-audit, systematic-debugging, faazio-verify-stack, faazio-audit-readonly) | — |

Terminology: "web app" = `client/web/` (portal, plus landing page when stated). "app" = `client/mobile/`.
Mobile feature modules live under `client/mobile/src/features/` (auth, call, cart, catalog, customer,
delivery-partner, ecommerce, favourites, food, home, notifications, onboarding, pharma, product,
profile, quickadd, rewards, search, seller-onboarding, seller-partner, sub-app) — trust the directory
listing over this list.

## Verified commands

`Makefile` is the single source of truth for commands. `make verify` (`Makefile:20`) runs
`gen-types contracts test-backend test-frontend test-landing verify-e2e`.

| CI job (`.github/workflows/verify.yml`) | Command | Notes |
|---|---|---|
| `types` | `make gen-types` | Regenerates `client/web/platform/src/lib/auth/capabilities.generated.ts` and fails on drift; `make contracts` checks `shared/generated/gateway-contracts.ts` |
| `backend` | `make verify-db` then `make test-backend` | `verify-db` runs `cmd/dbcheck` **before seed** (`Makefile:95`, skipped if `DATABASE_URL` unset); `test-backend` (`Makefile:65`) = `verify-migrations` + `verify-go` (build, vet, named contract packages, `go test ./...`, `tools/importlint`) — it does **not** run `cmd/dbcheck` |
| `frontend` | `make test-frontend`, then `npx next build` in `client/web/platform` | mobile `ts:check` + `check:boundaries` + jest; portal `tsc --noEmit` + vitest. `next build` needs `NEXT_PUBLIC_GATEWAY_URL` and is CI-only in the gate |
| `landing` | `make test-landing` | bun install + typecheck + `check:theme` + vitest + build (skips loudly if bun missing) |
| `e2e` | `make verify-e2e` | `./scripts/verify-e2e.sh` (Playwright under `e2e/`) |

Quick loops: `make verify-go`, `make verify-mobile`, `make verify-web`, `make test-backend-race`,
`make verify-probe` (prints TERMINAL or REMOTE). `make verify-all` = `make verify`.

Native Android/iOS builds are **CI-only**: never run `npm run android`, `react-native run-android`
or `./gradlew` locally. Dispatch `android-debug.yml` / `release-apk.yml` / `ios-release.yml` (see
`docs/RUNBOOKS/CI_PIPELINE.md`, `docs/RUNBOOKS/RELEASE.md`, `docs/RUNBOOKS/TROUBLESHOOTING.md`).
Migrations: CI applies them on merge to `main` (`deploy-migrations.yml`); manual apply via
`server/supabase/apply-migration.sh` (`docs/RUNBOOKS/DATABASE_MIGRATIONS.md`) — no `psql`, no Docker.

## Boundaries

**Always**
- Read the nested `AGENTS.md` for the directory before editing it; read `docs/UI_DESIGN_SYSTEM.md`
  before any UI work.
- Run the gate for what you changed (`make verify` or the area target) and report real results; a
  skip (no `DATABASE_URL`, no bun) is never a pass.
- Keep generated code generated: `make gen-types` / `make contracts`, never hand-edit.
- Sweep callers/wire forms before changing a model, SQL column, JSON key, route, enum or cache key.
- Update the mapped doc when the change makes it wrong (`docs/user-interaction-workflow/`,
  `docs/FAAZIO_USER_FLOW_GUIDE.md`, `docs/architecture/*`, `docs/RUNBOOKS/*`).
- Use DB-driven data only: no fixtures, fake latency or in-memory seeds as an online origin.

**Ask first**
- Anything that edits approved scope, changes an existing API response shape/route/enum/DB column,
  or adds a dependency.
- Creating or deleting a git branch, or touching `Makefile` targets / CI with new checks.
- Database migrations or anything against a shared/live database.
- Replacing a shipping surface's toolchain or stack.

**Never**
- `git commit`, `git push`, `git branch`, `git checkout -b`, force-push or rewrite history unless
  the user asked in this conversation.
- Edit anything under `.github/workflows/` or delete/weaken/skip a Makefile target or test to make
  a branch pass.
- Commit or log secrets, `.env` values, tokens, DB URLs or PII.
- Run Gradle / native builds locally; hardcode secrets; bypass auth or security policies.
- Claim a doc or graph sync happened unless it actually did.

## Spec-Anchored Behavior Guardrails

- **Flow registry:** `docs/flows/INDEX.md` lists every flow (shared entities/statuses/events).
  Before editing, run `node scripts/check-flows.mjs --impact <paths>` and read the matched
  `docs/flows/<domain>/<flow-id>.md`; validate with `node scripts/check-flows.mjs`.
  Playbooks: `/flow-audit`, `/flow-impact`, `/spec-delta`, `/spec-sync`.
- **Source of truth:** Read only the relevant flow spec(s) in `docs/flows/<domain>/` and
  superseding ADRs in `docs/decisions/`. Do NOT load `docs/FAAZIO_USER_FLOW_GUIDE.md` (legacy master guide)
  into context unless explicitly asked for historical comparison.
- **Delta-first for behavior changes:** For new features or business-rule changes, run
  `/spec-delta` to draft `ADDED / MODIFIED / REMOVED / RENAMED` deltas before editing code.
  Escape hatch: skip spec ceremony for tiny bug fixes, typos, styling tweaks, or 1-file
  refactors that do not change behavior.
- **Test-independence rule:** Acceptance tests mapped in `docs/flows/TRACEABILITY.md` are the
  contract. Do NOT weaken, delete, or rewrite their assertions to make code pass. If code and
  spec/test conflict, STOP and flag `[CONFLICT]` for human review.
- **Sync on exit 0 only:** Run `/spec-sync <slug>` only after the linked acceptance test exits
  `0` (via `scripts/verify-local.sh` for local runtime/DB/E2E tests).
- **Separation of concerns:** Keep active slices/TODOs in `.planning/STATE.md`, never inside
  `docs/flows/` or `docs/decisions/`.

## Execution Loop Guardrails (Strict)

Anti-loop workflow: `.planning/STATE.md` is the single source of task state (keep it ≤35 lines).
Commands: `/plan-slices` (read-only decomposition into atomic vertical slices), `/next-slice`
(execute exactly one `[ ]` row in a fresh session).

- **Plan first, execute one slice at a time.** Do not bundle multi-layer work into one run; split
  into vertical slices that each touch one concern end-to-end.
- **State lives in `.planning/STATE.md`.** Update status and the 4-bullet handoff as slices finish;
  never rely on chat memory or prose scratchpads as the checklist.
- **Done means a deterministic exit code `0`.** A slice is `[x]` only when its listed verify
  command exits `0` (typecheck alone is not verification). Record the command and result.
- **Local env safety.** Run local runtime/DB/E2E checks through `scripts/verify-local.sh` so
  `.env` files cannot silently point dev work at hosted/prod APIs, DBs or caches. Report "Not
  verified" rather than claiming a skip passed.
- **No premature completion.** Do not mark a slice done or report a long open-items list in place
  of finishing a slice that fits in scope; stop and split instead.

## Git & Branching Guardrails (Strict)

Full workflow: `.agents/skills/git-hygiene/SKILL.md`.

- **Never commit or push directly to protected branches (`main`, `master`,
  `client/updatedwebui`).** Check `git branch --show-current` first; if on a protected branch,
  branch as `<type>/<short-kebab-description>` (or `ai/<task-name>`).
- **Zero noisy commits.** Do NOT create separate commits for lint fixes, typos, debugging, or
  follow-up tweaks to the same task.
- **Amend instead of stacking WIP commits.** If the previous unpushed commit on the current branch
  belongs to the same task, stage and run `git commit --amend --no-edit` (or update the message)
  instead of adding a new commit.
- **Conventional Commits only.** Subject must match `<type>(<scope>): <imperative summary>` under
  50 chars (`feat`, `fix`, `refactor`, `test`, `docs`, `chore`), no trailing period.
- **Never push automatically.** Ask for explicit confirmation before `git push` or
  `git push --force-with-lease`.
- **Never rewrite pushed history** on `main` or `client/updatedwebui` (Lovable-connected).

## Single living audit (mandatory)

Update `docs/MASTER_AUDIT.md` whenever any feature, route, action, migration, or test status
changes; never create new standalone audit markdown files.

## Docs map (authoritative references)

- `ARCHITECTURE.md` — mobile + backend design; `docs/README.md` — docs index.
- `docs/architecture/mvp-backend.md` — production backend; `monolith-breakdown.md` — context →
  package map; `db-schema.md`, `web-portal.md`, `mobile-app.md`, `data-layer-sdui.md`.
- `docs/user-interaction-workflow/` — non-normative historical flow detail (+ `KNOWN_GAPS.md`); canonical flow authority is `docs/flows/INDEX.md`.
- `docs/UI_DESIGN_SYSTEM.md` — UI direction, tokens, done checklist (read before UI work).
- `docs/FAAZIO_USER_FLOW_GUIDE.md` — client-facing visual flow map.
- `docs/RUNBOOKS/` — release, CI, migrations, troubleshooting, Firebase auth, portal auth.
- `docs/SUPERADMIN_AUDIT.md` + `docs/UI_AUDIT_RUBRIC.md` — Super Admin audit workflow
  (full detail: `client/web/AGENTS.md`). Prod browser is read-only: no Delete/Approve/Save/status
  toggles on `app.faazio.com`.

## Graphify (optional local tooling)

`graphify-out/` is **not committed** (built locally with `make graphify` / `graphify update .` or
`graphify extract . --code-only`; the workflow `.github/workflows/graphify.yml` builds it in CI but
it is not in git). Use graph queries **only if `graphify-out/GRAPH_REPORT.md` exists**; otherwise
fall back to `rg` + `Read`. Never read `graphify-out/graph.json` directly. Full recipe:
`.opencode/skills/graphify/SKILL.md`.

## Pre-test roadmap & action inventory

- Root `TODOS.md` is the batch-by-batch execution checklist (health, seed matrix, batches 1A–12).
- `node scripts/inventory-actions.mjs` parses source on disk and writes `e2e/artifacts/action-inventory.json`;
  `--write-todos` refreshes the table in `TODOS.md`; `--verify-todos` exits `1` if any discovered page,
  screen, Go route, SQL table, action or cross-platform connection is missing from `TODOS.md`.
- Evidence videos: `e2e/videos/INDEX.md` + `e2e/helpers/videoRecorder.ts` (web) and
  `e2e/scripts/record_android_feature.sh` (Android).

## Verification runner

Run `make verify-probe`. **TERMINAL** (this dev machine): run the gate locally. **REMOTE** (no
shell/toolchain): push an `ai/<task-name>` branch (never `main`), read `Verify` in CI, fix from the
log, and report "verified in CI: `Verify` green — run <id/link>".

## Repeatable workflows (skills)

- `.opencode/skills/faazio-verify-stack/SKILL.md` — run the gate/area targets and report evidence.
- `.opencode/skills/faazio-audit-readonly/SKILL.md` — read-only audit protocol (prod read-only,
  evidence logging, DB migration safety).
- `.opencode/skills/graphify/SKILL.md` — graph query/build recipe (references in `references/`).
