# Seller ledger + product visits (superadmin)

**App / route:** `client/web/platform` · `/admin/super/sellers` → **View** → `/admin/super/sellers/[id]`;
`/admin/super/product-views`; and the seller's own `/seller/settings` (Bank tab).
**Status:** Shipped (reads and the payout-cycle write are live; nothing is seeded)
**Trigger:** A superadmin opens a seller's ledger, or a seller picks a payout cycle. View counts come
from the customer app reporting each product page open.

## Steps

1. `/admin/super/sellers` (`app/admin/super/sellers/page.client.tsx`) lists sellers from
   `GET /sellers`; each row has a **View** link to `/admin/super/sellers/{sellerId}`.
2. `/admin/super/sellers/[id]` (`page.client.tsx`) calls `fetchSellerLedger(id, days)` →
   `GET /admin/sellers/{id}/ledger?days=` (SUPER_ADMIN only). Window chips switch the rolling IST-day
   window: **Today** (1), **7 days** (7), **30 days** (30).
3. The ledger renders: KPI strip (orders, gross sales, platform fee, seller net, average orders per
   day, views → orders), a gross-sales chart (`GmvTrend`) and an orders chart (`OrdersTrend`), a
   per-store platform-fee table, and a product table filtered by category, price band and sort key
   (most viewed / most ordered / highest sales).
4. **Edit fee** opens a dialog and calls `updateVendorPlatformFee(sellerId, storeId, pct)` →
   `PATCH /sellers/{id}/platform-fee`; the gateway re-checks the platform floor. Success reloads the
   ledger so the recalculated fee column is live; a rejection shows a toast with the gateway message.
5. The page embeds `<SellerPayoutBoard scope="SUPER" sellerId={id} embedded />`, so the seller's
   balance, owed amount and **Mark as paid** action (existing manual payout ledger) sit under the
   same seller context. The board is SWR-only (`useLiveJson` on `GET /admin/seller/payouts`): it
   re-polls while the tab is visible (weak-ETag `304`s while unchanged), a recorded payout
   revalidates it immediately, and there is no refresh button.
6. `/admin/super/product-views` calls `fetchProductViews(days)` → `GET /admin/product-views?days=`
   and shows the marketplace daily visits (`VisitTrend`), totals, and per-store views vs orders with
   a **Seller ledger** link per row.
7. The seller's `/seller/settings` Bank tab reads `GET /seller/payout-cycle` (`usePayoutCycle`) and
   writes `PUT /seller/payout-cycle` with `WEEKLY` or `MONTHLY`; the selected option is
   `aria-pressed`, and the superadmin ledger shows the same value read-only.
8. The customer app (`CommonProductDetailView`, customer variant only) fires
   `gateway.recordProductView(product.id)` → `POST /product/{id}/view` once per product open.

## State

- Page-local React state for the window, table filters and the fee dialog; no new store.
- `src/lib/api/index.ts` — `fetchSellerLedger`, `fetchProductViews`, `fetchPayoutCycle`,
  `updatePayoutCycle`; `src/lib/api/hooks.ts` — `usePayoutCycle`; `src/lib/api/live.ts` —
  `useLiveJson` (the live payout board read and the ledger poll).
- `catalog.product_views` (one row per signed-in customer per product per IST day) and
  `sellers.sellers.payout_cycle` — migration `0151`, documented in `db-schema.md` §12.52.

## Success / empty / error

- **Success:** ledger numbers come from `checkout.orders` + `order_items`; a store with no orders
  still lists its fee row, and products with zero visits show `0` views and `—` conversion.
- **Empty:** no sales in the window → "No sales in this window"; no products matching the filters →
  "No products match these filters"; no visits → "No visits in this window"; no store traffic →
  "No store traffic in this window".
- **Error:** the gateway message renders in the page (`DataShell` error state) or in a toast for
  writes; a failed `POST /product/{id}/view` is swallowed on the client and never blocks the PDP,
  and the seller-level read is never substituted with fixture data.
