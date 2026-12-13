# Seller shop status, rush mode & store hours (web portal)

**Status:** Live (PostgreSQL-backed)
**App:** `client/web/platform`
**Routes:** `/seller/restaurant-status`, `/seller/rush-hour`
**Trigger:** Seller console → Explore hub → "Restaurant status" / "Rush hour", or the orders page banner
("You are offline — tap to go online").

## Status page (`/seller/restaurant-status`)

| Step | What happens |
|---|---|
| 1 | `useSellerScope()` resolves the active shop; the page mirrors it from `GET /seller/stores`, and the header carries a `StoreSwitcher` on phones (desktop keeps the sidebar one). |
| 2 | The "Accepting orders" toggle shows the gateway row: **Open** when `manualClosed` is false, **Closed** when true. |
| 3 | Turning the toggle **off** opens a reason sheet (kitchen full, staff shortage, closing early, technical, other). |
| 4 | Confirming writes `PUT /seller/stores/{id}/availability` with `{ manualClosed: true, reason }`. |
| 5 | Turning it **on** writes `{ manualClosed: false, reason: "" }`. The mirror updates only from the response. |
| 6 | Outside the scheduled hours the switch reads **Closed (Scheduled hours: HH:MM – HH:MM)** and turning it on opens the **Open early / take orders now** rush prompt (30 / 60 / 90 / 120 min) instead of refusing. |
| 7 | A shop that is not live has the switch **locked** with *Pending Super Admin verification — your shop will go live once approved*; the shell's status banner is not repeated on this page. |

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

Rush is offered on **every sector** (Mart, Food, Pharma): the gateway's `rush_until` columns and the
checkout gate are sector-agnostic, so a Mart shop takes orders early/late exactly like a restaurant.
The checkout gate accepts orders with an active `rush_until` even outside the store's normal hours, and
the commit-time re-check (`AssertStoresOpenTx`) honours the same window.

## Error / empty states

- Still loading, no shop yet → a skeleton (`"Loading your shop details…"`), never "Not live yet".
- `GET /seller/stores` failed → an inline error card with **Retry** (`useSellerScope().sellerStoresError`
  + `reloadStores`), on both pages.
- Loaded, no shop on the account → "No shop linked to this account yet" with a link to `/seller/stores`.
- Gateway failure on a write → Sonner toast from `useSellerMutation` ("Could not change status"); the
  mirror does not move, so the UI never claims a write that did not land.
- `!storeId` → the switch, the rush row and the presets are inert.

## Related

- Store hours are edited on the store profile (`/seller/stores`), not here.
- Delivery radius/fee are computed per order by the delivery network and are not editable on this page.


## Update 0212 — one status reading, and the schedule is part of it

The switch, the Orders strip and this page all read `shopStatus()` from
`src/components/sellers/shells.tsx`, which folds the gateway's `isOpen` in:

| State | Shown | Switch |
|---|---|---|
| `manualClosed === true` | "Paused by you" | OFF |
| `!manualClosed && !isOpen` (outside the shop's hours) | `Closed (Opens at <openTime>)` | OFF — turning it ON offers **Open temporarily** (rush) instead of a write that changes nothing |
| `!manualClosed && isOpen` | "Accepting orders" | ON |
| `!isLive` | "Not live yet" | OFF — the Hours link points at `/seller/stores` |

`OrdersTopBar` no longer repeats the state: it links to this page as **Shop status**, so the Orders
screen has one authoritative indicator. A duplicate tap while a write is in the air is dropped
(single-flight) and leaves the switch alone; a refused write still rolls back and says so inline.


## Update — status surfaces and the commit-time gate

The switch, the Orders strip and this page all read `shopStatus()` from
`src/components/sellers/shells.tsx`, which folds the gateway's `isOpen` in:

| State | Shown | Switch |
|---|---|---|
| `manualClosed === true` | "Paused by you" | OFF |
| `!manualClosed && !isOpen` (outside the shop's hours) | `Closed (Scheduled hours: HH:MM – HH:MM)` | OFF — turning it ON opens the **Open early / take orders now** rush prompt (the Orders strip opens the same one) |
| `!manualClosed && isOpen` | "Accepting orders" | ON |
| `!isLive` | "Not live yet" / "Pending Super Admin verification — your shop will go live once approved" | OFF and **locked** (`disabled`), the Hours link points at `/seller/stores` |

`OrdersTopBar` never repeats the state: it links to this page as **Shop status**. A duplicate tap while
a write is in the air is dropped (single-flight) and leaves the switch alone; a refused write still rolls
back and says so inline.

Server: checkout re-checks the same rule at commit — `AssertStoresOpenTx` reads `manual_closed`,
`is_live`, `approval_status`, `open_time`, `close_time` and `rush_until` inside the order transaction
and answers `409 store_closed` for a shop that `storehours.IsOpen` reports closed, so a window that
closes between the quote and the commit cannot accept the order.
