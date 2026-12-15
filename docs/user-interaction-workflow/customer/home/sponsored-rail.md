# Sponsored rail / hero ads

**App / route:** customer · Home and sector surfaces (`src/components/shared/SponsoredRail.tsx`,
`features/home/sections/SponsoredRailSection.tsx`)
**Status:** Shipped (prepaid CPC engine since `0160`)
**Trigger:** Home/sector section renders an ad slot.

## Steps

1. The section requests live product-rail ads for its placement (`getLiveAds`).
2. `getSponsoredProducts` performs `GET /ads/live` then `POST /products/batch` to resolve products.
3. The rail renders labelled sponsored cards; hero surfaces render the campaign creative.
   The Home hub hero (`HomeHero`) renders only the published SDUI `hero_home` promo widget
   (`SduiHeroBand`); with none, the band collapses — there is no house-banner fallback.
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

- `gateway.getLiveAds(placement?)` → `GET /ads/live?slot=` → `ads.ad_order_items` joined to
  `ads.ad_orders` (ACTIVE), `ads.wallets` (balance ≥ CPC), the product's live store and in-stock
  inventory. A closed store or a sold-out product never renders.
- `gateway.getSponsoredProducts(placement?)` → `/ads/live` + `POST /products/batch`.
- `gateway.recordAdEvent(slotId, event, deviceId?)` → `POST /ads/events`. The subject is the signed-in
  `u:<userId>` when present, else the anonymous `d:<deviceId>`.
- **Views are free:** one `ads.ad_views` row per subject/slot/IST day; a local AsyncStorage ledger
  (`services/adsLedger.ts`) stops the same render from re-POSTing.
- **Clicks are billable:** one `ads.ad_clicks` row per subject/order/product/IST day, which debits
  `ads.wallets.balance_paisa` once via `ads.wallet_ledger`. A campaign auto-flips to `EXHAUSTED` at
  its budget and stops serving.
- **Sign-in merge:** `gateway.claimAdEvents(deviceId)` → `POST /ads/events/claim` copies the device's
  IST-day view/click keys onto the account, so a guest→login switch neither re-counts a view nor
  double-charges a click.
- Cache: `faazio:v1:ads:live:{placement}` 600 s. The legacy `ads:hero:*` keys are gone (`0153`).
- **ATT / tracking determination:** the rail is first-party, closed-loop retail media served by
  Faizio's own gateway (`GET /ads/live`; banner posters come from `GET /sdui/layout`). Impression/click
  events post to `POST /ads/events` with an app user id or a random device id (never PII), and
  last-click attribution credits `ads.ad_order_items.orders_attributed` + `revenue_paisa` by **slot id
  only** (`services/adsAttribution.ts` — "Module state only — never persisted, never PII, consumed
  once"). Phone number is not used in attribution; there is no third-party ad network, no data broker
  and no IDFA/AD_ID — so this is **not** App Tracking Transparency tracking and needs no ATT prompt or
  `NSUserTrackingUsageDescription`.

## Success / error / empty

- **Success:** labelled sponsored cards/hero.
- **Error:** the section hides or falls back to editorial content; no fake ads.
- **Empty:** no live ads → section omitted (not filled with fixtures).

## Known gaps

- Ad availability depends on an ACTIVE prepaid campaign with wallet + budget headroom and a live,
  in-stock product. A rail with no servable fill is omitted (no fixture, no empty shelf).
- **(2026-11-29, authoring consolidated in `0231`) The split is done.** The three **product rails** above
  (`HOME_TOP`, `SPONSORED_SHOWCASE`, `SECTOR_RAIL`) are the seller's only purchasable surface. The four
  **hero banners** are super-admin SDUI (`/admin/super/sdui` → **Hero banner** → `HERO_PROMO_BANNER` →
  `GET /sdui/layout`);
  `0153` removed `GET /ads/hero` and every `/ads/campaigns*` route, so no seller creative can fill a
  hero. With no promo the band collapses — the top hero is never a house stand-in or a fabricated ad. `CATEGORY_TOP` and `STORE_TOP` were deleted the same day (`0152`), so
  category and shop pages carry no banner at all. See
  [`../../seller/web-portal/super-admin-home-layout.md`](../../seller/web-portal/super-admin-home-layout.md) and
  [`../discovery/food-sdui-hero.md`](../discovery/food-sdui-hero.md).

## Linked docs

- `docs/architecture/monolith-breakdown.md` (ads row)
- `docs/architecture/caching-cloudflare-valkey.md`
- `data/DATA_CONTROL.md` (`@data/home` sponsored fixtures are offline only)
