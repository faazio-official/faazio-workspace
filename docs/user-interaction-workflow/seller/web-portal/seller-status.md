# Seller shop status, rush mode & store hours (web portal)

**Status:** Live (PostgreSQL-backed)
**App:** `client/web/platform`
**Routes:** `/seller/restaurant-status`, `/seller/rush-hour`
**Trigger:** Seller console → Explore hub → "Restaurant status" / "Rush hour", or the orders page banner
("You are offline — tap to go online").

## Status page (`/seller/restaurant-status`)

| Step | What happens |
|---|---|
| 1 | `useSellerScope()` resolves the active shop; the page mirrors it from `GET /seller/stores`. |
| 2 | The "Accepting orders" toggle shows the gateway row: **Open** when `manualClosed` is false, **Closed** when true. |
| 3 | Turning the toggle **off** opens a reason sheet (kitchen full, staff shortage, closing early, technical, other). |
| 4 | Confirming writes `PUT /seller/stores/{id}/availability` with `{ manualClosed: true, reason }`. |
| 5 | Turning it **on** writes `{ manualClosed: false, reason: "" }`. The mirror updates only from the response. |

DB: `directory.stores.manual_closed`, `manual_close_reason` (migration `0199_store_manual_status.sql`).

The customer app reads the same columns through store discovery and the checkout gate, so a closed
shop stops being orderable immediately on both surfaces — there is no local-only state.

## Rush mode (`/seller/rush-hour`)

| Step | What happens |
|---|---|
| 1 | Presets 30 / 60 / 90 / 120 minutes pick a window. |
| 2 | Start writes `PUT /seller/stores/{id}/availability` with `{ manualClosed: false, rushMinutes: n }`. |
| 3 | The gateway sets `rush_until = now() + n minutes`; the header shows "Rush on until HH:MM". |
| 4 | "End rush now" writes `rushMinutes: 0`, clearing `rush_until`. |
| 5 | `rushMinutes` omitted (-1 internally) leaves the window untouched — closing a shop never clears rush silently. |

Rush is food-sector only (`sector === "FOOD"`). The checkout gate accepts orders with an active
`rush_until` even outside the store's normal hours.

## Error / empty states

- No active shop → the toggle and presets are inert with "Pick a shop in the header".
- Gateway failure → Sonner toast from `useSellerMutation` ("Could not change status"); the mirror does
  not move, so the UI never claims a write that did not land.
- `!storeId` → both pages render the "pick a shop" hint instead of a button.

## Related

- Store hours are edited on the store profile (`/seller/stores`), not here.
- Delivery radius/fee are computed per order by the delivery network and are not editable on this page.
