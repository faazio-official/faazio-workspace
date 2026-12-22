# AGENTS.md — client/web

Scope: the web platform. Root `AGENTS.md` still applies; this file adds what a web change needs.

## Surfaces — two shipping, three reference-only

| Path | Status |
|---|---|
| `client/web/platform/` | **Shipping** — Next.js App Router Partner Portal (+ API routes) |
| `client/web/landingpage/` | **Shipping** — marketing site (TanStack Start + Nitro, Bun, Vercel) |
| `client/web/vite-reference/` | **Reference only — non-shipping**; diff baseline, never edit |
| `client/web/seller app vite reference/` | **Reference only — non-shipping** |
| `client/web/Delivery app vite Reference./` | **Reference only — non-shipping** |

"The web app" means `platform/` unless the request says landing page.

## Commands

From `client/web/platform/`:
```bash
npx tsc --noEmit      # or npm run ts:check — run before reporting done
npm run lint
npm run test          # vitest
npm run check:theme   # token/theme contract guard
npm run build         # next build (runs check-env --strict first)
```
From `client/web/landingpage/` (Bun): `bun run typecheck && bun run check:theme && bun run test
&& bun run build` — or `make test-landing` from the repo root.

## App Router conventions
`app/**` is the Next.js App Router: `page.tsx` / `layout.tsx` for routes, `route.ts` for API
handlers, server components by default and `"use client"` only on interactive leaves. Keep route
groups and layouts in `app/`; shared UI in `src/components/`, gateway calls in `src/lib/api/`.

## UI work
`docs/UI_DESIGN_SYSTEM.md` is the authority (direction, nine passes, tokens, theme contract, done
checklist). Never hardcode a colour literal where a token exists; never patch a token gap with a
`dark:` variant. The brand colour is defined once in that document §5 — reference it, do not restate it.

## Data
Server-driven only: the portal reads and writes through the gateway. No inline fixture presented as
live, no fake latency, no client-generated demo state. The Vite reference directories are not data
sources.

## Contract changes
Touching `src/lib/api/index.ts` (the gateway client) or any route handler is a contract change:
grep for the method/route name across the repo, and update `docs/architecture/web-portal.md`,
`docs/user-interaction-workflow/seller/web-portal/` and `docs/FAAZIO_USER_FLOW_GUIDE.md` in the
same change.

## Super Admin audit & release workflow

Scope: every route under `/admin/super` (`client/web/platform/app/admin/super/`), live target
`https://app.faazio.com/admin/super`. Authorities: `docs/UI_AUDIT_RUBRIC.md` (what good looks like)
and `docs/SUPERADMIN_AUDIT.md` (per-route status + verbatim evidence).

### Exact commands
```bash
# Backend (from server/gateway/)
go build ./... && go vet ./...
go test -count=1 ./internal/catalog/...          # one package
go test -count=1 ./...                           # whole gateway (what `make verify-go` runs)

# Portal (from client/web/platform/)
npx tsc --noEmit          # == npm run ts:check
npm run test              # vitest
npm run lint
npm run check:theme       # token/theme contract guard
npm run build             # next build (prebuild runs check-env --strict)

# Local E2E (from e2e/, Playwright)
npx playwright test                                # all specs
npx playwright test tests/<spec>.spec.ts           # one spec
# whole gate from repo root: `make verify` (gen-types → contracts → backend → frontend → landing → e2e)
```
Local stack: `client/web/platform` against a local gateway + local DB
(`server/supabase/apply-migration.sh` for migrations). Never run Gradle locally (root `AGENTS.md`).

### Operating rules (non-negotiable)
1. **One page per iteration.** Never redesign all admin pages in one pass. Pick the next route from
   `docs/SUPERADMIN_AUDIT.md`, run the A–F loop on it, mark it `DONE`, then stop.
2. **No vision-model assumptions.** Audit with accessibility snapshots + DOM geometry measured in
   the browser (`getBoundingClientRect()`): horizontal overflow, clipped text, overlapping nodes,
   wrapped tabs/buttons, inconsistent KPI card heights, click targets < 36px, column misalignment.
3. **Zero fabricated passes.** Log every console error/warning, every `4xx`/`5xx` (method, URL,
   status, response snippet), every missing column/metric and every unverified step **verbatim** in
   `docs/SUPERADMIN_AUDIT.md`. A check not run is "Not verified", never "pass".
4. **Secrets safety.** Never print, echo, log or commit keys, tokens, DB URLs, passwords or `.env`
   values.
5. **Prod browser is STRICTLY READ-ONLY.** On `https://app.faazio.com` only navigate, filter,
   search, open read-only drawers and inspect console/network/DOM. **Never** click Delete, Archive,
   Refund, Payout, Approve, Save, status toggles or any mutating control against production data.
   Test all mutations locally.
6. **DB migration safety.** Before running a migration against the prod schema: print the SQL
   summary, verify idempotence (`IF NOT EXISTS`, no destructive `DROP`/`TRUNCATE` on live data), and
   run a read-only pre-check row count first.
7. **Loop per route**: **A** read-only prod audit → **B** map metrics to the rubric → **C** fix →
   **D** local verify → **E** safe idempotent migration → **F** re-verify prod read-only, update
   tracker, stop for "next".
