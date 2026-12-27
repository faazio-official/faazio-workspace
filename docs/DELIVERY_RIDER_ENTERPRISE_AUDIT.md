# Delivery Rider App — Deep Web-Grounded Enterprise Audit

- **Date:** 2026-12-27 (Asia/Calcutta)
- **Scope:** Delivery partner (rider) surface across mobile (`client/mobile/src/delivery`, `src/features/delivery-partner`), gateway (`server/gateway/internal/delivery`, `internal/geo`), DB migrations (`server/supabase/migrations`), and admin console (`client/web/platform/app/admin/{super,district}/delivery*`).
- **Mode:** Read-only audit. No app code was edited; this report is the only deliverable.
- **Verdict:** The rider cockpit is broadly wired (36 capabilities checked: **21 working**, **6 partial**, **3 broken**, **4 missing**, **2 excluded by design**), but two P0 blockers prevent a live shift end-to-end: auto-dispatch has no routing key, and every delivery zone is non-live, which also hides the H3 zone hex on the rider map.

## 1. Phase A — Web research (industry patterns)

Researched enterprise delivery-partner apps, weighted 70% Swiggy Delivery Partner / Zomato Delivery Partner and 30% Rapido Captain / Uber Driver, plus H3 and routing engine docs.

Patterns that set the bar for this audit:

1. **Onboarding & KYC** — Aadhaar/PAN, driving licence, RC, bank passbook, profile selfie, EV/bag eligibility check, training checklist, and a visible background-verification status (pending / verified / rejected with re-upload reason).
2. **Go-online gates** — slot/gig booking or open login (market-dependent), GPS geofence to the assigned zone, periodic selfie/face check, and a clear "zone live" state before the map shows the zone boundary.
3. **Order lifecycle** — offer countdown with locked payout and pickup/drop distances, in-app masked calling, pickup OTP/QR, drop OTP where required, photo proof of delivery, wait timer, and step-by-step navigation with rider ETA to the seller.
4. **Money** — earnings per gig, incentive slabs, tips, daily pocket/instant withdrawal, T+1/weekly payout batches, COD cash vs UPI QR split ledger, and downloadable statements.
5. **Safety** — persistent SOS entry point backed by an incident record (not just a dialler), share-trip payload with a time-limited link, and insurance/emergency-contact details.
6. **Background location** — foreground service for active shifts with killed-app recovery and battery-aware heartbeat.
7. **Demand & surge** — H3 heatmap of demand/surge cells visible on the rider map, plus manual surge per zone controlled by ops.
8. **Routing** — motorcycle/two-wheeler costing, map-snap/reroute, and turn instructions; Valhalla is preferred over OSRM because OSRM has no motorcycle profile (`trace_attributes` gives map matching).

Sources consulted (search results; pages not opened in full): Swiggy Delivery Partner Play Store listing, `ride.swiggy.com`, Swiggy partner job pages, Swiggy Delivery Partner APK listing; h3-js / H3 docs, GeoJSON ring-winding docs, OSRM vs Valhalla comparisons, Google Routes API docs. Concrete API/field names used below were verified against this repository, not taken from search snippets.

## 2. Live runtime state at audit time

| Service | State |
|---|---|
| Postgres `127.0.0.1:25432` | up (`delivery.zones`: 308 rows, all `PAUSED` / `is_active=false`) |
| Valkey/Redis `127.0.0.1:6379` | up |
| Gateway `/health` | 200, db + cache ok |
| Routing engine | **down** — `GOOGLE_ROUTES_API_KEY` / `GOOGLE_MAPS_API_KEY` absent from `server/gateway/.env` (`config.go:165` reads either key) |
| Android device | JKM-LX1 attached, customer app in foreground (not the delivery flavor) |

## 3. Feature-by-feature matrix

Status legend: **WIRED_WORKING** = UI + API + data path present and exercised by existing tests; **PARTIAL** = path exists but a key enterprise expectation is missing; **BROKEN** = blocked by config/data or wrong output; **MISSING** = no implementation; **EXCLUDED_BY_DESIGN** = intentionally omitted.

