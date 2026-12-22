# Delivery Money, KYC, Shifts & Incentives — Read-Only Audit

Read-only audit of five modules that this run did **not** modify, plus the full Google Maps
call-site inventory. Every status is drawn from the current tree; line numbers are cited where
verified. Nothing in this file was inferred from a comment alone — a comment that contradicts the
code is called out.

Companion audit: `docs/faazio-delivery-full-audit.md`, `docs/dispatch-audit-report.md`.

## Status table

| # | Module | Status | One-line truth |
|---|---|---|---|
| C1 | COD cash-in-hand limits (`PocketScreen` + backend) | **PARTIAL** | Cash is summed, never capped, never reserved, never deposited. |
| C2 | Weekly payouts (`PayoutScreen` + backend) | **PARTIAL** | Per-order earnings are real; there is no weekly batch, no cut-off, no COD netting, no payout rail. |
| C3 | Shift slots (`slots.go` + mobile/admin UI) | **PARTIAL** | IST-correct booking with a race guard, but global per rider, never zone-linked, never read by dispatch. |
| C4 | Face selfie / KYC (`face.go` + mobile/admin UI) | **LIVE & SOLID (with caveats)** | On-device embeddings + server thresholds + pgvector; no paid third-party API; liveness score is client-reported. |
| C5 | Daily target bonuses & incentives | **PARTIAL** | DAILY/WEEKLY order-count and referral bonuses are computed from delivered stops and idempotent; no zone targeting, no minimum guarantee, no weather/streak bonus. |
| C6 | Google Maps / Places / Routes inventory | **MOSTLY FREE, ONE PAID SKU CLASS** | Two server Routes clients (Essentials), free deep-links and Leaflet; mobile `react-native-maps` loads remain unbeaconed. |

---

## C1. COD cash-in-hand limits — PARTIAL

**Atomic cash-in-hand update on COD delivery?** Yes, inside one transaction.
`delivery/payout_repo.go:542-547` (`markPaymentReceived`) updates `payment_received`,
`payment_received_at`, `collected_mode` and `collected_amount_paisa` in the handler transaction, and
`handler.go:2392` (`markPaymentReceived`) is the only writer. The DROP stop cannot be completed
before it (`UpdateStop` gate, 0077 — comment at `handler.go:2390-2391`).

**Hard/soft max-cash limit in auto-dispatch AND manual assign?** **MISSING.** A repo-wide search of
`server/gateway/internal/delivery` for `cod_limit`, `codCap`, `cod_cap`, `cash_in_hand`, `cashLimit`
returns **0 hits**. Neither the auto-dispatch candidate pool
(`dispatch_zone.go:295-372`, `candidateRidersForZones`) nor the manual allocation path
(`admin_repo.go:252` `ReallocateOrder`, `admin_repo.go:310` `CreateManualOrder`) reads any cash
figure. So there is no "pause COD only" behaviour and no "block all offers" behaviour: the lever
does not exist.

**In-flight `pending_cod_paisa` reservation at accept?** **MISSING.** No `pending_cod` / `pendingCod`
anywhere in `server/gateway`. A rider's COD exposure grows monotonically until the cash is physically
handed over; nothing reserves cash for an order that is still being carried.

**Deposit / UPI settlement (`utr_ref` uniqueness) and `zone_cash_head_*` handover state machine?**
**BROKEN by absence.** No `utr_ref` column, no `delivery.cod_cash_deposits` table, no
approve/reject state machine, no audit ledger rows for a cash handover. What exists is decorative:

- `delivery.zones.zone_cash_head_id/_name/_phone/_upi` are written and projected by the zone console
  (`zones_admin.go:853-854` projection, `:1603-1612` controls PATCH) and read by nothing else.
- The zone health board answers `codHandoverLedgerPending: true` **unconditionally**, with the comment
  stating exactly why: `zone_health.go:254-255` — *"No cash-handover ledger exists yet, so every rupee
  above is collected, not settled."* The field is pinned by `zone_health_test.go:259-261`.

**What the two COD figures actually are (they disagree):**

- `delivery/payout_repo.go:395-417` (`PayoutSummary`) sums `checkout.orders` where
  `d.payment_required AND d.payment_received` → **lifetime** `codCollectedPaisa`, surfaced at
  `payout_handler.go:55-59, 86` and rendered by `PocketScreen`.
- `delivery/zone_health.go:405-410` sums `delivery.delivery_orders.collected_amount_paisa` where
  `payment_mode = 'COD_CASH' AND collected_amount_paisa > 0`, scoped to the rider's zone → a
  **per-zone, cash-only** figure. `PocketScreen` and the zone health board therefore never show the
  same number, and UPI-collected COD is invisible to the zone board.

**Hardcoded limits / mocks / dead buttons:** no numeric limit is hardcoded (there is none at all);
`codHandoverLedgerPending` is the hardcoded value; `PocketScreen.tsx:71-89` renders
`paidPaisa + pendingPaisa` as "delivery earnings" beside the raw COD sum with no deposit action, so
the cash tile is read-only by construction (no dead button — there is no button).

