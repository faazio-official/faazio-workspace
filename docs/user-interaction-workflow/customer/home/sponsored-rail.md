# Sponsored rail / hero ads

**App / route:** customer · Home and sector surfaces (`src/components/shared/SponsoredRail.tsx`,
`features/home/sections/SponsoredRailSection.tsx`)
**Status:** Shipped
**Trigger:** Home/sector section renders an ad slot.

## Steps

1. The section requests live product-rail ads for its placement (`getLiveAds`).
2. `getSponsoredProducts` performs `GET /ads/live` then `POST /products/batch` to resolve products.
3. The rail renders labelled sponsored cards; hero surfaces render the campaign creative.
   The Home hub (`AdBannerSection`, `HOME_HERO`) is **paid-first with a DB-driven house fallback**:
   a LIVE `HOME_HERO` campaign wins; otherwise it renders the SDUI `adBanner.banners` house hero
   (`components/sdui/HouseHero`, no AD pill, no ad events, non-interactive); when both are empty it
   collapses.
4. Impression/click calls `recordAdEvent` (`POST /ads/events`). `gateway.reportHeroAd`
   (`POST /ads/campaigns/{placementId}/report`) exists but has no UI caller today.

## State

- Section-local state (no shared ad store).
- Every host renders the shared **Add** pill → **`− qty +`** stepper in place (white fill, blue border
  and label), reading the live `useCartStore` quantity — Home's `HOME_TOP` rail, Mart
  `SPONSORED_SHOWCASE` and the `SECTOR_RAIL` deals landing all do. The rail header is a plain title:
  the old leading dot and the "Why sponsored?" info button/sheet were removed (2026-11-29); the
  per-card **AD** pill stays as the disclosure.

## Data path

- `gateway.getLiveAds(placement?)` → `GET /ads/live?slot=` → `ads.sponsored_slots`.
- `gateway.getLiveAds(placement)` → `GET /ads/live?slot=` →
  `ads.campaigns`.
- `gateway.getSponsoredProducts(placement?)` → `/ads/live` + `POST /products/batch`.
- `gateway.recordAdEvent(slotId, event)` → `POST /ads/events`.
- Cache: `faazio:v1:ads:live:{placement}` 600 s,
  `faazio:v1:ads:hero:{placement}:{app}:{category}:{store}` 300 s.
- **ATT / tracking determination:** the rail and hero campaigns are first-party, closed-loop retail
  media served by Faizio's own gateway (`GET /ads/live`; banner posters come from `GET /sdui/layout`). Impression/click events
  post to `POST /ads/events` (auth-gated) and last-click attribution credits
  `ads.sponsored_slots.orders_attributed` by **slot id only** (`services/adsAttribution.ts` — "Module
  state only — never persisted, never PII, consumed once"). Phone number is not used in attribution;
  there is no third-party ad network, no data broker and no IDFA/AD_ID — so this is **not** App
  Tracking Transparency tracking and needs no ATT prompt or `NSUserTrackingUsageDescription`.

## Success / error / empty

- **Success:** labelled sponsored cards/hero.
- **Error:** the section hides or falls back to editorial content; no fake ads.
- **Empty:** no live ads → section omitted (not filled with fixtures).

## Known gaps

- Ad availability depends on live `ads.sponsored_slots` rows. A rail with no LIVE fill is omitted.
- **(2026-11-29) The split is done.** The three **product rails** above (`HOME_TOP`,
  `SPONSORED_SHOWCASE`, `SECTOR_RAIL`) are the seller's only purchasable surface. The four **hero
  banners** are super-admin SDUI (`/admin/super/banners` → `HERO_PROMO_BANNER` → `GET /sdui/layout`);
  `0153` removed `GET /ads/hero` and every `/ads/campaigns*` route, so no seller creative can fill a
  hero. With no promo the SDUI house banner shows, and with neither the band collapses — the top hero
  is never a fabricated ad. `CATEGORY_TOP` and `STORE_TOP` were deleted the same day (`0152`), so
  category and shop pages carry no banner at all. See
  [`../../seller/web-portal/banners.md`](../../seller/web-portal/banners.md) and
  [`../discovery/food-sdui-hero.md`](../discovery/food-sdui-hero.md).

## Linked docs

- `docs/architecture/monolith-breakdown.md` (ads row)
- `docs/architecture/caching-cloudflare-valkey.md`
- `data/DATA_CONTROL.md` (`@data/home` sponsored fixtures are offline only)
