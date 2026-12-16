# Super admin — delete a seller ("Drain & Purge")

**App / route(s):** portal `/admin/super/sellers` (`app/admin/super/sellers/page.client.tsx`) and
`/admin/super/sellers/[id]` (`app/admin/super/sellers/[id]/page.client.tsx`)
**Status:** Shipped (code + migration 0193 applied with `server/supabase/apply-migration.sh`)
**Trigger:** Platform → Sellers → open a seller → **Delete seller**. The seller is leaving (closed,
fraud, duplicate account) but may still have paid orders in delivery.

## The two phases

Deleting a seller never breaks a paid order and never leaves half a seller behind:

1. **Drain.** The seller disappears from customers at once (`directory.stores.is_live = false`, their
   cart lines dropped, new cart/checkout writes refused), but if they still have live orders
   (`NEW`, `Processing`, `ACCEPTED`, `PACKED`, `Shipped`, `OUT_FOR_DELIVERY`) the account is parked in
   `PENDING_DELETION` until the last one reaches a terminal status.
2. **Purge.** When no live order is left, one transaction hard-deletes the catalogue (`catalog.products`,
   `inventory.stock`, `directory.menus`/`addons`/`dining_venues`/`stores`), ads and wallets, KYC
   document requests, media asset rows (R2 objects queued in `media.purge_queue`), the seller row and
   its portal identity, and resets the owner's app account to a plain customer.

## Steps

1. The super admin opens the seller's detail page and presses **Delete seller**. The page loads
   `GET /sellers/{id}/deletion-preview` first: shop name, status, store count, catalogue counts per
   vertical, **active orders still in flight** (number + ids/statuses/items), unsettled payout ₹ and
   ad-wallet ₹. Nothing is decided before that read settles.
2. The confirmation sheet states what will be erased and, when orders remain, that the purge waits
   for them: "Deletion is scheduled after the N active order(s) finish."
3. Confirming calls `DELETE /sellers/{id}`:
   - **No live order** → the purge runs inline; the response is `{ purged: true }` and the row leaves
     the list.
   - **Live orders** → the response is `{ queued: true }`; the seller stays in the list with the
     status pill **Scheduled for deletion** and a "N active orders left" note on the row and detail.
   - From the seller's detail page a completed removal (or a merge into another account) navigates
     straight back to `/admin/super/sellers` instead of re-reading a retired `seller_id`; a detail
     fetch that answers `404` is terminal, so the ledger and device polls never start against a
     purged seller (and any live read that answers `404` stops polling and retrying).
4. The row keeps the stored `deletion_requested_at` / `deletion_requested_by` for the audit trail.
5. **Cancel.** A queued seller shows **Cancel deletion** (`POST /sellers/{id}/cancel-deletion`), which
   returns the account to its previous status and sets its stores live again. Only possible before
   the drain finishes.
6. **Drain completion.** A trigger on `checkout.orders` (`queue_drained_seller_purges`) queues the
   seller in `sellers.purge_queue` the moment its last live order turns terminal — whichever endpoint
   ended the order (seller status update, delivery drop, customer cancel). The Go drainer
   (`sellers.Drainer`) sweeps the queue every few minutes so a missed event can never strand an
   account.

## What the customer sees afterwards

Historical orders stay complete: each `checkout.order_items` row keeps its frozen `name`, `variant`,
`unit_price_paisa`, `qty` and `image_url`, its `store_id`/`product_id` detach to `NULL`, and
`item_removed` is `true`, so the mobile app renders **"This item was removed"** and offers no path
back to the dead product. Financial rows (`payments.payouts`, `payments.settlement_ledger`,
`ads.wallet_ledger`) keep `seller_id = NULL`, so receipts, GST/TCS/TDS totals and payouts stay
auditable.

## State

- Seller list/detail: react-query reads of `GET /sellers` + `GET /sellers/{id}` (the list shows the
  `PENDING_DELETION` badge), `GET /sellers/{id}/deletion-preview` for the sheet.
- No client-side copy of the deletion state: every read re-derives from the server row, so the badge
  disappears as soon as the purge commits.

## Data path

- `DELETE /sellers/{id}` → `sellers.Handler.deleteSeller` → `sellers.QueueDeletion` (phase 1) or
  `sellers.PurgeCompletely` (phase 2, one transaction).
- `GET /sellers/{id}/deletion-preview` → `sellers.DeletionPreview` (counts + active orders + money).
- `POST /sellers/{id}/cancel-deletion` → `sellers.CancelDeletion` (restores status + live stores).
- Trigger `checkout.orders` → `sellers.purge_queue` → `sellers.Drainer.DrainOnce` (`cmd/server/main.go`
  starts it in a goroutine; the sweep every 5 minutes comes from `sellers.drainInterval`).
- Migration: `server/supabase/migrations/0193_seller_drain_and_purge.sql`.

## Success / error / empty

- **Success:** `purged` — the seller is gone from every list and the storefront; `queued` — the
  seller shows "Scheduled for deletion" until the last order ends, then vanishes by itself.
- **Error:** a non-super-admin token gets `403`; deleting a seller that no longer exists gets `404`;
  a transport failure leaves the seller untouched and the sheet shows a retry.
- **Empty:** a seller with no catalogue and no orders purges inline (preview shows zeros).

## Known gaps

- The preview reads are per-seller; there is no bulk delete.
- `media.purge_queue` is drained by `media.PurgeQueueDrainer` every minute; until that runs the R2
  objects still exist (the database rows are already gone), so billing for storage lags the purge by
  at most one sweep. A failed R2 delete keeps its queue row and retries.
- The drainer interval bounds how long orphan rows can outlive the last order if the trigger's
  terminal transition never fires (e.g. a status written outside `checkout.orders`).

## Linked docs

- `docs/architecture/db-schema.md` §12.57 (0193 columns, queues, trigger)
- `docs/architecture/monolith-breakdown.md` §1 (sellers contexts + endpoints)
- [`super-admin-hierarchy.md`](./super-admin-hierarchy.md) (seller roster / roles)
