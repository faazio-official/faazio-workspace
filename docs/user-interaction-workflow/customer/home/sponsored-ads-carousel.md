---
title: Customer home — Sponsored ads carousel (district-scoped, shuffled)
status: Current
updated: 2026-12-02
---

# Sponsored ads carousel (Home "Hot Brand Deals" slot)

## What changed
The section under the banner used to be **one carousel per store**, each headed by that store's name
(`BrandCampaignsSection`, removed). It is now **two stacked carousels of paid ads with no separate
titles** — mart + pharma ads on the first, food ads on the second — mixed across sellers and
shuffled per session, scoped to the shopper's current district.

## Trigger → flow
1. Home feed renders the `hotBrandDeals` slot → `SponsoredAdsSection`
   (`client/mobile/src/features/home/sections/SponsoredAdsSection.tsx`).
2. It reads the shopper's district from `useServiceabilityStore().districtCode` and calls
   `useSponsoredAds('HOME_TOP', district)` (`client/mobile/src/hooks/useSponsoredAds.ts`).
3. That hook calls `GatewayClient.getSponsoredProducts(placement, district)` →
   `GET /ads/live?slot=HOME_TOP&district=TCH`.
4. Server (`server/gateway/internal/ads/repo.go` `Live`) returns only LIVE ads whose campaign either
   targets no district or lists the shopper's district (migration 0165), joined to in-stock, ACTIVE
   products of live stores with a funded wallet and remaining budget.
5. The client resolves ids to products, then **shuffles once per delivered ad set** (`shuffleStable`)
   so different sellers interleave and one store never dominates the shelf.
6. It renders **two stacked carousels with no titles**: ads whose product app is `MART` or `PHARMA`
   first, then `FOOD` ads (`ad.app === 'FOOD'`). A stack with no ads collapses silently; both empty →
   the honest empty line. Each stack snaps **one card at a time** (3 cards visible, next one peeking)
   and auto-advances every 4.5 s, paused on touch, app background and reduced-motion, with a dot per
   ad and the `AD` disclosure pill on each card.

## Measurement
Impressions: one `POST /ads/events` per slot per IST day (local guard + server de-dupe), free of
charge. Click: billable, deduped, records `slotId` for checkout attribution. A guest→login switch
claims the device's same-day keys so no view is double-counted and no click is double-billed.

## Success / error / empty
- **Success:** shuffled mixed carousel of LIVE ads.
- **Error / offline:** hook swallows the failure → honest empty line, never fixture products.
- **Empty:** `No sponsored picks in your area right now.` (no LIVE ads in this district).

## Cache
`faazio:v1:ads:live:<placement>:<district>` — a campaign status change purges the whole
`faazio:v1:ads:live:` prefix, so every district permutation refreshes together.

## Linked docs
- Seller side: [`../../seller/web-portal/ads.md`](../../seller/web-portal/ads.md)
- Legacy sponsored rail: [`./sponsored-rail.md`](./sponsored-rail.md)
