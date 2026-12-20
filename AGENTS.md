# AGENTS.md — Faazio SuperApp

## Core mandate
Build **lightweight, fast, secure**. Every change must justify its size:
- **Lightweight** — small bundle, lean components, no dead code or unused deps.
- **Fast** — efficient rendering, lazy/native where sensible, minimal re-renders.
- **Secure** — never log or commit secrets/PII; tokens via `react-native-keychain`; prescriptions & payments never in plain logs.

## Behavioral guidelines

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

### 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

### 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

### 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

### 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.

## Mandatory Engineering Change Protocol

Every new feature, user flow, business action, API modification, database change, permission change or
UI behaviour modification MUST follow this protocol.

### Phase 1: Investigation (No Coding)

1. Read relevant project documentation.
2. Explore the existing implementation.
3. Query the Graphify knowledge graph.
4. Identify affected frontend components, backend services, APIs, database tables, relationships and
   authorization policies.
5. Identify existing user journeys that depend on the affected functionality.
6. Identify potential breaking changes and backward compatibility concerns.

### Phase 2: Change Planning (No Coding)

Produce an implementation specification containing:

- Requirement and expected behaviour.
- Existing functionality affected.
- Proposed frontend modifications.
- Proposed backend modifications.
- Database schema and migration requirements.
- Authentication and authorization requirements.
- API contract changes.
- Error and edge-case handling.
- Regression test requirements.
- Documentation updates.
- Deployment and rollback considerations.

Do not implement until the user approves the plan.

### Phase 3: Controlled Implementation

After approval:

1. Implement only the approved scope.
2. Preserve existing business logic unless explicitly authorized to change it.
3. Use version-controlled database migrations.
4. Maintain backward compatibility where necessary.
5. Never bypass or weaken security policies to resolve errors.
6. Avoid unrelated refactoring.

### Phase 4: Validation

Before considering implementation complete:

1. Run relevant unit tests.
2. Run integration and API tests.
3. Verify role-based permissions at frontend, backend and database levels.
4. Run affected end-to-end user journeys.
5. Validate database migrations.
6. Check existing functionality for regressions.
7. Report all failed, skipped and successful tests honestly.

### Phase 5: Knowledge Synchronization

Update all affected:

- User flow documentation.
- System flow documentation.
- Database documentation.
- API contracts.
- Role and permission documentation.
- Architecture Decision Records.
- Regression tests.
- Graphify knowledge graph.

Never claim documentation or graph synchronization succeeded unless it was actually completed.

### Phase 6: Release Readiness

Do not declare a change production-ready if:

- Critical tests fail.
- Authorization is unverified.
- Database migrations are unsafe.
- Required documentation is outdated.
- A known critical regression remains unresolved.

Provide a final change report documenting what changed, what was tested, what remains unverified and
any deployment risks.

## Knowledge graph first (mandatory for every AI agent)
Before any raw directory scan, grep, or full-file search in this repository:
1. **Read `graphify-out/GRAPH_REPORT.md` and `graphify-out/wiki/index.md` first.** The graph is
   pre-built and committed to `main` by `.github/workflows/graphify.yml`, so it is present in a
   fresh clone with no shell and no setup.
2. **Traverse the relevant community Markdown files under `graphify-out/wiki/`** to trace
   dependencies, architecture, and key functions before opening any source file — index.md links
   every community article.
3. **Open source files only afterwards**, for the specific `file:line` the report or wiki points at.
- **No shell access:** agents without a terminal (FreeMilk on iPhone/iPad, any phone/chat agent)
  cannot run the `graphify` CLI — never skip the graph because `graphify` is not installed. Rely
  strictly on reading the pre-built files in `graphify-out/` (`GRAPH_REPORT.md`, `wiki/index.md`
  and its community articles).
- Never read `graphify-out/graph.json` directly (too large): read the Markdown report and wiki.

## CI and file boundaries
- The gate is `.github/workflows/verify.yml` + the root `Makefile`. **Never create, modify or delete
  anything under `.github/workflows/`** — and never add an ad-hoc CI script (a `.sh`, a `ci-*.mjs`, a
  second workflow) for a check. Both are a separate, explicit request, never a side effect of a
  feature branch.
- **`Makefile` is the single source of truth for build/test commands.** `make verify` is the whole
  gate (`gen-types` → `test-backend` → `test-frontend`) and each CI job calls one of those targets.
  A new check is a new target called from `verify`, never a command inlined into YAML.
- A red check is fixed in code. Never widen, skip, delete, `|| true` or "temporarily disable" a target
  or a step to make a branch pass; a check nobody saw pass is not a pass.

## End-to-end type safety
- A backend model, API payload, enum label or DB column type is not a one-file change: grep
  `server/`, `client/web/` and `client/mobile/` for every table, column, JSON key and wire form
  touched, and update every consumer in the same commit.
- **Generated code is regenerated, never hand-edited.** The portal's capability list is generated
  from `server/gateway/internal/platform/auth/capabilities.json` into
  `client/web/platform/src/lib/auth/capabilities.generated.ts`: run `make gen-types` and commit the
  result — CI fails on any drift (`gen-types` job).
- **Never break an existing API response shape, route path, enum value or DB column type** without
  updating every consumer plus the matching doc (see "Update docs by default").

## Scope discipline
- A bugfix or feature touches only the code it needs. No drive-by refactor, rename, reformat,
  "while I'm here" cleanup or deletion of unrelated code: it hides the real change from review and is
  reverted. If the fix seems to need a refactor, say so and land the refactor as its own change.
- No placeholder, `TODO` or dead branch is left behind to make a target pass.

