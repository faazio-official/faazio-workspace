# Cart & checkout — domain index

**Status:** Shipped (self-pickup points are server-derived; fulfilment is chosen on its own step before payment; guest cart is device-local until sign-in)
**Routes:** `Cart` (`features/cart/CartScreen.tsx`), Cart tab (`CartTabScreen.tsx`),
`PaymentCallback` (`features/cart/payment/PaymentCallbackScreen.tsx`)
**Shared view:** `CartView.tsx` (wizard `BAG → FULFILLMENT → PAYMENT → RECEIPT`)
**Trigger:** Tapping the Cart tab, a product "Add" action, or a cart deep link.

## Flows

| Flow | Doc |
|---|---|
| Guest cart (no account) | [../onboarding/guest-browsing.md](../onboarding/guest-browsing.md) |
| Add to cart / quantity changes (+ dish add-ons) | [add-to-cart.md](./add-to-cart.md) |
| Scoped cart pills (Home / Mart / Food / Pharma + vendor pages) | [cart-pill.md](./cart-pill.md) |
| Delivery-fee quote | [delivery-fee-quote.md](./delivery-fee-quote.md) |
| Choose fulfilment (delivery / self pickup) | [choose-fulfilment.md](./choose-fulfilment.md) |
| Place order + payment | [place-order.md](./place-order.md) |

## Wizard steps

| Step | What the user does | Primary data |
|---|---|---|
| `BAG` | Review items, quantity, select items, choose coupon or streak card | `useCartStore`, `getCart`, `validateCoupon` |
| `FULFILLMENT` | Choose **Delivery** or **Self pickup** once, with a Continue button | saved address, server pickup points, delivery quote |
| `PAYMENT` | Payment method for the chosen mode, then place order. The top summary is a plain white card with only **Total**, **GST** (included) and **Discount** (`-` when none); the address card no longer shows an ETA. The floating tab bar is hidden on this step too. | `fulfillment` from the previous step, coupon/discount amount, `placeOrder` |
| `PAYMENT_STATUS` | UPI return/poll | `fetchPaymentStatus` |
| `RECEIPT` | Order confirmation + track action | `useOrdersStore`; "Track My Order" navigates to `MyOrders` |

**Motion:** fulfilment/payment sheets use the shared `SlideUpSheet` — enter on the entrance curve,
leave ~20% faster, and drag the grab handle down to dismiss (translation clamps to its bounds).
The receipt success uses a single pulse, not a loop.

## Guest gate

Browsing and adding to the cart need no account. Tapping **Continue** on the `BAG` step (and
`handlePlaceOrder` as defence in depth) checks `isAuthenticated`; a guest is sent to the root
`Login` screen with the payment step remembered as the pending action. After sign-in the screen
closes back to the cart, the pending step resumes, and `hydrateUserStores()` merges the guest cart
into the account's server cart before the authoritative `GET /cart` hydrate. Guests never call
`GET /profile/addresses`; the address effect is skipped until a session exists.

## State

- `useCartStore` — server-authoritative cart with optimistic writes and rollback for signed-in
  users; device-local (no network writes) while browsing as a guest.
- `useOrdersStore` — adopts the server order after checkout.
- `useRewardsStore` — coins balance/ledger; reconcile after checkout.
- `useLocationStore` — live delivery fix.

## Data path

- Cart: `getCart` / `addToCart` / `updateCartItem` / `removeCartItem` → `inventory.carts`.
- Pricing: `validateCoupon` → `promo.coupons`; `getActiveDiscounts` → `promo`; streak card →
  `rewards.balances.card` (read + cleared at `POST /orders` settlement).
- Fees: `fetchDeliveryFee` → `tax.delivery_fee_settings` + store pins.
- Order: `placeOrder` → `checkout.orders`, `checkout.order_items`, `checkout.payments`,
  `checkout.idempotency_keys` (one transaction).
- Payment: `createRazorpayOrder` / `fetchPaymentStatus` / `payForOrder` → `checkout.payments`.
- Self-pickup points: `gateway.getPickupPoints(storeIds)` (`GET /pickup-points`) returns live
  store/neutral-hub rows; the selected snapshot is submitted in `POST /orders`. The client resolver
  is retired (`@unused` offline shell).

## Success / error / empty

- **Success:** durable order id adopted; receipt shows server status.
- **Error:** inline message; order is not fabricated. A 409 means "already being processed — check
  My Orders".
- **Empty:** empty cart renders an honest empty state.

## Known gaps

- Invoice PDF may be unavailable while no renderer writes `pdf_key`; the download is offered only
  in My Orders → Order Details (never on the receipt/confirmation).
- See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Linked docs

- `docs/architecture/mobile-app.md` (cart/checkout section)
- `docs/architecture/monolith-breakdown.md` (checkout row)
- `docs/architecture/caching-cloudflare-valkey.md`
