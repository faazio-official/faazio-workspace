---
title: Seller ads — two-step launch with district targeting
status: Current
updated: 2026-12-02
---

# Seller ads (Partner Portal → Ads)

## Trigger
Seller Portal → **Ads** (`client/web/platform/app/seller/ads/page.client.tsx`).

## Steps (two steps, no wall of copy)
1. **Products** — search/filter your own ACTIVE products and tap to select (checkmark on the tile).
   The Home placement (`HOME_TOP`) is preselected, so a seller can launch with one product and one
   budget. **Next →** is enabled once at least one product is picked.
2. **Where & budget** — one screen holding every remaining choice:
   - **Where it shows**: the placement previews (`HOME_TOP`, `SPONSORED_SHOWCASE`, `SECTOR_RAIL`),
     preselected Home; tapping toggles a rail.
   - **Who sees it**: `All districts` (default) or `My district · <CODE>` (the seller's own
     `district_code`; disabled when the session has no district).
   - **CPC**: the locked per-placement rate (views free, pay per click).
   - **Budget**: amount in ₹ and the resulting ≈clicks, plus wallet balance.
   - **Top up**: ₹299 / ₹999 / ₹2499 packs or a custom amount (minimum ₹200).
   - **Launch campaign**.

## Data flow
- `POST /ads/orders { budgetPaisa, districtCodes, items[{productId, placement}] }`
  (`createAdOrder`, `src/lib/api/index.ts`) → `ads.ad_orders.district_codes` (migration 0165).
- `districtCodes: []` = all districts (previous behaviour). A non-empty list must contain only the
  seller's own district code, else the server returns `403` (`ErrDistrictNotAllowed`).
- Active campaigns list shows `Budget ₹x · TCH` or `Budget ₹x · All districts`, with views, clicks,
  CTR, spent and revenue, and Pause / Resume / End (each purges the `/ads/live` cache).

## Success / error / empty
- **Success:** campaign is `ACTIVE` and serves in the targeted district(s).
- **Error:** `402 wallet_low` (budget > balance), `403` non-owned product or foreign district,
  `400` invalid body — surfaced as a toast.
- **Empty:** no ACTIVE products match the filters; no campaigns yet.

## Linked docs
- Customer fill: [`../../customer/home/sponsored-ads-carousel.md`](../../customer/home/sponsored-ads-carousel.md)
- Schema: `docs/architecture/db-schema.md` §12.17a · Caching: `docs/architecture/caching-cloudflare-valkey.md` §5
