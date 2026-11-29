# Choose fulfilment (delivery or self pickup)

**App / route:** customer · `Cart` (`features/cart/CartView.tsx`) → `FulfillmentChoiceScreen`
(`features/cart/FulfillmentChoiceScreen.tsx`)
**Status:** Partial — the step ships and drives the bill; the mode's "GST & other charges" share is
stored and previewed but is not yet added to the charged order total (see Known gaps).
**Trigger:** Tapping **Continue** on the `BAG` step, after the sign-in gate.

## Steps

1. `CartView` moves `step` from `BAG` to `FULFILLMENT` (wizard `BAG → FULFILLMENT → PAYMENT → …`).
   The mode starts unset — nothing is pre-selected, and **Continue** is disabled until one is picked.
2. The screen reads like a bill, not a form: eyebrow **Delivery or pickup**, the headline **How
   would you like it?**, and one sentence stating the delivery fee before anything is picked.
3. **Delivery** row: the active saved address (`label · address`), and this order's total (items +
   delivery) with the note "for this order". The fee is the live quote when it has landed, prefixed
   `~` while it is still the local estimate.
4. **Self pickup** row: the first server pickup point for the cart's stores and the items total with
   no delivery fee. With no pickup point for the items the row is disabled and reads "No pickup
   point for these items".
5. Picking a row sets `fulfillment`; `computeTotals` re-prices the cart (pickup drops the delivery
   fee and the distance charge) and the row expands its own line (items + delivery) while the
   statement card below itemises Items, Delivery and GST ("Included" — GST sits inside the item
   price, per `utils.ts`), then states the total in plain words.
6. The footer names the chosen total (**Delivery total** / **Pickup total**) and **Continue to
   payment** opens `PAYMENT`. Until a row is picked the footer reads "Choose a way to receive it"
   and the button is disabled. The payment screen's back arrow returns to this step, so the mode
   stays changeable until payment.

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
- Fee still estimating → `~₹25`; the live quote replaces it when it arrives.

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