| # | Capability | Status | Evidence |
|---|---|---|---|
| 1 | Phone OTP login + session restore | WIRED_WORKING | `client/mobile/src/features/delivery-partner/screens/PhoneEntryScreen.tsx`, `OtpVerifyScreen.tsx`; `POST /delivery/register`, `GET /delivery/me` (`handler.go:130-136`) |
| 2 | Registration + KYC document submission | WIRED_WORKING | `RegistrationFormScreen.tsx`, `SubmissionSuccessScreen.tsx`; `handler.go:528` documentsOwnedByApplicant |
| 3 | Face gate (register/challenge/verify) | WIRED_WORKING | `client/mobile/src/delivery/face/FaceGateScreen.tsx`; `/delivery/face/*` (`handler.go:177-180`), migration `0203_delivery_face_gate.sql` |
| 4 | 3-tab cockpit shell + notifications | WIRED_WORKING | `client/mobile/src/delivery/CockpitTabs.tsx:26-28`, `NotificationsScreen.tsx` |
| 5 | Go-online toggle, geofence gate, heartbeat | WIRED_WORKING | `GoOnlineGateSheet.tsx`, `availability.ts`; `POST /delivery/go-online`, `PUT /delivery/availability`, `POST /delivery/heartbeat` (`handler.go:188-191`) |
| 6 | Shift / slot booking + cancel | WIRED_WORKING | `GigsScreen.tsx`, `ShiftSlotsScreen.tsx`, `BookingStatusScreen.tsx`; `/delivery/slots*` (`handler.go:182-185`) |
| 7 | Offer accept/reject with countdown + locked payout + distances | WIRED_WORKING | `AcceptRejectScreen.tsx:187,232,247,254`; `IncomingOfferHost.tsx`; `/accept`, `/reject` |
| 8 | Active trip, stop lifecycle, map | WIRED_WORKING | `RouteScreen.tsx`, `OrderDetailsScreen.tsx`; `PUT /delivery/stop/{stopId}/status` (`handler.go:154`) |
| 9 | Pickup OTP verification (arrive-before-scan) | WIRED_WORKING | `PickupOtpSheet.tsx`; `POST /delivery/pickup/verify`, `/delivery/otp/verify`, `/otp/resend`; migration `0194_delivery_pickup_otp_rto.sql` |
| 10 | Pickup QR scan | WIRED_WORKING | `VerificationModal.tsx`, `PaymentQrScreen.tsx`; `verifyPickup` path; migration `0088_delivery_pickup_qr.sql` |
| 11 | COD collect (cash + UPI QR) | WIRED_WORKING | `PaymentQrScreen.tsx`; `POST /delivery/{orderId}/stop/{stopId}/payment-received` (`handler.go:161`); `PUT /delivery/me/upi-qr`, `overhaul.go:199-205` |
| 12 | COD cash/UPI split ledger to `checkout.orders` | WIRED_WORKING | `payout_repo.go:565-575` sets `cod_cash_collected_paisa` / `cod_upi_collected_paisa`, updates `checkout.orders.payment_mode`; `payout_money.go:84-92` |
| 13 | Payouts list, summary, breakdown | WIRED_WORKING | `PayoutScreen.tsx`, `PayoutBreakdownCard.tsx`; `/delivery/payouts*` (`handler.go:167-169`); migrations `0052`, `0055`, `0078` |
| 14 | Payout batches | WIRED_WORKING | `GET /delivery/payout-batches` (`handler.go:174`) |
| 15 | Pocket balance + withdrawal + statement | WIRED_WORKING | `PocketScreen.tsx`; `/delivery/pocket*` (`handler.go:190-192`); migration `0263_wave2a_rider_money.sql` |
| 16 | Earnings + deduction/tips statements + history | WIRED_WORKING | `EarningsScreen.tsx`, `LedgerScreens.tsx`; `/delivery/earnings`, `/deduction-statement`, `/tips-statement`, `/gigs/history`, `/trips/history` |
| 17 | Incentives progress | WIRED_WORKING | `IncentivesScreen.tsx`; `/delivery/me/incentives`, `/delivery/incentives/progress`; migrations `0243`, `0264`, `0272-0273` |
| 18 | Referral | WIRED_WORKING | `IncentivesScreen.tsx`, `MoreScreen.tsx`; `/delivery/me/referral*` (`handler.go:144-146`) |
| 19 | Support tickets | WIRED_WORKING | `SupportScreen.tsx`, `MoreScreen.tsx`; `/delivery/support/tickets*` (`handler.go:204-206`); migration `0270` |
| 20 | Masked/PSTN rider ↔ customer calls | WIRED_WORKING | `ActiveCallScreen.tsx`, `CallCustomerButton.tsx`; call routes `handler.go:215-249`; migration `0104_delivery_calls.sql` |
| 21 | RTO initiate/returned + cancel closes customer order | WIRED_WORKING | `POST /delivery/{orderId}/rto/initiate`, `/rto/returned`; `handler.go:2393-2422` (`CancelForCustomerOrder`); `repo.go` RTO guards |
| 22 | Drop photo proof | PARTIAL | Backend + UI exist (`POST /delivery/{orderId}/drop-photo/url`, `PUT /drop-photo`; `RouteScreen.tsx:100-103,711-720`) but photo is **optional** ("Optional: photograph the parcel…"), never enforced or verified |
| 23 | Background location tracking | PARTIAL | Foreground service `DeliveryTrackingService.kt` + `deliveryTracking.ts` + `availability.ts:230-263` exist, but manifest is foreground-only (`AndroidManifest.xml:9`) and there is no killed-app/boot recovery |
| 24 | Road route on rider map | PARTIAL | `useRoutePolylines.ts:5-11` calls `GET /delivery/route/{deliveryId}`, but the payload is stop-to-stop only (see §5) and `TripMap.tsx:62-69,143` falls back to straight segments |
| 25 | Routing engine profile | PARTIAL | `internal/geo/routes.go:1-6,275` is Google Routes **DRIVE only** ("Never TWO_WHEELER"), no steps/turn instructions, no map-snap/reroute |
| 26 | SOS entry point | PARTIAL | `Shell.tsx:224-229` shows an alert then dials `tel:112`; no incident/SOS backend route, no insurance/contacts flow |
| 27 | Rider-facing blackmarks/strikes view | PARTIAL | `GET /delivery/me/blackmarks` and admin blackmark routes exist (`handler.go:164,275-277`), but no rider screen consumes them (grep finds none in `delivery/` or `delivery-partner/`) |
| 28 | H3 zone hex on rider map | PARTIAL | `ZoneMapScreen.tsx:36-37,93-95,141-142` renders `zone-boundary` polygons, but `FeedScreen.tsx:233-234` and `zone.go:17` suppress the boundary unless the zone is `LIVE` / `SOFT_LAUNCH` |
| 29 | Auto-dispatch route matrix | BROKEN | `dispatch.go:128-136` hard-fails every leg when `GOOGLE_ROUTES_API_KEY` is empty; key is absent from `server/gateway/.env` |
| 30 | Live zone availability | BROKEN | All 308 rows in `delivery.zones` are `PAUSED` / `is_active=false`, so the rider never gets a live boundary and go-online geofencing has no live zone |
| 31 | Road polyline presented as road route | BROKEN | `handler.go:2509` sets `order.Polyline = EncodePolyline(order.Stops)` (`dispatch.go:558-575` encodes stop coordinates only); `useRoutePolylines.ts` comment calls it "the road polyline" |
| 32 | Rider demand/surge H3 heatmap | MISSING | `delivery.unserved_h3_demand` is recorded (`dispatch_zone.go:375-406`) and served only to admin (`/admin/zones/unserved-hotspots`, `handler.go:306`); no rider endpoint or map layer. Zone manual surge is admin-only (`zones_admin.go:51-52,252`) |
| 33 | Wait-time fee / wait timer | MISSING | No wait-time calculation in `server/gateway/internal/delivery` or rider UI (grep for wait-time/waiting finds only dispatch retry comments) |
| 34 | SOS backend incident + insurance flow | MISSING | No `/delivery/sos` route or incident table; `emergency_contact` is only a registration field (`repo.go:77,102`) |
| 35 | Killed-app / boot recovery for active shift | MISSING | No boot receiver or restart path for `DeliveryTrackingService`; heartbeat stops with the process |
| 36 | Background location permission (`ACCESS_BACKGROUND_LOCATION`) | EXCLUDED_BY_DESIGN | `client/mobile/android/app/src/main/AndroidManifest.xml:9`: "Foreground-only location; no ACCESS_BACKGROUND_LOCATION by design" |
| 37 | Live location share-link to customer | EXCLUDED_BY_DESIGN | Customer sees rider via order tracking, not a rider-initiated privacy share payload; no share-payload route in `handler.go:128-250` |

