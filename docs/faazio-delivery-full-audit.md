# Faazio Delivery — Full Read-Only Audit (Delivery Partner · Seller · Super Admin · Gateway · Postgres · Valkey · Design System)

Read-only audit. Every label (**BUILT** / **PARTIAL** / **MISSING** / **BROKEN**) is backed by a `file:line` citation, a table/column name or an HTTP route taken from the working tree. No stub, comment, or preview mock is counted as BUILT; where code could not be executed here, the citation is the verification.

Legend: **BUILT** works as specified · **PARTIAL** exists but a consumer/feature is missing · **MISSING** nothing in the codebase · **BROKEN** present but actively wrong.

---

## 1. Executive Summary

| Area | BUILT | PARTIAL | MISSING | BROKEN |
|---|---|---|---|---|
| A1. Recent fixes (sweeper, payment_method, zones N+1) | sweeper; `payment_method` fix; set-based zone list | — | — | — |
| A2. Map stack (maplibre/pmtiles/OSM iframes) | all removed (Leaflet-only) | vestigial `pmtilesUrl`/env wiring | — | — |
| A3. Zones z11 map (bbox, labels, Apps toggles, status audit) | painting, geometry, polygon holes | label de-clutter; Apps toggles' real effect | order status-history table | white-box artifact no longer reproducible (was MapLibre-era) |
| A4. Mobile maps & navigation | free URL-intent navigation; maps key governance | — | — | — |
| B1. Offer card split & distance caching | dispatch distance math; Valkey leg cache | card shows total only | `last_mile_meters`; ordered items on card; cell-pair cache | — |
| B2. Zones, spillover & resolver | zone schema + admin CRUD + geometry | zone-column consumers; zone stamping | spillover engine; resolver cache; `unserved_h3_demand` writer; `home_zone_id` | auto-dispatch leaves `zone_id` NULL |
| B3. Shift slots & online lifecycle | slot grid/booking/IST rules | — | dispatch×slots join; ghost-online DB sweep; `go_offline_after_drop` | — |
| B4. Face / selfie KYC gate | full server-side gate (0203/0241) | — | manual-review queue; image retention (by design none) | — |
| B5. Floating cash (COD) & handover | door collection recording | Pocket/summary surfaces | COD handover ledger + `utr_ref`; COD-only pause; in-flight reservation | — |
| B6. Payouts & settlement | per-order payout ledger, immutability, clamps | bank verification gate scope | payout batch/cut-off; instant cashout; held-COD netting | — |
| B7. Incentives, surge & pricing overrides | 3 rule metrics, create/edit/pause/expire, IST windows, unique credit | pricing_override consumer | ZONE-TARGET rules; zone manual-surge → payout | — |
| B8. Rejections, cooldowns & speed | daily reject cap, timeout-vs-active separation | manual cooldown lift UX | — | — |
| B9. Onboarding kit & navigation | free-intent navigation | — | kit fee ledger; `kit_issued_at` | — |
| B10. Seller parity, GPS, drop proof, scale-out | GPS cadence trio; `ReallocateOrder` locking | — | per-order prep, Ready state, rider ETA, item mute, `dispatch_at`, drop photo, GEOADD/GEOSEARCH | — |
| C. Design system | token layers platform + mobile | — | — | — |

---

## 2. Section A — Live Status Check

### A1. Prior errors — both FIXED (BUILT)

**A1.1 `PackedOrdersAwaitingDispatch` / missing `o.payment_method` (SQLSTATE 42703) — FIXED.**
- `server/gateway/internal/delivery/repo.go:1657-1700` — the query now selects only `o.order_id` from `checkout.orders` and gates on `coalesce(o.payment_status,'') = 'PAID'` (repo.go:1671), `fulfillment in ('','DELIVERY')` (1672), `status_date <= now() - make_interval(...)` (1673), per-store split existence + attempt cap via `delivery.delivery_orders` subqueries (1674-1684). `payment_method` is **not referenced anywhere in the query**; the `42703` failure mode is gone. The dispatch-hardening test exercises it: `server/gateway/internal/delivery/dispatch_hardening_test.go:207,221`.
- The sweeper runs: `handler.go:2029-2050` (`RetryAwaitingDispatch`, batch 50, 60 s grace) inside `RunExpiry`'s 30 s retry ticker (`handler.go:2052-2085`, retryTicker at 2056, 2076-2082). Wired as `readyRetry` (`handler.go:2030`); `checkout` side re-raises through `RetryOrderDispatch`.

**A1.2 `GET /admin/zones` timeout / N+1 across 308 zones / 169,944 H3 Res-8 cells — FIXED.**
- `server/gateway/internal/delivery/zones_admin.go:918-1025` — `AdminZones` is fully set-based: zones + cell counts in one query (931-941), then three grouped counter queries by `zone_id` — live orders (`zoneListLiveOrders`, 1029-1050), rider free/online (`zoneListRiderCounts`, 1054-1078), rolling orders/hr (`zoneListOrdersPerHour`, 1085-1120, windowed on `checkout.orders.placed_at`). Cells are fetched once, grouped, only when the response needs geometry (`zoneCellsByZone`, 1126-1171; gate at 986-993: `needGeometry = bbox present || zoom >= 9`). The comment at 921-926 records the replaced design ("the 1,540 sequential queries the old loop paid across 308 zones" — replaced; "The default z7 district aggregate never reads the 169,944 zone_h3_cells rows").
- The console asks for `zoom: 10` (`client/web/platform/app/admin/super/zones/page.client.tsx:278-282`), so it does pay the geometry branch every load — heavy but bounded (one grouped aggregate, no per-zone round trips).
- Per-zone health (`GET /admin/zones/{zoneId}/health`, `zone_health.go:477-516`) is a single-zone read and was never the N+1.

### A2. Map stack removal — BUILT (removed), vestigial wiring only

- `maplibre-gl`: **zero imports in `client/web/platform`**; not in `client/web/platform/package.json` (deps list has only `leaflet: ^1.9.4` at package.json:65, `h3-js` at :63; no `maplibre-gl`, no `pmtiles`).
- `pmtiles`: no runtime use. Surviving references are data-carrying only: `zoneMapShared.ts:736-737` (`pmtilesUrl?: string` prop kept "for the console's existing wiring"), `src/lib/config.ts:11-12,49-50` (`indiaPmtilesUrl` env read), `.env.example:22-25`, and the conditional `config.indiaPmtilesUrl ? <ZoneBaseMap pmtilesUrl={...} …>` at `app/admin/super/zones/page.client.tsx:958-960, 1048` and the "Base map off — set NEXT_PUBLIC_INDIA_PMTILES_URL" hint at :1021. **Label PARTIAL on cleanup**: dead props/env keys remain, harmless.
- `maplibreWorkerUrl.ts` / `copy-maplibre-worker.mjs`: **no matches anywhere in the repo** — removed.
- `openstreetmap.org/export/embed.html` iframes: **zero matches**. `OsmLeafletPinMap.tsx:2-3` documents the replacement ("It never touches WebGL… so it works where the `openstreetmap.org/export/embed.html` iframe fails"); `StorePinPicker.tsx:8-9` same. `ZoneBaseMap.tsx:2-5`: "it used to be a MapLibre GL vector map… the Leaflet map is now the only renderer."
- Base tiles now: OSM raster (`ZoneLeafletFallback.tsx:43-44, 68-81`), Esri World Imagery for satellite (zoneMapShared.ts:52-53), dark mode via CSS tile-pane filter (`ZoneLeafletFallback.tsx:47, 87-91`).