**P0** — a rider can hold unbounded collected cash and no ledger can prove a handover.

---

## C2. Weekly payouts — PARTIAL

**Earnings credit on order completion?** Yes, server-side and snapshotted. `delivery_orders` carries
`payout_amount_paisa` plus the 0258 snapshot columns `surge_amount_paisa` /
`surge_expires_at` (migration `0258_delivery_dispatch_upgrades.sql:51-56`), written at insert
(`repo.go:1122-1128`, `manual` re-allocation `admin_repo.go:285-289`) and read back with the job
(`repo.go:1724-1727`). Manual zone surge is applied through `applyZoneSurge`
(`dispatch_zone.go:428-436`), which mutates `p.SurgePaisa` and `p.TotalPaisa` in one place.

**Note on double counting (asked explicitly):** customer surge and manual zone surge are *separate*
legs. The customer-billed surge travels as a pass-through (`ComputeRiderPayoutWithSurge`), while the
zone's manual surge arrives via `applyZoneSurge`. They are not the same column, so no double count
was found — but the two are added into `p.SurgePaisa` together, so the payout row shows one combined
surge with `SurgeReason` joined by `joinReason(..., "zone_surge")`. Reconciliation relies on that
reason string.

**Weekly batch, `Asia/Kolkata` cut-off, `payout_batch_id` immutability, `max(0, earnings − held_cod)`
netting?** **MISSING.** A repo-wide search of `server/gateway/internal/delivery` for `payout_batch`,
`weekly`/`Weekly` finds only `WEEKLY_ORDERS` in the incentive window
(`overhaul.go:85-93`) — never a payout table. There is no batch id, no cut-off timestamp, no netting
clamp, and therefore no immutability question to answer. `PayoutSummary` (`payout_repo.go:395-417`)
is a lifetime sum, so "pending" means "everything not yet marked paid", not "this week's run".

**Razorpay / Cashfree / manual payout flows:** manual only. 0077 removed Razorpay Route settlement
and replaced it with ledger entries; the admin "Mark as paid" path is
`payout_handler.go` + `payout_repo.go` (partial `paid_amount_paisa` accumulation is exposed on the
rider contract at `GatewayClient.ts:788-806`). No PSP API call exists in the payout path.

**Bank/UPI validation, masking, role checks, TDS/fees, failed-payout rollback, idempotency keys:**
- UPI QR is rider-uploaded and stored (`updateUPIQR` at `handler.go:123`); the delivery UPI QR for
  COD collection is an `app_config` row (`authz.go` `appConfig.manage`, `PUT /app-config/delivery-upi-qr`).
- Bank account masking exists on the rider model (`models.go:291-295` `BankAccount`, `DlNumberMasked`).
- Failed-payout rollback: **not applicable** today (no rail to fail); a manual partial payment is a
  positive accumulation, so there is no inverse operation to roll back.
- Idempotency keys: none on the payout mark-paid path (the idempotency helper
  `cache.AcquireLock` is wired to checkout, not to payouts — see `dispatch-audit-report.md:91`).
- TDS/fees: computed on the **customer invoice** (`checkout.orders` tds/tcs fields, `GatewayClient.ts:764-785`),
  not on the rider payout.

**P0** — money owed to a rider has no settlement cycle and no COD netting.

---

## C3. Shift slots — PARTIAL

**Linked to the 308 real TN/PY town zones or legacy district IDs?** Neither. `slots.go` never reads
`delivery.zones` or `zone_id`: `slotAvailability` (`slots.go:170-174`) and `bookSlots`
(`slots.go:230-251`) touch only `delivery.rider_slot_bookings`, keyed by
`(rider_id, slot_date, slot_hour)`. Booking is global per rider.

**Does auto-dispatch enforce or prefer booked-slot riders?** **No — slots are disconnected.** The
zone-scoped pool (`dispatch_zone.go:295-372`) filters on `delivery_boys.zone_id`,
`PendingOfferRiderIDs`, `PausedOfferRiderIDs` and the Valkey heartbeat; it never consults
`rider_slot_bookings`. A rider with no booked slot is dispatched exactly like one who booked.

**Timezone:** correct. `slots.go:60-65` builds the 3-day window from `istNow(now)`
(`slotDaysAhead = 2` at `:18`), hours are `06:00–23:00` IST (`:16-17`), validation rejects an
out-of-window date/hour (`:133-136`), and remaining hours of today are dropped (`:196-197`).
`overhaul.go:19` defines the same fixed IST zone, so slot windows and incentive windows agree.

**Double-booking race:** guarded. `bookSlots` takes `pg_advisory_xact_lock(hashtext('delivery-slot:DATE:HOUR'))`
per requested slot (`:230-234`), re-counts inside the lock (`:237-241`) and inserts with
`on conflict do nothing` (`:248-251`). Capacity is enforced under that lock.