## Test-before-fix CI protocol (two-commit PR)
A shell-less harness has no compiler, so the reproduction *is* the proof. On an `ai/<task-name>`
branch:
1. **Commit the failing reproduction test first**, push, and read `Verify` until it fails *on that
   test* (name it in the failed-job log). A test that is green before the fix reproduces nothing.
2. **Commit the minimal fix second**, push, and require every job of `Verify` — the
   `types`, `backend` and `frontend` jobs — green, including the test added in step 1.
Never merge a branch whose only commit is the fix with no red run behind it, and never delete the
reproduction test once it is green.

## Phase: Production (live)
**Status: Production (live).** The backend is a **Go Chi modular monolith** over **Supabase (Postgres) + MongoDB Atlas M0 + Aiven Valkey**, with Cloudflare in front. It serves live data per module (`@mock` → `@server`) and is the production runtime today.
The microservices scaling target — Rust/Tantivy search, CockroachDB, DynamoDB, per-service Postgres — is the **scaling stage** and stays documented. Single authorities: **`docs/architecture/mvp-backend.md`** (production) and **`docs/architecture/monolith-breakdown.md`** (context → package → scaling-service mapping + extraction playbook).
- Production = **one Go Chi modular monolith** (`server/gateway`) hosting all 6 bounded contexts (reads + writes), with Supabase migrations + seed under `server/supabase/`. Extract Rust/Go services only when a scale trigger hits, per `monolith-breakdown.md` — a packaging change, not a rewrite.
- Cache keys/TTLs are **unchanged** (Aiven Valkey + Cloudflare); Supabase is the origin, not the cache.

## Repo map
```
faazio-workspace/
├── (root)          Repo root — docs + project docs only (AGENTS.md, ARCHITECTURE.md, LICENSE, PAGE_CATALOG.md, PENDING_WORK.md, README.md, SELLER_WORKFLOWS.md).
├── client/mobile/  Bare React Native SuperApp (committed android/ + ios/) — ALL active work lives here.
├── client/web/     Partner Portal — Next.js App Router console (`platform/`, shipping) + the Vite/TanStack reference (`vite-reference/`, read-only diff baseline) + the marketing landing page (`landingpage/`, TanStack Start + Nitro, deployed on Vercel — see its README.md). See docs/architecture/web-portal.md.
├── server/         Production Go Chi modular monolith `gateway/` + Supabase migrations/seed (active) + documented scaling-stage microservices (see docs/architecture/mvp-backend.md, monolith-breakdown.md).
├── data/           SDUI source of truth (enterprise-controlled), consumed via @data/*.
├── docs/           Documentation system — architecture deep-dives + user-interaction-workflow/ (end-to-end flow authority) + FAAZIO_USER_FLOW_GUIDE.md (client visual map) + runbooks + UI_DESIGN_SYSTEM.md (see "Documentation map").
└── security/       Security hardening scripts + remediation guide (see "Security").
```
See `ARCHITECTURE.md` (root) for the full mobile + backend design. Data ownership lives in `data/DATA_CONTROL.md`.

## Terminology (authoritative)
- **"web app" / "the web app"** (as said in chat) = the **web platform** = `client/web/` — the Next.js Partner Portal (`client/web/platform/`, shipping) and, when stated, the marketing landing page (`client/web/landingpage/`). It does **not** mean the mobile app.
- **"app" / "mobile app"** = the bare React Native SuperApp under `client/mobile/`.
- When a request says "the web app", scope work to `client/web/` unless the user explicitly says mobile.
- **"run the migration" / "run migrations"** (as said in chat) = apply the SQL to the Supabase database. CI (`.github/workflows/deploy-migrations.yml`) does this automatically on a push to `main` that adds/changes a migration file, using the `DATABASE_URL` Actions secret; for a manual/out-of-band apply run `server/supabase/apply-migration.sh` with the git-ignored `server/gateway/.env` (`DATABASE_URL`). Both drive the Go migrator `server/gateway/cmd/migrate` (pgx; **no `psql`, no Docker**) statement-by-statement. Render never applies migrations (distroless image). Treat it as an actionable request — run the script (or the workflow); do not reply that it "cannot be run". See `docs/RUNBOOKS/DATABASE_MIGRATIONS.md`.

## Super Admin audit & release workflow
Scope: `/admin/super` routes under `client/web/platform/app/admin/super/`, live target
`https://app.faazio.com/admin/super`. Rubric: `docs/UI_AUDIT_RUBRIC.md`; route tracker + verbatim
evidence: `docs/SUPERADMIN_AUDIT.md`; full detail: `client/web/AGENTS.md` → "Super Admin audit &
release workflow".
- Commands: `go test -count=1 ./...` (from `server/gateway`), `npx tsc --noEmit` and `npm run build`
  (from `client/web/platform`), `npx playwright test` (from `e2e`), `make verify` (repo root).
- **One page per iteration** — never redesign all admin pages in one pass.
- **No vision assumptions** — use accessibility snapshots + `getBoundingClientRect()` geometry
  (overflow, clipped text, overlaps, wrapped tabs, card height mismatch, tiny targets).
- **Zero fabricated passes** — log every console error, `4xx`/`5xx`, missing column/metric and
  unverified step verbatim in `docs/SUPERADMIN_AUDIT.md`.
- **Secrets safety** — never print, echo, log or commit keys, tokens, DB URLs, passwords.
- **Prod browser is STRICTLY READ-ONLY** — never click Delete, Archive, Refund, Payout, Approve,
  Save or status toggles on `https://app.faazio.com`; test mutations locally.
- **DB migration safety** — print SQL summary, verify idempotent (`IF NOT EXISTS`, safe defaults, no
  destructive `DROP`/`TRUNCATE`), read-only row-count pre-check first.

