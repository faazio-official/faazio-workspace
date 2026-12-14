# Place order + payment

**App / route:** customer · `Cart` (`CartView.tsx`), `PaymentCallback`
(`features/cart/payment/PaymentCallbackScreen.tsx`), `PaymentStatusScreen`
**Status:** Shipped (server-derived pickup points; COD/UPI placement; rider tip)
**Trigger:** Tapping **Place Order** on the PAYMENT step.

## Tip your delivery partner

The PAYMENT step carries a **Tip your delivery partner** card (chips: no tip / ₹10 / ₹20 / ₹30) above
the pay button — hidden for a PICKUP fulfilment, since no rider carries the order. The choice is held
in `CartView` state as whole rupees and sent as `tip` on `placeOrder` only when above zero; the gateway
stores it on `checkout.orders.tip_paisa`, copies it to `delivery.delivery_orders.tip_paisa` at job
creation and pays it 100% to the rider (shown under **Customer Tips** in the rider's Pocket).


## Steps

0. **Auth gate.** `handlePlaceOrder` refuses to run without a session (the BAG **Continue**
   button already opens `Login` for a guest and remembers the payment step). After the resumed
   sign-in the guest cart has been merged, so the order prices the same lines.
1. `handlePlaceOrder` validates the delivery address (Delivery only) and builds a stable
   idempotency key.
2. **Far-from-origin guardrail.** With both a device fix and an active origin known, it compares them
   (Haversine). More than 1 km apart shows a confirmation naming the device area and the delivery
   address ("You're currently in Lalgudi, but this order is going to Chennai…"). Ordering for another
   city is legitimate, so this confirms rather than blocks; the fee/ETA/dispatch follow the delivery
   address, never the phone. "Change address" dismisses; "Continue" re-enters with the guard skipped.
3. The order's origin and `addressId` come from the **active location**, not the default address:
   `deliveryLocation` is `activeLocation`'s point, and `addressId` is the active saved row's id
   (absent for a GPS or pinned origin). Submitting the default's id with a different point would
   charge for one place and deliver to another.
4. `gateway.placeOrder(input)` → `POST /orders`. The gateway re-prices from `catalog.products` (with
   a `directory.menus` fallback for Food dish ids). Each line may carry `addonIds`; the server
   re-validates that every one is ACTIVE + linked to the ordered dish, re-prices it from
   `directory.addons`, adds the add-on total to the line/invoice gross, and snapshots the selection
   into `checkout.order_item_addons`. It also
   validates the coupon / streak discount card and coin balance (a coin redemption is also rejected
   with `coins_not_redeemable` unless the order's app is the one coins may be spent on — Food by
   default), decrements stock, and writes the
   order, items, add-on snapshots, invoice, payment, and idempotency key in **one transaction**. The streak card is
   sent as `useDiscountCard: true` (mutually exclusive with `couponCode`); the server reads its
   percent from `rewards.balances`, applies the same whole-rupee discount the client showed, and
   clears the card after the order commits. An absent/expired card fails with
   `invalid_discount_card` rather than charging an undiscounted total.
5. `useOrdersStore.recordServerOrder(placed)` adopts the durable server id; `useRewardsStore.reconcile()`
   refreshes the ledger (coins are earned server-side, never client-written).
6. Purchased lines are removed from the server cart (`DELETE /cart/items/{id}`); a failed removal
   triggers `cartStore.hydrate()` so the device never hides a line the server still holds.
7. `trackEvent(id, 'order')` records ID-only analytics.
8. **COD:** `payForOrder(orderId, 'COD', coinsRedeemed)` (`POST /orders/{id}/payments`) → RECEIPT.
9. **UPI:** `createRazorpayOrder(orderId)` (`POST /razorpay/customer/orders`) returns a Razorpay
   order; the app launches the UPI intent and shows `PAYMENT_STATUS`.
10. `PAYMENT_STATUS` polls `fetchPaymentStatus` (`GET /orders/{id}/payment-status`). The Razorpay
    webhook (`POST /webhooks/razorpay/payments`, HMAC) is the authority for PAID/FAILED.
11. `PaymentCallback` reconciles a return deep link by polling the same status endpoint.
12. Failure offers retry with the same order (never a second order) or switch to COD.

## State

- `useCartStore` — lines removed after placement.
- `useOrdersStore` — server order adopted.
- `useRewardsStore` — balance/ledger reconciled.
- `useLocationStore` — `activeLocation` (the origin submitted) and `deviceFix` (guardrail only).
- Local `paymentAttempt`, `paymentProcessing`, `paymentError`, `distanceConfirm`.

## Data path

- `gateway.placeOrder` → `POST /orders` → `checkout.orders` (incl. `delivery_latitude`/
  `delivery_longitude`, `0044`), `checkout.order_items`,
  `checkout.order_item_addons`, `checkout.payments`, `checkout.idempotency_keys`, `tax.tax_invoices`.
- `gateway.validateCoupon` → `POST /checkout/validate-coupon` → `promo.coupons`.
- Streak discount card: `rewards.balances.card` (read at settlement, cleared after commit).
- `gateway.createRazorpayOrder` → `POST /razorpay/customer/orders` → `checkout.payments`.
- `gateway.fetchPaymentStatus` → `GET /orders/{id}/payment-status`.
- `gateway.payForOrder` → `POST /orders/{id}/payments`.
- Webhook: `POST /webhooks/razorpay/payments` (public, signature-verified).

## Success / error / empty

- **Success:** RECEIPT with server order id/status.
- **Error:** inline message; 409 → "already being processed, check My Orders". Offline → retry
  message. No local PAID state is fabricated.
- **Far away:** confirmation modal before charging (see step 2); dismissing it places no order.
- **Payment pending:** status screen polls; timeout → failure screen with retry/COD.
- **Empty:** cart cannot place with zero selected items.

## Known gaps

- Self-pickup points are fetched from `GET /pickup-points` and the selected snapshot is submitted
  in `POST /orders`; placement is blocked when the server returns none.
- The confirmation receipt has no invoice UI. Invoice download lives in My Orders → Order Details
  and may return "not available yet" until the PDF renderer writes `pdf_key`.
- See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Linked docs

- `docs/architecture/mobile-app.md` (cart/checkout/payment)
- `docs/architecture/monolith-breakdown.md` (checkout row)
- `docs/RUNBOOKS/DATABASE_MIGRATIONS.md`