**Ghost-online sweep / `go_offline_after_drop`:** **MISSING** as a slot feature. Presence is dropped
by heuristics elsewhere: the Valkey heartbeat key expires 300 s after the last ping
(`cache.go:647`, `TTLDeliveryRiderLocation`), and the online mirror is throttled to one write per
2 minutes (`cache.go:657-659`, `handler.go:1182`). There is no `go_offline_after_drop` and no DB
sweep that flips `is_available=false` for a rider whose app was force-quit (`faazio-delivery-full-audit.md:223`).

**Hardcoded slot times:** yes — `06:00–23:00` and "3 days" are package constants
(`slots.go:16-18`), not per-zone or per-state configuration. A TN/PY night-shift or a 24-hour hub
cannot be expressed without a redeploy.

**P1** — dispatch ignores the roster the rider booked, so the slot board is informational.

---

## C4. Face selfie / KYC — LIVE & SOLID (with three caveats)

**Real comparison, third-party API, or mocked?** Real, and the comparison is **local**. The device
runs the bundled 192-d MobileFaceNet (`client/mobile/src/delivery/face/assets/mobilefacenet.tflite`,
`src/delivery/face/embedding.ts`) and posts **vectors, never images**. The gateway owns the comparison
and every threshold as a server constant (`face.go:21-51`):

- `FaceEmbeddingDim = 192` (`:21`), `FaceMatchThreshold = 0.72` (`:27`)
- `FaceHardFailThreshold = 0.55` (`:34`), `FaceAnchorRefreshThreshold = 0.85` (`:38`)
- `FaceDuplicateThreshold = 0.82` (`:40`), `FaceLivenessThreshold = 0.80` (`:43`)
- `FaceRetrySoftMax = 2` (`:46`), `FaceRetryWindow = 3m` (`:48`)

No paid third-party face API is called anywhere: the only outbound HTTP in the delivery package goes
to Google Routes and to Exotel/100ms for calls (`call_provider.go:145, 248`; `dispatch.go:149`).
**Per-call cost: ₹0** for face verification.

**Trigger cadence:** signup enrolment (`RegisterFace`, `face.go:432`), shift-start and a random
mid-shift check — the gate reasons stored in `delivery_boys.face_check_reason` are
`SHIFT_START` and `RANDOM_MID_SHIFT` (`face.go:80-81`), with `face_check_required` driving the
`FACE_CHECK_REQUIRED` 403 (`face.go:77`, read at `:323`, set at `:806`).

**Mismatch handling:** not an auto-ban. A borderline miss walks a fair ladder — two free retries in a
3-minute window, the third consecutive miss lands the penalty (`face.go:46-48`, `:654-660`); a
liveness failure or a similarity below 0.55 is an immediate hard fail (`:620-622`); the penalty is a
blackmark whose health delta can block offers for 24 h and restrict incentives for 7 days
(`overhaul.go:46-57`, `models.go:178-191`). A Super Admin can reset the enrolment
(`face.go:803-807`, clearing `face_embedding_anchor`, `face_registered_at`, `face_verified_at`).

**Storage privacy and retention:** embeddings only, no photographs — `RegisterFace` stores vectors
(`face.go:432-480`) and the duplicate check is a pgvector cosine query
(`:478-480`). Enrolment alone never satisfies the shift gate: *"It never stamps `face_verified_at`:
only a real passing /verify may"* (`face.go:429-430`, stamp at `:704-707`).

**Caveats (all P1):**
1. **Liveness is a client-reported score.** `livenessScore` is a request field
   (`face.go:154, 164`) compared to `FaceLivenessThreshold` (`:620`). A device that fabricates a high
   score plus a lifted embedding is indistinguishable from a live capture. There is no server-side
   passive liveness and no signed capture attestation.
2. **`RegisterFace` does not enforce the liveness floor** the way `/verify` does (`face.go:432-480`),
   so an enrolment frame below 0.80 can still register a template.
3. **No retention job** for `delivery.rider_face_embeddings` / the attempt log; rows live until an
   admin reset.

**Does dispatch block an unverified/expired/rejected face?** It blocks on the *flag*, not on the
verification age: the 403 `FACE_CHECK_REQUIRED` gate keys off `face_check_required` and
`face_check_reason` (`face.go:320-324`), and the blackmark block/restrict columns carry the
consequence. There is no "KYC expired after N days" rule and no blocking on a `REJECTED` document
state.

---

## C5. Daily target bonuses & incentives — PARTIAL

**What exists (and is genuinely computed):** `delivery.rider_incentives` accrual with three rule
metrics only — `validIncentiveMetric` accepts `DAILY_ORDERS`, `WEEKLY_ORDERS`, `REFERRALS`
(`overhaul.go:623-625`).

- Accrual runs **inside the delivery completion transaction** (`overhaul.go:743-747`), so a rollback
  cannot leave a phantom bonus.
