# End-to-end flow catalog

Every row is a workflow traced in the source. "Status" is the implementation class from
[FEATURE_INVENTORY.md](FEATURE_INVENTORY.md); "Verification" is the evidence class — every row
below is `VERIFIED_STATIC` unless it says `INFERRED` or `UNKNOWN`. **No flow has been executed.**

## Trace legend

`UI` → screen/handler → `API` → gateway route → `SVC` → service → `DB` → tables → `FX` →
downstream application(s) → `END` → the user-visible final state.

## Flows

| # | Flow | Applications | API / handler | DB tables | Status | Missing verification |
| --- | --- | --- | --- | --- | --- | --- |
| W01 | Customer places a COD order | customer → gateway → seller portal | `POST /orders` `checkout.Handler.placeOrder` | `checkout.orders`, `order_items`, `payments`, `idempotency_keys`, `inventory.stock` | `REAL_AND_PERSISTED` | No cross-app test: the seller portal's "incoming order" read is never asserted after the write |
| W02 | Place-order replay (same idempotency key) | customer → gateway | same | `checkout.idempotency_keys` | `REAL_AND_PERSISTED` | Concurrent-replay test absent (only lock-held 409 and sequential replay covered) |
| W03 | Order → seller's incoming list | seller portal → gateway | seller orders list handler | `checkout.orders`, `order_items`, `directory.stores` | `INFERRED` | The portal read after a customer write is never asserted end to end |
| W04 | Seller accepts an order | seller portal → gateway → customer | seller accept handler | `checkout.orders.status` | `INFERRED` | Only a comment in `handler.go` states the transition; no test read in this session |
| W05 | Seller rejects an order (refund captured payments) | seller portal → gateway → customer | `rejectSellerOrder` | `checkout.orders`, `checkout.payments` (→ `REFUNDED`) | `INFERRED` | Refund path + customer-visible state unverified |
| W06 | Seller packs the order | seller portal → gateway | status update → `autoDispatch` | `checkout.orders.status` | `REAL_AND_PERSISTED` (gate in `handler.go`) | The PACKED → dispatch hand-off is fire-and-forget, so no test can assert its outcome deterministically |
| W07 | Packed order handed to a rider (auto-dispatch) | gateway → rider app | internal `autoDispatch` → delivery dispatch | `delivery.*`, `checkout.orders` | `PARTIALLY_IMPLEMENTED` | Requires delivery context with store ids + lat/lng and payment `PAID`; failures are silent |
| W08 | Rider receives the offer push | gateway → FCM → rider app | notifications outbox `EnqueueSeller`-style path | notifications outbox | `PARTIALLY_IMPLEMENTED` | `notifyRider` no-ops when `rider.UserID == ""` (RISK-1) |
| W09 | Rider accepts the offer | rider app → gateway | delivery offer accept | `delivery.*` | `UNKNOWN` | Chain not traced in this session |
| W10 | Rider rejects / offer expires and re-offers | gateway worker | `ExpireOffers`, `ExpiredAssignments` | `delivery.*` | `REAL_AND_PERSISTED` (static: `ExpiredAssignments` test exists) | No test that a rejected offer re-offers to the next candidate end to end |
| W11 | Pickup verification by scan | rider app `PickupOtpSheet`/scan | delivery pickup endpoint | `delivery.*` | `UNKNOWN` | Maestro steps exist (`.maestro/rider/04-pickup-scanner.yaml`) but never run in CI |
| W12 | OTP handover to customer | rider app `OtpVerifyScreen` | delivery handover endpoint | `delivery.*` | `UNKNOWN` | `internal/delivery/handover_test.go` exists; the mobile call chain was not traced |
| W13 | Delivery completion → earnings, order history | gateway → customer + rider | delivery complete → payout materialisation | delivery payouts, `checkout.orders` | `PARTIALLY_IMPLEMENTED` | `healCompletedPayouts` self-heals on read; no test that completion writes the payout row and the customer sees a completed order |
| W14 | Switch to COD after a UPI order | customer → gateway | `POST /orders/{id}/payments` `payOrder` | `checkout.payments`, `checkout.orders.payment_status` | `REAL_AND_PERSISTED` after this session's fix | Covered by the updated `TestPayOrderRepeatedIsIdempotent` (static only) |
| W15 | UPI order: create → webhook capture → dispatch | customer → Razorpay → gateway → rider | `POST /payments/razorpay/order`, `POST /webhooks/razorpay/payments` | `checkout.payments`, `checkout.orders.payment_status` | `PARTIALLY_IMPLEMENTED` | No test for a replayed webhook, a bad signature, or a capture that arrives before PACKED |
| W16 | Seller registration (public intake) | landing page → gateway → portal | `POST /public/sellers` | sellers tables | `REAL_AND_PERSISTED` | E2E spec exists but runs against production (DEF-003), and only asserts the duplicate envelope |
| W17 | Seller sign-in claims the application | portal → gateway | claim by phone/email | sellers (`user_id` binding, `otp_verified`) | `REAL_AND_PERSISTED` | `Repository.claimSeller` guards `user_id is null`; no cross-app test that the portal login binds the right account |
| W18 | Product creation → customer listing | seller portal → gateway → customer home | catalog manage endpoint + SDUI read | `catalog.products`, SDUI tables | `PARTIALLY_IMPLEMENTED` | No test asserting the product becomes visible to the customer |
| W19 | Cart reservation / limited stock | customer → gateway | cart stock endpoints | `inventory.stock`, cartstock tables | `PARTIALLY_IMPLEMENTED` | Concurrent purchase of the last unit unproven (DEF-006) |
| W20 | Rewards/coins redemption at checkout | customer → gateway | `PlaceOrder` coins validation | rewards tables, `checkout.payments` | `PARTIALLY_IMPLEMENTED` | No test that the coin balance is debited exactly once per order |
| W21 | Customer cancellation | customer → gateway → seller + rider | cancel handler | `checkout.orders`, `checkout.payments` | `UNKNOWN` | Not traced in this session |
| W22 | Refund on cancellation/rejection | gateway → Razorpay | payment refund path | `checkout.payments.status` | `UNKNOWN` | Not traced; the code marks rows `REFUNDED`, but the provider call was not read |
| W23 | Seller payout / settlement | portal admin → gateway | admin payouts | delivery payout tables | `UNKNOWN` | `internal/delivery/payout_test.go` exists; admin → payout write not traced |
| W24 | Blood donor request | customer → gateway → donors | blood endpoints | blood tables | `PARTIALLY_IMPLEMENTED` | No end-to-end test |
| W25 | Prescription upload → pharmacy fulfilment | customer → portal → rider | pharma endpoints | pharma tables | `PARTIALLY_IMPLEMENTED` | Payment rail returns 503 without Razorpay config; unverified |

## Dependency chains between flows

`W01/W02` (order + idempotency) → `W03` (seller list) → `W04/W05` (accept/reject) → `W06`
(pack) → `W07` (dispatch) → `W08` (offer) → `W09/W10` (accept/expire) → `W11` (pickup) →
`W12` (handover) → `W13` (completion, earnings).

A break anywhere above the last link leaves the customer with an order that never completes.
Only `W01`, `W02` and the `W14` path have a test that touches them in this tree; `W03` onward
has none that runs across applications (matches DEF-005 and DEF-007 in the register).