## Documentation map
Structured docs live under root `docs/` (mirrors the repo layout):

```
docs/
├── README.md                       # index + reading order
├── DEVELOPER_ONBOARDING.md         # numbered getting-started guide
├── UI_DESIGN_SYSTEM.md             # unslop: direction, 9 passes, tokens, BRAND COLOUR SSOT, theme contract, done checklist
├── UI_AUDIT_RUBRIC.md              # Super Admin UI & metrics audit rubric (KPIs, laws, DOM geometry, event taxonomy)
├── SUPERADMIN_AUDIT.md             # Super Admin per-route audit tracker + verbatim evidence (workflow: client/web/AGENTS.md)
├── FAAZIO_USER_FLOW_GUIDE.md       # client-facing visual map: customer-app + partner-portal flows, buttons & Mermaid diagrams (must stay in sync with code)
├── BRAND_COLOR_MIGRATION.md        # historical royal-purple → brand-blue accent change log + revert (not the colour definition)
├── faazio-delivery-full-audit.md    # read-only end-to-end audit: delivery partner + seller + Super Admin zones/incentives + gateway/DB/cache + design tokens (BUILT/PARTIAL/MISSING/BROKEN with file:line)
├── architecture/                   # deep-dives (mvp-backend, monolith-breakdown, mobile-app, web-portal, data-layer-sdui, server-gateway-plan, db-schema, caching-cloudflare-valkey, sdui-product-rail-zero-items, ads-system-audit, pipeline-forensic-inspection, delivery-forensics, delivery-face-gate-forensics, revenue-forensics)
├── engineering/                    # QA discovery audit + three-layer engineering foundation plan (THREE_LAYER_FOUNDATION_PLAN.md)
├── user-interaction-workflow/      # authoritative end-to-end flows per app (customer, seller, delivery, shared) + KNOWN_GAPS.md
└── RUNBOOKS/                       # operational guides (RELEASE, CI_PIPELINE, IOS_RELEASE_WITHOUT_MACOS, DATA_FIXTURES, DATABASE_MIGRATIONS, FIREBASE_AUTH, PORTAL_AUTH, CODE_GRAPH, TROUBLESHOOTING)
```

Reading order for a new contributor: `AGENTS.md` → `ARCHITECTURE.md` →
`docs/DEVELOPER_ONBOARDING.md` → `data/DATA_CONTROL.md` → `docs/README.md`.
Anyone doing UI work reads `docs/UI_DESIGN_SYSTEM.md` first.
`client/mobile/` also has `docs/` (appstore/playstore/release/test accounts) and `PENDING_WORK.md` (backlog).

## Hard rules
1. **Wait for user intent.** Do NOT build screens/pages until explicitly requested. The gateway (`server/gateway`) + Supabase migrations (`docs/architecture/mvp-backend.md`) are the sanctioned, already-live server scope — extend them only when explicitly requested.
2. **UI craft** — any new screen, page, component, or visual change on the web platform, the landing page, or the mobile app follows **`docs/UI_DESIGN_SYSTEM.md`** (the unslop skill, adapted for this repo). Read it before writing UI. It is not optional polish: it defines the direction, the nine passes, the token contract, the theme contract, and the done checklist. Never hardcode a colour literal where a token exists; never patch a token gap with a `dark:` variant.
3. **Imports** — `@/` → `client/mobile/src/`, `@data/` → root `data/`.
4. **State** — shared state ONLY in Zustand stores under `src/state/`. Keep components presentational; read via selectors. No duplicate shared state.
5. **Modularity** — small components under `src/components/`; screen helpers under their `src/features/<module>/`; shared widgets under `src/components/shared/`. Reuse before duplicating (avoid parallel mock copies).
6. **Navigation** — all routes typed in `src/navigation/AppNavigator.tsx`; screens use `NativeStackScreenProps`.
7. **Native permissions** — document in `android/app/src/main/AndroidManifest.xml` + the iOS plist (`ios/Faazio/Info.plist`; selected by `INFOPLIST_FILE`) and gate with consent dialogs before hardware.
8. **Brand** — always use the Faazio logo (`<FaazioLogo />`), never raw text placeholders. The brand colour is **Faazio Blue**, defined once in `docs/UI_DESIGN_SYSTEM.md` §5 — reference it by document, never restate the hex in another file.
9. **Layout** — full-viewport, non-scrollable (`h-[100dvh]`), no faux device borders/notches.
10. **Boundaries** — cross-sub-app access only via Home. Enforced by `check:boundaries`.
11. **Docs** — architecture deep-dives live in `docs/architecture/`, operational guides in `docs/RUNBOOKS/`; update `docs/README.md` and the "Documentation map" when adding docs.
12. **Refactor-doc freshness** — any new server function/handler/package, DB table/column/index, cache key/TTL, endpoint, or `GatewayClient` method MUST update `docs/architecture/monolith-breakdown.md` (ownership table + extraction checklist) in the same change. PRs that add server code without the doc touch fail review. If no doc change is needed, state why in the PR.
13. **User Interaction Workflow freshness** — any code change that touches a user-facing flow (screen, route, tab, bottom sheet, action, store, `GatewayClient` method, endpoint, or DB read/write in a flow) MUST update the matching page under `docs/user-interaction-workflow/<app>/<domain>/` in the same change. A PR that ships behavior without the workflow page is incomplete and fails review. No **undocumented** partial or half-built user-interaction workflows may exist: if a route/screen/endpoint exists, its end-to-end flow (trigger → steps → screens → state → API → DB → success/error/empty) is documented before or alongside the code, and every partial flow is marked **Status: Partial** on its page and listed in `docs/user-interaction-workflow/KNOWN_GAPS.md`. Deleting a flow removes its page in the same change. New pages are added to `docs/user-interaction-workflow/README.md` and its app README; new folders are also added to `docs/README.md` and this Documentation map.
14. **No mocked setup — DB-driven data only** — no fixture, fake latency, hardcoded response, or in-memory seed may act as the online origin on the client or the server. `@data/*` fixtures are explicitly labelled offline/error shells or type/seed sources only; `GatewayClient` is server-only and never substitutes fixtures on a remote failure. See "No mocked setup" below.
15. **No new branches without asking** — never create a git branch (`git branch`, `git switch -c`, `git checkout -b`, or a worktree branch) unless the user explicitly asks for one. Work on the existing checked-out branch; only `main` is permanent. Deleting branches also requires an explicit request. **Shell-less harnesses** (no shell — FreeMilK, DeepSeek web, any phone/chat agent) are the one standing exception and the one inverse rule: they must push an `ai/<task-name>` (or older `feat/*` / `fix/*`) branch and never `main`, because CI is the only gate they have (see "Shell-Less / Mobile Agent Protocol").
16. **User Flow Guide freshness (every agent)** — `docs/FAAZIO_USER_FLOW_GUIDE.md` is the canonical, client-facing visual map of the customer app + partner web portal (screens, buttons, Mermaid diagrams, quick-reference tables). **Any** agent or agent harness — opencode, Cline, Claude Code, or any other — that adds, changes, or removes a user-facing flow, screen, route, tab, bottom sheet, button/control, or its destination MUST update this guide in the same change (the matching diagram **and** the button/table rows). Bump the change-log version and date when the flow surface changes. A change that alters a flow without touching this guide is incomplete and fails review. If a genuinely flow-neutral change is made, state why no flow update was needed.