- The achieved count is a real query over **delivered stops**
  (`overhaul.go:725-729`: `count(*) from delivery.delivery_stops s join delivery.delivery_orders o …`).
- Idempotency is a unique `(rider_id, rule_id, period_start)` with
  `on conflict … do nothing` (`overhaul.go:745, 792-796`), so a retried completion never pays twice.
- Day boundaries are **IST**: `incentiveWindow` uses the fixed IST zone (`overhaul.go:19, 84-97`);
  DAILY = IST day, WEEKLY = Monday 00:00 IST + 7 days, pinned by
  `overhaul_rules_test.go:85-98`.
- Referral bonuses qualify once per referee delivery and are idempotent the same way
  (`overhaul.go:803-844`, referral window at `:833-840`).
- Incentive-restricted riders accrue nothing: the health-blackmark restriction is read before
  accrual (`overhaul.go:748-755`, `:481-483`; `models.go:190` `IncentiveRestrictionDays = 7`).

**What is missing:**
- **No per-zone targeting.** `delivery.incentive_rules` has no zone column — the insert names
  `(rule_id, title, metric, threshold, bonus_paisa, active, valid_from, valid_to, created_by)`
  (`overhaul.go:660-662`), and the read/update statements mirror it (`:589-591`, `:700-702`). Every
  rule is global; a district cannot run its own target.
- **No Minimum Guarantee**, no streak bonus, no peak-hour bonus, no rain bonus. "Bonus" exists only
  as a flat `bonus_paisa` on a count threshold.
- **Super Admin configurability without redeploy is partial:** the thresholds are DB rows and the
  admin routes exist (`POST /admin/delivery/incentive-rules`, `PUT …/{ruleId}`,
  `GET /admin/delivery/incentive-rules` — `handler.go:220-222`), so a threshold edit needs no
  deploy, but *which* metrics exist is compiled in (`overhaul.go:623-625`), and the rider-facing
  progress list is read-only (`GET /delivery/me/incentives`).
- **No payout rail for an accrued incentive.** Rows sit at `status = 'ACCRUED'`
  (`overhaul.go:794`); nothing settles them.

**Speed-linked delivery countdown bonuses: zero.** A search of the delivery package for
`speed`/`countdown` finds only `sellerETASpeedMetersSec = 5.0` (`seller_eta.go:24`), the
`StraightLineMatrix` comment (`dispatch.go:31-33`) and the offer-accept countdown ring — no
incentive or payout query reads a delivery duration or a countdown. Confirmed clean.

**Note on the rider-facing contract:** `IncentiveProgress` exposes `Metric`, `Threshold`, `Current`,
`Achieved`, `Accrued`, `Status` (`overhaul.go:878-882`), so the app shows a computed `Current`, not
a hardcoded number.

---

## C6. Complete Google Maps / Navigation / Routes / Places inventory

| Call site | Surface | Billable SKU | Wrapped? |
|---|---|---|---|
| `server/gateway/internal/delivery/dispatch.go:148-155` (`routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix`, `travelMode: DRIVE`, `routingPreference: TRAFFIC_UNAWARE`) | Gateway dispatch | `compute_route_matrix_essentials_india` — Essentials element | **Yes** — `Tracker.RecordCall`/`RecordCacheHit` through `WithMapsUsage` (`router.go:175-176`, `dispatch.go:65-73, 138-140, 164-205`) |
| `server/gateway/internal/geo/routes.go:262-289` (`routes.googleapis.com/directions/v2:computeRoutes`, `DRIVE`, `TRAFFIC_UNAWARE`, `SHORTER_DISTANCE`) | Gateway checkout quote | `compute_routes_essentials_india` — Essentials request | **Yes** — `RoutesProvider.WithMapsUsage` (`router.go:258-259`; `routes.go:190-229`) |
| `client/mobile/src/features/delivery-partner/components/navigateToStop.ts:23-31, 39` | Rider app | ₹0 `external_deeplink_nav` (`googlenavigation:q=…&mode=l`) | **Yes** — beacon `POST /api/v1/telemetry/maps-usage` |
| `client/mobile/src/delivery/components/TripMap.tsx:24-40` | Rider app trip map | ₹0 `external_deeplink_nav` (`google.navigation:q=…&mode=l`, web fallback) | **Yes** (added in this run) |
| `react-native-maps` `MapView` mounts: `features/auth/LocationScreen.tsx`, `delivery-partner/components/{DeliveryMap,LiveZoneCard}.tsx`, `delivery/screens/ZoneMapScreen.tsx`, `seller-onboarding/SellerLocationPicker.tsx`, `components/shared/PinLocationPicker.tsx`, `delivery/components/TripMap.tsx` | Customer + rider apps | Android **Dynamic Maps map-load** per mount; iOS Apple Maps (free) | **No** — not beaconed (P1 gap) |
| `client/mobile/android/app/src/main/res/values/google_maps_api_key.xml` (+ per-flavour copies) | Android build | Supplies the key for the embedded Google Maps SDK — the only reason Dynamic Maps can bill | N/A |
| `client/mobile/src/features/cart/payment/PaymentCallbackScreen.tsx`, `src/services/paymentReconciliation.ts` | Customer app | Text/URL handling only — no Maps SDK call | N/A |
| `client/web/platform` Leaflet + OSM/Esri tiles (`src/components/admin/ZoneLeafletFallback.tsx`, `src/components/admin/zoneMapShared.ts`) | Super Admin console | ₹0 (no Google bill) | N/A |
| `client/web/landingpage/src/lib/google-maps.ts` (Places Autocomplete via `VITE_GOOGLE_MAPS_API_KEY`) | Public landing page seller picker | Places Autocomplete / Dynamic Maps on a **separate client key** | **No** — not wrapped (P2) |
| `scripts/gen-district-seed.mjs:101` (`maps.googleapis.com/maps/api/geocode/json`) | Build-time seed script | Geocoding on a build key | **No** (offline script, P2) |
| `server/gateway/cmd/seed-zones`, `cmd/dbcheck`, `internal/alerts` | — | No Maps call | N/A |