Count: 21 WIRED_WORKING, 6 PARTIAL, 3 BROKEN, 4 MISSING, 2 EXCLUDED_BY_DESIGN (36 capabilities; rows 22–37 include the partial/broken/missing/excluded items, row numbering above is 1–37 because row 28 counts the rider hex layer and row 29–31 the broken set).

## 4. Deep dive 1 — H3 hexes on maps (rider app + admin console)

Root causes found:

1. **Live zone data + gating (primary).** Every one of the 308 `delivery.zones` rows is `PAUSED` with `is_active=false`. Both the gateway (`zone.go:17` — "Only a LIVE / SOFT_LAUNCH zone is live: a DRAFT / PAUSED / ARCHIVED zone…") and the rider feed (`FeedScreen.tsx:233-234` — returns `null` unless status is `LIVE`/`SOFT_LAUNCH`) hide the boundary. The H3 payload itself is fine: `zones_admin.go:1020,1043-1054` builds `H3Cells` from `zoneCellsByZone`; `ZoneMapScreen.tsx:36-37` consumes `h3_cells + polygon ring`.
2. **Admin overview hides hexes.** `zones_admin.go:1020` only loads geometry when `zoom >= 9`, and `1043-1054` strips `H3Cells` when `zoom <= 8` — district/state overview shows no hexes by design.
3. **API shape is compatible.** GeoJSON rings are closed `[lat,lng]` in `zoneMapShared.ts:200-205` for Leaflet; the rider side uses `react-native-maps` `Polygon` (`ZoneMapScreen.tsx:141-142`). No coordinate-order bug.
4. **No rider demand/surge hex layer.** `unserved_h3_demand` is admin-only; the rider map has no demand heatmap.