## No mocked setup — DB-driven data only (client + server)

- **Client:** no inline fixture data presented as live, no `useMockLoading`-style fake latency, no
  client-generated demo orders/balances/coins as online data, no mock mode as the online origin.
  `@data/*` appears only as an explicitly labelled offline/error shell or read-through cache, never
  while the gateway answers. `GatewayClient` is server-only — no `@data/*` substitution on failure.
- **Server:** no hardcoded return values, no in-memory seed as runtime origin, no fake latency, no
  synthetic responses. Every read/write goes to Supabase Postgres/MongoDB through the Go Chi
  modular monolith; seed files bootstrap only.
- **Tag discipline:** `@data/*` entries carry `@mock`/`@seed`/`@static`/`@server` in
  `data/DATA_CONTROL.md`; every `@mock` entry is a contract for a gateway handler
  (`@mock → @server`), not a UI data source.
- **Known violations** are listed in `docs/user-interaction-workflow/KNOWN_GAPS.md` and must be
  removed, not expanded.

## Update docs by default
Update a mapped doc when the change makes it wrong — never sweep four markdown files for a one-line
fix. A local bugfix with an unchanged schema, wire format, or user flow updates nothing (say why in the
PR); a migration that adds or alters columns updates `docs/architecture/db-schema.md` only. Never
leave a doc describing removed behaviour. The map:
- **New/removed/renamed feature, module, screen, route, or store** → update
  `docs/architecture/mobile-app.md` (module map, stores table, nav graph) and `client/mobile/PENDING_WORK.md`.
- **New/removed/renamed user-facing flow or screen** → update
  `docs/user-interaction-workflow/<app>/<domain>/` (and `KNOWN_GAPS.md` if the flow is partial) in
  the same change; for the web portal flows use `docs/user-interaction-workflow/seller/web-portal/`.
  **Also update `docs/FAAZIO_USER_FLOW_GUIDE.md`** (the visual guide diagrams + button tables) for any
  flow change — this applies to every agent/harness (opencode, Cline, Claude Code, etc.).
- **Data/`@data/*` changes** → update `data/DATA_CONTROL.md` and `docs/architecture/data-layer-sdui.md`.
- **Server/API changes** → update `docs/architecture/server-gateway-plan.md` and, for package/context
  or endpoint changes, `docs/architecture/monolith-breakdown.md` (§1 ownership table).
