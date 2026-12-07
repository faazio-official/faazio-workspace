# Super admin — global catalog + seller product requests

**App / route:** portal `/admin/super/products` (`app/admin/super/products/page.client.tsx`)
**Status:** Shipped — Listed/Requested/Deleted switch, one card per pack group in the request queue,
an editable review dialog (the seller's own form layout, shared component
`src/components/admin/ProductReviewDialog.tsx`), Save &amp; approve / Request changes / Reject with a
seller-visible note, bulk approve/delete, and a 7-day Deleted trash with Restore + Delete forever.
**Trigger:** SUPER_ADMIN opens **Supply → Products** in the Partner Portal.

## Steps

1. The page renders the **Global catalog** header and a KPI strip (Active listings, Pending review,
   Needs changes, Showing, Selected). The figures come from the same authoritative rows the table
   renders, so a KPI and the list can never disagree.
2. **Listed / Requested / Deleted switch.** Three `FilterChip` controls sit at the top of the card:
   - **Listed products** → rows with `status === "ACTIVE"`. This is the default view and shows what
     shoppers can already see.
   - **Requested products** → rows with `status === "PENDING_REVIEW"` **or**
     `"CHANGES_REQUESTED"` (a resubmitted listing and one the admin already sent back both belong in
     the queue), grouped into **one card per `variantGroupId`** so a multi-pack submission
     (`1 L` + `500 ml`) is a single request with a pack chip per sibling rather than disconnected
     rows. Cards show photo, name, status pill, seller id, sector · category, the submission date
     (`submitted_at`, migration `0190`) and each pack's price. A group checkbox selects/clears every
     sibling at once for the bulk actions.
   - **Deleted · N** → the 7-day trash (`GET /seller/products/trash`, platform-wide for a super
     admin). Fetched when the view opens, with product, sector, seller, price, `deletedAt` and
     `purgeAt`.
   Switching resets the selection so a bulk action can never span the views.
3. **Refresh.** A *Refresh* button, plus a fetch on mount and a refetch after every moderation
   action, re-reads `GET /seller/pricing`. This is deliberate: the persisted hydration slice is
   written once per login, so without it a newly submitted seller request — or another admin's
   decision — would not appear until re-login.
4. **Filters.** Search (name or product id) and the sector chips (ALL / MART / FOOD / PHARMA) apply
   on top of the view's status filter, client-side over the fetched rows.
5. **Review.** *Review* (a row's Review action, a card's Review button, or an `Active listing`'s
   *Open*) launches `ProductReviewDialog`, which calls `GET /seller/products/{id}` — the full record
   plus **every sibling pack** sharing its `variant_group_id`, ordered by `variant_order`. It renders
   the same editable layout as the seller Add/Edit page, not a read-only viewer:
   name + Tamil name (`tamilFieldError` limits), description + Tamil description, category leaf
   select (parent · leaf, GST %), the 1:1 `ImageUploader` (crop modal + WebP convert, unchanged),
   Vegetarian / Rx checkboxes, and `PackRows` (qty, unit, price, MRP, in-stock, add/remove) seeded
   with one row per sibling pack. A price summary shows the listed price and, when the record's
   `mrp` (whole rupees, the same field `GET /seller/products/{id}` returns for the seller's own
   edit page) is above it, a struck-through **MRP** row; each pack row's MRP input is seeded from
   that rupee `mrp`. A "Previous note" banner shows the stored `review_reason` when the listing was
   already sent back.
6. **Decide.** The footer is *Close · Reject · Request changes · Save & approve*:
   - **Save & approve** validates name + a price on every pack, calls
     `PUT /seller/products/{id}` (super admin scope, `options[]` carries each pack id so siblings are
     updated in place) and then `PUT /seller/products/{id}/status` `ACTIVE`; `submitted_at` stays as
     the review-request time.
   - **Request changes** requires the note, saves the same edits and sets `CHANGES_REQUESTED`; the
     gateway stores the note in `catalog.products.review_reason`, appends it to
     `admins.audit_logs`, and enqueues a `PRODUCT_CHANGES_REQUESTED` outbox row to the seller.
   - **Reject** requires the note and sets `REJECTED` with the same audit + notification path
     (`PRODUCT_REJECTED`).
   - Inline **Approve** on a row is the one-click path (`setProductStatus(id, "ACTIVE")`) for a
     listing that needs no edit. Every decision refetches the board and KPIs.
