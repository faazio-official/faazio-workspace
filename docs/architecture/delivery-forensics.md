# Faazio Delivery — Read-Only Forensic Audit (A1–E22)

Scope: `client/mobile`, `client/web/platform`, `server/gateway`, `server/supabase/migrations`. No files were edited.
Line numbers are from the current working tree.

---

## A. Delivery App Auth, Anti-Fraud & Shift/Slot Engine

### A1. Face ID / Live Selfie Verification — LIVE (gate) / MISSING (penalty)
- Client libs: `client/mobile/package.json:63,73-74,76-77` — `react-native-fast-tflite`, `react-native-vision-camera`, `react-native-vision-camera-face-detector`, `react-native-worklets(-core)`.
- On-device model: `client/mobile/src/delivery/face/assets/mobilefacenet.tflite`; embedding pipeline `client/mobile/src/delivery/face/embedding.ts` (91 lines, 192-float L2-normalized).
- Gate screen: `client/mobile/src/delivery/face/FaceGateScreen.tsx` (513 lines). Orchestration `client/mobile/src/delivery/face/faceGate.ts:21-56` — `GET /delivery/face/status` decides REGISTER vs VERIFY; fail-open on network error. `enterCockpitAfterAuth` runs on phone-OTP login, submission success and session resume (app open). Preview-only sentinels: `face/simulation.ts`.
- Trigger between orders: after accepting an offer — `client/mobile/src/delivery/IncomingOfferHost.tsx:147` opens the gate with `origin: 'ORDER_ACCEPT'`; `faceGate.ts:59-74` routes back into the accepted trip. NOT run before every subsequent handover.
- Server: `server/gateway/internal/delivery/face.go` — `FaceMatchThreshold 0.72` (:22), `RegisterFace` refuses overwrite (:106-130), `VerifyFace` cosine match + `face_verified_at` stamp (:134-160); handlers `faceStatus`/`registerFace`/`verifyFace` (:163-266); routes `server/gateway/internal/delivery/handler.go:92-95` (`GET /delivery/face/status`, `POST /delivery/face/register`, `POST /delivery/face/verify`). No image ever crosses the wire.
- DB: migration `server/supabase/migrations/0203_delivery_face_gate.sql:15-26` — `delivery.delivery_boys.face_embedding real[]` (192-dim CHECK), `face_registered_at`, `face_verified_at`; only a Super Admin reset clears.
- Penalty (incentive reduction / 1-day order block on face mismatch): MISSING — zero hits for `penalt|incentive_cut|blackmark` in `server/gateway/internal/delivery`; a mismatch only logs `DELIVERY_FACE_MISMATCH` audit (`face.go:246-249`) and returns 403.

### A2. Online/Offline Toggle & Auto-Schedule — LIVE (manual) / MISSING (slot-auto, ₹100 cut)
- Manual toggle: `client/mobile/src/delivery/Shell.tsx:109-121` (CockpitHeader duty pill) → `client/mobile/src/features/delivery-partner/availability.ts:60-78` `toggleDeliveryOnline()` → `PUT /delivery/availability` (`server/gateway/internal/delivery/handler.go:76`). Heartbeat 120 s (`availability.ts:14`).
- Slot-based auto on/off: MISSING — `delivery.rider_slot_bookings` (migration 0204) is never read by availability or dispatch; bookings do not flip `is_available`.
- ₹100 incentive cut for un-booked overrides: MISSING — no such constant or endpoint anywhere.
- Worked-time tracking is real: `server/gateway/internal/delivery/shift.go:41-138` (`GET /delivery/shift-summary`, Valkey online-seconds, IST day rollover into `delivery.rider_shift_days`, migration 0102).

