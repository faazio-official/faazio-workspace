# E2E feature coverage (local stack only)

Status legend: IMPLEMENTED = code exists and real local flow can exercise it; PARTIAL = some path exists
but a required part is missing; GAP / UNIMPLEMENTED = no real implementation, must not be stubbed.

| Area | Requirement | Status | Evidence / Gap |
|---|---|---|---|
| Seller alerts | Blocking incoming-order overlay with accept/reject + server deadline | IMPLEMENTED | `client/web/platform/src/components/sellers/IncomingOrderOverlay.tsx`, `server/gateway/internal/checkout/repo.go` (`AcceptExpiresAt`) |
| Seller alerts | Repeating alarm burst (web + native WebView bridge), dedupe, stop on resolve | IMPLEMENTED | `client/web/platform/src/lib/notifications/newOrderAlarm.ts`, `client/mobile/src/services/sellerPush.ts` |
| Seller alerts | Background/quit FCM handler on seller bundle | IMPLEMENTED (code) | `client/mobile/index.seller.js`, `registerSellerBackgroundMessaging`; native build not run locally (CI-only) |
| Seller alerts | Android FSI/foreground service, wake lock, alarm audio stream, DND bypass | IMPLEMENTED_NATIVE_UNVERIFIED | Seller manifest declares `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, `USE_FULL_SCREEN_INTENT` and `SellerAlarmService` (`foregroundServiceType="mediaPlayback"`) + `SellerAlertMessagingService` (lines 11–41); native build/device run still CI-only and unverified |
| Direct phone contact | Rider sees active DROP customer phone after accept; `tel:` dial | IMPLEMENTED | `server/gateway/internal/delivery/repo.go` (`orderByID` window), `CallCustomerButton.tsx` |
| Direct phone contact | Customer sees assigned rider phone only while out for delivery; `tel:` dial | IMPLEMENTED | `server/gateway/internal/checkout/repo.go` (`OrderTrackingForUser`), `CallDeliveryPartnerButton.tsx`, `OrderDetailsScreen.tsx` |
| Direct phone contact | No masked/VoIP primary call, no toll-free/VoIP placeholders in active-order UI | IMPLEMENTED (active UI) | Legacy call modules remain for non-order paths; not referenced by the order contact buttons |
| Local E2E safety | `LOCAL_E2E_MODE=true` + loopback guard on helpers | IMPLEMENTED | `e2e/scripts/guard-local.sh`, sourced by reset/boot and live place-to-accept |
| Local E2E seed | Full multi-surface dataset generated via real UI/API flows | PARTIAL | `e2e/seed/seed_e2e_rich.sh` (riders, 5 admin roles, pending/rejected sellers); richer rows still missing (see 2026-12-23 update) |
| Pharma (Wave 3) | Batch/lot tracking | GAP / UNIMPLEMENTED | No batch/lot model or UI |
| Seller support | Persistent support requests | GAP / UNIMPLEMENTED | Support requests are not persisted |
| Rider feedback | Rider-submitted feedback persistence | GAP / UNIMPLEMENTED | No rider feedback write path |
| Payments | Refunds / refund UI | GAP / UNIMPLEMENTED (explicitly out of scope) | No Razorpay refund API or `REFUNDED` writes |
| Price breakdown | ₹100 catalog vs ₹74 charged total on seller order card | IMPLEMENTED / VERIFIED | `OrderRecord.priceBreakdown` mapped from server fee fields and rendered on the seller order card and the incoming-order modal (`Items incl. tax / Platform fee / Delivery fee`). Visual check 2026-12-24: seller orders page DOM shows Total ₹70.00 = Items ₹45.00 + Platform ₹4.25 + Delivery ₹25.00; vitest `sync.sellerOrder.test.ts` passes |

## 2026-12-23 update — seller alert native shell, seed, recorded suites

| Area | Feature | Status | Notes |
|---|---|---|---|
| Seller Android shell (`com.faazio.sellerpartner`) | Native alarm FGS + FCM data hook + JS bridge + Alert Health screen | GAP_UNVERIFIED_NATIVE | Code written (`SellerAlarmService.kt`, `SellerAlertMessagingService.kt`, `SellerAlertModule.kt`, seller manifest, `sellerAlertNative.ts`, `/seller/alert-health`); not compiled or run on device (native builds CI-only; phone shell APK not rebuilt this run) |
| Seller Web Console | Full-screen blocking overlay, 45 s alarm burst, order_id dedupe, FIFO queue, countdown | TESTED_UNIT_AND_EARLIER_RUN | Existing `IncomingOrderOverlay.tsx` / `newOrderAlarm.ts` / `alertManager.ts`; 11 vitest tests pass this run |
| Seller Web Console | Alert Health screen in Chromium | TESTED_VIDEO | `e2e/videos/2026-12-23-e2e-suites/02a-seller-mart-web-mobile-alert-health/mobile.mp4` (390x844) after live.env seller login repaired |
| Seller Web Console | Mart / Food / Pharma suites (`/seller`, products, orders, inventory, menus, restaurant-status, rush-hour, prescriptions, stores, money) | TESTED_VIDEO | `02b-seller-mart-web`, `02c-seller-food-web`, `02d-seller-pharma-web` under `e2e/videos/2026-12-23-e2e-suites/` |
| Local seed (rich) | 4 riders, 5 local admin roles (DISTRICT_ADMIN D1/D2, DISTRICT_SUB_ADMIN, ZONAL_ADMIN, JILLA_ADMIN), pending + rejected sellers | TESTED | `e2e/seed/seed_e2e_rich.sh` run twice (idempotent), local-only guard verified to refuse without `LOCAL_E2E_MODE=true` |
| Seed (rich) | Pharma Rx quote states, COD deposits, payout batches, ads, maps billing, GC orders in every state | PREEXISTING_BASELINE | Baseline seed has 51 sellers / 406 products / 34 orders / 308 zones; the richer edge-case rows listed in the request are not all seeded yet |
| Super Admin Web | Overview, sellers, orders, delivery-boys, analytics | TESTED_VIDEO | `e2e/videos/2026-12-23-e2e-suites/03-super-admin-overview/desktop.mp4` (local Chromium) |
| District Admin D1 | Console, sellers, orders, delivery-boys (payouts route is 404 — no such route) | TESTED_VIDEO | `e2e/videos/2026-12-23-e2e-suites/04a-district-admin-d1/desktop.mp4`; RBAC isolation calls not asserted in this take |
| District 2 admin | Console, sellers, orders, delivery-boys | TESTED_VIDEO | `e2e/videos/2026-12-23-e2e-suites/04b-district-admin-d2/desktop.mp4` |
| District sub-admin D1 | Console, sellers, orders, products | TESTED_VIDEO (finding: zero baseline capabilities; fixed) | `e2e/videos/2026-12-23-e2e-suites/04c-district-sub-admin-d1/desktop.mp4`; `DISTRICT_SUB_ADMIN: []` stays zero-baseline by decision — access only via explicit parent grant. Scoped sub-admin gets 200 on orders/analytics and 403 on super-admin routes; zero-baseline gets 403 (`e2e/scripts/verify-subadmin.sh`, exit 0) |
| Zonal admin D1 | Console, orders, delivery-boys, manual allocation | TESTED_VIDEO | `e2e/videos/2026-12-23-e2e-suites/04d-zonal-admin-d1/desktop.mp4` |
| Jilla admin D1 | Console, orders, delivery-boys | TESTED_VIDEO | `e2e/videos/2026-12-23-e2e-suites/04e-jilla-admin-d1/desktop.mp4` |
| Customer app (Mart/Food/Pharma), Rider app, Seller shell | Recorded suites | PARTIAL | BUG-E2E-14 fixed and verified on device 2026-12-24: the snap `scrcpy` ships its own adb that restarts the daemon and drops `adb reverse`; with reverses restored the customer app opens Mart and loads the lazy sub-app bundle (`e2e/videos/2026-12-24-customer-app-mart/01-customer-app-mart.mp4`, 17.8 s, frame-verified). Food/Pharma phone video and fresh rider/seller phone recordings not made this run; earlier place-to-accept recordings remain under `e2e/artifacts/videos/2026-12-23-place-to-accept/` |
| Suite audio | Audio track in recorded videos | IMPLEMENTED (web) / OS_LIMIT (phone) | Web: `record-web-suites.mjs` + `mux-audio.sh` capture the PipeWire sink monitor via `pw-record` and mux AAC into every suite video (all 9 re-recorded `audio=true`, verified stream mean −16.6 dB). Phone: Android 9 has no system audio capture — videos stay silent, not faked |
| Direct phone contact (customer↔rider) | Visibility windows + normalization + edge cases | TESTED_UNIT | Go tests in `internal/delivery`, `internal/checkout` pass this run; no live device verification this run |
| ₹100 MRP vs ₹74 total | Order `ORD-9c6b0a2c9654` | CLOSED_VIA_BREAKDOWN | Original order is not in the local DB; fee breakdown now shown on the card/modal using server fields (`total_charged_paisa` excludes platform fee on `ORD-45751e4208a9`: ₹70 charged vs ₹73.60 items+platform+delivery — visible in the UI) |
