# AGENTS.md — Faazio Landing Page

Scope: `client/web/landingpage/` (marketing site + seller application; TanStack Start + Nitro,
Bun, deployed on Vercel). Root `AGENTS.md` and `client/web/AGENTS.md` apply; this file adds only
what is specific here. `docs/UI_DESIGN_SYSTEM.md` is the UI authority.

## Verify (from `client/web/landingpage/`)

```bash
bun install
bun run typecheck     # tsc
bun run check:theme   # token/theme contract guard
bun run test          # vitest
bun run build         # Nitro production build
```

`make test-landing` (repo root) runs the same chain and skips loudly if `bun` is missing.

## Application rules

- One long-scrolling index route with focused section components; presentation colours and visual
  styles live in global semantic tokens, never component-level hex literals.
- Unavailable external actions stay in informative dialogs until real destinations exist
  (`DownloadButton` for app downloads; Motion for animation, with reduced-motion support).
- Always render the wordmark with `<FaazioLogo />` (`src/components/faazio-logo.tsx`; glyph
  contours copied from `client/mobile/src/assets/logo.svg`), never raw text or placeholder art.
- `/help-centre` seller walkthrough is user-driven and chaptered: one open FAQ-style row per
  chapter, plays once, never loops; the stage is `aria-hidden`, the live caption carries the step
  text. `src/lib/tutorials/seller-onboarding.ts` must match
  `docs/user-interaction-workflow/seller/onboarding/`; the rest of the journey
  (`src/lib/tutorials/seller-journey.ts`) must match `docs/user-interaction-workflow/seller/help-centre.md`.
  `/tutorial` 301-redirects to `/help-centre` (`src/routes/tutorial.tsx`); every step names the
  control it presses (`step.control`).

## Design direction (decided — do not re-derive)

A neighbourhood storefront, not a SaaS launch: cool near-white page canvas (`#FAFCFF`) over a warm
paper surface ramp (hue ~70–85), Faazio blue (defined once in `docs/UI_DESIGN_SYSTEM.md` §5) as the
only accent, **Instrument Sans** for UI and **Instrument Serif** for display headlines only. The
hero is a scene: real photography with calm type. Signature detail: the small "open now" dot beside
local availability. Every colour is a token in `src/styles.css`, defined in both `:root` and `.dark`.

## Deployment

- Vercel via Nitro's Build Output API: on Vercel (`VERCEL=1`) `vite.config.ts` pins the `vercel`
  preset; other hosts stay on the generic Node target. Keep `vercel.json` limited to headers.
- Runtime metadata lives in `src/lib/site.ts` (`SITE_URL` and friends). On a domain change, update
  it plus `public/robots.txt` and `public/sitemap.xml` in the same change.