### A3. 12-Hr/Day Slots, Lunch Break, ₹/hr — PARTIAL (slots exist; caps/break missing)
- Booking engine: `server/gateway/internal/delivery/slots.go` — grid hours `slotFirstHour 6` / `slotLastHour 22` (:15-18, 06:00–23:00 IST), 3-day window (:60-67), capacity-conflict rollback with advisory locks (:206-261), max 24 slots per request (:147-149). Routes: `handler.go:97-98`. DB: `delivery.rider_slot_bookings` + unique active booking per rider/hour (`0204_delivery_slots_and_tips.sql:22-37`).
- 12 hr/day strict cap: MISSING — no per-day hours check in `validateSlotSelection` (a rider can book all 17 open hours/day).
- Mandatory 1-hr lunch break 2–6 PM: MISSING — no blocked band anywhere.
- Where ₹/hr appears: per-slot payout band `PayoutMinPaisa/PayoutMaxPaisa` (`slots.go:27-29,82-94`), rendered in `client/mobile/src/delivery/screens/ShiftSlotsScreen.tsx` (real `gateway.getDeliverySlotGrid()`, :78). Band source: `delivery.payout_settings.slot_hourly_min_paisa 8000 / slot_hourly_max_paisa 13000` (`0204:14-15`, defaults `payout.go:25-31`).
- "Active/online time" on Home: `FeedScreen.tsx:290` KPI "Online time" (`shift.onlineSecondsToday`); duty clock in `Shell.tsx:35-57,146`.
- SLOP: `MoreScreen.tsx:203-321` renders "My Gigs / Shifts" and "Offers & Incentives" from the preview-only bridge (`client/mobile/src/lib/previewBridge.ts:41-45` — "the production gateway has no shift endpoint yet" is stale); in a production build `previewBridge()` is null so both sections are permanent empty states. Duplicate booking UI next to the real ShiftSlots screen.

### A4. Late-Night Slot (9 PM – 1 AM) — MISSING (mostly)
- No late-night bookable slot: grid stops at 23:00 (`slots.go:17`).
- Rider night surge exists but is 23:00–03:00 IST, flat ₹20 (`payout.go:155-158`, `NightSurgePaisa 2000`), pass-through of the customer-billed surge where stored (`payout.go:170-177`).
- Extra customer fee for 9 PM–1 AM delivery: MISSING (no checkout surcharge window). 75% platform / 25% rider split: MISSING — tips are 100% rider (`0204:18-20`), no 75/25 constant anywhere.

### A5. Health Score, Blackmarks, Reject Limit, Extra Slot Unlock — MISSING
- No health-score column/logic (grep `health_score|HealthScore` → 0 hits in delivery).
- No blackmark table/columns (grep `blackmark|black_mark` → 0 hits). Only the legacy rider status enum `BLACKLISTED` exists (`models.go:38`, `0001_mvp_schemas.sql`).
- Cancellations/denials are tracked operationally only: `delivery_orders.dispatch_attempts` + `excluded_rider_ids` (`repo.go:1189`), rider `rejection_reason` (`repo.go:165`), customer `delivery_ratings` aggregate `rating` (`repo.go:1935-1956`). No reject-count limit: dispatch eligibility is `status='ACTIVE' AND is_available AND current_load < max_capacity` (`repo.go:155`) — a rider with >2 rejects or 3 days of blackmarks is never blocked (no such rule exists).
- Incentive UI hiding when restricted: MISSING (no restriction system to gate it).

### A6. Vehicle Capacity Limits — LIVE, values do NOT match target
- `server/gateway/internal/delivery/models.go:24-29` — `CapacityByVehicle`: BICYCLE 1, TWO_WHEELER 2, FOUR_WHEELER 5. Target 2/3/4 is not met.
- Enforced at intake (`handler.go:259-267`), profile edit (`handler.go:633-657`), accept (`repo.go:651-656`), dispatch (`dispatch.go:220,246`); unit-pinned in `delivery_test.go:38-46`.

---

## B. Home, Order Lifecycle, Maps, Calls & Prep Time

### B7. Home Map View & Zone Polygon — ZoneMap LIVE / Home SLOP-lean
- Zone map is real: `client/mobile/src/delivery/screens/ZoneMapScreen.tsx:24,33-40,111-137` draws the server polygon (`gateway.getDeliveryZoneBoundary()` → `GET /delivery/me/zone-boundary`, `handler.go:71`; `zone.go:13-61`; `hexgrid.go:90-117` `h3.CellsToMultiPolygon` over `admins.district_master.h3_cells`), a live pin (2 circles, :119-124) and store pins from active PICKUP stops (:46-62,125-136). "Outside assigned zone" pill via `boundary.inZone/inBuffer` (:65,183-187).
- Home (`FeedScreen.tsx`, 545 lines) has NO map; the map lives only in the ZoneMap modal. Home is 5 stacked sections (gig card :230-279, 4-KPI grid :281-297, performance scorecard :299-339, zone card :341-357, orders tabs :359-417) — verbose/stacked; the zone card duplicates the header zone chip (`Shell.tsx:174-181`); the "Performance" block repeats the KPI grid (deliveries/earnings/rating twice); bonus milestones are client constants (`DAILY_DELIVERY_TARGET 10`, `BONUS_SLABS` ₹40/₹70 at :46-52), contradicting the server-owned rate card.

