# AGENTS.md — client/web

Scope: the web platform. Root `AGENTS.md` still applies; this file adds what a web change needs.

## Three apps, only one is shipping
| Path | Status |
|---|---|
| `client/web/platform/` | **Shipping** — Next.js App Router Partner Portal (+ API routes) |
| `client/web/landingpage/` | Shipping — marketing site (TanStack Start + Nitro, Vercel) |
| `client/web/vite-reference/` | **Read-only** — diff baseline, never edit |

"The web app" means `platform/` unless the request says landing page.

## Commands (from `client/web/platform/`)
```bash
npx tsc --noEmit      # or npm run ts:check — run before reporting done
npm run lint
npm run test          # vitest
npm run check:theme   # token/theme contract guard
npm run build         # next build (runs check-env --strict first)
```
Landing page: `cd client/web/landingpage && npm run typecheck && npm run check:theme`.

## App Router conventions
`app/**` is the Next.js App Router: `page.tsx` / `layout.tsx` for routes, `route.ts` for API
handlers, server components by default and `"use client"` only on interactive leaves. Keep route
groups and layouts in `app/`; put shared UI in `src/components/` and gateway calls in
`src/lib/api/`.

## UI work
`docs/UI_DESIGN_SYSTEM.md` is the authority (direction, nine passes, tokens, theme contract, done
checklist). Never hardcode a colour literal where a token exists; never patch a token gap with a
`dark:` variant. The brand colour is defined once in that document §5 — reference it, do not restate it.

## Data
Server-driven only: the portal reads and writes through the gateway. No inline fixture presented as
live, no fake latency, no client-generated demo state. `vite-reference/` is not a data source.

## Contract changes
Touching `src/lib/api/index.ts` (the gateway client) or any route handler is a contract change: grep
for the method/route name across the repo, and update `docs/architecture/web-portal.md`,
`docs/user-interaction-workflow/seller/web-portal/` and `docs/FAAZIO_USER_FLOW_GUIDE.md` in the same change.