### A3. Super Admin zones z11 map

**A3.1 White bounding-box rectangle around the selected zone (e.g. Lalgudi) — NOT REPRODUCIBLE in current code.**
- There is no rectangle/bounds primitive in the whole Leaflet path: `ZoneLeafletFallback.tsx` draws only `Lm.polygon` fills/strokes (`:343-351`), circleMarker dots (`:405-413`, `:474-480`), hex polygons (`:453-461`) and HTML labels (`:666-676`); no `L.rectangle`, no `latLngBounds`, no `fitBounds` anywhere in `client/web/platform/src/components/admin` (searched: 0 matches).
- Geometry handed to the polygon is verified sound: `zoneLatLngPolygons` (`zoneMapShared.ts:211-226`) emits `[polygon][ring][lat,lng]` from `AdminZone.multiPolygon`, which the gateway builds with `h3.CellsToMultiPolygon` (`server/gateway/internal/geo/hexgrid.go:161-193`) — outer loops first, holes kept, disjoint clusters separate, "nothing is dropped". Leaflet's `polygon()` handles this 3-level shape (MultiPolygon).
- The one rectangle-like artefact source that did exist was the removed MapLibre vector layer (`ZoneBaseMap.tsx:3-4`). Verdict: the reported white box predates the MapLibre removal; in the current code the exact cause is **not present**. If it still reproduces in a live browser, the only remaining suspect is the SVG no-`pmtilesUrl` fallback (`page.client.tsx:979-1023`, `polygonPath` at :62-72), which draws the largest polygon's outer ring only — not a bounding box — so it cannot produce one either.

**A3.2 Duplicate/overlapping labels (Lalgudi / Thanjavur / Tiruchirappalli vs West/East) — cause verified, PARTIAL.**
- Three independent label bands are computed from the same zone points: states z<7, districts z7–z9, zone names z≥10 (`zoneMapShared.ts:39-40`, `labelVisible` 671-676; rendered in `ZoneLeafletFallback.tsx:645-683`).
- **No collision/de-clutter pass exists.** `collectLabelGroups` (`zoneMapShared.ts:561-610`) emits one label per `zone.zoneId` (607) and one per district (598-605) at the *average of the same zones' pole points* (596-608). Consequences, all mechanical:
  1. A **district-named legacy placeholder zone** (0245 one-zone-per-district; `0256_zone_taluk_columns.sql:3-5` describes the taluk reseed that keeps them as `is_legacy_placeholder` rows) carries a zone label identical to the district name (e.g. "Thanjavur"), so at z10 the district-sized label and any "Thanjavur West/East" taluk labels are drawn simultaneously at near-identical coordinates.
  2. The **district label band (z7–9) and zone band (z10) overlap at the exact z10 boundary** only if float zoom lingers at 10 with `zoomSnap: 0.25` (`ZoneLeafletFallback.tsx:283`) — district requires `zoom < DISTRICT_LABEL_MAX_ZOOM` (zoneMapShared.ts:674) so fractional 9.75 vs 10.0 flips both on within one pinch.
  3. Multiple zones of one district share the district's averaged pole, so "West"/"East" labels collide when taluk zones are small relative to the label glyph (no `iconSize` offsetting; `iconSize: [0,0]`, `ZoneLeafletFallback.tsx:666-676`).
- Fix shape (not built): de-dupe zone labels whose text equals a district name, or collapse sibling zone labels below a screen-distance threshold.