- **DB / schema / migration changes** → update `docs/architecture/db-schema.md` (and
  `monolith-breakdown.md` §1 when a context's schema set changes).
- **Cache key / TTL / purge changes** → update `docs/architecture/caching-cloudflare-valkey.md`.
- **Build/deploy/signing changes** → update `docs/RUNBOOKS/RELEASE.md`.
- **DB migrations on Supabase** → never auto-run on Render; CI applies them on merge to `main`
  (`.github/workflows/deploy-migrations.yml`, `DATABASE_URL` secret), and a dev terminal can use
  `server/supabase/apply-migration.sh` (`DATABASE_URL` from `server/gateway/.env`); update/point to
  `docs/RUNBOOKS/DATABASE_MIGRATIONS.md`.
- **Build/run/verification changes** → update `docs/RUNBOOKS/TROUBLESHOOTING.md` and the relevant section of `docs/DEVELOPER_ONBOARDING.md`.
- **Behavior removed** (e.g. deleted UI like an exit-confirm sheet) → remove the now-stale
  description from the deep-dive/runbook that mentioned it.

Keep edits concise and factual (no invented details). If a doc already describes the new state,
no change is needed — but always check before finishing.

## Verification runner — TERMINAL or REMOTE (settle this before verifying)
The gate is one thing, whoever runs it: `.github/workflows/verify.yml` runs the same targets
`make verify` runs (`gen-types` = portal capabilities regenerated from the gateway registry with a
drift check; `test-backend` = migration prefixes + `go build`/`vet`/`test`/`importlint`;
`test-frontend` = mobile `ts:check` + `check:boundaries` + jest, portal `tsc` + vitest, plus
`next build` in the `frontend` job). The schema gate `verify-db` (`cmd/dbcheck`) is its own target
because it asserts the migrated-but-unseeded state: CI runs it between "apply migrations" and "seed",
before `make test-backend`. What differs is only **who runs it** — so establish your runner once per
session and never guess:

```bash
make verify-probe      # prints TERMINAL or REMOTE
```
- `make: command not found`, or no shell at all, already answers it: you are **REMOTE**.
- A harness entry file that declares the runner (`CLAUDE.md`, `.opencode/instructions.md`) wins over the
  probe; that declaration is the only harness-specific thing this repo allows.

**TERMINAL** — a dev machine (this checkout, `make`/`go`/`node` present). Run the gate here, repo root:
```bash
make verify            # the whole gate: gen-types -> test-backend -> test-frontend
make gen-types         # regenerate portal types from the gateway registry; fails on drift
make test-backend      # migration prefixes + go build/vet/test/importlint + cmd/dbcheck
make test-frontend     # mobile ts:check/boundaries/jest + portal tsc/vitest
make verify-all        # alias of `make verify` (older docs name this)
make verify-go         # server only
make verify-mobile     # client/mobile ts:check + boundaries
make verify-web        # client/web/platform tsc
make verify-db         # cmd/dbcheck schema gate (needs server/gateway/.env with DATABASE_URL)
```

**REMOTE** — no shell, or a shell without the toolchain (`node`/`go`/`make` absent: a phone or web
chat agent, e.g. FreeMilk on iPhone/iPad). Never run the gate, never simulate it, and never report it
as passed:
1. Push the `ai/<task-name>` branch (or `feat/*` / `fix/*` — rule 15 + "Shell-Less / Mobile Agent
   Protocol") — never `main`. `Verify` runs on every push to `ai/**`, `feat/**`, `fix/**` and `main`,
   on every `pull_request`, and on `workflow_dispatch`.
2. Read the run with whatever GitHub access you have: `gh run watch` + `gh run view --log-failed` when
   `gh` exists, or the harness's own checks tool (status / failed-job log / re-run) when it does not.
3. Fix what the log names, push, read the new run.
4. Report it as **"verified in CI: `Verify` <green|red> — run <id/link>"**. Reading code is not a
   passing gate; "this should pass" is not a report.

Either runner, one rule is unchanged: a check nobody saw pass is not a pass. Name the target that ran
in here, or the run that ran it in CI — never report a skip (no `DATABASE_URL`, missing
`node_modules`, no run watched) as green.

## Shell-Less / Mobile Agent Protocol

A **shell-less agent** is any harness with no terminal (FreeMilk on iPhone/iPad, DeepSeek web, any
phone/chat agent). It has file, git and GitHub tools but cannot run `make`, `tsc`, `go`, `npm` or
`next`, so the terminal gate above is not available to it. **GitHub Actions CI is its build/test
loop** — these rules never relax the gate, they move it to CI, which is the only place the code is
ever compiled for these agents.

- **Never stop at "no shell available".** A missing shell is a routing instruction, not a reason to
  hand back unverified work: the loop below is what replaces the compiler.
- **Never push directly to `main`.** Never force-push, never commit to `main`, never merge a branch
  into `main` yourself.

### Mandatory Branch-and-CI Loop

1. **Branch: `ai/<task-name>` (or older `feat/<topic>` / `fix/<topic>`).** Always commit and push
   to a dedicated branch (`ai/setup-ci-guardrails`, `feat/seller-mobile-overlays`,
   `fix/store-pause-sync`). `Verify` runs on every push to those prefixes, so the first push already
   gets the full gate. Open a PR (draft is fine) once the branch has its first run.
2. **Static signature pass before every push.** No compiler runs in the harness, so the agent is the
   compiler for one pass. Re-open every touched file **and every file that calls a symbol it
   changed**, and confirm:
   - **Every SQL `SELECT` column count matches its `rows.Scan(...)` destination count, in order.**
     Count them by hand and write the numbers down: `directory/repo.go` (`storeSelect` +
     `storeListSelect` + `Nearby` → `scanStores`; `NewestDishes` → its own scan), `catalog/repo.go`
     (`productSelect` + `productListSelect` → `scanProducts`), `checkout/repo.go`
     (`StoreFeeProfiles`, `AssertStoresOpenTx`), `ads/repo.go` (`serve` → the `LiveAd` scan). A
     column added to one query and not its scan is a runtime scan error the compiler cannot see —
     this count is the only check that catches it.
   - **Every TypeScript import and prop type resolves.** Each named import is actually exported
     (default vs named, `type` imports for types), no import is left unused after an edit, and every
     changed prop, parameter or return value is updated at every call site in the repo. Optional
     props stay optional — `exactOptionalPropertyTypes` is on, so an optional field is typed
     `foo?: string | undefined` and never handed an accidental `undefined`.
   - **Symbols and structure are intact.** Every reference to a renamed, moved or removed function,
     field or file was found and updated; no duplicate declaration, no orphaned `export`, no
     `useState`/`useEffect` left behind for a state that was deleted; balanced braces/JSX, hooks
     called unconditionally in the same order, `"use client"` where a client API is used, and no
     `any`, `@ts-ignore` or commented-out code used to paper over a mismatch.
   A mismatch the agent cannot resolve is a **stop-and-ask**, never a cast, a stub or a "TODO".
3. **Trigger and inspect the GitHub Actions CI workflow on that branch** — status and failed-job
   log, via the harness's checks tool (`status` / `logs`) or `gh run view --log-failed` when `gh`
   exists. `workflow_dispatch` on `verify.yml` also works when a run is needed without a new commit.
4. **Any red → read the exact failure, fix it, push to the same branch, repeat.** A Go compile
   error, a SQL scan mismatch, a failing `go test`, a `tsc` error or a failed `next build` is fixed
   from the log that names it — never by re-running CI hoping for a different result, never by
   deleting the assertion.
5. **Merge only when every check is green.** Merge into `main` (or present the branch as ready to
   merge) only after **all** jobs of `Verify` pass, and only when the user has asked for the merge.
   Never report a run that was not read, call a red or still-running job green, or merge while one is
   red. If no run appears on the branch at all, say that plainly — a missing run is not a pass.

### The gate CI must run for this loop

`.github/workflows/verify.yml` triggers on `push` to `ai/**`, `feat/**`, `fix/**` and `main`, on
`pull_request` (any branch), and on `workflow_dispatch`. It is a thin wrapper: three parallel jobs,
each one make-driven, so `make verify` locally and CI run the same commands.

```bash
make gen-types         # types job: capabilities.generated.ts regenerated + git diff --exit-code
make verify-db         # backend job, between "apply migrations" and "seed": cmd/dbcheck (the schema
                       #   gate asserts the migrated-but-unseeded state, so it cannot run after seed)
make test-backend      # backend job: migration prefixes, go build/vet, the contract subset by name,
                       #   go test ./..., importlint (needs the seeded database)
make test-frontend     # frontend job: mobile ts:check + check:boundaries + jest, portal tsc + vitest
npx next build         # frontend job, after test-frontend (needs NEXT_PUBLIC_GATEWAY_URL)
```

Never delete, narrow, skip or `|| true` a job or a target to make a branch pass, and never add a second
workflow or a helper script for a check. A change to the triggers or targets is a change to the gate
itself: all three jobs stay, and each target keeps every check it covers today.

## Native builds are CI-only — never run Gradle locally (any runner)
**Never run `npm run android` / `react-native run-android` / `./gradlew` on this machine.** Local Gradle
builds get SIGKILLed by `systemd-oomd` at the 50% memory-pressure threshold (see
`docs/RUNBOOKS/TROUBLESHOOTING.md` → "Gradle / native build failures") and waste the user's RAM.
A REMOTE runner has no shell, so there is nothing to run there either — the native build is a workflow
in both cases, and `android-debug.yml` is `workflow_dispatch`-only (dispatch it when you have `gh`,
otherwise ask the user to). Instead let GitHub Actions build and surface any build errors:

```bash
gh workflow run android-debug.yml -f app=customer   # or -f app=delivery
gh workflow run "Release APK" -f app=customer       # or -f app=delivery
gh run watch                               # wait for the run to finish
gh run view --log-failed                   # <-- pull build errors from CI
```

The CI Gradle build command (do not reproduce locally; it lives in the workflow):
```bash
cd android
./gradlew assembleCustomerDebug --no-daemon -PreactNativeArchitectures="arm64-v8a"
# delivery: ./gradlew assembleDeliveryDebug ...
# release:  ./gradlew assembleCustomerRelease --no-daemon \
#   -PreactNativeArchitectures="arm64-v8a" \
#   -Pandroid.enableMinifyInReleaseBuilds=true \
#   -Pandroid.enableShrinkResourcesInReleaseBuilds=true
```

Install a CI artifact on the device (never build it locally):
```bash
gh run download <run-id> -n faazio-customer-debug-apk   # or faazio-delivery-debug-apk
adb install -r app-customer-debug.apk                   # or app-delivery-debug.apk
adb reverse tcp:8081 tcp:8081        # then `npm run start` locally for Metro
```

Full details: `docs/RUNBOOKS/CI_PIPELINE.md`. Local `npm run start` (Metro) is fine — it is the
bundler, **not** Gradle. The committed `android/`/`ios/` shells are the source of truth; never run
a native prebuild/generator and never commit generated `src/lib/config.ts`.

## Native + config contract
- **Bare RN 0.86.3.** The customer app boots from `index.js`; the delivery partner app from
  `index.delivery.js`; the seller partner app from `index.seller.js`. Metro/config are
  `@react-native/*`.
- **Three Android products, one native shell.** Android flavors `customer` / `delivery` / `seller`
  (`com.faazio.customer` / `com.faazio.deliverypartner` / `com.faazio.sellerpartner`, launcher labels
  "Faazio" / "Faazio Delivery Partner" / "Faazio Seller Partner") each select their JS entry and
  native Firebase config. iOS ships **only the customer app** (`com.faazio.customer`, the single
  `Faazio` Xcode target); the partner apps are Android/Play only. Sellers
  sign in to the seller app with the same email/password as the web portal (portal HS256 JWT). Never
  build two flavors in one Gradle task.
- **`scripts/configure.js` is the single JS↔native config owner.** It reads `GATEWAY_URL`,
  `USE_GATEWAY`, `STRICT`, `DEV_USER`, `USE_FIREBASE_AUTH`, `CERT_PINS`, `APP_VARIANT`,
  `ENTRY_FILE` from the process environment, the app/platform env file
  (`.env.android.<customer|delivery|seller>` / `.env.ios`, each complete/standalone) and `.env.local`
  (in that precedence) and generates `src/lib/config.ts` +
  `src/lib/activeTransport.ts` (gitignored). `prestart`/`preandroid` and CI run it; release builds
  also write the Android certificate-pin network config. Phone OTP is Firebase
  (`@react-native-firebase/auth`). Public client configs are committed for all three Android apps
  (`android/app/google-services.json` customer, `android/app/src/delivery/google-services.json`
  partner, `android/app/src/seller/google-services.json` seller) plus the customer iOS plist
  (`ios/Faazio/GoogleService-Info.plist`, the only iOS product). CI also overwrites the committed
  partner Android JSONs from the `GOOGLE_SERVICES_DELIVERY_JSON` / `GOOGLE_SERVICES_SELLER_JSON`
  secrets. See `docs/RUNBOOKS/FIREBASE_AUTH.md` and `docs/RUNBOOKS/RELEASE.md`.
- **Debug vs release:** debug shells load JS from Metro (`adb reverse tcp:8081`) with cleartext
  allowed only to the loopback/emulator host; release shells embed the bundle and deny cleartext.
  JS-only changes need Metro + Fast Refresh; native changes require a CI rebuild.

## Modules
Shipped (`client/mobile/src/features/`): `onboarding`, `auth`, `home`, `ecommerce`
(mart — incl. former grocery catalog), `food`, `cart`, `profile`, `pharma`, `catalog`, `search`, `product`,
`favourites`, `rewards`, `sub-app`, `delivery-partner`, `seller-onboarding`, `seller-partner`.
Dinner-booking was removed (mobile, portal and gateway); a Food restaurant is a live, approved FOOD
`directory.stores` row since `0206` dropped `directory.dining_venues`, and neither is a revisit vector.

Remaining/backlog work is tracked in `client/mobile/PENDING_WORK.md` (e.g. server-backed flows and
de-duplicating inline fixture data). `GatewayClient` wiring is
**unblocked by the production gateway** (`docs/architecture/mvp-backend.md`); build new screens
only when explicitly requested.

## Security — Phase 1: Security steps for future projects

### 1. During development (the code)
- **Never hardcode secrets** — no DB passwords, API keys, or SSH keys in code. Use environment variables (`.env` files).
- **Sanitize inputs** — always use parameterized queries for databases (prevents SQL injection); validate and sanitize all user forms.
- **Keep dependencies updated** — run automated tools like `npm audit` or `pip audit` before deploying to catch known CVEs in third-party packages.

### 2. During deployment (the infrastructure)
- **Lock down ports** — close every port except what's necessary. Keep DB ports (e.g. `3306` MySQL, `6379` Redis) closed to the public internet entirely.
- **Use SSH keys, not passwords** — disable password login for SSH, use cryptographic SSH keys, and change the default SSH port (22) to a custom number.
- **Hide behind Cloudflare (correctly)** — the backend server firewall must only accept traffic from Cloudflare's official IP ranges. Leaving it open lets attackers bypass Cloudflare and hit the server directly.
- **Block system files** — block public web access to sensitive dirs like `.git/` or `.DS_Store` in the web-server config (Nginx/Apache).

## Security — Phase 2: Prompting an LLM for secure coding
When using LLMs to write code or deploy scripts, never just ask for "working code" (that prioritizes simplicity over security). Explicitly prompt the AI to include security layers.

### Prompt template 1 — writing code securely
> "I am building a [insert language/framework, e.g., Node.js Express] application for a school dashboard. Write the code for a user login and data retrieval system. Ensure the code follows strict security best practices, including input sanitization, protection against SQL Injection, secure password hashing using bcrypt, and robust error handling that does not leak system paths."

### Prompt template 2 — deploying a server securely
> "I am deploying a production web application on an Ubuntu server using [Nginx / Docker / Apache]. Provide a step-by-step checklist and commands to harden this server. Specifically, show me how to block access to hidden folders (like .git), how to configure the firewall (UFW) to block database ports from the public, and how to securely handle environment variables so secrets aren't exposed."

### Prompt template 3 — reviewing existing code
> "Act as a Senior Cyber Security Auditor. Review the following code snippet for potential vulnerabilities (OWASP Top 10). Identify any risks regarding data exposure, broken authentication, or injection flaws, and provide the secure, corrected version of the code: [Insert Code Here]"

## Workflow Rule
- Before modifying code, spawn the `explore` subagent (in parallel for several areas) with the
  graphify-first rule. Do not run unbounded greps or dump large files in the main session.
- **Mandatory Schema & Contract Blast-Radius Rule.** Before changing any SQL migration, Go contract
  struct, or API payload field, run `ripgrep` across `server/`, `client/web/`, and `client/mobile/`
  for every table, column, and JSON key touched — plus each wire form (route path, enum label, cache
  key) — and list all callers before editing. Changing only the file in front of you is not a reviewed
  change.
- **Parallel-Session Ownership Rule.** Never edit the same Go package or page file across two
  concurrent sessions. A file the request names as in-use stays off-limits: no edit, no reformat, no
  "while I'm here". Report a needed change inside one instead of making it.
- Once `explore` returns its summary, implement the full solution in one clean pass with zero
  placeholders, `TODO`s, or partial stubs.

## Context Economy, Graphify & Scratchpad Rule

Long audits and multi-step builds fail on context, not on ability. These four rules are mandatory for
every agent harness (opencode, Claude Code, Cline, or any other) doing multi-file work in this repo.

1. **Graphify before bulk reads.** For any dependency, caller, importer or "where is this used"
   question, ask the knowledge graph first (`graphify def|callers|callees|importers|chain|query`,
   capped — see "graphify" below). Open source files only for the lines a graph lookup points at.
   Never open a large file set to discover structure a graph query already answers.
2. **Keep `.opencode/scratchpad.md` during multi-file audits and multi-step implementations.**
   After every batch of file reads — not at the end — append the verified facts to it as
   `file:line` bullets: endpoint/route names, component contracts, page status
   (PASS/BROKEN, CLEAN/RAW), edge cases, and the remaining checklist. Unverified guesses are
   labelled as such; only facts that were actually read are written.
3. **Compaction recovery.** If the context is compacted, truncated, or a session is resumed
   mid-task, immediately read `.opencode/scratchpad.md` before any other file or tool call and
   continue from its checklist. Never restart an audit from zero while the scratchpad exists.
4. **Reset the scratchpad when the task truly ends.** Once the thread's work is complete *and*
   verified (report delivered, checks run, no open items), empty `.opencode/scratchpad.md`. A
   scratchpad is working memory, never a deliverable: nothing else in the repo may depend on it.

`.opencode/scratchpad.md` is a working file only — never cite it as evidence in a report, never
ship it as output, and never let it substitute for the docs listed in "Update docs by default".

## graphify

This project's knowledge graph lives at `graphify-out/`, **pre-built and committed to `main` by `.github/workflows/graphify.yml`** (god nodes, community structure, cross-file relationships, `GRAPH_REPORT.md` and the Markdown wiki under `graphify-out/wiki/`). With a shell, build/refresh it from the repo root with `graphify extract . --code-only` (full, ~20s) or `graphify update .` (incremental, AST-only, no LLM/API cost). The install is `pipx install "graphifyy[mcp,sql]"` (command: `graphify`). Scan scope is controlled by the committed `.graphifyignore`.

When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.

Rules:
- When graphify-out/graph.json exists, use the graph before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. For a precise structural lookup, run a terse `file:line` command — `graphify def NAME`, `graphify callers NAME` / `graphify callees NAME` (add `--depth 3` for callers of callers), `graphify chain FROM TO`, `graphify importers FILE`, `graphify tests NAME`, or `graphify outline FILE`; `callers` already cross-checks with rg, so do not grep again to confirm. Use `graphify query "<question>"` for a broad question about how a feature spans files. Read raw files only for the lines these commands point to. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output. This graph is code-only, so read docs with `Read` (`graphify section` only works for Markdown that was indexed).
- Dirty graphify-out/ files are expected after hooks or incremental updates; dirty graph files are not a reason to skip graphify. Only skip graphify if the task is about stale or incorrect graph output, or the user explicitly says not to use it.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
- `graphify-out/` is committed (built by `.github/workflows/graphify.yml` on every push to `main`): shell-less agents read `GRAPH_REPORT.md`, `wiki/index.md` and its community articles instead of running the CLI; a shell agent rebuilds locally and can commit the refreshed output. Never hand-edit `graphify-out/` files — let the workflow or the CLI regenerate them.

### Context discipline (do not explode the context window)
1. **Never read `graphify-out/graph.json` directly** and never paste `GRAPH_REPORT.md` into the main prompt. Query scoped subgraphs instead.
2. **Always cap queries:** `graphify query "<q>" --budget 1500 --depth 2`; terse lookups (`def`, `callers`, `callees`, `importers`, `tests`, `outline`, `chain`) are preferred — they return `file:line` only. `god-nodes` is for orientation, not for dumping neighbors.
3. **Keep Graphify inside `@explore`:** let the explore subagent absorb graph output and return a short summary; the main agent runs Graphify only for a targeted one-line lookup.
4. **Verify before citing:** the graph is a static AST snapshot. After a rename/refactor, run `graphify update .`, and have `@explore` confirm every `file:line` with `Read` before returning it.
5. **Cover static-AST blind spots** with a quick literal search: string events (`emit('x')`), API route strings, dynamic keys/reflection, and cross-language boundaries (`fetch('/api/...')` → Go route) are not graph edges.
6. **Scope to active source:** `.graphifyignore` excludes archives, binaries, docs, and the read-only reference apps; do not widen it without a reason.

## Verification Constitution

Non-negotiable rules every agent harness and human must obey on any task that touches server code,
the web apps, or a user-facing flow.

1. **Zero mocks for core persistence and media seams.** Never use `fakePhotos`, in-memory map stubs,
   or mocked SQL rows to test `sellers`, `media`, `checkout`, `orders`, `payouts`, or `auth`.
   Repository and handler integration tests execute against real PostgreSQL with every migration in
   `server/supabase/migrations/` applied (the `testenv` harness skips — never fakes — when
   `TEST_DATABASE_URL` is unset). A fake that "passes" proves nothing.
2. **Mandatory state-transition and retry coverage.** Every mutation endpoint test covers all four
   scenarios: (a) first-time clean happy path (`200`/`201`); (b) concurrent double-submit race (two
   identical requests firing simultaneously); (c) retry after failure / re-upload of byte-identical
   files (SHA-256 hash and `r2_key` collision after `DRAFT`, `ACTIVE` and `REJECTED` states); (d)
   stale client state replay (expired/claimed asset ids, superseded drafts). The sellers reference
   implementation lives in `server/gateway/internal/sellers/public_flow_integration_test.go` and
   `public_conflict_test.go`.
3. **Strict API contract and error-envelope parity.** Every `httpx.JSON`/`httpx.Fail` response shape
   must match `shared/generated/gateway-contracts.ts`, which is generated from the Go structs by
   `server/gateway/cmd/contractgen` — never hand-edited. `make contracts` regenerates and fails on
   drift inside `make verify`, exactly like `gen-types`. A new response field without a regenerated
   contract is a red gate, not a follow-up.
4. **UI contract parity.** Client error parsers and detail renderers must consume the generated
   contract types (`@contracts/*`), not hand-written duplicates. A `matchedField`, error `code`, or
   detail payload the UI reads must exist in the generated file or the web `tsc` gate fails.
5. **E2E flows run against the real stack.** `make verify-e2e` (Playwright under `e2e/`) exercises
   the landing-page seller application and the portal seller-review flows. Specs that need the
   gateway are skipped with a loud message when the stack env (`E2E_GATEWAY_URL`) is absent — a skip
   is never reported as a pass, and CI runs the gateway-backed paths in the `e2e` job.
