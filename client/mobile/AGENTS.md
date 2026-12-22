# AGENTS.md — Faazio Mobile App

Scope: `client/mobile/` (bare RN 0.86 SuperApp; Android flavors `customer` / `delivery` /
`seller`, iOS customer only). Root `AGENTS.md` applies in full; this file adds only what is
specific to the React Native app. Read `docs/UI_DESIGN_SYSTEM.md` before UI work.

## Styling and tokens

- **`StyleSheet.create` only.** No Tailwind, no `className`, no new styling library.
- Token home is `src/theme/`: `brandTokens.ts` (per-`AppBrand` colours and gradients),
  `spacing.ts` (`SPACE.SECTION` / `BLOCK` / `ITEM` / `LIST_BOTTOM`), `fonts.ts` (Roboto on
  Android, `System` on iOS, plus bundled Tamil Hind Madurai via `tamilFont.ts`),
  `sectorVisuals.ts` (`SECTOR_VISUALS`). The brand colour definition (Faazio Blue) lives once in
  `docs/UI_DESIGN_SYSTEM.md` §5 — reference it, never restate the hex.
- **`SPACE` owns section rhythm.** One owner per boundary: a section header owns its top gap
  (`SPACE.SECTION`); its parent adds no `paddingTop`/`marginTop` for the same boundary.
- Never pass `fontWeight` alongside the bundled Tamil family — the file encodes weight and Android
  would synthesise a second face.
- No new hardcoded hex literal where a token exists; move touched colours onto `brandTokens` or a
  shared token.

## Theme — fixed light palette (no dark mode)

The customer app has **no dark mode and no appearance preference**. `src/hooks/useThemeMode.ts`
returns the fixed `lightPalette` from `src/theme/theme.ts` (and the dark status-bar style
`'dark-content'`). Do not add theme state, a theme store or scheme conditionals; paint from
`useThemeMode().palette` or the token files.

## Icons and layout

- Icons come from `lucide-react-native`, one size and one stroke. **Emoji are not icons** —
  `src/components/EnterpriseIcon.tsx` maps emoji keys to lucide icons; no new emoji in UI copy.
- Full-viewport, non-scrollable, no faux device borders or notches. Always render `<FaazioLogo />`,
  never a raw text placeholder. Cross-sub-app access only via Home (`check:boundaries`).

## Known debt — do not big-bang it

~2,300 hardcoded hex literals across ~188 files and per-feature theme files overlapping `src/theme`
(`features/food/constants/theme.ts`, `features/ecommerce/components/vendor/theme.ts`,
`features/pharma/blood-donor/tokens.ts`). Fix only the screen you are already touching; no
repo-wide colour sweep unless explicitly asked.

## Verify (from `client/mobile/`)

```bash
npm run ts:check
npm run check:boundaries
npm test -- --ci
```

`make verify-mobile` runs the first two; `make test-frontend` runs all three. Native builds are
CI-only (`android-debug.yml`, `release-apk.yml`, `ios-release.yml`) — never run Gradle locally.
