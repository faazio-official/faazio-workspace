# Order pickup

**App / route:** delivery · `Route` (`RouteScreen.tsx`)
**Status:** Shipped (seller 4-digit pickup OTP; migration `0194`)
**Trigger:** Rider arrives at the pickup stop.
**Visual layer:** `PickupOtpSheet.tsx` — a `SlideUpSheet` with a 4-digit numeric field, a
**Verify & pick up** button (enabled only at 4 digits) and Cancel. Its `onSubmit(otp)`/`onClose`
contract is covered by `pickupOtpSheet.test.tsx`. The old camera scanner (`PickupScanModal`) is gone.

## Steps

1. `Route` pins the route map above the scrolling stop list (decoded polylines for every carried
   order, numbered stop pins, `fitToCoordinates`); the PICKUP stops come first in sequence.
2. Rider taps **Arrived at store** → `gateway.updateDeliveryStop(stopId, 'AT_PICKUP')`
   (`PUT /delivery/stop/{stopId}/status`).
3. The seller opens the order in `/seller/orders` → **Pickup OTP** (or the copy icon), which calls
   `GET /seller/orders/{id}/pickup-otp`. The gateway returns the stop's still-unexpired 4-digit code
   (1000–9999, 2 h TTL, hashed at rest) or mints and persists a fresh one; the portal shows the code
   with a live validity countdown and a copy button.
4. At the store, the rider taps **Enter seller pickup OTP** → `PickupOtpSheet` opens and sends the
   code to `gateway.verifyDeliveryPickup(stopId, otp)` (`POST /delivery/pickup/verify`, body
   `{stopId, otp}`).
5. The server checks the rider holds the `ACCEPTED` order, the code matches the stop's hash and is
   unexpired, the attempts counter is under the shared `maxOTPAttempts = 5`, and the rider's live
   heartbeat is inside `DELIVERY_GEOFENCE_MAX_METERS` (default 250 m). It records
   `pickup_verified_at` and advances `AT_PICKUP → PICKED_UP`. The client beats its fix
   (`refreshDeliveryHeartbeat()`) before arrival and before verification.
6. `refresh()` re-reads active orders; a cancelled order closes the sheet and frees capacity with an
   alert.

The plain status endpoint refuses `PICKED_UP` without a verified OTP
(`409 pickup_otp_required`), so the handover cannot be completed by a status tap alone.

## State

- Local `stops`, `busy`, `error`, `scanStop` (stop whose OTP sheet is open), `pickupError` (inline
  sheet error; the sheet stays open on a wrong code so the rider can retype).
- `useDeliveryPartnerStore` — rider context.

## Data path

- `gateway.updateDeliveryStop` → `PUT /delivery/stop/{stopId}/status` → `delivery.delivery_stops`.
- Seller `GET /seller/orders/{orderId}/pickup-otp` → `delivery.delivery_stops`
  (`pickup_otp_code`, `pickup_otp_hash`, `pickup_otp_expires_at`, `pickup_otp_attempts` — `0194`).
  `/pickup-qr` remains as an alias of the same endpoint.
- `gateway.verifyDeliveryPickup` → `POST /delivery/pickup/verify` → `delivery.delivery_stops`
  (`status`, `pickup_verified_at`, `pickup_otp_attempts`).
- Order state: `delivery.delivery_orders` (cancel → `CANCELLED` stops / `RTO` via
  `CancelForCustomerOrder`).
- No synthetic pickup state.

## Success / error / empty

- **Success:** OTP verified; pickup recorded (`PICKED_UP`); route advances to drop.
- **Error:** wrong code → `401 invalid_pickup_otp` (inline, sheet stays open, attempt counted);
  expired → `409 pickup_otp_expired`; five wrong codes → `409 pickup_otp_locked` (seller must mint a
  new code); pickup attempted before arrival → `409 pickup_otp_required`; heartbeat farther than
  `DELIVERY_GEOFENCE_MAX_METERS` → `422 geofence_too_far`, naming the distance, and neither the
  stop nor the pickup advances.
- **Empty:** no pickup stop on the carried orders → the pickup card is not rendered at all (the
  active-route screen only lists the stops the rider still has to serve).

## Known gaps

- A locked code has no rider-side "request a new code" push: the rider must tell the seller to
  re-open the order so step 3 mints a fresh code.

## Linked docs

- `docs/architecture/mobile-app.md` (delivery partner)
- `docs/architecture/monolith-breakdown.md` (delivery row)
- [`../../seller/orders/order-lifecycle.md`](../../seller/orders/order-lifecycle.md) (seller-side OTP)
