---
slug: seller-alert-phone-hardening
type: feature
status: PROPOSED
affected_flows: [sellers.public-application, checkout.place-order, notifications.push-outbox, delivery.fulfillment-lifecycle]
adrs_needed: []
---

# Spec Delta: seller-alert-phone-hardening

- **Date:** 2026-12-23
- **Author:** ML AI Code agent
- **Layers affected:** gateway handler, contracts (TS types), mobile, portal

## Intent & Why

Sellers must not miss an incoming order and both parties need a real direct phone contact during the active delivery leg without exposing numbers before assignment/accept or after completion/cancellation.

## Contract Changes

## ADDED
- Seller console blocking incoming-order queue keyed by `order_id`, oldest-first, with a 45 s alarm burst and server-driven `acceptExpiresAt`.
- Direct customer/rider phone projection on active delivery legs, with `tel:` dialing and no phone exposure before assignment/accept or after completion/cancellation.

## MODIFIED
- `checkout.place-order`: seller order payload carries `acceptExpiresAt` derived from server `placedAt + SELLER_ACCEPT_AUTO_CANCEL_MINUTES`.
- `delivery.fulfillment-lifecycle`: accepted rider stops project the drop customer phone; customer order detail projects the assigned rider phone only while the delivery is active.
- `notifications.push-outbox`: seller NEW-order FCM remains data-only high priority; seller bridge starts a bounded native/web alarm burst and stops on resolution.

## REMOVED
- Masked/VoIP customer-to-rider call as the primary active-order contact path.

## RENAMED
None.

## Cross-Role Impact Matrix

| Affected Flow | Role | Impacted? | Notes |
|---|---|---|---|
| checkout.place-order | customer, seller | yes | Order payload gains `acceptExpiresAt`; seller console shows blocking overlay |
| delivery.fulfillment-lifecycle | delivery_partner, customer | yes | Active-leg phone projection (`customerPhone` / `riderPhone`) and direct `tel:` contact |
| notifications.push-outbox | system, seller | yes | Seller data-only FCM triggers repeating alarm burst; background handler registered |
| sellers.public-application | applicant, admin | no (checked) | No change to application/approval behavior |

## Machine-Contract & Test Plan

- Contract/schema/type/migration changes: `client/mobile/src/services/api/GatewayClient.ts` (`DeliveryStop.customerPhone`, `OrderTrackingView.riderName/riderPhone`); `server/gateway/internal/delivery/models.go` (`Stop.CustomerPhone` JSON tag); no migration.
- Tests to add or update before sync:

| Test | Action | File |
|---|---|---|
| delivery `stopCustomerPhoneForRider` visibility window | ADDED | server/gateway/internal/delivery/phone_visibility_test.go |
| checkout `trackingRiderVisible` visibility window | ADDED | server/gateway/internal/checkout/phone_visibility_test.go |

## Sync Checklist

- [x] Code updated
- [x] Contracts verified via TS types (no generated contract drift)
- [x] Linked tests pass (exit 0): `go test ./internal/delivery/ ./internal/checkout/`, mobile tsc + jest
- [ ] Canonical flow updated & status set
- [ ] INDEX.md & TRACEABILITY.md updated
- [ ] Delta moved to archive/

## Conflict check
Behavior changes are additive to existing flows; no acceptance test assertions weakened. Steps 1A/1B are tracked in `docs/MASTER_AUDIT.md`.

## Native seller shell (Phase 1A, added this turn)

- `client/mobile/android/app/src/main/java/com/faazio/customer/SellerAlarmService.kt` — seller-only typed foreground service (`mediaPlayback`) looping an `STREAM_ALARM` (`USAGE_ALARM`) ring tone for a bounded 30–45 s burst (default 45 s), partial `WakeLock` with a guaranteed timeout, full-screen-intent notification with heads-up fallback, dedupe by `order_id` (repeat push never restarts or layers a second tone), stop filtered by `order_id`.
- `SellerAlertMessagingService.kt` — seller-only high-priority FCM `data` entry point (intent-filter priority 999). Starts the alarm inside the FCM callback (Android 12+ FGS exemption, within the 5 s window). `SELLER_ORDER_HANDLED` stops only that order's alarm.
- `SellerAlertModule.kt` / `SellerAlertPackage.kt` — JS bridge: `startAlarm`, `stopAlarm`, `ringTest` (same code path as a real alert), `getAlertHealth` (notifications, full-screen intent on API 34+, alarm volume, DND, ringer mode, battery optimization, alarm running), and settings openers (FSI, sound, notifications, battery, DND). Registered only for the `seller` flavor in `MainApplication.kt`.
- `client/mobile/android/app/src/seller/AndroidManifest.xml` — adds `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, `WAKE_LOCK`, `USE_FULL_SCREEN_INTENT`, `ACCESS_NOTIFICATION_POLICY` and declares both seller services.
- `client/mobile/src/services/sellerAlarmNative.ts` — safe no-op wrapper; `sellerPush.ts` now passes `orderId` through start/stop so accepting order #1 never silences order #2.
- `client/web/platform/app/seller/alert-health/page.client.tsx` — Alert Health screen (checks, 1-tap 5 s test ring through the real alarm service, OEM autostart checklist), linked from the seller shell tab map.
- Status of the native Kotlin: **not compiled locally** (repo rule: native Android builds are CI-only). Needs `android-debug.yml` dispatch before runtime claims.
