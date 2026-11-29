# Choose fulfilment (delivery or self pickup)

**App / route:** customer · `Cart` (`features/cart/CartView.tsx`) → `FulfillmentChoiceScreen`
(`features/cart/FulfillmentChoiceScreen.tsx`)
**Status:** Partial — the step ships and drives the bill; the mode's "GST & other charges" share is
stored and previewed but is not yet added to the charged order total (see Known gaps).
**Trigger:** Tapping **Continue** on the `BAG` step, after the sign-in gate.

## Steps

1. `CartView` moves `step` from `BAG` to `FULFILLMENT` (wizard `BAG → FULFILLMENT → PAYMENT → …`).
   The mode starts unset — nothing is pre-selected, and **Continue** is disabled until one is picked.
   The floating hub tab bar is hidden on the `BAG` and `FULFILLMENT` steps (`useChromeStore`) and
   returns once the wizard moves past them or `CartView` unmounts.
2. The screen asks one question and nothing else: eyebrow **Delivery or pickup**, the headline **How
   would you like it?** (serif), and the two rows below it. No prices, fees or bill are shown here —
   money first appears on the payment step.
3. **Delivery** row: the active saved address (`label · address`). With no saved address the
   subtitle reads "Choose a delivery address".
4. **Self pickup** row: the first server pickup point for the cart's stores. With no pickup point
   for the items the row is disabled and reads "No pickup point for these items".
5. Picking a row sets `fulfillment`; `computeTotals` re-prices the cart (pickup drops the delivery
   fee and the distance charge) so the payment step prices only the chosen mode.
6. **Continue to payment** — the same green filled button as the bag's Continue — opens `PAYMENT`.
   The payment screen's back arrow returns to this step, so the mode stays changeable until payment.

## State

- `fulfillment` — `FulfillmentMode | null`, local to `CartView`.
- `deliveryFeeQuote` — the server delivery quote for the order's distance.
- `savedAddresses` — `GET /profile/addresses` (default first).

## Data path

- Pickup points → the server pickup points for the cart's stores.
- Delivery fee → `tax.delivery_fee_settings` through the dynamic quote.
- The customer bill card the superadmin edits → `tax.order_pricing_settings` (`GET /tax/order-pricing`).

## Success / error / empty

- No pickup point → Self pickup is disabled; Delivery stays available.
- No saved address → Delivery subtitle reads "Choose a delivery address".
- Nothing picked → **Continue to payment** is disabled (the screen has no other footer text).

## Known gaps

- **The mode's charges are not charged yet.** Delivery 7% / pickup 3% of the Faazio menu price
  ("GST & other charges") live in `tax.order_pricing_settings`, appear in the superadmin phone
  preview and are pinned by `pricing.ComputeBill` (Go) and `computeBill` (portal), but
  `POST /orders` still prices from `taxmath.Compute` without them. Charging them changes live
  settlement and the invoice, so it needs an owner decision before it is wired in.

## Linked docs

- [./index.md](./index.md) — cart & checkout domain index
- [./delivery-fee-quote.md](./delivery-fee-quote.md) — the distance card this step quotes
- [./place-order.md](./place-order.md) — what happens after the payment step
