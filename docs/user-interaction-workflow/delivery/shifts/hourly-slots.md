# Hourly slot booking (shift grid)

**Status:** Shipped (server + both rider entries; preview uses the same screen against
`previewGateway`).
**Added by:** migration `0204`, gateway `internal/delivery/slots.go`.

## Trigger

- `Feed` — the "Plan your hours" card CTA **Book Hourly Slots**.
- `More` — the **Book Hourly Slots** pill in the *My Gigs / Shifts* section header.

Both push the `ShiftSlots` stack route (`DeliveryPartnerStackParamList.ShiftSlots`).

## Steps

1. The screen opens on **Today** and calls `gateway.getDeliverySlotGrid()`
   (`GET /delivery/slots`), which returns three IST days (`slotDaysAhead = 2`: today + 2) of hourly
   rows with `date`, `hour`, `label`, `demand` (`PEAK`/`STANDARD`), `status`
   (`AVAILABLE`/`FULL`/`BOOKED`) and `payoutMinPaisa`/`payoutMaxPaisa`. The configured lunch-break
   hour (`payout_settings.lunch_break_hour`, default 13:00–14:00 IST) is omitted from the grid, and
   a booking request for it is rejected with 400.
2. The rider switches day tabs (**Today** · **Tomorrow** · **Day after**) and taps hourly cards to
   build a multi-select set. Non-`AVAILABLE` hours are not selectable and say why (`FULL` / `BOOKED`).
3. The confirm footer shows the chosen hour count and the payout range, then calls
   `gateway.bookDeliverySlots(refs)` (`POST /delivery/slots/book`).
4. Success re-reads the grid; the booked hours now render **BOOKED** for that rider.

## Failure handling

| Case | Behaviour |
|---|---|
| **409** `SLOT_UNAVAILABLE` | The grid is refreshed (someone took an hour while the rider chose) and the selection kept, so a re-pick is one tap |
| Empty grid / no available hours | Honest empty state, pull-to-refresh stays available |
| Other error | Inline message + **Retry**; the footer stays disabled |

## API / DB

- `GET /delivery/slots` → `GatewayClient.getDeliverySlotGrid()`.
- `POST /delivery/slots/book` → `GatewayClient.bookDeliverySlots()`.
- The grid is generated per IST day (`slotDaysAhead = 2`) and cached; bookings are stored in
  `delivery.rider_slot_bookings` (migration `0204`) with a unique index on the rider's active
  booking, so the same hour cannot be double-booked.