**A3.3 Apps (Food/Mart/Pharmacy) toggles vs zone `Paused` — verified independent; server-side effect MISSING.**
- The right-drawer/top-bar `ZONE_TYPES = ["ALL","Food","Mart","Pharmacy"]` (`page.client.tsx:74-75`) is a **client-side list filter** on `verticalFoodLive/verticalMartLive/verticalPharmaLive` (`page.client.tsx:303-317`). It does not read or change `status`/`is_active`.
- The inspector's App switches `PATCH /admin/zones/{zoneId}/controls` (`zones_admin.go:584-660`, `UpdateZoneControls` 1543-1597 writing `vertical_food_live`/`vertical_mart_live`/`vertical_pharma_live`).
- `PATCH /admin/zones/{zoneId}/status` (`zones_admin.go:515-582`, `SetZoneStatus` 1529-1541) writes only `status` + `is_active`. The two are fully independent columns — flipping an App toggle never pauses the zone and pausing never touches the Apps.
- **Consumers: NONE in the delivery engine.** Repo-wide, `vertical_*_live` appears only in migration `0246_zones_h3_partitioning.sql:18-20`, the admin projection (zones_admin.go:829), zone create clone (1299-1307) and the controls writer (1555-1561). Dispatch (`candidateRiders`, handler.go:~1316-1362), checkout, pricing and payout never read them. **Label: the toggles are live CRUD on dead columns** (they only affect what this console's list/map shows).

**A3.4 Order status-history / transition audit table — MISSING.**
- No `checkout.*` or `delivery.*` status-history table exists. The only `status_history` in Postgres is `pharma.status_history` (`0018_rx_quote_notify.sql:34-45`), appended by `internal/pharma/repo.go:407,545-547`.
- Consequently O2A/KPT/FM/LM still derive from `checkout.orders.status_date` (KPT = `status_date - accepted_at` only valid while PACKED): `zone_health.go:36-41` (comment "checkout.orders keeps a single status_date that every transition rewrites"), `zoneStageSamples` KPT branch at `zone_health.go:319-322`, `KPTApproximate` hardcoded `true` (`zone_health.go:133`, struct field 58), and the portal renders the caveat (`app/admin/super/zones/page.client.tsx:2033`, `src/lib/api/zones.ts:275`). A test pins the flag until a `packed_at` column exists (`zone_health_test.go:113`).

### A4. `client/mobile` maps — BUILT (free intents) with a real native Maps SDK in two flavors

- `google_maps_api_key.xml`: **seller flavor forces it empty and strips the manifest meta-data** — `client/mobile/android/app/src/seller/res/values/google_maps_api_key.xml:1-8` (comment: "the meta-data is stripped in src/seller/AndroidManifest.xml (tools:node='remove')"; value forced empty at :7). `scripts/configure.js` writes the shared key into `src/main` for customer + delivery flavors (same comment, :5).
- `react-native-maps` (native Google Maps SDK on Android) **does load** in customer + delivery flavors: `MapView` used in `src/features/auth/LocationScreen.tsx:18,58`, `src/features/delivery-partner/components/DeliveryMap.tsx:3,129-173`, `src/features/delivery-partner/components/LiveZoneCard.tsx:3,304-345`, `src/delivery/screens/ZoneMapScreen.tsx:3,130-167`, `src/features/seller-onboarding/SellerLocationPicker.tsx:12,260-282`, `src/components/shared/PinLocationPicker.tsx:9,227`. These are embed/display renders (billable Maps SDK tiles), not billing-limited navigation.
- **Navigation is free-intent by contract:** `src/features/delivery-partner/components/navigateToStop.ts:9-17` — "Zero-cost by contract: the rider app bundles no routing SDK", opens `https://www.google.com/maps/dir/?api=1&destination=…&dir_action=navigate` via `Linking` (lat/lng fix or address fallback, never throws). The cockpit `TripMap.tsx:23-32` uses `maps.apple.com/?daddr=` on iOS with a Google `dir/` fallback. Pharma/blood-donor deep links are `google.com/maps/search/` intents (`MedicalShopDetailsScreen.tsx:101`, `BloodRequestDescriptionScreen.tsx:160`).
- No map WebView is used for rider navigation (WebView only for the seller portal shell, `SellerWebViewScreen.tsx`).
- Verdict: **map display = real (Google) Maps SDK in customer+delivery Android** (paid SKU per usage, key governance enforced); **turn-by-turn = free intents on both platforms**; **seller flavor = no Maps SDK at all**.

---

## 3. Section B — the nine target areas

### B1. Offer Card Split & Distance Caching — PARTIAL

- **Server distance math (BUILT):** dispatch computes two Routes-matrix legs — pickup→drop and rider→store approach — and stores their sum: `handler.go:1502-1511` (`dropSeconds,dropMeters` 1502; `approachSeconds,approachMeters` 1506; `totalMeters := dropMeters + approachMeters` 1510), persisted as `total_distance_meters` + `estimated_duration_seconds` (1525; insert `repo.go:1121,1129`). Re-offer recomputes both legs (`handler.go:1945-1961`).
- **`last_mile_meters` stored once on the order — MISSING.** Repo-wide search for `last_mile_meters`: 0 matches. Only the combined total exists. The leg-split the request asks to surface exists transiently in Go but never lands in a column.
- **Valkey road-distance cache — BUILT (leg-level, not cell-pair).** `dispatch.go:26-28` (RoadMatrix contract), `:116-168` (`Travel`): cache key `cache.DeliveryRouteLeg(fromLat, fromLng, toLat, toLng)` (121), hit returns cached leg (123-125), miss calls Google Routes `distanceMatrix/v2:computeRouteMatrix` DRIVE+TRAFFIC_UNAWARE (126-149) and `SetJSON` with `TTLDeliveryRoute` (162-164). Missing key/outage = hard error, never straight-line (80-86). It is a **coordinate-pair cache**, not an H3 **cell-pair** cache — a cell-pair keyed cache (which would dedupe riders standing in the same cell) does not exist.
- **`AcceptRejectScreen.tsx` fields rendered (verified, `:170-303`):** payout headline (`:178`), `{formatKm(total)} · {formatEta} · Cash at door / Prepaid` (`:180-185`), server-authoritative countdown + progress bar (`:71-79, 190-194`), static DeliveryMap preview (`:200-211`), Pickup/Drop cards with label+address (`:213-227`), key-values Payout / Payment / Route (total km+min, `:241-244`) / "Your route" (active-order count, `:245-252`), OTP note (`:253-255`). **No ordered item list is rendered anywhere on the offer** (order payload carries `stops` only; no items field consumed).
- **Unit formatting:** `formatKm`/`formatEta` from `routeGeometry.ts` (import `:24`); `headlineRupees` from `../format` (`:19`); Route row hand-rounds `totalDistanceMeters/1000` and `/60` (`:243`).
- **Stale/low-accuracy GPS:** no accuracy check in the offer screens. The stale-filter is server-side: candidates marked `Stale` are skipped in scoring (`dispatch.go:220-222`), and the JS heartbeat uses `getCoarsePosition()` (availability.ts:28). A low-accuracy client fix can still be sent; nothing surfaces accuracy to the rider.
- **`stops.length > 2` safety (BUILT):** both screens `find()` the first PICKUP and DROP (`AcceptRejectScreen.tsx:146-147`; `IncomingOfferHost.tsx:213-214`) — multi-stop rows render only the pair, no index crashes. (Full route sequencing lives in the Route screen, not the offer.)
- **In-cockpit sheet (`IncomingOfferHost.tsx`):** 8 s dispatch poll while online & idle (`:57-75`), absolute server deadline with `OFFER_SECONDS = 30` fallback (`:23, 85-106`), payout + ₹/km + COD/PREPAID chip + tip chip (`:233-253`), ETA + total-km trip bar (`:256-265`), PICKUP/DELIVER-TO rows (`:267-285`), swipe-to-accept gated in the last second (`:217, 287-303`), face-gate retry on 403 FACE_CHECK_REQUIRED (`:130-197`). **Items also absent here.** Preview-only 8 s simulated dispatch is gated by `isPreviewBuild()` (`:24-28, 98-103`) — not a mock in the live path.

### B2. Zones, Spillover & Resolution Cache — PARTIAL (schema rich, engine thin)

**Schema (all present):** `0246_zones_h3_partitioning.sql` adds `zone_cash_head_id/_name/_phone/_upi`, `pricing_override_json`, `manual_surge_amount_paisa`, `manual_surge_expires_at`, `spillover_enabled`, `spillover_wait_seconds` (check 0..900), `neighbor_zone_ids`, `soft_launch_phones` (0246:21-31 + checks ~50-57), plus `zone_id`/`zone_boundary_version` on `delivery_orders`/`delivery_boys`/`rider_slot_bookings` (0246:126-146). `0256_zone_taluk_columns.sql:10-12` adds `is_legacy_placeholder` and `pincodes`.

| Column | Consumers (verified) | Unused |
|---|---|---|
| `spillover_enabled`, `spillover_wait_seconds`, `neighbor_zone_ids` | admin projection (zones_admin.go:827-839), controls PATCH (1573-1578), create-clone (1294-1313), list JSON (`AdminZone`, 50-52) | **dispatch never reads them** — candidate pool is state-scoped with only a paused-hub filter; no k-ring/neighbor expansion code exists anywhere |
| `pricing_override_json` | projection, clone, controls-adjacent read | no checkout/pricing consumer |
| `manual_surge_amount_paisa` / `_expires_at` | projection with expiry null-out (zones_admin.go:833-834, `expireManualSurge` 237-247), controls (1563-1572) | **never reaches rider payout**: `payout.go:157-178` surges only night/weather/festival; the pass-through path uses the checkout-billed surge (payout.go:181-188). Zone manual surge is decorative |
| `zone_cash_head_*` | projection (830-831), controls (1579-1590), go-live blocker (547-549) | no COD-handover flow consumes them |
| `is_legacy_placeholder` | `cmd/seed-zones/main.go:644-760` (marks placeholders PAUSED, cells stripped), `cmd/dbcheck/main.go:138-139` | no runtime gateway consumer (ops metadata) |
| `pincodes` | 0256 seed/migration only | no gateway consumer (display/ops metadata per migration comment :17-18) |
| `vertical_*_live` | see A3.3 | dispatch/checkout/pricing |

**`home_zone_id` / `hub_zone_id` assignment — PARTIAL.**
- There is **no `home_zone_id` column** (0 matches). The rider's zone lives as `delivery.delivery_boys.hub_zone` text (`0042_delivery.sql:75`), written at rider registration/apply (`repo.go:75,100` insert; `:436-445` admin email/vehicle update also writes hub_zone) and validated live against `delivery.zones` (`repo.go:2514-2546`, `zoneStatusAllowsAllocation` zone_health.go:531-538: only LIVE/SOFT_LAUNCH dispatchable).
- 0246 backfills `delivery_boys.zone_id` from `hub_zone`/district (`0246:141-146`), and `RiderZone`/`RiderZones` resolve it at request time (`zone_health.go:542-587`).

**Auto-dispatch zone stamping — MISSING (only the manual path stamps).**
- `CreateOrder` inserts `zone_id` from `o.ZoneID` (`repo.go:1124,1133`), but the auto-dispatch `Order` built in `handler.go:1522-1528` never sets `ZoneID` — auto jobs land with `zone_id` NULL, so zone live-orders/unassigned counters (zone_health.go:286-306, zones_admin.go:1029-1050) undercount them. Only the manual path stamps: `admin_handler.go:298,319` + `admin_repo.go:249-313` (`CreateManualOrder` sets `o.ZoneID = zoneID`).
- `zone_boundary_version` is written **nowhere in Go** — the only writer is the 0246 backfill (0246:143). `rider_home_zone_id` (as a named column) does not exist.

**`zone_resolver.go` Valkey cache — MISSING.** `resolveZoneAt` (`zone_resolver.go:197-216`) runs `ZoneByCell` + `NearestZoneCandidates` against Postgres on every call; no Valkey read/write, no `boundary_version`-keyed memo anywhere in the file.

**`delivery.unserved_h3_demand` writer — MISSING.** Table exists (`0246:113-120`, RLS :159), index :119-120; the only Go consumer is the reader `UnservedHotspots` (`zones_admin.go:1605-1629`) feeding `GET /admin/zones/unserved-hotspots` (`zones_admin.go:663-707`). No writer anywhere (repo-wide search: table, test `0246_zones_h3_check.sql:29,41`, reader, docs only). The `matched=false` branch that should feed it is `zone_resolver.go:209-215` and discards the cell.

### B3. Shift Slots & Online/Offline Lifecycle

- **Slot grid/booking — BUILT.** `slots.go`: 3-IST-day grid 06:00-23:00 (`:15-19`, dates 60-67), PEAK/STANDARD payout band split from the admin rate card (`:84-94`, `payout.go:18-25`), booking window validation incl. lunch break and past hours (`:120-154`), one transaction with `pg_advisory_xact_lock` per slot so two riders can't race the last seat (`:212-267`), conflict report (`:256-257`), routes `GET /delivery/slots` + `POST /delivery/slots/book` (`handler.go:149-151`). Booking counts read `delivery.rider_slot_bookings` (`slots.go:170-174, 237-243`; table from `0204_delivery_slots_and_tips.sql`).
- **Does dispatch read slot tables today? NO.** Repo-wide, `rider_slot_bookings` is read only by `slots.go` (grid/booking) and `ZoneArchiveBlockers` (`zones_admin.go:1513-1518`). `candidateRiders`/`dispatch.go` never join slots — booking a slot neither prioritizes nor gates offers.
- **Ghost-online DB sweep — MISSING.** No code turns `is_available` off for a rider with a stale heartbeat. Online state is rider-driven (`PUT /delivery/availability`, handler.go:127, 1170-1207; `repo.SetAvailability` 954+) plus the Valkey location TTL of 300 s (candidates skip stale fixes, `dispatch.go:220-222`); a rider who force-quits the app stays `is_available = true` in Postgres forever (with a dead GPS), unless they carry a stale-fix marker. No sweeper exists (searched `ghost|stale rider|MarkStale|forceOffline`: only unrelated hits).
- **`go_offline_after_drop` flag — MISSING** (0 matches).

### B4. Face / Selfie KYC Gate — BUILT (server-owned), with one PARTIAL (review path)

- **Endpoints (all mounted, `handler.go:143-148`):** `GET /delivery/face/status`, `POST /delivery/face/challenge`, `POST /delivery/face/register`, `POST /delivery/face/verify` (`face.go:879-1121`).
- **When it fires today (verified):**
  1. **Signup/registration:** 3-pose enroll sets `face_check_required=true, reason=SHIFT_START` (`face.go:488-501`); enroll alone never satisfies the gate (`face.go:426-431`).
  2. **Shift start / going online:** availability toggle refuses with "verify your face before going online" (`handler.go:1183-1197`); freshness window `FaceShiftCheckValidity = 6h` (`face.go:52`).
  3. **Mid-shift, randomized:** every completed delivery counts down `orders_since_face_check` to a re-rolled 3–5 order interval and re-arms the gate (`scheduleMidShiftFaceCheckTx`, `face.go:833-875`); accept is refused with 403 `FACE_CHECK_REQUIRED` (`handler.go:1820-1827`) and the app routes to `FaceGateScreen` then retries the accept (`IncomingOfferHost.tsx:130-197`).
  4. **Penalty path** re-arms it (`face.go:636-643, 670-677`); **admin reset** arms `ADMIN_RESET` (`face.go:788-828`).
- **On mismatch — auto-block, not manual review (BUILT as designed):** liveness < 0.80 or similarity < 0.55 → immediate `HARD_FAIL_PENALTY`/`SPOOF_DETECTED` (`face.go:619-651`); borderline < 0.72 gets 2 retries in a 3-minute window, third miss → penalty (`:653-699`). Penalty = FACE_MISMATCH blackmark, −40 health, `order_blocked_until` +24 h, `incentive_restricted_until` +24 h (`applyFacePenaltyTx`, `face.go:742-786`; constants `face.go:34-65`). A Super Admin can clear blocks via `SetRiderControls` (`overhaul.go:545-581`) and reset the face. There is **no human-review queue** for a mismatch — the automated ladder is the only path.
- **Images: none are stored (by design).** Only the 192-float MobileFaceNet embedding and a scalar liveness score cross the wire (`face.go:149-157`); audit rows in `delivery.face_verification_logs` store scores + outcome only (`face.go:403-424`). KYC document images (separate flow, 0249) live in Supabase storage per the registration repo. Retention policy for embeddings: no expiry logic exists (`delivery.rider_face_embeddings`, `face.go:518-536`).

### B5. Floating Cash (COD Limit) & Handover — PARTIAL / mostly MISSING

- **Door collection (BUILT):** `MarkPaymentReceived` (`payout_repo.go:492-572`) — rider-scoped, DROP-stop-only, idempotent; mode CASH → `checkout.orders.payment_mode = 'COD_CASH'`, UPI_QR → `'COD_UPI'` (558-566); writes `payment_received/payment_received_at/collected_mode/collected_amount_paisa` on `delivery.delivery_orders` (542-548). The customer-OTP/COD handover gate is enforced in `UpdateStop` (`repo.go`, DROP DELIVERED requires payment for COD — payment_required set at `CreateOrder` `repo.go:1080`). UI: `VerificationModal.tsx` (mobile drop OTP + cash-vs-QR) and `PaymentQrScreen.tsx`.
- **COD-only pause vs full block — MISSING.** The only block is `delivery_boys.order_blocked_until`, which blocks orders entirely (assessBlackmark `overhaul.go:46-65`; daily-reject cap `overhaul.go:300-343`). There is no COD-specific cap (no `pending_cod_paisa`, no COD limit column on `delivery_boys` — 0 matches) and no "pause COD while accepting prepaid" state.
- **In-flight `pending_cod_paisa` reservation at accept — MISSING** (0 matches).
- **Unique UPI `utr_ref` — MISSING** (0 matches).
- **Cash-handover ledger / admin approval state machine — MISSING.** `zone_health.go:85-91` documents it: "There is no cash-handover ledger yet"; `CODHandoverPending` is hardcoded `true` (`zone_health.go:254-255`) and zone COD rows are pure sums of `collected_amount_paisa` (`zone_health.go:405-410`). No endpoints exist for handover requests/approvals (`payout` routes are read-only: `handler.go:140-142`).
- **Partial/cancelled COD handling — MISSING** beyond the drop gate: a CANCELLED order's already-recorded `collected_amount_paisa` is still summed into the rider's COD total (the sums filter on payment_mode and collected>0, not on order status, `zone_health.go:405-410`).
- **`zone_cash_head_*` usage — admin CRUD only** (see B2 table).
- Rider-facing surfaces exist: `PocketScreen.tsx`, `PayoutScreen.tsx`, `PayoutSummary` (`payout_repo.go:395-418` — cash-in-hand computed live from `checkout.orders.total_paisa` where `payment_required and payment_received`). These display; they do not settle.

### B6. Payouts & Settlement — PARTIAL

- **Ledger (BUILT):** one `delivery.delivery_payouts` row per order; completion-time materialization inside the route-completion transaction (`completePayoutTx`, `payout_repo.go:135-166`); read-time preview shares the same calc (`CalculatePayoutDetails`, `payout.go:99-155`); distance basis = the customer-billed `checkout.orders.delivery_billing_basis` snapshot (`readStoredDeliveryBasis`, `payout_repo.go:203-237`) — the 1:1 pass-through margin (`payout.go:139-150`). Lazy self-heal for legacy rows (`CompletedOrdersMissingPayout`, 171-201).
- **`payout_batch_id` immutability — n/a/MISSING:** there are no batches; there is a **per-row immutability that is BUILT**: `upsertPayout` only overwrites `where status='PENDING'` (`payout_repo.go:88-101`) and a paid/partial row is returned unchanged (113-122).
- **Netting clamp — PARTIAL.** Balance clamps exist: `greatest(0, total_paisa - paid_amount_paisa)` (`payout_repo.go:259,290,401`) and `least(total_paisa, paid_amount_paisa)` for the paid side (403). **But there is no `max(0, earnings − held_cod)` netting** — COD collected is computed as a separate live sum (411-417) and is never subtracted from any payable amount.
- **Cut-off window / timezone — MISSING.** No settlement batch, no cut-off job, no IST cycle for rider payouts (the IST cycle machinery exists only for seller payouts in `internal/payouts` and for shift day-rolling, `shift.go:13-26`).
- **Bank/UPI verification gate — PARTIAL.** `delivery.delivery_bank_accounts` with status transitions and a row lock against concurrent flips (`repo.go:527, 697-707, 804-837, 901-910` — bank verify rides `/delivery/register/{id}/verify` with `docType BANK`). It gates the rider profile verification flow; it does **not gate payouts** (nothing checks `bank_status='VERIFIED'` before Mark-as-Paid).
- **Instant cashout — MISSING** (0 matches for any cashout/instant payout endpoint).
- **Rider routes:** `GET /delivery/payouts`, `/delivery/payouts/summary`, `/delivery/payouts/{orderId}` (`handler.go:140-142`); settings `GET/PUT /delivery/payout-settings` (`handler.go:212` + admin). Admin pays by accumulating `paid_amount_paisa`/`paid_by` (schema field, `payout.go:85-89`). Tips are separate and never mixed into the payout engine (`TipsCollected` `payout_repo.go:317-329`; admin tips ledger `AdminTips` 331-391).

### B7. Incentives, Surge & Pricing Overrides — PARTIAL

- **Rule engine (BUILT):** `delivery.incentive_rules` (`0239_delivery_enterprise_overhaul.sql:72-105`; seed `0243_seed_default_incentive_rules.sql`) with exactly **three metric types** — `DAILY_ORDERS`, `WEEKLY_ORDERS`, `REFERRALS` (`validIncentiveMetric`, overhaul.go:623-625). Counting: DROP DELIVERED in window (`countPeriodEvents`, 721-741); accrual idempotent via unique `(rider_id, rule_id, period_start)` (`accrueIncentivesTx`, 743-801); referrals qualify on first delivery and credit the referrer (803-844).
- **Admin capability matrix:**
  - CREATE — BUILT (`POST` → `CreateIncentiveRule`, overhaul.go:627-676; console `app/admin/super/delivery/controls/*`).
  - EDIT — BUILT (`UpdateIncentiveRule`, 678-719).
  - PAUSE — BUILT (the `active` flag is settable on create and update, 636-639/687-690).
  - EXPIRE — BUILT (`valid_to` settable, 650-657/691-698; SQL gate `active and valid_from <= now() and (valid_to is null or valid_to > now())` — **verified as the exact predicate** at overhaul.go:593, 758, 820).
  - ZONE-TARGET — **MISSING.** No zone/district column on `incentive_rules` (schema `0239:72-86`); every rule is global.
- **Surge (rider payout):** night 23:00–03:00 IST auto (`payout.go:159-169`), weather/festival only when ops-asserted (`SurgeInput`, 170-177) — festival admin at `app/admin/super/district/festival/page.client.tsx` (306-line page) and `0054_weather_festival.sql` settings. Zone **manual** surge does not reach payout (B2). Customer-billed surge passes through 1:1 (`ComputeRiderPayoutWithSurge`, 181-188).
- **Pricing overrides (customer fee):** `checkout/deliveryfee.go:7-20` — `DeliveryFeeSettings` from `tax.delivery_fee_settings` (3 km/₹35/₹7 default); the zone's `pricing_override_json` is not consulted (B2). The rider-facing cut mirrors the customer card by design ("1:1 pass-through", payout.go:139-146).
- **Pay-rate snapshotting at offer time — PARTIAL:** `payout_amount_paisa` travels from checkout into the job at dispatch (`req.PayoutAmountPaisa`, handler.go:1469 → insert 1121) and is later re-materialized at completion from the stored billing basis (`completePayoutTx`). There is no frozen rate-card snapshot per offer; the completion math re-derives.
- **IST boundaries — BUILT:** `istZone` (`overhaul.go:19`), `incentiveWindow` DAILY = IST day, WEEKLY = Monday 00:00 IST (86-97); reject day boundaries IST (69-82).
- **Unique slab credit guards — BUILT:** `on conflict (rider_id, rule_id, period_start) do nothing` (795-799, 834-840).

### B8. Rejections, Cooldowns & Speed Metrics — BUILT (with one PARTIAL)

- **Counting + cooldown — BUILT:** every rider-initiated reject increments the IST-day counter and, at `DailyRejectBlockLimit = 5` (`models.go:191`), sets `order_blocked_until` until the next IST midnight (`nextRejectState`, overhaul.go:67-82; `IncrementDailyReject`, 300-343; wired in `rejectOrder`, handler.go:1876-1899).
- **Timeout vs active reject separation — BUILT:** the expiry sweeper rejects expired offers **without** incrementing the daily counter and writes a distinct audit event `DELIVERY_BOY_OFFER_EXPIRED` (`ExpireOffers`, handler.go:1981-2016; the counter call exists only in `rejectOrder` at 1876). E2E evidence: `docs/qa/QA_VERIFICATION_EVIDENCE.md:27`.
- **Admin manual cooldown lift — PARTIAL:** `SetRiderControls` (`overhaul.go:545-581`) can write `order_blocked_until` (coalesce semantics; a nil arg leaves the block, so "lift" = writing an earlier timestamp — possible but there is no explicit "clear cooldown" action), and `RevokeBlackmark` restores health and can clear the incentive restriction when health recovers (`overhaul.go:439-500`).
- **Speed rewards — confirmed absent (BUILT-secure):** payout = base + extra-km + surge only (`payout.go:190-218`); incentive metrics are order/referral counts, never durations (`countPeriodEvents`, 721-741); ranking inputs are rating/capacity in rider selection (`dispatch.go:251-259`). No rule anywhere rewards sub-X-minute delivery.

### B9. Rider Onboarding Kit & Navigation

- **Kit fee/deduction ledger — MISSING.** No kit fee, kit deduction, or asset-charge table/endpoint exists (repo-wide searches for `kit fee|kit_fee|onboarding kit`: nothing in `delivery`/`checkout`/`payouts`).
- **`lifetime_delivered_count` / `kit_issued_at` — MISSING as named columns.** The lifetime counter that exists is `delivery.delivery_boys.completed_orders` (used by the referral guard, `overhaul.go:266-272`; the shift screen deliberately distinguishes "today" from it, `shift.go:32-34`). No `kit_issued_at`.
- **Navigation URI — BUILT, free intents (verified):** Android and iOS both open `https://www.google.com/maps/dir/?api=1&destination=<lat,lng|address>&travelmode=driving&dir_action=navigate` (`navigateToStop.ts:14-16`); the cockpit TripMap prefers Apple Maps on iOS (`maps.apple.com/?daddr=…&dirflg=d`, `TripMap.tsx:30`) with the Google `dir/` fallback (`:32`). Same URI on both platforms for `navigateToStop` (the shared `Linking` path). Address fallback when no fix (`:11-12`); never throws (`:17`).

### B10. Seller Parity, GPS Cadence, Drop Proof & Scale-Out

- **Seller order card (`app/seller/orders/page.client.tsx`, verified full read):**
  - Per-order prep presets (10/15/20/+5) — **MISSING.** Actions are Reject/Accept/Mark packed/Handed over/Mark delivered + Pickup OTP only (`:33-37, 127-168, 220-237`); the only prep control is the per-*store* Kitchen Rush sheet elsewhere (`restaurant-status`, presets `[10,15,20]`).
  - Explicit "Ready" state — **MISSING** (Accept→pack is the dispatch trigger; no distinct Ready).
  - Rider ETA endpoint/badge — **MISSING.** No ETA/rider field on the card (`:82-173`); no seller-scoped rider-ETA route exists (searched `/eta`/rider-eta in the gateway: only catalog stock ETA fields).
  - Item-level out-of-stock mute — **MISSING** (reject reasons include "Items out of stock" as a whole-order reason only, `:58-61`).
  - What IS built: 4-tab board with counts (`:25-27, 50-55, 254-258`), search (`:246-302`), pickup-OTP sheet with live countdown + copy (`:191-210, 356-407`), split-pickup line (`:119-124`), tip line (`:110-118`), SLA left (`:63-66`), sector-conditional reject reasons (`:57-61`), awaited writes with rollback (`:218-237`), FCM+poll loop (`docs/dispatch-audit-report.md:131-141` verified previously, unchanged).
- **`checkout.orders.dispatch_at` (JIT hold) — MISSING.** No such column on `checkout.orders` or `delivery.delivery_orders` (search: only `dispatch_attempts`, `0043_delivery_reassign.sql:9`). Pack-time dispatch is immediate (`checkout/handler.go:1800-1872`); the prep buffer only pads the offer ETA (`handler.go:1516-1519`). Also documented as a gap in `docs/dispatch-audit-report.md:79,116`.
- **GPS cadence — uniform 120 s everywhere (verified):**
  - JS: `HEARTBEAT_MS = 120_000` (`availability.ts:14`), only while `AppState === 'active'` (`:26`); immediate beat on re-activation (`:129-134`) and pre-action beats at the door (`refreshDeliveryHeartbeat`, `:80-88`; geofence refusal tolerance documented `:80-84`).
  - Android native: `DeliveryTrackingService.kt:125` — `HEARTBEAT_INTERVAL_SECONDS = 120L` foreground-service wake; the service "intentionally does not hold the location itself" (`:20`).
  - iOS: `deliveryBackgroundLocation.ts:23` — `HEARTBEAT_MS = 120_000` throttle on a `CoreLocation` watch with `distanceFilter: 0` (`:80-88`) so a stationary rider still beats; consent persisted (`:34-50`); only fires when backgrounded (`:71`).
  - **No active-leg boost (10–30 s while carrying an order) exists in any layer** — one conditional was the plan, none is implemented.
- **Drop photo proof at `AT_CUSTOMER` — MISSING.** No camera/photo in the delivery drop flow; device camera code exists only for face-KYC (`delivery/face/FaceGateScreen.tsx`), seller KYC (`RegistrationFormScreen.tsx`), and the pharma prescription flow (`PrescriptionCameraStep.tsx`). Searched `dropPhoto|photo|Camera` across `client/mobile/src`: no drop-proof capture/upload.
- **`ReallocateOrder` locking — BUILT.** `admin_repo.go:246-314`: conditional update `status in ('ASSIGNED','REJECTED') and not (excluded_rider_ids ? $2)` + rider-row capacity lock inside one transaction for the immediate path (269-280), zone stamping (289-294, 308-313). `CreateManualOrder` inserts pre-ACCEPTED with the rider's load incremented in-transaction (`repo.go:1100-1112`).
- **Valkey `GEOADD`/`GEOSEARCH` — MISSING** (0 matches in `server/gateway`). Rider position stays a plain JSON key per rider (`platform/cache/cache.go`, TTL 300 s; candidates = Postgres list + one GET per rider, handler.go:~1317-1344).
- **`client/web/Delivery app vite Reference./` — PRESENT.** A full Lovable/TanStack reference app with its own mocks (`mocks/zones.ts`, `mocks/orders.ts`, `mocks/trips.ts`, …) sits in-tree, referenced by the mobile design docs (`deliveryTokens.ts:20-22`). It is not wired into any build; it is a mock-bearing directory that will confuse audits (also flagged in `docs/dispatch-audit-report.md:232`).

---

## 4. Silent failures, hardcoded values, dead UI switches, preview mocks

| # | Where | What | Severity |
|---|---|---|---|
| 1 | `server/gateway/internal/delivery/zone_health.go:254-255` | `CODHandoverPending` hardcoded `true` — every zone health read reports a pending cash-handover ledger that does not exist | honest placeholder, misleading KPI |
| 2 | `server/gateway/internal/delivery/zone_health.go:133` | `KPTApproximate: true` always — KPT is `status_date − accepted_at` and wrong after the first status rewrite | documented limitation |
| 3 | `delivery/zones_admin.go:584-660` + `page.client.tsx:303-317` | **Dead UI switch:** Food/Mart/Pharmacy App toggles write columns no engine reads; their only effect is filtering this console's own list/map | dead switch |
| 4 | `delivery/handler.go:1522-1528` vs `repo.go:1124` | Auto-dispatch never stamps `delivery_orders.zone_id` → zone counters undercount every auto job; `zone_boundary_version` written only by the 0246 backfill | data-integrity gap |
| 5 | `delivery/payout.go:157-188` | Zone `manual_surge_amount_paisa` never reaches rider pay; `pricing_override_json` never reaches the customer fee | console switch has no money effect |
| 6 | `platform/cache` + `dispatch.go:220-222` | Rider "online" persists in Postgres after a force-quit; only the 300 s Valkey fix saves dispatch — no ghost-online DB sweep | ops risk |
| 7 | `acceptReject.tsx:28` / `IncomingOfferHost.tsx:23` | `DEFAULT_WINDOW_SECONDS = 45` / `OFFER_SECONDS = 30` local countdown fallbacks if the server payload omits `expiresAt` | hardcoded, mismatched (45 vs 30) |
| 8 | `delivery/handler.go` offer TTL | Offer window fixed `45 * time.Second` server-side (handler.go:1472/1911 equivalents — `h.offerWindow()` clamped 15-120 s per `WithOfferTTL`, handler.go:80) — not env-configurable per deployment | hardcoded |
| 9 | `delivery/handler.go:~1317` | Candidate pool silently capped at 200 riders per dispatch | silent truncation |
| 10 | `alerts/alerts.go:24-30` | Stale-order alert thresholds (3/5/10/5 min) hardcoded package vars | not configurable |
| 11 | `admin_repo.go:187-208` | `RushPrepBufferMins` returns 0 on any read error ("a data gap must never hold a dispatch") — documented, silent | silent-by-design |
| 12 | `availability.ts:30-32`, `deliveryBackgroundLocation.ts:75-77`, `IncomingOfferHost.tsx:67` | Heartbeat/offer-load failures swallowed (`catch {}` / `.catch(() => undefined)`) — correct for liveness, no telemetry | silent |
| 13 | `payout_repo.go:492-572` | Cancelled orders' `collected_amount_paisa` still sums into the rider's COD owed (zone COD sums do not exclude CANCELLED) | money-report bug |
| 14 | `docs/dispatch-audit-report.md` auto-dispatch error swallow | **FIXED since that report:** `checkout/handler.go:1840-1871` now records `STALE_AUTO_DISPATCH` via `autoDispatchFailed` (1874-1879) and resolves it (`resolveAutoDispatchAlert`, 1868-1870) — verified | fixed |
| 15 | `client/mobile/src/delivery/IncomingOfferHost.tsx:24-28, 98-103` + `data/delivery/*` | Preview-only simulated dispatch (8 s) gated by `isPreviewBuild()`; fixtures in `data/delivery/` (`offers.ts`, `rider.ts`, `route.ts`, `earnings.ts`, `kyc.ts`, `notifications.ts`, `calls.ts`, `previewController.ts`) — **never counted as BUILT paths**; preview Gateway swap is `features/delivery-partner/preview/previewGateway.ts` | preview mocks (isolated) |
| 16 | `client/web/Delivery app vite Reference./mocks/*` | Full mock-bearing reference app in-tree, not built or served | audit-confusing clutter |
| 17 | `zoneMapShared.ts:736-737`, `src/lib/config.ts:11-12,49-50`, `.env.example:22-25`, `page.client.tsx:958-960,1021,1048` | `pmtilesUrl`/`NEXT_PUBLIC_INDIA_PMTILES_URL` vestigial wiring after the MapLibre removal — the Leaflet map ignores the URL; without it the console silently renders the SVG grid fallback instead of Leaflet (conditional at :958) | dead config / silent fallback |
| 18 | `zones_admin.go:1611` | `var _ = context.Background` — dead line | cosmetic |

---

## 5. Design System Token Sheet (extracted; nothing invented)

### C.1 `client/web/platform` (Next.js + Tailwind v4, `src/styles.css`)

- **Theme architecture:** every token defined twice (`:root` light, `.dark` dark; `<html>` class set pre-paint) and registered in `@theme inline` (`styles.css:29-40, 42-122`). Tailwind v4 `@custom-variant dark` (:16). Fonts: IBM Plex Sans default (`--font-sans`, :43), IBM Plex Mono (`--font-mono`, :44), Figtree seller-only via `.font-seller` (:45-46, import :10), serif display for money statements `--font-display` (:47-49).
- **Brand anchor:** `--brand-blue: #1627e9` (:137) — "Faazio Blue defined once in docs/UI_DESIGN_SYSTEM.md §5". Page bg `#F6F8FB`, ink `#0F172A`, success `#059669`, warning `#D97706`, danger `#DC2626`; sector semantics MART blue / FOOD green / PHARMA coral (:18-26).
- **Token families registered:** background/foreground, card(+fg), popover, primary/secondary, interactive, muted(+fg), accent, destructive(+fg), success, warning, statement/statement-fg/muted/rule, border, input, ring, overlay, ink/ink-fg/ink-muted/ink-border, sidebar (5 vars), mart/food/pharma, chart-1..5, brand/brand-soft, info/info-soft, success-soft, warning-soft, nav/nav-foreground (:59-116). Radius scale `--radius-sm..4xl` derived from `--radius: 0.75rem` (:51-57, :127). Seller chrome metrics `--seller-nav-gap: 0.75rem`, `--seller-nav-h: 3.5rem` (:129-133). Motion: `--ease-entrance cubic-bezier(0.22,1,0.36,1)`, `--ease-move cubic-bezier(0.65,0,0.35,1)` (:118-121).
- **Component library:** Radix-based `src/components/ui/*` (button, dialog, sheet/vaul, tabs, switch, table, tooltip, sonner toasts, skeleton, …) + project primitives `src/components/patterns/*` (`PageHeader`, `SectionCard`, `DataState/EmptyState`, `FilterChip`, `KpiCard/KpiStrip`, `Pills/StatusPill`) and `src/components/admin/*` (`AdminAlertBell`, `ZoneBaseMap`, `ZoneLeafletFallback`, `SuperHubTabs`, `ScopePicker`). Numeric style: `tabular-nums` used on money/count figures (e.g. `text-4xl font-semibold tabular-nums` on the pickup-OTP digits, `app/seller/orders/page.client.tsx:377`; `.num` class :122). Icon library: `lucide-react` (`^0.575.0`, package.json:66). Status colours for the map legend come from `zoneMapShared.ts:15-27` (`ZONE_LIVE #10b981`, `ZONE_SOFT_LAUNCH #f59e0b`, `ZONE_PAUSED #94a3b8`, `ZONE_DRAFT #64748b`, `ZONE_ARCHIVED #f87171`, `SELECTED_LINE #22d3ee`, hotspots `#f59e0b`) — the only place raw map hexes live.

### C.2 `client/mobile` (React Native)

- **Colour source of truth:** `src/theme/brandTokens.ts` — four-role ramp per sub-app (`base/onBase/baseLift/deep/onDeep/pressed/tint/onTint`, :126-148): MART `base #FFC107 / deep #614902 / tint #FFFAE0`, PHARMA `#14B8A6 / #09443E / #E9FBF9`, FOOD `#F97316 / #622B05 / #FCE9D8` (:150-181); parent Faazio ramp `base #1627E9 (onBase #FFFFFF, 8.40:1), deep #08264E, pressed #051A35, tint #E8F1FC` (:191-200); semantics shared across all apps `success #15803D, danger #B91C1C, warning #854D0E, info #5B21B6, neutral #475569` + tints `#DCFCE7/#FEE2E2/#FEF3C7/#E0E7FF/#F1F5F9` (:215-230); neutrals `ink #0F172A, inkMuted #475569, inkSubtle #7C8CA1, border #E2E8F0, surfaceAlt #F1F5F9, surface #F8FAFC, card #FFFFFF` (:238-246); money always green `PRICE_COLOR #0A6B33` (:105). Contrast is machine-checked (`scripts/check-brand-contrast.mjs` re-derives ratios from this file, comment :43-46).
- **Delivery-specific layer:** `src/theme/deliveryTokens.ts` — `DELIVERY` projects the parent ramp onto card/ink/surface/semantic + geometry (:24-65); `DP_TYPE` scale (caption/body/label/title/display/micro/timer/code, weights 400-600 only, :77-89); `DP_TONE` fg+soft-bg pairs for pills/dots (:94-101).
- **Geometry/type primitives:** `src/theme/tokens.ts` — `RADIUS xs..pill` (:11-18), 44dp `TOUCH` (:24-27), `ICON sm/md/lg` (:29-33), `TYPE` dp scale with 11dp floor, weights ≤600 (:86-93), `SEARCH_FIELD` font-padding fix (:47-52), `ADD_CONTROL` shared add-pill (:69-73), `SHADOW_COLOR #000000` (:80). Spacing: `src/theme/spacing.ts` (`SPACE`, imported by deliveryTokens.ts:8). Responsive: `hs/vs/ms` from `src/utils/responsive.ts`.
- **Reusable components:** shared kit `src/components/shared/*` (Button, AppText/AppTextInput, SurfaceCard, SlideUpSheet, Skeleton, Screen, Checkbox, SelectDropdown, SwipeAction, OfflineToast, SubAppHeader, DocumentCapture, PinLocationPicker…) and the **delivery-partner design-system primitives** `src/components/shared/dp/*` (DPPage, DPButton, DPSectionCard, DPStatusPill, DPKeyValueRow/DPSeparator/DPData, DPKpi/DPStat, DPFilterChip/DPTabStrip, DPStates/DPEmptyState/DPSkeleton, DPTimer, DPRouteRail, DPBottomNav, DPMotion, DPPress — `index.ts` exports; tested in `dp/__tests__/dpPrimitives.test.tsx`). Cockpit (live shift) layer uses its own `src/delivery/theme/tokens.ts` (`COCKPIT`, `CT_RADIUS`, `CT_SHADOW`, `CT_TYPE`) consumed by `IncomingOfferHost`/`CountdownRing`/`SwipeAction`.
- **Light/dark:** the RN apps are single-appearance (light) by design — `useThemeMode` hook exists (`src/hooks/useThemeMode.ts`) and the web platform carries the full `.dark` layer; mobile screens read fixed token values (no per-screen dark variants found).
- **Icons:** `lucide-react-native` (used across offer host, registration, sellers shell, order screens).

---

## 6. Exact delta list

### Leave alone (already works — verified this pass)

1. `PackedOrdersAwaitingDispatch` sweeper + payment gate (`repo.go:1657-1700`, `handler.go:2029-2085`); `STALE_AUTO_DISPATCH` alert loop (`checkout/handler.go:1800-1879`).
2. Set-based `AdminZones` list (`zones_admin.go:918-1120`) and per-zone health counters (`zone_health.go`).
3. MapLibre/pmtiles/OSM-iframe removal (Leaflet-only console; OsmLeafletPinMap, StorePinPicker, ZoneBaseMap).
4. Dispatch scoring + Held-Karp route optimizer + Valkey leg cache with fail-closed Routes (`dispatch.go`).
5. Face gate end-to-end (`face.go`, handler routes, mobile `FaceGateScreen`/`faceGate.ts`).
6. Slot booking with advisory locks (`slots.go`).
7. Per-order payout ledger immutability + clamps (`payout_repo.go`); tips ledger separation.
8. Incentive accrual with unique-period guards, IST windows, pause/expire predicates (`overhaul.go`).
9. Daily-reject cap with timeout-vs-active separation (`overhaul.go:67-82,300-343`; `handler.go:1864-1899` vs `ExpireOffers` 1981-2016).
10. `ReallocateOrder` locking + manual assign flow (`admin_repo.go:246-314`).
11. Free-intent navigation (`navigateToStop.ts`, `TripMap.tsx`), seller-flavor maps-key stripping.
12. Pickup/customer OTP handover (`handover.go`, `repo.go` OTP columns, `verifyPickup`/`verifyOTP`).
13. Both design token systems (platform `styles.css`, mobile `brandTokens`/`tokens`/`deliveryTokens`/`dp/*`).

### Actually needs building/fixing (delta)

**P0 (money / data truth)**
1. Stamp `zone_id` (+ optionally `zone_boundary_version`) on auto-dispatch: set `Order.ZoneID` in `handler.go:1522-1528` (resolve via `delivery.zone_h3_cells` for the store/drop cell).
2. Exclude CANCELLED/RTO from rider COD-owed sums (`zone_health.go:405-410`, and the Pocket handover totals).
3. Zone manual surge → rider payout (`ComputeRiderPayout*` should add the zone's non-expired `manual_surge_amount_paisa`), and `pricing_override_json` → checkout fee, or remove both switches from the console.

**P1**
4. Cash-handover ledger: rider "hand in" request (unique `utr_ref` for UPI hand-ins), `zone_cash_head_*` as approver, admin approve/reject state machine, COD-only pause vs full block, `pending_cod` reservation at accept — replaces the hardcoded `CODHandoverPending=true`.
5. `unserved_h3_demand` writer in the `matched=false` branch (`zone_resolver.go:209-215`) + Valkey counter flush.
6. Zone resolver Valkey memo keyed by `boundary_version`.
7. Spillover engine: `spillover_enabled`/`spillover_wait_seconds`/`neighbor_zone_ids` consumed in `candidateRiders` (zone-locked pool with timed k-ring widening).
8. `dispatch_at` JIT hold on `checkout.orders` (prep-derived) consumed by `RetryAwaitingDispatch`.
9. Ghost-online DB sweep (flip `is_available=false` where the heartbeat mirror is older than N minutes and the rider has no open job) + optional `go_offline_after_drop`.
10. Dispatch × slots join (booked-hour riders prioritized / gated).
11. Order status-history table (or `packed_at` at minimum) so O2A/KPT/FM/LM stop approximating from `status_date` (`zone_health.go:36-41`).

**P2**
12. Offer-card leg split: persist the approach vs drop meters at dispatch and render both (fields computed at `handler.go:1502-1511`, currently collapsed at :1510).
13. Seller card: per-order prep presets writing `estimated_prep_mins`, explicit Ready state, rider ETA badge (new seller-scoped endpoint over the Valkey fix), item-level out-of-stock mute.
14. Drop photo proof at `AT_CUSTOMER` (optional capture keyed to the DROP stop).
15. GPS active-leg cadence: 30 s while carrying an accepted order in all three layers (`availability.ts:14`, `DeliveryTrackingService.kt:125`, `deliveryBackgroundLocation.ts:23`).
16. ZONE-TARGET incentive rules (zone/district column on `delivery.incentive_rules` + console UI + `accrueIncentivesTx` filter).
17. Admin "clear cooldown" affordance (explicit null-clear in `SetRiderControls`, overhaul.go:570-577).
18. Label de-clutter on the zones map: hide zone labels whose text equals a parent district name (placeholder zones) and collapse sibling-zone labels below a screen-distance threshold (`zoneMapShared.ts:561-610`, `ZoneLeafletFallback.tsx:645-683`).

**P3 (scale-out / hygiene)**
19. Valkey `GEOADD`/`GEOSEARCH` candidate pool once the 200-cap Postgres scan binds.
20. Cell-pair road-distance cache (H3-keyed) on top of the existing coordinate-pair leg cache.
21. Delete/adopt the vestigial `pmtilesUrl`/`NEXT_PUBLIC_INDIA_PMTILES_URL` wiring and the in-tree `client/web/Delivery app vite Reference./` mock app.

**Assumptions/scope:** production surfaces audited = `server/gateway`, `server/supabase/migrations`, `client/web/platform`, `client/mobile` (+ native `android/app/src/main/java/com/faazio`). `client/web/landingpage`, `data/` fixtures and the vite reference app are demo/reference and excluded from BUILT claims. Nothing was modified: every tool use in this audit was read-only.
