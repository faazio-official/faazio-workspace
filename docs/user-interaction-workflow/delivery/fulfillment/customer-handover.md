# Customer handover / OTP / COD

**App / route:** delivery · `Route` (`RouteScreen.tsx`)
**Status:** Shipped (OTP mandatory for COD/UPI checkout orders; payment-before-OTP ordering)
**Trigger:** Rider arrives at the DROP stop.
**Visual layer:** the OTP field in the drop card submits on the keyboard's **Done** key
(`returnKeyType="done"` + `onSubmitEditing`), gated on four digits, and the resend affordance sits
under it. A failed drop offer the failure sheet with the reason list. The pickup map in the sheet is
only reachable once the drop card is active.

## Steps

1. Checkout sets `RequireOTP` for COD and UPI orders at auto-dispatch. The delivery context
   generates a 4-digit OTP (hashed on the last DROP stop) and enqueues it to the customer's
   notification inbox/push (`notifyCustomerOTP`). The code stays valid for 30 minutes
   (`handoverOTPTTL`) and is re-armed to `now + 30m` — with the attempt counter reset — every time the
   rider marks the DROP stop `AT_CUSTOMER` (`PUT /delivery/stop/{stopId}/status`), so arriving at the
   door never leaves the rider holding an already-expired code.
2. If the order requires payment (`paymentRequired` and not `paymentReceived`), the rider must tap
   **Payment received** first: `gateway.markDeliveryPaymentReceived(orderId, stopId)`
   (`POST /delivery/{orderId}/stop/{stopId}/payment-received`). The rider can show the delivery UPI
   QR (`getDeliveryUpipQr`, `GET /app-config/delivery-upi-qr`). The payment controls render before
   the OTP field.
3. Once paid (or prepaid), the rider enters the customer's 4-digit OTP and calls
   `gateway.verifyDeliveryOtp(stopId, otp)` (`POST /delivery/otp/verify`).
4. The server checks the hashed OTP with an attempt lock; success completes the DROP. The rider's
   live heartbeat must also be within `DELIVERY_GEOFENCE_MAX_METERS` (default 250 m) of the drop
   stop, checked before the OTP attempt is consumed. The client beats its fix
   (`refreshDeliveryHeartbeat()`) before the handover call, so a stale cadence coordinate cannot
   refuse a rider at the door.
5. If the customer never received the code, the rider taps **Didn't get the code? Resend** next to
   the OTP field: `gateway.resendDeliveryOtp(orderId, stopId)`
   (`POST /delivery/{orderId}/otp/resend`). The server refuses with `409 not_at_customer` unless the
   stop is `AT_CUSTOMER`, mints a fresh code with a new 30-minute expiry, re-notifies the customer and
   returns `{orderId, stopId, expiresAt, notified}` plus an audit row (`DELIVERY_BOY_OTP_RESEND`). The
   screen reports `notified: true` as "new code sent to the customer" and `notified: false` as
   "re-issued — the customer's inbox has it, but no push went out".
6. `refresh()` updates the route; when no stops remain, `ROUTE_COMPLETE` frees capacity (or a
   `FAILED` drop shows a route-finished alert). A DROP the rider cannot complete is **Submit failure**
   → the stop becomes `FAILED` and, when the order has no other live drop, the gateway notifies the
   customer (`ORDER_DELIVERY_FAILED`), the seller (`SELLER_DELIVERY_FAILED`) and sets the checkout to
   `Cancelled`; the job moves to `RTO` and the rider returns the parcel from the dedicated RTO card
   (`gateway.completeDeliveryRTO(orderId)` → `POST /delivery/{orderId}/rto/returned`). The rider can
   also reach this state directly: the cockpit's **Customer unreachable?** action calls
   `gateway.initiateDeliveryRTO(orderId, reason)` (`POST /delivery/{orderId}/rto/initiate`), which
   flips the job to `RTO`, closes the open drop as `FAILED` with the chosen reason and syncs
   `checkout.orders` to `Cancelled` in the same transaction — no COD is credited because the cash was
   never collected. `completeDeliveryRTO` then closes the return leg once the parcel is back.

## State

- Local `otpByStop`, `busy`, `error`, `qrUrl`, `otpNotice` (resend feedback line).
- `useDeliveryPartnerStore` — rider context.

## Data path

- `gateway.verifyDeliveryOtp` → `POST /delivery/otp/verify` → `delivery.delivery_stops`
  (`customer_otp_hash`, `otp_attempts`, expiry).
- `gateway.markDeliveryPaymentReceived` → `POST /delivery/{orderId}/stop/{stopId}/payment-received`
  → `delivery.delivery_orders.payment_received`.
- `gateway.getDeliveryUpipQr` → `GET /app-config/delivery-upi-qr`.
- `gateway.resendDeliveryOtp` → `POST /delivery/{orderId}/otp/resend` → `delivery.delivery_stops`
  (`customer_otp_hash`, `otp_expires_at`, `otp_attempts`).
- `gateway.completeDeliveryRTO` → `POST /delivery/{orderId}/rto/returned` → `delivery.delivery_orders`
  (`status`, stops `RETURNED`) + `checkout.orders.order_status = 'Cancelled'`.
- `gateway.initiateDeliveryRTO` → `POST /delivery/{orderId}/rto/initiate` → job `status = 'RTO'`,
  open drops `FAILED`, `checkout.orders.order_status = 'Cancelled'`; idempotent when replayed.
- No client-side OTP/payment fabrication.

## Success / error / empty

- **Success:** DROP `DELIVERED`; route completes.
- **Error:** wrong OTP, expired OTP, or COD unpaid → explicit error; the stop does not complete.
  Resend before arrival → `409 not_at_customer`; a second submission of a code that already verified
  the stop replays the success (idempotent `POST /delivery/otp/verify`) instead of failing.
  A rider heartbeat further than `DELIVERY_GEOFENCE_MAX_METERS` from the drop stop →
  `422 geofence_too_far` naming the distance; the OTP attempt is not consumed.
- **Empty:** no drop stop → not reachable.

## Known gaps

- Depends on the customer notification/push channel being configured (`FCM`); the OTP is always
  durably enqueued, and degrades to the notifications inbox when push is unconfigured.
- See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Linked docs

- `docs/architecture/mobile-app.md` (delivery partner)
- `docs/architecture/monolith-breakdown.md` (delivery row)
- `docs/architecture/db-schema.md` (`delivery.delivery_stops`)