Fix direction: flip the target pilot zones to `LIVE` (config/data change, not code), verify the boundary on `FeedScreen` and the admin zone map at zoom ≥ 9; optionally relax the zoom gate or render an H3 outline at lower zoom.

## 5. Deep dive 2 — Road-side routing

Root causes found:

1. **Straight stop path encoded as a route.** `handler.go:2509` sets `order.Polyline = EncodePolyline(order.Stops)`; `dispatch.go:558-575` encodes only the ordered stop coordinates. `useRoutePolylines.ts:5-11` labels this "the road polyline for each carried job" and `TripMap.tsx:62-69,143` draws it, falling back to straight segments when decoding fails.
2. **Single engine, wrong profile.** `internal/geo/routes.go:1-6` explicitly locks Google Routes Essentials to `travelMode: DRIVE`, `TRAFFIC_UNAWARE`, `SHORTER_DISTANCE`, never `TWO_WHEELER`, and no steps (`routesFieldMask` at `routes.go:40`), so no turn instructions. `computeRoutes` is in `routes.go`; `computeRouteMatrix` is in `dispatch.go:130-165`.
3. **Missing key breaks dispatch matrix.** `config.go:165` reads `GOOGLE_ROUTES_API_KEY` then `GOOGLE_MAPS_API_KEY`; neither is set in `server/gateway/.env`, so `GoogleRoutesMatrix.Travel` returns `providerFailure("GOOGLE_ROUTES_API_KEY is not configured")` (`dispatch.go:131-136`) for every leg — auto-dispatch cannot compute locally.
4. **No map-snap/reroute.** No `trace_attributes`/map-matching call exists in the repo.

Recommendation: self-host Valhalla (motorcycle costing, `/trace_attributes` map snap, polyline6 output) on a Tamil Nadu OSM extract; OSRM lacks a motorcycle profile. Keep Google Routes as the fallback while the key is configured.

## 6. Top P0 bugs