**`TWO_WHEELER` (Enterprise) — sent by anything?** **No.** Both server clients hardcode
`travelMode: "DRIVE"` (`dispatch.go:145`, `routes.go:274`). The classifier that would bill
`TWO_WHEELER`, tolls or a large vehicle as Enterprise is `mapsbilling/classifyRoute`
(`mapsbilling/pricing.go:202-216`) and is unit-tested (`pricing_test.go:105-119`), but no production
caller passes those flags. Note that `navigateToStop.ts:39` and `TripMap.tsx` send `mode=l`
(two-wheeler) to the **external Google Maps app** — that is a ₹0 deep link and does not affect the
Routes SKU.

**`TRAFFIC_AWARE` / `TRAFFIC_AWARE_OPTIMAL` (Pro) — sent by anything?** **No.** Both clients set
`TRAFFIC_UNAWARE` (`dispatch.go:146`, `routes.go:275`), and `RouteFlags{TrafficAware:false}` is
passed to the classifier (`dispatch.go:156-159`, `routes.go:205-208`). Every billable call therefore
lands on the Essentials tier.

**Paid mobile SDK vs free deep-links / Leaflet:** the mobile apps **do** embed react-native-maps
(Android → Google Maps SDK → Dynamic Maps map loads). Every other mobile map affordance is either the
free external app deep link or Leaflet/OSM on the portal. No Navigation SDK
(`nav_request_india`) is present in the app bundle — no `google.maps.navigation`/Navigation SDK
dependency appears anywhere.

**Are all billable call sites wrapped?** Yes for the two server Routes clients, and yes for the
external deep-link taps. Not wrapped: mobile Dynamic Maps loads (P1), the landing-page Places key
(P2) and the build-time geocode script (P2).

**Env vars:** `GOOGLE_ROUTES_API_KEY` with `GOOGLE_MAPS_API_KEY` as the fallback —
`config.go:151` `envFirst("GOOGLE_ROUTES_API_KEY", "GOOGLE_MAPS_API_KEY")`. One key feeds both
server clients (`router.go:176, 258`). The mobile Maps SDK key is a separate Android resource
(`google_maps_api_key.xml`), and the landing page uses its own `VITE_GOOGLE_MAPS_API_KEY`.

---

## Gaps ranked

### P0 (money / security / data truth)
1. **COD cash has no ceiling, no reservation and no ledger.** `payout_repo.go:395-417` is a lifetime
   sum; `zone_health.go:254-255` admits there is no handover ledger; `zone_cash_head_*` is decorative.
   Minimal fix: `delivery.cod_cash_deposits` (rider, amount, `utr_ref` unique, mode, approver) +
   per-rider cap on `delivery_boys`, checked in `candidateRidersForZones` (`dispatch_zone.go:295`) and
   `ReallocateOrder` (`admin_repo.go:252`), plus a `pending_cod_paisa` reservation at accept.
2. **No weekly payout batch, cut-off or COD netting.** Minimal fix: `delivery.payout_batches`
   (rider, week start in `Asia/Kolkata`, `payout_batch_id` immutable once written, `gross_paisa`,
   `held_cod_paisa`, `net_paisa = greatest(0, gross - held_cod)`) and a Monday 00:00 IST cut-off job.
3. **Accrued incentives are never paid out.** `overhaul.go:794` leaves rows at `ACCRUED`. Minimal
   fix: include `rider_incentives(ACCRUED)` in the weekly batch gross and flip them to `PAID` in the
   same transaction with that batch id (idempotent on the batch id).

### P1 (core workflow)
4. **Slots are zone-blind and ignored by dispatch.** Add `zone_id` to `delivery.rider_slot_bookings`,
   widen the advisory lock key to `(zone, date, hour)`, and prefer (or require) a booked rider in
   `candidateRidersForZones` (`dispatch_zone.go:295-372`).