### B8. Order Lifecycle & Payment Badge — LIVE core, badge/breakdown PARTIAL
- State machine (stop-level): `AT_PICKUP → PICKED_UP → AT_CUSTOMER → DELIVERED` via `PUT /delivery/stop/{stopId}/status` (`handler.go:79`), collapsed stages `assigned → at_store → picked_up → at_dropoff → delivered` in `client/mobile/src/delivery/stage.ts:8-23,40-55`; RTO legs `rto_initiated`/`returned_to_store` (0194).
- Swipe sliders: `client/mobile/src/delivery/components/SwipeAction.tsx` (150 lines) — pickup swipe gated by a "Sealed package collected" checkbox (`OrderDetailsScreen.tsx:329-367`), deliver swipe (:380-394), RTO hand-back swipe (:409-416).
- Payment badge: chip shows only `COD` / `PREPAID` (`OrderDetailsScreen.tsx:273-278`) — not the target `COD (Cash / UPI)` split; the cash-vs-GPay/UPI choice happens in the handover modal (`components/VerificationModal.tsx:23,83-94` → `markDeliveryPaymentReceived` mode `CASH|UPI_QR`, `payout_repo.go:490-560`).
- Price breakdown on order cards: MISSING — the order card shows a single payout chip "fee + tip" (`OrderDetailsScreen.tsx:267-269`), no base/distance/surge/tip breakdown card (breakdown only exists in `features/delivery-partner/PayoutBreakdownCard.tsx` / `PayoutScreen.tsx`).
- Note: a second, legacy execution flow exists (`features/delivery-partner/screens/RouteScreen.tsx`, 803 lines, with its own "How was it paid?" alert at :280-289) reachable only from the preview rail — dead code in production.

### B9. In-App Voice Call — LIVE (masked), window = ACCEPTED only
- Server: `server/gateway/internal/delivery/call_handler.go` — 100ms VOIP rooms/tokens + Exotel PSTN bridging with provider webhook reconcile (:28-191, :544-604); both rider→customer (:28-51) and customer→rider (:55-98); push `incoming_call` with CallKit UUID (:638-692). Call window: only when `order.Status == "ACCEPTED"` (`call_handler.go:40-43, 81-84`) — access closes the moment the job completes (DELIVERED/ROUTE_COMPLETE), never reopens afterwards.
- DB: `delivery.calls` (migration 0104) with `mode VOIP|PSTN_BRIDGING`, one-open-call index (`call_repo.go:28-97`).
- Client: full calling stack `client/mobile/src/features/delivery-partner/calling/` (`controller.ts` 1113 lines, `callkeep.ts` 358, `voip.ts` 200, `ringtone.ts`, `fullScreenIntent.ts`) + `ActiveCallScreen.tsx` (122) and customer side `features/customer/calling/`.
- GAP: the cockpit trip screen still dials raw `tel:` on `stop.phone` (`OrderDetailsScreen.tsx:170-176,238-245,534-545`) instead of the masked session; `models.go:215-217` says the customer phone is never projected to clients, so that button is either dead or leaking whatever is on the stop — inconsistent with the masked-call design.

### B10. Restaurant Prep / Wait Time + Extra-Time Alert — PARTIAL / MISSING
- Per-item default prep time: MISSING — no `prep_time` column on menu items; only a seeded spec string `('Prep Time','15-20 mins')` (`seed/0001_seed.sql:1117`).
- Kitchen Rush Mode (store-level prep buffer) is LIVE: migration `0213_hours_override_and_food_rush.sql:18-46` (`directory.stores.rush_until`, `rush_prep_buffer_mins` 0..60; `checkout.orders.estimated_prep_mins` frozen at placement), clamped 5–30 in `directory/handler.go:1121-1127,1202-1204`, applied in `platform/storehours/storehours.go:121-139` (FOOD only), surfaced in contracts (`contracts.go:323-327`).
- Restaurant "accept with default wait time + add extra time" button: MISSING — the seller decision flow (0226/0232 `seller order decisions`) has no extra-time action.
- Customer alert push/UI for added prep time: MISSING.

