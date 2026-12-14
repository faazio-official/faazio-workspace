# Seller products list

**App / route:** portal `/seller/products` (`app/seller/products/page.client.tsx`)
**Status:** Shipped — including the Super Admin override lock and timing-only schedules
**Trigger:** Seller opens Products from the console nav / hub.

## Super Admin lock and timing-only schedules

- A listing the Super Admin disabled (`catalog.products.admin_locked_disabled`) shows a
  **Disabled by Super Admin** badge — with the admin's `admin_lock_reason` as its tooltip — in place of
  the in-stock switch. The seller cannot re-enable it; only the Super Admin clears the flag
  (`PATCH /admin/items/{type}/{id}/override`).
- The listing's edit sheet keeps the selling-windows editor and adds **Timing-only availability**,
  saved as `timingOnlyMode` on `PUT /seller/products/{id}`. When on, the item is orderable only inside
  its own `availabilitySlots` and the store's opening hours are ignored
  (`public.is_item_available_ist_timed`); when off, the item follows the store window and the slots
  narrow it as before.


## Steps

1. The page reads `useProducts({ sellerId, storeId, query, sector, status })`
   (`src/lib/api/hooks.ts`) — a `useMemo` over the hydrated `products` slice, scoped to the
   signed-in seller and active vendor. Rows are filtered by seller / store / query / sector / status.
2. **Groups, not option rows.** The filtered `ProductRecord[]` is folded through
   `foldGroups` (`src/lib/variants/group.ts`) before paging: rows sharing a `variant_group_id`
   become one card whose `primary` is the lowest `variantOrder` (then pack label), so "Ghee 250 g /
   500 g" renders once. The same helper powers the seller **Stock** console
   (`src/components/sellers/inventory/retail-view.tsx`).
3. **Search** matches a product name or id, its `variantLabel`, `packType`, and its pack size in
   both `250g` and `250 g` forms (`filterProducts`, `src/lib/api/index.ts`). A query that matches
   one option keeps **every** option of that group in the result, so the folded card never loses a
   pack mid-search. **Sector** chips and the **status** filter `Sheet`
   (ALL / ACTIVE / PENDING_REVIEW / REJECTED / CHANGES_REQUESTED / DELISTED) filter client-side over
   the same slice — no extra endpoint.
   - The sector chips are **derived from the active store**: a single shop has one sector, so the row
     offers `All` + that sector only, and the default selection is the store's own sector (not
     `ALL`). Switching shops via the `StoreSwitcher` re-derives the selection through a
     `useEffect` keyed on `activeStore.storeId` / `activeStore.sector`, so a Mart → Food switch never
     leaves the page stuck on the previous sector.
   - The active store's own sector is the baseline, not a user filter: the filter dot only lights up
     when the seller narrows away from it (`filtersActive`).
4. **Load more** paginates by **product group**: `groups.slice(0, limit)` with `limit += 10`, and the
   button reports the remaining groups (`groups.length - rows.length`), not raw option rows.
5. **Product card contract.** One `Card` per group: product image, name, sector tag, category, an
   `N options` badge when `multi`, the combined pack labels (`250 g · 500 g`), the primary selling
   price with struck MRP + `% OFF`, the **aggregated status pill**
   (`REJECTED > CHANGES_REQUESTED > PENDING_REVIEW > DRAFT > all-ACTIVE else DELISTED`), the primary
   **Edit** link (`/seller/products/${primary.productId}/edit`), **Add another size**
   (`/seller/products/new?variantOf=${primary.productId}`) and a **Delete** action.
6. **Options disclosure.** A multi-option card shows **Show N options / Hide options**; expanding it
   lists every pack (`variantLabel`, selling price, struck MRP, its own status pill, its own
   `reviewReason` when rejected/changes-requested, and a per-option edit link).
7. **Delete with confirmation.** The card's Delete opens a sheet (optional reason) and calls
   `deleteProductGroup(groupKey)` (`DELETE /seller/products/group/{variantGroupId}`) for a
   multi-option product, or `deleteProduct(productId, reason)`
   (`DELETE /seller/products/{id}`) for a singleton. The local rows are removed optimistically and
   re-inserted if the gateway rejects the write. Deleted listings stay restorable from Trash for 7
   days (see [`../catalog/product-trash.md`](../catalog/product-trash.md)).
8. **Scroll-down to reload** (web-native equivalent of the customer app's pull-to-refresh):
   scrolling to within ~100px of the page bottom calls `refreshSellerProducts()`,
   guarded by an in-flight flag and a **30s cooldown** so it cannot loop.
9. `refreshSellerProducts()` (`src/lib/api/sync.ts`) re-fetches `GET /seller/pricing` and maps the
   rows with the **same** `mapSellerProductRow` used at hydration, then replaces the `products`
   slice. `useProducts` re-reads the updated slice (Zustand subscription → auto re-render) and
   "Load more" keeps working. `mapSellerProductRow` now carries the seller's `inStock` onto
   `ProductRecord`.
10. While a refresh is in flight a Faazio Blue (`text-brand`) `Loader2` spinner + "Refreshing…" shows
    at the bottom of the list.

## State

- `usePortalStore` — the hydrated `products` slice (the read source); refreshed in place by
  `refreshSellerProducts`.
- Local page state — `query`, `sector`, `status`, `limit`, `filtersOpen`, `refreshing`; per card —
  `open` (options disclosure), `confirming` (delete sheet), `busy`, `reason`.

## Data path

- `hydrateFromGateway()` → `GET /seller/pricing` → `catalog.products` (+ price, identity,
  `in_stock`) → `ProductRecord[]` written to the `products` slice (`src/lib/api/sync.ts`). Scroll
  refresh re-runs the same read; no new read endpoint, no new mapping.
- Delete a multi-option product → `DELETE /seller/products/group/{variantGroupId}?reason=…` →
  `catalog.products.deleted_at` / `delete_reason` for every live row in the group (one statement,
  scope-matched to the seller / district / super admin); the group's product + stock caches and the
  store's nearby-product tiles are purged. Delete a singleton → `DELETE /seller/products/{id}`.
- No cache-key change: `GET /seller/pricing` is served as today; the client re-reads it.

## Success / error / empty

- **Success:** live rows render one card per product; scroll refresh replaces the slice and toasts
  `Products refreshed`; a delete toasts `N options deleted` / `Product deleted`.
- **Loading:** skeleton rows while the first gateway hydration is in flight (`usePortalLoading`) —
  no fabricated latency.
- **Error:** a failed refresh leaves the last-loaded rows in place (the slice is written only after a
  successful fetch) and toasts `Couldn't refresh products`. A failed group delete re-inserts the
  optimistic rows and toasts `Couldn't delete product`. A disconnected gateway is a no-op that
  returns the current slice, so rows are never blanked.
- **Empty:** "No products match — clear the filters or add a new product"; zero products show the
  "Add your first product" call to action.

## Known gaps

None for this flow. Product create/edit/moderate gaps are tracked on their own pages. See
[`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Linked docs

- `docs/architecture/web-portal.md`
- `docs/architecture/monolith-breakdown.md` (catalog row)
- `docs/user-interaction-workflow/seller/catalog/add-product.md`
- `docs/user-interaction-workflow/seller/catalog/product-trash.md`
