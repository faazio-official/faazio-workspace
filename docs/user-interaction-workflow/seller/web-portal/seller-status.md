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



## Update 0213 — hours override (every sector) vs. Kitchen Rush (Food only), and a pause that lifts itself

`rush_until` used to mean two unrelated things, and the console offered the same "rush" control to a
Mart, a pharmacy and a restaurant. `0213_hours_override_and_food_rush.sql` splits the column set:

| Column | Sector | Meaning |
|---|---|---|
| `directory.stores.open_override_until` | MART · FOOD · PHARMA | Temporary hours override: the shop takes orders until this instant even outside `open_time`–`close_time`. |
| `directory.stores.paused_until` | all | When a manual pause lifts itself. `NULL` on a running pause means "until the seller reopens". |
| `directory.stores.rush_until` + `rush_prep_buffer_mins` | FOOD only | Kitchen Rush Mode: the window during which new orders take the extra prep minutes (5–30). A `CHECK` refuses either column on any other vertical. |
| `checkout.orders.estimated_prep_mins` | FOOD | The prep promise locked on the order at placement (base estimate + the rush buffer active then), so a later rush never rewrites an order already in the kitchen. |

`PUT /seller/stores/{id}/availability` now takes three discriminated fields — `manualClosed` (+
`reason`, `pauseMinutes`), `overrideMinutes` (`-1` keep · `0` clear · `1..240` set/extend, capped 240
minutes from now) and `rushMinutes` (+`rushPrepBufferMins`; `-1` keep · `0` clear · `15..120`). Each is
its own `CASE` on its own column, so a pause never clears a running hours override and an override
never unpauses a shop. `rushMinutes > 0` answers `400 bad_request` unless the shop is a FOOD shop that
is open right now.

`/seller/rush-hour` redirects to `/seller/restaurant-status`: it was the page that offered a Mart hours
override under the word "rush".

**Rows:** the status page now has three rows, not two.

| Row | Sector | Sheet |
|---|---|---|
| Accepting orders | all | **Why are you closing?** — reason + *Reopen automatically* (30 min / 1 hour / 2 hours / until I turn it back on) |
| Hours | all | 30m / 1h / 1.5h / 2h, or **End now** while an override runs |
| Kitchen Rush · +Prep | FOOD, only while open | +10 / +15 / +20 min extra prep for 30m / 45m / 60m, or **End rush now** |

The Orders strip (`ShopStatusStrip`) renders the same two extra controls, and renders
`ShopScopeState` (skeleton → **Retry** → "No shop linked") when the list is loading, failed or empty:
an unread shop can no longer surface as *Your shop / Pending Super Admin verification*.

Server: `storehours.IsOpen(manualClosed, pausedUntil, openOverrideUntil, open, close, now)` is the one
rule (`pause` → `override` → `window`), and `IsItemAvailable` takes the same shop inputs so an item with
no `availability_slots` inherits an override-open shop (`409 item_unavailable` on an override cart line
was this gap). `AssertStoresOpenTx` re-checks every shop **and** every line's slots inside the commit
transaction, and `EstimatedPrepMins` freezes the promise on `checkout.orders.estimated_prep_mins`.

Super Admin: `GET /sellers` now carries `storeApprovalStatus` + `storeIsLive` (the first shop's own
verdict and listing switch), so `/admin/super/sellers` shows *Shop PENDING_REVIEW* / *Offline* next to an
ACTIVE account instead of the roster and the seller console disagreeing. `PUT
/admin/seller-stores/{id}/customer-visibility` applies across every store of that seller.