### B11. Map Route Calculation — LIVE (Google Routes + H3 fallback + H3 zones)
- Checkout pricing: quote-locked Google Routes leg with H3 fallback (`checkout/service.go:599-608`, `geo/routes.go:146-216`, free-tier cap 68k/mo tracked in `ops.routes_api_usage`), Haversine `haversineKm` backs the H3 road estimate (`checkout/deliveryfee.go:22-25`).
- Dispatch: Google Routes `distanceMatrix/v2:computeRouteMatrix`, TRAFFIC_UNAWARE, fails closed (`delivery/dispatch.go:116-168`); `StraightLineMatrix` is dev/test only (:30-40). Held-Karp global solver + insertion heuristic (:196-501), polyline encoding for the app (:519-539).
- Zones: H3 resolution-7 (`geo/hexgrid.go:19-35`, `go.mod:10 uber/h3-go/v4`), migration `0238_routes_h3_telemetry.sql`.

---

## C. Payments, Rider QR, Earnings, Cash Deposit, Referrals

### C12. Platform COD QR vs Rider Onboarding QR Photo — QR is platform-owned; rider photo MISSING
- Platform single UPI QR: `server/gateway/internal/appconfig/handler.go:31-44` (`GET/PUT /app-config/delivery-upi-qr`, keys `delivery_upi_qr_url` / `delivery_upi_qr_asset_id`, audited `DELIVERY_UPI_QR_UPDATE` :111); admin UI `client/web/platform/app/admin/super/app-config/page.client.tsx:315`; mobile `client/mobile/src/delivery/screens/PaymentQrScreen.tsx` (195 lines, `getDeliveryUpipQr()` `GatewayClient.ts:3480-3483`); bundled preview asset `data/delivery/assets/upi-qr.png`.
- Rider QR photo upload (rider's own UPI QR in onboarding): MISSING — no `qr_photo`/`QrPhoto` column in `delivery.delivery_boys` (0203 adds only face columns; registration `repo.go:49-118` collects docs + bank only). Target not met; to remove the platform QR you would have to build the rider-upload first.
- Rider-side `tel:`/GPay text still refers to "GPay / UPI QR" in `VerificationModal.tsx:94` and `RouteScreen.tsx:288`.

### C13. In-Hand COD (CASH + COD_UPI unified) vs Earnings — PARTIAL
- Combined in-hand figure: `server/gateway/internal/delivery/payout_repo.go:393-415` `PayoutSummary` returns ONE `codCollectedPaisa` = sum of `checkout.orders` where `payment_required AND payment_received` — CASH and COD_UPI are merged (collected mode is stored separately on `delivery_orders.collected_mode`, `models.go:264-266`, but never split in the summary).
- UI: `PocketScreen.tsx:220-223` "COD cash in hand" + modal row :266; `MoreScreen.tsx:186,349-355` floating-cash modal ("never triggers a deposit"). Earnings and cash share the same screen but are separate rows; the "Delivery earnings" total (`PocketScreen.tsx:84,245`) excludes COD, so money is not mixed into one number — but there is no earnings-only page.
- Daily / Weekly / Monthly filters: PARTIAL — Pocket has a 7-day chart + day drill (`PocketScreen.tsx:40-64`); Feed has Day/Week segment only (`FeedScreen.tsx:181,304-316`). No Monthly anywhere.

### C14. Earnings Split & Incentive Slabs — PARTIAL / slabs MISSING
- Rate card `delivery.payout_settings` (`payout.go:9-22`): base ₹30/3 km + ₹7/extra km + night ₹20 / weather ₹25 / festival ₹15 surges; slot fields (0204). RiderPayout = base + extraKm + surge; tips tracked as a separate line (`TipsCollected`, `payout_repo.go:315-326`; `PayoutSummary.tipsPaisa` `payout_handler.go:55-88`) — order earnings, surge and tips are separate ledger concepts (LIVE), but there is no "incentives" bucket.
- Slabs 6/7 orders → ₹80, 12 → ₹130: MISSING — no slab columns in `payout_settings`, no incentive table, no endpoint. Closest things are client-constant `BONUS_SLABS` ₹40/₹70 (`FeedScreen.tsx:49-52`) and the preview mock incentive (`previewBridge.ts:25-31`, `data/delivery/earnings.ts`) — both fake/mocked.

### C15. Zone Head Cash Deposit & Zone Admin "Mark Received" — MISSING
- No zone-head identity (name/phone/UPI/address) anywhere: grep `zone_head|ZoneHead|deposit` → only the mock Lovable reference page (`client/web/Delivery app vite Reference./src/components/partner/OperationsPages.tsx:23` — "This is a mock ledger; no deposit or transfer is made") and the rider modal that explicitly says no deposit is triggered (`MoreScreen.tsx:352-355`).
- No "mark cash received" endpoint for Zone Admin/Super Admin (nothing in `delivery/admin_handler.go`, `districts/payouts.go`).

### C16. Rider Wallet High-Amount Audit — MISSING
- No anomaly/threshold flag: grep `anomal|unusual|balance_threshold|wallet_audit` in `server/gateway` → 0 hits. `delivery/payouts` boards (`app/admin/super/delivery/payouts/page.client.tsx`) are plain ledgers with Mark-as-Paid; no alerting.

### C17. Referral System (₹800 Slab) — MISSING for riders; customer coin referral LIVE
- Rider referral: MISSING — no table/endpoint. The rider "Refer & Earn" modal is a bare `Share.share(...)` with a generic message (`MoreScreen.tsx:388-415`) — SLOP (promises "Rewards are credited after their first completed trips" with no mechanism).
- Customer referral exists: `rewards.referrals` (migration `0223_user360_referrals_item_overrides_and_offers.sql:35-105`), 50 Faazio coins on the referee's first delivered order (`rewards/referral.go:17`, `CreditReferralOnDelivery` :153-160), routes `/rewards/referrals/me|apply` (`rewards/handler.go:37-50`), admin board `/admin/referrals` (`authz.go:182`), mobile `features/rewards/ReferralScreen.tsx`. Nothing pays ₹500/₹250/₹5-per-order cash.

---

## D. Feedback, Ratings, Banners & Super Admin Consoles

### D18. Two-Way Feedback & Ratings List — customer→rider LIVE (optional); rider→customer MISSING; no ratings list screen
- Customer→rider rating: `POST /delivery/{orderId}/rate` (`delivery/handler.go:113-114`, `rateRequest` :1873-1906, `repo.Rate` :1935-1956 refreshes `delivery_boys.rating`). OPTIONAL — no forced prompt after delivery; separate from the store's `OrderFeedbackScreen` + `GET/POST /orders/{id}/feedback` (`client/mobile/src/features/profile/OrderFeedbackScreen.tsx`, optional too).
- Rider→customer feedback: MISSING — no endpoint or table (rider can only RTO with a reason).
- Ratings screen in the rider app: MISSING — rider rating appears only as an average number (`MoreScreen.tsx:176`, `FeedScreen.tsx:292,334`); no list of individual feedback rows with tags/comments anywhere in `src/delivery` or `features/delivery-partner`.

### D19. Super Admin Per-Order Rider Card & History Filters — PARTIAL
- `/admin/super/orders` list: `client/web/platform/app/admin/super/orders/page.client.tsx` — filters search/seller/status/state/jilla/district/zone/paymentMode (:32-63,148-256), COD_CASH vs COD_GPay chips (:172-179). NO Daily/Weekly/Monthly date filter (the gateway's `adminOrders` supports `from/to`, `checkout/handler.go:1240-1242`, but the UI never sends them).
- Detail `/admin/super/orders/[id]`: shows rider name (or id fallback) and rider phone (`page.client.tsx:197-199`). NO rider photo, NO dedicated rider-id card, NO onboard date. `admin_handler.go:133-134` masks rider phone/address for admins.

### D20. Announcement Poster Banner — LIVE for customer surfaces; rider app MISSING
- SDUI control plane: migration `0148_sdui_control_plane.sql`, banners→SDUI in `0153_banners_to_sdui.sql`, legacy-hero retirement `0159/0231`. Super Admin: `app/admin/super/sdui/page.client.tsx` + `src/components/sdui/studio/HeroBannerEditor.tsx` — one `HERO_PROMO_BANNER` widget per surface, one 7:2 poster frame (`src/lib/sdui/poster.ts:2`), publish/rollback via `app/admin/super/layouts`. Mobile customer renders it (`components/sdui/SduiHeroBand.tsx`, `SduiHeroCard.tsx`, `heroResolver.ts`).
- Rider/delivery app: MISSING — the cockpit (`CockpitTabs`, `FeedScreen`) has no banner/announcement ingestion at all (no SDUI fetch in the delivery stack).

### D21. Super Admin GST Ledger & ECO Breakdown — math LIVE; console PARTIAL
- Pages that exist: `app/admin/super/gst-rates/page.client.tsx` (edits `tax.category_gst_rates`, migrations 0117-0120) and `app/admin/super/payouts`. Pages that DON'T exist under `app/admin/super/`: `finance`, `tax`, `settlements`, `invoices` (verified by directory listing).
- Math (`server/gateway/internal/platform/taxmath/service.go`): food GST 5% (`FoodGSTRate`, applied per-line in `checkout/service.go:1091-1102`); commission = each line's seller-set `platform_fee_pct` on the GST-inclusive gross (:60-62,113-116); platform GST 18% on the commission recorded as the platform's liability, never withheld (:8-10,117-118); TCS 1% and TDS (194-O) 0.1% withheld on the gross (:10-11,122-123); `SellerNet = gross − commission − TCS − TDS`, clamped ≥ 0 (:124). Invoices persist in `tax.tax_invoices` (migration 0051; `checkout/service.go:814`, invoice payload `checkout/handler.go:326-358`).
- Worked example, ₹1,000 food order (5% inclusive, 20% commission): GST held by platform = ₹47.62 (taxable ₹952.38); commission = ₹200.00; commission GST 18% = ₹36.00 (platform remits, not withheld); TCS 1% = ₹10.00; TDS 0.1% = ₹1.00; seller net = 1000 − 200 − 10 − 1 = ₹789.00 (₹790.00 pre-TDS). NOTE: this does NOT reproduce the ₹764 pre-TDS target (that figure implies commission or TCS computed differently); the code is the authority.
- TCS is enabled by default (`DefaultRates`, `tax/repo.go:44,314`).

---

## E. AI-Slop UI Audit of the Delivery App

### Navigation structure
- Entry: `client/mobile/src/DeliveryPartnerApp.tsx` (128) → `features/delivery-partner/DeliveryPartnerNavigator.tsx` (86): native stack, 18 screens — `PhoneEntry, OtpVerify, Register, SubmissionSuccess, AcceptReject (modal), Main (CockpitTabs), OrderDetails, Payouts, ZoneMap (modal), PaymentQr, Notifications, Route, ActiveCall (fullScreenModal), EarningsDetail, EditProfile, Settings, Support, FaceGate, ShiftSlots`.
- Tabs: `client/mobile/src/delivery/CockpitTabs.tsx` (38) over `tabDefs.ts` — exactly 3 tabs: Feed / Pocket / More, with the persistent ActiveOrderHud pill (`Shell.tsx:218-253,255-293`). No Bazaar/unused tabs in the shipped app.

### Screen inventory (`src/delivery/`)
| File | Lines |
|---|---|
| CockpitTabs.tsx | 38 |
| IncomingOfferHost.tsx | 358 |
| Shell.tsx | 406 |
| cockpitStore.ts | 45 |
| stage.ts | 127 |
| tabDefs.ts | 12 |
| useCockpitData.ts | 66 |
| components/CountdownRing.tsx | 56 |
| components/ProgressStepper.tsx | 80 |
| components/SwipeAction.tsx | 150 |
| components/TripMap.tsx | 235 |
| components/VerificationModal.tsx | 209 |
| face/FaceGateScreen.tsx | 513 |
| face/embedding.ts | 91 |
| face/faceGate.ts | 75 |
| face/simulation.ts | 28 |
| face/assets/mobilefacenet.tflite | binary |
| screens/FeedScreen.tsx | 545 |
| screens/MoreScreen.tsx | 500 |
| screens/OrderDetailsScreen.tsx | 782 |
| screens/PaymentQrScreen.tsx | 195 |
| screens/PocketScreen.tsx | 359 |
| screens/ShiftSlotsScreen.tsx | 510 |
| screens/ZoneMapScreen.tsx | 293 |
| theme/tokens.ts | 109 |

### Screen inventory (`src/features/delivery-partner/`)
| File | Lines |
|---|---|
| DeliveryPartnerNavigator.tsx | 86 |
| activeOrder.ts / availability.ts / calling/* | 36 / 135 / 86+13 |
| components/ (CallCustomerButton, DeliveryHeader, DeliveryMap, DpAuthHero, PayoutBreakdownCard, RiderLanguagePicker, navigateToStop) | 107 / 243 / 209 / 42 / 90 / 46 / 18 |
| format.ts, navigation.ts, navigationRef.ts, navigationRoutes.ts, offerAlert.ts, order.ts, preview/PreviewScenarioRail.tsx, preview/previewGateway.ts, routeGeometry.ts, useLocationAvailability.ts, useRoutePolylines.ts, vehicles.ts | 45 / 58 / 5 / 14 / 22 / 10 / 353 / 460 / 65 / 53 / 40 / 26 |
| screens/AcceptRejectScreen.tsx | 342 |
| screens/ActiveCallScreen.tsx | 122 |
| screens/EarningsDetailScreen.tsx | 81 |
| screens/EditProfileScreen.tsx | 214 |
| screens/NotificationsScreen.tsx | 158 |
| screens/OtpVerifyScreen.tsx | 486 |
| screens/PayoutBreakdownModal.tsx | 113 |
| screens/PayoutScreen.tsx | 265 |
| screens/PhoneEntryScreen.tsx | 231 |
| screens/PickupOtpSheet.tsx | 79 |
| screens/RegistrationFormScreen.tsx | 363 |
| screens/RouteScreen.tsx | 803 |
| screens/SettingsScreen.tsx | 116 |
| screens/SubmissionSuccessScreen.tsx | 152 |
| screens/SupportScreen.tsx | 90 |
| __tests__ (10 files) | ~552 |

### Worst slop areas (ranked)
1. `MoreScreen.tsx` (500) — the whole middle of the screen is preview-mock UI: "My Gigs / Shifts" (:203-280) and "Offers & Incentives" (:282-321) read `previewBridge()` (`previewBridge.ts:41-45`) and are permanently empty in production; 3 stacked modals (floating cash / legal / refer-earn); "Order Issues" tile and the "Support" row both go to the same screen (:198,329); "Inbox" tile duplicates Notifications (:199,329); the Refer modal promises rewards that don't exist (:397-400); Floating-cash modal duplicates the Pocket COD row and then dead-ends into the platform PaymentQr (:357-366).
2. `FeedScreen.tsx` (545) — five stacked sections with redundant numbers: the "Performance" scorecard (:299-339) repeats the "Today's progress" KPI grid (:281-297) almost verbatim (deliveries/earnings/rating twice); the zone card (:341-357) duplicates the header zone chip; bonus milestones are hardcoded client constants (:46-52) that contradict the server rate card; helper-text blocks ("Stay online — the next delivery near you…", :386-396).
3. Dead legacy execution flow — `features/delivery-partner/screens/RouteScreen.tsx` (803) and `AcceptRejectScreen.tsx` (342) are a second, parallel order-lifecycle UI (own payment alert, own map, own swipe) that production never opens (Route only from `preview/PreviewScenarioRail.tsx:53-54`; AcceptReject only from `services/deliveryLinks.ts:18`). Ship-or-delete candidate.
4. Two competing design systems — the cockpit uses `delivery/theme/tokens.ts` (COCKPIT/CT_*) while every legacy `features/delivery-partner` screen uses `theme/deliveryTokens.ts` (101) + the `components/shared/dp/*` primitive set (DPButton, DPKpi, DPOrderCard…); `FaceGateScreen` hardcodes `#F8F9FC` in the navigator (`DeliveryPartnerNavigator.tsx:80`) against the token canvas. Mixed themes inside one stack.
5. Preview scaffolding inside src — `preview/previewGateway.ts` (460) + `PreviewScenarioRail.tsx` (353) + `data/delivery/*.ts` mocks (calls/earnings/kyc/notifications/offers/rider/route/types ≈ 960 lines) + `previewController.ts` (609) — 2 400+ lines of mock tooling compiled into the app tree.
6. Long helper-copy — `PaymentQrScreen.tsx:91-96` ("Scan with any UPI app. The amount is entered by the customer."), `PocketScreen.tsx:278-281` ("Cash collected is customer payment, not extra income."), `VerificationModal.tsx:83` — the same COD-not-income disclaimer appears in three places (More modal, Pocket modal, VerificationModal).
7. `OrderDetailsScreen.tsx` (782) — token-alias shim (:54-64) rebuilding the shared token object per screen, a local `StopCard` re-implementing `DPOrderCard`/`DPSectionCard` primitives, and repeated call/navigate buttons on both the map toolbar and each StopCard (:238-253 vs :534-555).