5. **Mobile Dynamic Maps loads are unbilled in the console.** Emit `dynamic_maps_india` beacons on
   `MapView` mount (customer app especially), which the gateway already accepts
   (`handler.go:430-436` `clientSKUs`).
6. **Face liveness is client-reported.** `face.go:154, 164, 620`. Minimal fix: a server-side
   liveness model or a device-attested, signed capture (Play Integrity / App Attest) bound to the
   nonce; and enforce `FaceLivenessThreshold` in `RegisterFace` (`face.go:432`).
7. **Incentive rules are global.** Add a nullable `zone_id` to `delivery.incentive_rules`
   (`overhaul.go:660-662`) and filter the accrual read (`:757-758`) by the rider's zone.
8. **No ghost-online sweep.** A force-quit leaves `delivery_boys.is_available = true` in Postgres;
   only the 300 s Valkey heartbeat hides the rider. Minimal fix: a sweeper that flips
   `is_available = false` when the heartbeat key is absent past `TTLDeliveryRiderLocation`.

### P2 (polish)
9. `PocketScreen` and the zone board report different COD totals (lifetime vs per-zone cash-only) —
   show one figure and label the other.
10. Landing-page Places calls (`landingpage/src/lib/google-maps.ts`) are unmetered by the console.
11. The build-time geocode script (`scripts/gen-district-seed.mjs:101`) uses a Google key outside any
    budget guard.
12. Slot hours (`06:00–23:00`) and the 3-day window are constants (`slots.go:16-18`); a 24-hour hub
    needs a redeploy.

## Minimal fix list (ordered)

1. `delivery.cod_cash_deposits` + cap + `pending_cod_paisa` reservation; surface headroom in
   `PocketScreen`.
2. `delivery.payout_batches` with a Monday 00:00 IST cut-off, immutable batch id and COD netting;
   accrue-to-paid transition for incentives in the same transaction.
3. `zone_id` on `rider_slot_bookings` + book-by-zone + dispatch preference.
4. `dynamic_maps_india` beacons on mobile `MapView` mounts.
5. Server-side (or attested) liveness, enforced at enrolment too.
6. `zone_id` on `incentive_rules` and a Minimum Guarantee metric.
7. Ghost-online DB sweep on a missing heartbeat key.
8. Wrap the landing-page Places calls and the seed geocode script.

## Read-only confirmation

Not modified by this audit: `client/mobile/src/delivery/screens/PocketScreen.tsx`,
`client/mobile/src/features/delivery-partner/screens/PayoutScreen.tsx`,
`server/gateway/internal/delivery/slots.go`, `server/gateway/internal/delivery/face.go`, and every
daily-target / incentive / referral file (`server/gateway/internal/delivery/overhaul.go`, the
`delivery.incentive_rules` and `delivery.rider_incentives` SQL, referral qualification) — plus the
migrations they depend on. All edits in this run were confined to the Maps billing/authz wiring, the
seller ETA and item-mute surfaces, the drop-photo flow, the rider external-navigation contract and
this document.



## Verification record (this run)

No shell in this chat, so every command ran on GitHub Actions, on commit `6552fa5`
(`fix/osm-leaflet-maps`):

| Gate | Result |
|---|---|
| `types` (`make gen-types`, capabilities generated file in sync) | **pass** |
| `backend` (migrations 0001–0258, `make verify-db`, `make test-backend`: go build, vet, `go test ./...`, importlint) | **pass** |
| `test` (Server Gateway: build, vet, Postgres + Valkey services, full `go test`, importlint, `TestAdminRouteCapabilityCoverage`) | **pass** |
| `backend race/retry gate` (`go test -race` on checkout/delivery/cartstock/rewards/tax) | **pass** |
| `frontend` (mobile `ts:check` + `check:boundaries` + jest, portal `tsc --noEmit` + vitest + `next build`) | **pass** |
| `landing page` (bun typecheck, theme, vitest, build) | **pass** |
| `e2e` (playwright against the throwaway stack) | **pass** |
| `Workers Builds: faazio-portal` (Cloudflare) | **fail — pre-existing**: it fails identically on `e63a1a6`, the commit before this work |

Fixes found by the gate and applied:

1. `internal/mapsbilling/handler.go` was missing the `context` import (build error).
2. `internal/delivery/seller_eta.go` redefined `haversineMeters` (duplicate with `dispatch.go`).
3. `internal/delivery/rider_cooldown.go` used `http.Status*` without importing `net/http`.
4. `internal/delivery/handler.go:1193` dereferenced the float64 heartbeat fields (`*hb.Latitude`).
5. `tools/importlint` rejected delivery → mapsbilling as a sibling import; `mapsbilling` is now a
   documented `special` context (the one cost-tracking adapter every context reports calls to).
6. `internal/mapsbilling/pricing_test.go`: the 5,000,001 case never asserted its USD (a zero
   `wantUSD` was read as "must be free"), and the two-wheeler case expected a Routes SKU while the
   table was classified with the matrix classifier.