7. **Bulk actions** (live views): *Approve selected* sets each selected listing `ACTIVE`;
   *Delete selected* is behind an `AlertDialog` confirmation and soft-deletes them into the 7-day
   trash. Every action refetches afterwards, so the moved row leaves the Requested view and the KPIs
   update in the same pass instead of waiting for a re-login.
8. **Deleted (trash) actions.** Rows in the **Deleted** view can be restored with **Restore**
   (`POST /seller/products/{id}/restore` — returns to its previous lifecycle status/status) or removed
   for good with **Delete forever** (`DELETE /seller/products/{id}/permanent` — hard delete now, only
   ever accepted for an already-trashed row). Selection supports a bulk **Delete forever**. The
   gateway's automatic purge (`catalog.purge_deleted_products` via pg_cron plus the hourly
   `catalog.Purger`) still removes anything left after 7 days, so the trash can never linger.

## State

- Local page state — `sector`, `query`, `viewMode` (`LISTED` / `REQUESTED` / `DELETED`), `selected`,
  `detailsId`, `approving`, `rejecting`, `reason`, plus `trashed` / `trashLoading` / `purgeIds` for
  the trash.
- Reads come from a live `GET /seller/pricing` via `useLiveProducts` (fetched on mount, re-fetched
  by *Refresh* and after every approve/reject/delete), not from the persisted hydration slice. Seller
  fields come from the hydrated `sellers` slice via `getSeller` / `useSeller`. The trash is fetched
  directly with `fetchProductTrash()` when the Deleted view opens and after every restore/purge.

## Data path

- Reads: `useLiveProducts` → `fetchSellerPricing()` → `GET /seller/pricing` → `catalog.products`
  (super admin sees every district, a district admin their own). Rows are mapped with the shared
  `mapSellerProductRow` (now carrying `submittedAt`) and filtered/grouped client-side — no new
  cache key, and no dependence on the once-per-login hydration.
- Review read: `fetchProductDetail()` → `GET /seller/products/{id}` → the product plus its
  `variant_group_id` siblings in `variant_order` (owner seller, district admin or super admin).
- Trash read: `fetchProductTrash()` → `GET /seller/products/trash` → `catalog.products where
  deleted_at is not null` (super admin gets every district; the read also runs the expiry purge).
- Writes: `saveProductDetail()` → `PUT /seller/products/{id}` (descriptive fields + `options[]`,
  each pack row carrying its `id` so siblings update in place; a new row joins the same group) then
  `setProductStatus()` → `PUT /seller/products/{id}/status` with `{ status: "ACTIVE" }`,
  `{ status: "CHANGES_REQUESTED", reason }` or `{ status: "REJECTED", reason }` →
  `catalog.products.status` / `review_reason`, the note appended to `admins.audit_logs`, and a
  `PRODUCT_CHANGES_REQUESTED` / `PRODUCT_REJECTED` outbox row to the seller.
  `deleteProduct()` → `DELETE /seller/products/{id}` (soft delete → 7-day trash).
  `restoreDeletedProduct()` → `POST /seller/products/{id}/restore`.
  `purgeDeletedProduct()` → `DELETE /seller/products/{id}/permanent` (hard delete, trash-only; purges
  the product/stock/store-products/nearby caches).
- The district-level equivalent (`/admin/district/products/queue`) remains the scoped queue for a
  single district; this board is the platform-wide view.

## Success / error / empty

- **Success:** approve/reject toasts confirm the write; the row moves out of the Requested view and
  the KPI strip recomputes.
- **Loading:** skeleton rows while the first gateway hydration is in flight — no fabricated latency.
- **Error:** a rejected write rolls back the optimistic store patch via `pushWrite` and toasts; a
  reject with an empty reason is blocked client-side with an explanatory toast.
- **Delete:** the row leaves the live list immediately and the toast says it is restorable for 7 days;
  `purgeAt` is shown in the trash.
- **Restore:** the row disappears from Deleted and returns to its previous status.
- **Delete forever:** removes the row + stock now; a row that was never trashed is `404 not_found`.
- **Empty:** "No listed products match" / "No pending requests match" / "Nothing deleted" with a hint
  to clear filters, or a clear queue message when no seller request is waiting.

## Known gaps

- Bulk actions are not confirmation-gated for approve (only delete is); a mis-click on *Approve
  selected* is recoverable only by rejecting the listings again.
- The board has no server-side pagination; it renders the full fetched set.

## Linked docs

- `docs/architecture/web-portal.md`
- `docs/architecture/monolith-breakdown.md` (catalog row)
- [`../catalog/add-product.md`](../catalog/add-product.md) — seller submission side
- [`products.md`](./products.md) — seller's own products list
