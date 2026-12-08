# Delivery availability — domain index

**Status:** Shipped
**Route:** `Dashboard` (`features/delivery-partner/screens/DashboardScreen.tsx`)
**Trigger:** Rider opens the dashboard after activation.
**Visual layer:** map-first rider cockpit. `DeliveryHeader` is a compact single-row bar pinned above
content on every authenticated page (Dashboard, Payouts, OrderHistory, Notifications, RiderProfile,
AcceptReject, Route, EarningsDetail, Settings, Support): Faazio logo, `Delivery` with the hub/zone
subtitle, the ONLINE (emerald) / OFFLINE (slate) duty toggle and one unread-alerts bell. A location
warning strip (`useLocationAvailability`) appears under it when GPS permission is denied or location
services are off, with an in-place **Fix** action. Onboarding/auth pages have no bar.

`Dashboard` is the Home tab of the persistent bottom-tab navigator (`Main`) and is split in two:
- A **map zone** (~52 % of the body, measured with `onLayout`, rendered outside the `ScrollView`) using
  the shared `DeliveryMap` — numbered stop pins from every active order, the decoded route polyline
  (`useRoutePolylines` → `GET /delivery/route/{deliveryId}`), a 1.2 km hub coverage ring around the
  rider's coarse position, and a static fallback card (never a blank or a crash) when maps or location
  are unavailable.
- A **state-driven sheet** overlapping the map: off duty → shift totals + **Go online**; online & idle
  → the searching radar; online with an active job → the dark-navy task card (typed load, step pill
  `PICKUP n/total` or `DROP n/total`, stacked pickup/drop name + address, distance + payout,
  **Open route**, **Navigate**, `CallCustomerButton`). Offers render in the sheet as `DPOrderCard`s
  with the `DPRouteRail`, the server `expiresAt` countdown and Accept/Reject; an RTO job renders a
  dedicated **Return to store** card (`completeDeliveryRTO`).

The three-number foot strip reads `shiftEarningsPaisa` / `deliveriesToday` / `onlineSecondsToday` from
`GET /delivery/shift-summary`. First-load `DPSkeleton`, `DPErrorState`+retry and duty-aware
`DPEmptyState` copy are unchanged. Tokens/type: `docs/UI_DESIGN_SYSTEM.md` §1 (delivery partner
direction).

## Flows

| Flow | Doc |
|---|---|
| Go online/offline + heartbeat | [go-online.md](./go-online.md) |

## What the dashboard shows

- Rider identity + status in the compact header (`getDeliveryPartnerMe`); the hub/zone subtitle is
  the rider's zone and city.
- Online/offline duty toggle in the header (`setDeliveryAvailability`); the state drives the sheet and
  the map/radar state.
- Alerts unread badge, best-effort from the shared notifications outbox (a failure never blocks the
  shift).
- This-shift summary: **Shift earnings** (₹), **Delivered** today (`deliveriesToday`, DROP stops
  completed since IST midnight) and **Online today** (worked time) from `getDeliveryShiftSummary`
  (`GET /delivery/shift-summary`). On a shift-summary failure the strip shows an honest `—` with a
  pull-to-refresh note — never a fabricated ₹ or hours figure.
- Active orders / offers, always rendered with an honest waiting state
  (`getActiveDeliveryOrders`). `ACCEPTED` and `RTO` jobs are both active (`activeOrder.ts`).
- Accept/reject actions (`acceptDeliveryOrder` / `rejectDeliveryOrder`).
- Navigation to `Route`, `Payouts` and `OrderHistory`.

## State

- `useDeliveryPartnerStore` — rider projection.
- `useAuthStore` — session.
- Local `online`, `unread`, `orders`, `booting`, `busy`, `error`.

## Data path

- `GET /delivery/me`, `GET /delivery/active`, `GET /delivery/shift-summary` (`shiftEarningsPaisa`,
  `deliveriesToday`, `onlineSecondsToday`), `GET /delivery/route/{deliveryId}` (map polyline),
  `PUT /delivery/availability`, `POST /delivery/heartbeat` → `delivery.delivery_boys`,
  `delivery.delivery_orders`, `delivery.rider_heartbeats`, `delivery.rider_shift_days`.
- Live coordinate cache: `delivery:rider:{riderId}:location` 300 s.
- Shift worked-time cache: `delivery:rider:{riderId}:shift:since` (26 h) and
  `delivery:rider:{riderId}:shift:online:{YYYYMMDD}` (48 h). Today's online seconds are read from
  Valkey (never a Postgres write per heartbeat); earnings are durable in
  `delivery.delivery_boys.shift_earnings_paisa` (credited on DROP → DELIVERED) and a completed IST
  day rolls up into `delivery.rider_shift_days`.

## Success / error / empty

- **Success:** rider online/offline; active offers render.
- **Error:** inline error; no fake offers.
- **Empty:** no active orders → the map keeps the idle radar sheet, or the off-duty shift totals when
  the rider is offline.

## Known gaps

- See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md). Shift earnings/online time are now server-backed
  (`GET /delivery/shift-summary`); the two cards degrade to `—` if the gateway is unavailable. A
  dedicated rider order-history endpoint is still absent (history reads the payout ledger).

## Linked docs

- `docs/architecture/mobile-app.md` (delivery partner)
- `docs/architecture/monolith-breakdown.md` (delivery row)