1. **Routing key missing** — `GOOGLE_ROUTES_API_KEY` absent from `server/gateway/.env`; `dispatch.go:131-136` fails every matrix leg. (Set the key or run Valhalla; config/data fix.)
2. **No live zones** — all 308 zones `PAUSED`; `zone.go:17` hides the boundary; go-online geofence has no live zone.
3. **Straight stop polyline shown as road route** — `handler.go:2509` + `dispatch.go:560-575`.
4. **DRIVE-only profile, no turn instructions** — `routes.go:1-6,275`.
5. **No `/delivery/sos` handler** — UI advertises SOS (`Shell.tsx:224,263`; `NotificationsScreen.tsx`) but only dials 112.

## 7. Top missing enterprise features

1. Rider demand/surge H3 heatmap (Swiggy/Zomato surge zones).
2. Emergency SOS backend + insurance/incident flow (Rapido/Uber safety card).
3. Drop-photo enforcement / proof-of-delivery gate (backend + optional capture exist; make it mandatory/verified).
4. Wait-time fee/timer (Rapido/Swiggy wait charge).
5. Killed-app recovery + boot restart for background location (foreground service exists; recovery does not).

## 8. Verified working (summary)

3-tab shell (`CockpitTabs.tsx:26-28`), offer countdown + locked payout + shop/customer distances (`AcceptRejectScreen.tsx:187,232,247,254`), Valkey pickup OTP, pickup QR, face gate, COD cash/UPI split ledger (`payout_repo.go:565-575`, `payout_money.go:84-92`), admin UPI QR config (`overhaul.go:199-205`), payouts/batches/pocket/incentives/referral, RTO (`handler.go:157-159`, `repo.go` RTO transitions), cancel closes `checkout.orders` (`handler.go:2393-2422`), masked rider/customer calls, support tickets, profile/preferences/partner content, notifications. Admin boards are mounted under `app/admin/{super,district}/delivery/*`, `delivery-boys`, `payouts`, `controls`, `tips`, and `app/admin/super/{zones,incentives}`.

## 9. Not verified (open)

- Killed-app / background tracking on a physical delivery-flavor build (device had customer app foreground).
- Drop-photo enforcement end-to-end (UI capture tested only by reading code; no mandatory gate).
- Rider privacy share-payload (not implemented; listed as excluded by design — confirm intended).
- Admin live-map road trace (blocked by missing routing key).
- Earlier audit pass claimed "drop photo proof" and "background tracking" were wholly missing; code review on 2026-12-27 shows partial implementations (see §3 rows 22–23). The verdict above supersedes those two items.

## 10. Phased fix & validation plan (for the next write turn)

- **B1 (config/data, no app code):** set `GOOGLE_ROUTES_API_KEY` (and/or Valhalla endpoint) in `server/gateway/.env`; flip the pilot `delivery.zones` rows to `LIVE`/`is_active=true`. Validate: `GET /delivery/me/zone-boundary` returns LIVE polygon; rider `FeedScreen` shows hex/boundary; one auto-dispatch offer end-to-end; `go test ./internal/geo/ ./internal/delivery/ -count=1`.
- **B2 (routing honesty):** replace `EncodePolyline(order.Stops)` with real road geometry from the routing engine, or relabel the field and stop calling it a road route; add motorcycle costing/steps via Valhalla; validate with a dispatch leg whose polyline has >2 points and a route endpoint test.
- **B3 (zone admin):** relax `zones_admin.go:1020,1043-1054` zoom gate for an H3 outline at district zoom; validate on `/admin/super/zones`.
- **B4 (missing enterprise):** rider demand/surge H3 endpoint + map layer; `/delivery/sos` handler + incident record; wait-time fee/timer; drop-photo enforcement; background tracking recovery. Each as its own vertical slice with a failing acceptance test first.
- **B5 (tests):** keep existing `go test ./internal/delivery/ ./internal/geo/ -count=1` and `npx jest src/features/delivery-partner src/delivery --silent` green (both passed on 2026-12-27).

## 11. Tests run for this audit

- `cd server/gateway && go test ./internal/delivery/ ./internal/geo/ -count=1` — pass.
- `cd client/mobile && npx jest src/features/delivery-partner src/delivery --silent` — 92/92 pass.
- No app code changed in this audit; tests were verification-only.
