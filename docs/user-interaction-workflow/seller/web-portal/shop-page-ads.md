# Shop page ads (`STORE_TOP`) — REMOVED (surface deleted, not just unowned)

**App / route(s):** seller web portal · `/seller/ads` (the route now hosts the **self-serve CPC**
console — see [`ads.md`](./ads.md))
**Status:** Removed 2026-11-29 (was: shipped, DB-backed `ads.campaigns`, migration `0135`)
**Trigger:** —

## What was removed

Both the authoring UI **and the surface itself** are gone.

- `app/seller/ads/components/StorefrontPlaylist.tsx` — deleted.
- `saveShopAd` / `updateShopAd` / `deleteShopAd` / `reorderShopAds` + `ShopAdInput` / `ShopAdPatch` in
  `src/lib/api/index.ts` — deleted.
- **Endpoint** `POST /ads/campaigns/reorder` — unregistered; `Repo.ReorderStorefront`,
  `Repo.CountLiveByStorePlacement` and `maxStorefrontPlaylist` deleted.
- **Placement** `STORE_TOP` — removed from the customer app (all four hosts), the gateway
  `validHeroPlacement` allow-list, and `ads.placements` (`is_active = false`, migration `0152`).

The sibling `CATEGORY_TOP` banner was removed in the same change.

## What a shopper sees now

Nothing. `VendorDetailScreen`, `VendorProfileView` (Mart drill-in), `MedicalShopDetailsScreen` and
`RestaurantProfileScreen` no longer mount a hero band — it is absent rather than empty, so no
layout gap is left behind. The restaurant profile keeps an explicit status-bar spacer where the hero
used to provide one.

## Retained on purpose

`ads.campaigns` keeps the historical rows (`status = 'REJECTED'` after `0152`) and the columns they
used — `category`, `store_id`, `sort_order` — plus the `ad_placement` enum values. They are **dead
columns**: nothing reads or writes them, and `docs/architecture/db-schema.md` §12.14a records them.

## Why

Banners are authored in the super-admin **App layout** page
(`/admin/super/sdui` → **Hero banner**); sellers keep only the three product
rails (`HOME_TOP`, `SPONSORED_SHOWCASE`, `SECTOR_RAIL`). See root `PENDING_WORK.md` → "ADS — split into
two pipelines".

## Linked docs

- [`super-admin-home-layout.md`](./super-admin-home-layout.md) — the super-admin App layout + hero editor
- `docs/architecture/db-schema.md` §12.14a — the retained dead columns
