# Earnings ledger (rider payouts)

**App / route:** delivery · `Payouts` (`PayoutScreen.tsx`)
**Status:** Shipped (server-derived amounts; manual admin disbursement by design)
**Trigger:** Dashboard → Earnings.
**Visual layer:** restyled payout cards + KPI strip. The KPI totals come from the server's lifetime
summary, not the rows on the page. Each row shows only the order ref, status pill, total payout and a
`ChevronRight` **View breakdown** affordance; the row is one `Pressable` (no nested tap targets), so
tapping anywhere — the affordance is a label, not a second button — opens the in-page
`PayoutBreakdownModal` with the full distance / rate-card / settlement breakdown. The modal and
`EarningsDetail` (`earnings-detail.md`) render the same `PayoutBreakdownCard`, so the itemisation can
never drift between the two surfaces.

## Steps

1. `PayoutScreen` loads `gateway.getDeliveryPayouts(50)` (`GET /delivery/payouts?limit=`), the
   lifetime totals `gateway.getDeliveryPayoutsSummary()` (`GET /delivery/payouts/summary`), and the
   live card `gateway.getDeliveryPayoutSettings()` (`GET /delivery/rate-card`) in parallel.
2. A completed route is materialised as a PENDING payout row in the completing transaction
   (`UpdateStop` → `ROUTE_COMPLETE`, no failed drop). `GET /delivery/payouts` also lazily backfills
   historical completed jobs that have no row yet, so the ledger does not omit finished work.
3. The KPI strip shows the server lifetime totals (`pendingPaisa` / `paidPaisa`); if the summary call
   fails it falls back to computing `max(0, totalPaisa − paidNow)` over the fetched rows, where
   `paidNow` is `totalPaisa` when status is PAID, otherwise `paidAmountPaisa ?? 0`. When the rider
   holds COD cash, a separate warning-tinted line shows `codCollectedPaisa` (cash collected at the
   door and owed to the hub) so it is never mistaken for earnings — it is not part of either total and
   is hidden when the amount is zero.
4. The note is built from the live rate card (base rate, base distance, per-km rate); if the card
   fetch fails it falls back to a generic line with no hardcoded numbers.
5. Tapping a row opens `PayoutBreakdownModal` with that row's `RiderPayout`, rendered by the shared
   `PayoutBreakdownCard`: distance, base (live first-N km), extra km, surge (+reason), total payout,
   paid so far, balance and paid-on date. The modal closes via the X or **Done**; it reuses the list
   data (no route or extra fetch). `EarningsDetail` renders the same card, so the itemisation never
   drifts between the two surfaces.
7. Admin settlement: `POST /delivery/payouts/{orderId}/settle` or
   `POST /admin/delivery/payouts/{orderId}/mark-paid` (partial payments accumulate).

## State

- Local `payouts`, `summary`, `rateCard`, `loading`, `error`, and `selectedPayout` (the row shown in
  the breakdown modal; `null` when the modal is closed).

## Data path

- `gateway.getDeliveryPayouts` → `GET /delivery/payouts` → `delivery.delivery_payouts` (with a
  bounded lazy backfill of completed orders that have no payout row).
- `gateway.getDeliveryPayoutsSummary` → `GET /delivery/payouts/summary` → lifetime pending/paid SUMs
  plus `codCollectedPaisa` (cash collected on COD drops and still held for the hub) over
  `delivery.delivery_payouts` (PAID rows count as settled even for legacy rows with no recorded
  `paid_amount_paisa`).
- `GET /delivery/payouts` returns each row's `createdAt` so the order-history ledger can order pending
  rows that have no `paidAt` yet.
- `gateway.getDeliveryPayoutSettings` → `GET /delivery/rate-card` → `delivery.payout_settings`
  (read-only; admin edits still go through `PUT /delivery/payout-settings`).
- `gateway.getDeliveryPayout(orderId)` → `GET /delivery/payouts/{orderId}` is called by
  `EarningsDetailScreen` for the full-page breakdown (reuses stored checkout distance + surge,
  writes `payout_basis`). The in-page `PayoutBreakdownModal` does **not** call it — it renders the
  list row directly through the same `PayoutBreakdownCard`.
- No Razorpay Route transfer; `payout_amount_paisa` is display-only until marked paid.

## Success / error / empty

- **Success:** pending/paid totals (plus the COD-cash line when non-zero) and clean rows render; the
  row opens the in-page modal with the full itemised breakdown.
- **Error:** inline error; no fabricated payout.
- **Empty:** zero earnings honest state.

## Known gaps

- Amounts are accurate and server-derived. Disbursement is **intentionally manual** (admin
  `settle`/`mark-paid`); there is no Razorpay Route transfer and `payout_amount_paisa` is
  display-only until marked paid. Bank credit timing is an ops concern.
- See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Linked docs

- `docs/architecture/monolith-breakdown.md` (delivery row)
- `docs/architecture/db-schema.md` (`delivery.delivery_payouts`)
- `Faazio_Fee_and_Payout_Report.pdf`