7. `client/web/platform` `ZoneLeafletFallback.tsx:370` called `.blur()` on a Leaflet `Element`.
8. `PickupOtpSheet`'s new bag-sealed confirmation broke two existing tests — both now tick it.

## Remaining manual steps

1. Apply `server/supabase/migrations/0257_maps_billing.sql` and
   `0258_delivery_dispatch_upgrades.sql` to the live database (they are additive and idempotent).
2. Set the gateway env var `GOOGLE_ROUTES_API_KEY` (or `GOOGLE_MAPS_API_KEY`, the fallback read at
   `config.go:151`) and the Android Maps SDK key in `google_maps_api_key.xml`.
3. Confirm the Cloud billing account is an India billing account, so the India SKU price list seeded
   by 0257 is the one Google actually charges.
4. Open `/admin/costs/maps` after a day of traffic and check the retry/double-dispatch watch list
   (`Top orders`), the free-cap burn bars and the Enterprise alert.
5. Check the Cloudflare `faazio-portal` Workers build, which is red independently of this work.

## Local verification record (2026-12-21)

Fixes applied on the developer machine (not yet pushed):

1. `client/mobile/src/services/deliveryBackgroundLocation.ts`: iOS background watch uses
   `distanceFilter: 0` (coarse continuous fixes) so the heartbeat keeps firing while the rider waits
   at a shop and the 5-min Valkey key cannot lapse; header now states 7 s active / 120 s idle.
2. `server/gateway/internal/geo/routes.go`: `BillingMonth` now reuses `mapsbilling.BillingMonth`
   (America/Los_Angeles), so the Routes hard-stop counter resets at Google's real free-tier reset
   instead of IST midnight; `RoutesIST` still buckets the daily usage trail. `routes_test.go`
   assertion updated from IST to the Pacific reset boundary.
3. `server/gateway/internal/mapsbilling/handler.go`: `beacon` validates every event (including
   order ownership) before recording any, so a rejected batch records nothing.
4. Stale (>60 s) / coarse (>100 m) GPS `--`: the offer leg split is server total + straight-line
   geometry and neither offer surface reads rider GPS, so there is no GPS value on which to apply
   it; left unchanged rather than adding a dead helper.

Checks run locally:

| Check | Result |
|---|---|
| `GOTOOLCHAIN=go1.24.0 go build ./... && go vet ./...` (server/gateway) | pass |
| `go test -count=1 -p 1 ./internal/mapsbilling/... ./internal/checkout/... ./internal/delivery/... ./internal/geo/... ./internal/alerts/... ./internal/platform/config/...` | pass (`alerts` has no test files) |
| `client/mobile`: `npx tsc --noEmit -p tsconfig.json` | pass |
| `client/web/platform`: `npx tsc --noEmit -p tsconfig.json` | pass |
| Not run: `next build`, `cmd/dbcheck` / DB-backed tests (no `TEST_DATABASE_URL`), mobile jest | not verified |


## Wave 2A implementation record (2026-12-22)

Scope: `MK-01`..`MK-04`, `MK-07`, `MK-08` (P0 rider money, COD cash, reversal propagation,
deposit/handover, manual payout batches). Evidence class: `VERIFIED_STATIC` unless noted.

- **MK-01 — `PayoutSummary` cash truth**: `server/gateway/internal/delivery/payout_repo.go:395`
  and `payout_money.go` (`riderHeldCOD`) count only `collected_mode='CASH'`, deduplicated per
  customer order, minus `COD_REVERSAL` adjustments, approved deposits and PAID-batch netting.
  Implementation class: `REAL_AND_PERSISTED`.
- **MK-02 — `COD_REVERSAL` propagation**: `server/gateway/internal/checkout/cancel.go:175`
  (`ReverseCODPayment`) runs in one transaction, voids linked non-PAID `delivery.delivery_payouts`
  rows (`status='VOIDED'`, `voided_at`, `void_reason`, `reversal_order_id`), and cancels accrued
  order-count bonuses that fall below threshold. `overhaul.go` `countPeriodEvents` excludes
  reversed orders. Implementation class: `REAL_AND_PERSISTED`.
- **MK-03 — COD cash cap**: `delivery.payout_settings.max_cod_cash_paisa` (global) plus
  `delivery.zones.max_cod_cash_paisa` (override) via migration
  `server/supabase/migrations/0263_wave2a_rider_money.sql`. Enforced at dispatch
  (`handler.go` `filterCodEligible`, `COD_CASH` only), accept under rider row lock
  (`repo.go` `AcceptOrder`) and manual allocation (`admin_handler.go` `allocateOrder`, Super Admin
  `codCapOverride` + audited reason). 80%/100% push levels stored on
  `delivery.delivery_boys.cod_cap_notified_level`. Implementation class: `REAL_AND_PERSISTED`.
