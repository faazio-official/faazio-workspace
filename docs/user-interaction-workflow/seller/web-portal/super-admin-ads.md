# Super Admin — self-serve ads board

**App / route:** super admin web portal · `/admin/super/ads`
**Status:** Shipped (`0160`)
**Trigger:** Super Admin opens **Ads** under Growth.

## Steps

1. **KPI strip** — wallet float, active campaigns, free views, clicks, CTR, ad revenue from clicks.
2. **Rate card** — every `(placement, sector)` CPC row plus the placement-wide **Default** fallback.
   Super Admin edits **CPC (₹)** and **Min top-up (₹)** inline and **Save** writes
   `PUT /ads/rate-card`. Only `SUPER_ADMIN` may write (DISTRICT_ADMIN reads are blocked with `403`).
3. **Seller wallets** — balance and lifetime top-ups per seller.
4. **Campaigns** — budget, spent, views, clicks, CTR, revenue, status for every seller campaign.

## State

- `useAdminAdsOverview` polls `GET /ads/admin/overview` (wallets + orders + rates in one read).
- A rate save refreshes the read.

## Data path

- `GET /ads/admin/overview` · `PUT /ads/rate-card`
- Tables: `ads.rate_card`, `ads.wallets`, `ads.ad_orders`, `ads.ad_order_items`.

## Success / error / empty

- **Success:** saved rate applies to new campaigns (launch locks the rate); existing items keep their
  locked `cpc_paisa`.
- **Error:** non-super-admin rate writes are `403`; an invalid placement/sector is `400`.
- **Empty:** honest empty states when no wallet/campaign exists yet.

## Linked docs

- Seller wizard: [`./ads.md`](./ads.md)
- Customer fill + billing: [`../../customer/home/sponsored-rail.md`](../../customer/home/sponsored-rail.md)
- Schema: `docs/architecture/db-schema.md` §12.17a
