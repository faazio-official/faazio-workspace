# Super admin — global catalog + seller product requests

**App / route:** portal `/admin/super/products` (`app/admin/super/products/page.client.tsx`)
**Status:** Shipped — a five-card **KPI strip** (Pending review / Live / Changes requested / Rejected
/ Delisted, from the same folded-group counts as the tabs) above seven counted tabs (Pending review / Changes requested / Active / Rejected /
Delisted / Trash / All), group-aware search + sector + store filters, 25/50 pagination, expandable
per-option rows, inline moderation, `Promise.allSettled` bulk actions, an editable review dialog
(shared `src/components/admin/ProductReviewDialog.tsx`) that also works on a live listing and can
**Delist**, and a 7-day trash with Restore + Delete forever.
**Trigger:** SUPER_ADMIN opens **Supply → Products** in the Partner Portal.

## Steps

1. The page renders the **Global catalog** header and reads `GET /seller/pricing` through
   `useLiveProducts({})`, polling every 8 seconds. A super-admin scope returns every seller, and the
   list is not tied to the once-per-login hydration slice, so a new request or another admin's
   decision appears without re-login.
2. **Tabs.** `FilterChip` tabs show a live group count next to each label: **Pending review · N**,
   **Changes requested · N**, **Active · N**, **Rejected · N**, **Delisted · N**, **Trash · N**,
   **All · N**. Counts are folded groups, not raw product rows. The default tab is *Pending review*.
   Changing a tab resets selection and pagination.
3. **Filters.** One toolbar carries a search box (matches product name, product id, store id, store
   name, seller name, seller id, category and pack label), sector chips (ALL / MART / FOOD / PHARMA),
   a store dropdown built from the fetched rows, and a **25 / page** or **50 / page** selector.
   Filtering stays client-side over the fetched live rows; pagination slices folded groups.
4. **Table columns.** Checkbox, **Product** (thumbnail, name, category, *N options* expander),
   **Store & seller** (`storeName` over `sellerName`, ids fall back only when a name is absent),
   **Pricing** (selling price, struck MRP, *from ₹x* when a cheaper sibling exists, and an amber
   **MRP ≤ selling price** warning per option), **Status & note** (status pill plus the stored
   `reviewReason`), **Submitted** (pending tab) or **Updated** (other tabs), and **Actions**.
5. **Expand a group.** Clicking the *N options* control opens a sub-table of every sibling option:
   pack label, status, selling price, MRP (`—` when none), stock state, submission time, and an
   *Inspect* action that opens the dialog on that option. One `variantGroupId` is one row; the
   canonical group status follows `groupStatusOf` (REJECTED > CHANGES_REQUESTED > PENDING_REVIEW >
   DRAFT > all-ACTIVE > DELISTED).
6. **Inline actions by status.**
   - `PENDING_REVIEW` / `CHANGES_REQUESTED`: **Approve** (one awaited `setProductStatus(id, ACTIVE)`),
     **Request changes** and **Reject** (note dialog, required, max 500).
   - `REJECTED` / `DELISTED`: **Re-Approve** and **Delete**.
   - `ACTIVE`: **Delist** (note required) and **Delete**.
   - `DRAFT`: **Delete**.
   - **Inspect** is always available and opens the full editable dialog.
7. **Review dialog.** `ProductReviewDialog` calls `GET /seller/products/{id}` — the full record plus
   every sibling sharing `variant_group_id` — and renders the seller's editable layout: English/Tamil
   name and description, category leaf with GST, 1:1 image uploader, veg/Rx, and one `PackRows` row
   per pack (qty, unit, selling price, MRP, stock, add/remove). A pack summary lists each option's
   selling price and struck MRP (or **no MRP**), and warns when an entered MRP is at or below the
   selling price. **Live listings are no longer locked**: the same form and footer are shown for
   `ACTIVE`, `PENDING_REVIEW`, `CHANGES_REQUESTED`, `REJECTED` and `DELISTED`.
8. **Decide.** Footer: *Close · Reject · Request changes · Delist · Save & approve* (on an already
   active listing the last button reads *Save changes*).
   - **Save & approve / Save changes** validates a name and a positive price on every pack, calls
     `PUT /seller/products/{id}` (super-admin scope; `options[]` carries each pack id so siblings
     update in place), then `setProductStatus(id, "ACTIVE")`.
   - **Request changes** requires a note and sets `CHANGES_REQUESTED`; the note is stored in
     `catalog.products.review_reason`, audited, and sent to the seller in the outbox.
   - **Reject** requires a note and sets `REJECTED` through the same audit/notification path.
   - **Delist** requires a note and sets `DELISTED`; the note is stored in `review_reason`,
     audited, and enqueued to the seller as `PRODUCT_DELISTED`.
