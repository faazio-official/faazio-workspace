# Order history + detail

**App / route:** customer · `MyOrders` (`features/profile/MyOrdersScreen.tsx`) →
`OrderDetails` (`features/profile/OrderDetailsScreen.tsx`)
**Status:** Partial (invoice download shipped; cancellation remains a support hand-off)
**Trigger:** Profile → My Orders, or tapping an order notification.

## Steps

1. `MyOrdersScreen` focuses and calls `useOrdersStore.refresh()` (also hydrated at login).
2. `gateway.getOrders()` fetches the owner-scoped order list.
3. The store keeps `serverOrders` and `getOrderById` prefers server history over in-session rows.
4. Tapping an order opens `OrderDetails`; this My Orders entry exposes the "Tax invoice" card.
5. Pressing the invoice action calls `gateway.getOrderInvoice(orderId)`; when the server returns a
   presigned `downloadUrl` the app opens the PDF, otherwise it shows the on-screen invoice with an
   honest "not available yet" message. The post-payment confirmation entry never shows this card.
6. Cancelling an order opens a `mailto:` support hand-off; there is no in-app cancel endpoint.
7. Tracking is not read by this flow (`gateway.getOrderTracking` has no screen caller).
8. **Removed items (seller purge).** When an admin deletes a seller, the order lines it sold keep
   their frozen name/variant/price/image but come back with `itemRemoved: true`. The app projects
   that to `removed` on the placed-order line, so the My Orders card and Order Details read
   "This item was removed" (muted italic) instead of a product name. The line is not a link to any
   product: the catalogue row is gone, there is no reorder/add-to-cart action on it (the app has no
   reorder button at all), and the money row stays visible so the receipt and tax totals still add up.

## State

- `useOrdersStore` — `serverOrders`, `refresh()`, `recordServerOrder()`, `getOrderById()`; each
  `PlacedOrderItem` carries the server's `imageUrl` and `removed` flags.
- `useAuthStore` — owner scope.

## Data path

- `gateway.getOrders()` → `GET /orders` → `checkout.orders`, `checkout.order_items`.
- `gateway.getOrderInvoice(orderId)` → `GET /orders/{id}/invoice` → `tax.tax_invoices` (presigned R2
  PDF when rendered).
- Cache: `faazio:v1:checkout:orders:{userId}` 60 s.

## Success / error / empty

- **Success:** order list/detail/invoice render.
- **Error:** honest retry; invoice shows "not available yet" rather than a fake file.
- **Empty:** "No orders yet" state.

## Known gaps

- Invoice PDF renderer may not have produced `pdf_key`; the screen shows the on-screen invoice and
  an unavailable message instead of a download. The invoice surface is My Orders → Order Details
  only (removed from the confirmation receipt/deep link).
- In-app cancellation is live for NEW/ACCEPTED orders (`POST /orders/{orderID}/cancel`,
  owner-scoped, bottom-sheet confirm; PACKED/Shipped shows a locked notice). Captured UPI payments
  enter the `checkout.payment_refunds` outbox (`REFUND_PENDING` → `REFUNDED` | `REFUND_FAILED` after
  the Razorpay refund API confirms; `refund.processed`/`refund.failed` webhooks reconcile). COD
  delivered overrides require a cash-collection note and write a `COD_REVERSAL` adjustment.
  Seller-ignored NEW orders auto-cancel after `SELLER_ACCEPT_AUTO_CANCEL_MINUTES` (default 10;
  0 disables), closing delivery, notifying customer + store, queuing the refund and resolving
  `STALE_SELLER_ACCEPT`.
- No screen reads `getOrderTracking`.
- See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Linked docs

- `docs/architecture/mobile-app.md` (My Orders)
- `docs/architecture/db-schema.md` (checkout/tax tables)