- **MK-04 — COD deposit/handover ledger**: `delivery.cod_deposits` (UNIQUE `utr_ref`,
  `CHECK amount_paisa > 0`, `PENDING|APPROVED|REJECTED`) + `delivery.cod_deposit_events`;
  endpoints `/delivery/cod/summary`, `/delivery/cod/deposits`, admin
  `/admin/delivery/cod-deposits/{id}/{approve|reject}` with district scoping, R2 proof key
  (`cod-proof/*`) presign, rider push on review. Mobile `PocketScreen.tsx` exposes held vs limit
  and the declare-deposit modal; admin web `DeliveryMoneyOps.tsx` approves/rejects.
  Implementation class: `REAL_AND_PERSISTED`.
- **MK-07 — Manual payout batching/netting**: `delivery.payout_batches` (UNIQUE
  `(rider_id, period_start)`, `PAID` requires UTR/paid_by/paid_at), create DRAFT idempotent,
  mark-paid settles unpaid payouts + ACCRUED incentives in one transaction, UTR required and
  unique, PAID immutable, ON_HOLD/FAILED transitions, rider push notifications. Payout screen
  shows bonuses, COD held and batches. Implementation class: `REAL_AND_PERSISTED`.
- **MK-08 — Incentives into payouts**: `delivery.rider_incentives.payout_batch_id`; hitched to
  payout batches (`accruedBonusTx` / `MarkPayoutBatchPaid`); rider summary exposes accrued/paid.
  Implementation class: `REAL_AND_PERSISTED`.
- **Not in Wave 2A**: RazorpayX/Cashfree payout rails (stays manual); `slots.go`, `face.go`,
  `admin_handler.go` face-gate logic untouched (Wave 2B). No refund UI.
- **Tests**: `delivery/payout_money_test.go` (cap math, batch math, DB-gated deposit/cap/batch
  flow), `checkout/reverse_cod_test.go` (DB-gated reversal/void). DB integration cases skipped in
  this environment (no test database configured).
- **Checks run**: `go build ./...`, `go test -count=1 ./internal/delivery/... ./internal/checkout/...`
  passed; mobile `npx tsc --noEmit` passed; portal `npx tsc --noEmit` passed. Not verified:
  `next build`, migration apply/`dbcheck`, DB integration tests, browser checks.

## Wave 2B — slots, face gate, zone-scoped incentives

- **MK-12 (slots)**: `delivery/slots.go` binds availability/booking to the rider's assigned real
  zone (`delivery.zones.status` LIVE/SOFT_LAUNCH bookable; PAUSED/DRAFT/ARCHIVED -> 409
  `ZONE_NOT_BOOKABLE`; missing zone -> 400 `ZONE_REQUIRED`), counts capacity per zone using
  `delivery.zones.slot_capacity` override or global `payout_settings.slot_capacity`, guards each
  zone/date/hour with an advisory lock, validates IST 3-day window, and adds
  `DELETE /delivery/slots/book` (`CancelSlots`, owner-scoped, transactional, IST cutoff ->
  `SLOT_STARTED`). `0264` adds `rider_slot_bookings.cancelled_at` and a partial unique index for
  active BOOKED rows. Zone capacity is editable through zone controls (`slotCapacity`).
  Implementation class: `REAL_AND_PERSISTED`.
- **Dispatch slot preference**: `slot_dispatch.go` reports riders with a BOOKED slot for the
  current IST hour and stably prefers candidates whose `HubZone` matches their booked slot.
  Implementation class: `REAL_AND_PERSISTED`.
- **Face gate on manual assign**: `admin_handler.go` rejects manual allocation to a rider with
  `face_check_required` (`409 face_check_required`) unless a Super Admin passes
  `allowFaceCheckOverride` with `faceCheckOverrideReason`, recorded in the audit trail.
  Implementation class: `REAL_AND_PERSISTED`.
- **MK-06 (face hardening)**: handler-level incoming embedding validation (192 dim, finite,
  unit-norm bounds 0.5–1.5), SHA-256 `embedding_hash` on `face_verification_logs`, 24h replay
  rejection (`REPLAY_REJECTED`), and private-bucket `selfie_key` validation/persistence. Migration
  `0264` adds the columns and extends the outcome check. Implementation class:
  `REAL_AND_PERSISTED`.
- **Zone-scoped incentives + rider progress**: `incentive_rules.zone_id` (`0264`), rule
  create/update validates the zone, accrual and `RiderIncentiveStatus` apply global + matching-zone
  rules, `GET /delivery/incentives/progress` exposes live IST progress, and `PayoutScreen` renders
  `current / threshold · ₹target` progress with tabular numerals. Admin rule form accepts an
  optional zone. Implementation class: `REAL_AND_PERSISTED`.
- **Tests**: `delivery/wave2b_test.go` covers IST cancel cutoff, capacity precedence, dispatch
  preference ordering, selfie-key validation, incoming embedding bounds, and zone rule filtering.
  DB integration flows remain skipped without a test database. Not verified: `next build`,
  migration apply, browser checks.