9. **Bulk actions.** Selection is scoped to the visible tab. The bar shows the count and only the
   actions that tab can perform: **Approve** (not on Active), **Request changes** / **Reject**
   (Pending, Changes, All), **Delist** (Active, All), **Delete** (all tabs). Every action awaits
   `Promise.allSettled` over the selected groups and reports `n of m` on a partial failure; it never
   reports a clean success when a write failed. Delete opens a confirmation with an optional reason.
10. **Delete a group.** A row or bulk delete calls `DELETE /seller/products/group/{variantGroupId}`
    with the reason, which soft-deletes every live sibling in one statement and moves the group to
    Trash. Legacy rows without a group id fall back to one `DELETE /seller/products/{id}` per option.
11. **Trash.** The Trash tab groups deleted siblings by `variant_group_id`, newest deletion first,
    and shows product, store/seller, price, `deletedAt` and `purgeAt`. **Restore**
    (`POST /seller/products/{id}/restore`) brings the selected options back; **Delete forever**
    (`DELETE /seller/products/{id}/permanent`) is confirmation-gated and hard-deletes immediately.
    The gateway's hourly `catalog.Purger` still removes anything left after 7 days.

## State

- `tab`, `sector`, `query`, `storeId`, `pageSize` (25/50), `page`, `selected`, `expanded`,
  `reviewId`, `busy`, `noteTarget`/`note`, `deleteTarget`/`deleteReason`, `purgeTarget`.
- `trash`, `trashLoading`, `trashError` are local to the Trash tab and reloaded when it opens and
  after every restore/purge.
- Live rows come from `useLiveProducts({})`; there is no separate Refresh button because the hook
  polls and every write calls `refresh()`.

## Data path

- Reads: `useLiveProducts` → `fetchSellerPricing()` → `GET /seller/pricing` → `catalog.products`
  joined to `directory.stores` and `sellers.sellers`. `mapSellerProductRow` keeps the exact
  `pricePaisa`/`mrpPaisa`, `storeName`, `sellerName`, `submittedAt` and `availabilitySlots`.
- Review read: `fetchProductDetail()` → `GET /seller/products/{id}` (product + siblings in
  `variant_order`).
- Trash read: `fetchProductTrash()` → `GET /seller/products/trash` (super admin sees every district;
  the read also runs the expiry purge).
- Writes: `saveProductDetail()` → `PUT /seller/products/{id}` then `setProductStatus()` →
  `PUT /seller/products/{id}/status` with `{status:"ACTIVE"}`, `{status:"CHANGES_REQUESTED",reason}`
  `{status:"REJECTED",reason}` or `{status:"DELISTED",reason}`. `deleteProductGroup()` → group soft
  delete; `restoreDeletedProduct()` → restore; `purgeDeletedProduct()` → permanent delete. All
  moderation APIs return `Promise<void>`; callers await them and roll back their optimistic patch on
  rejection.
- The district queue (`/admin/district/products/queue`) remains the district-scoped equivalent.

## Success / error / empty

- **Success:** a toast reports the number of groups decided/deleted; a bulk partial failure names
  how many succeeded. The board refreshes after every write.
- **Loading:** `DataShell` skeleton rows while the first fetch is in flight; Trash has its own
  loading state on tab open.
- **Error:** the fetch error renders in `DataShell`; a failed write toasts and the optimistic store
  patch is rolled back. A note is required client-side for Request changes, Reject and Delist.
- **Empty:** tab-specific empty copy (“Nothing in this tab” / “Trash is empty”) with a hint to clear
  filters.

## Known gaps

- Pagination is client-side; the board fetches the full live set.
- Approve has no confirmation (delete does). A mis-click is recoverable by rejecting/delisting again.
- Moderation is group-wide: the gateway cascades the chosen status to every live sibling, so a single
  option cannot be approved independently. A group with one DELISTED option is classified DELISTED
  even when other options are ACTIVE, so it is not listed under Active (canonical `groupStatusOf`).

## Linked docs

- `docs/architecture/web-portal.md`
- `docs/architecture/monolith-breakdown.md` (catalog row)
- [`../catalog/add-product.md`](../catalog/add-product.md) — seller submission side
- [`products.md`](./products.md) — seller's own products list