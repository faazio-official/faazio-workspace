# Dispatch & Order Delivery Lifecycle Audit — Faazio vs. Swiggy/Zomato reference

Read-only audit of the end-to-end order → dispatch → delivery lifecycle. Every label below is backed by a
`file:line` citation; nothing is inferred from comments alone. Verified against the working tree as of this audit.

Legend: **BUILT** (works as specified) · **PARTIAL** (schema/UI exist but a consumer or feature is missing) ·
**MISSING** (nothing in the codebase) · **BROKEN** (present but actively wrong).

---

## Executive Summary

| Area | Built | Partial | Missing | Broken |
|---|---|---|---|---|
| 1. Database & state machine | Delivered-atomicity, transition gate, offer TTL, pickup/drop OTP, prep column | Conditional-assign pattern (no `rider_id IS NULL` guard on first assignment), zone column consumers | `dispatch_at`, `unserved_h3_demand` writer, `prep_min`-driven JIT hold | — |
| 1b. `delivery.zones` ops columns | Schema + admin CRUD | None read by dispatch/pricing/payout | Spillover/k-ring, pricing_override, manual-surge consumption, cash-head ops | — |
| 2. Go gateway & dispatch engine | Valkey location keys, 45s offer TTL + 15s expiry sweeper + attempt cap, Routes-matrix scoring | State-wide pool (no zone lock / k-ring), resolver has no cache, seller-accept timeout has no action | JIT hold worker, GEOADD/GEOSEARCH, `SET NX EX` assignment lock, zone stamping on auto-dispatch | Auto-dispatch error silently discarded at checkout call site |
| 3. Seller app / WebView | FCM push + 12s poll, looping 3s alarm, accept/reject/pack, pickup-OTP display | Per-store prep presets (no per-order 10/15/20/+5), no explicit "Ready" state | Rider ETA on order card, item-level out-of-stock mute, WebSocket | — |
| 4. Delivery partner app | 45s countdown offer card, swipe progression with OTP/COD gates, Android/iOS background heartbeats | GPS uniformly 120s (no active-leg boost), offer card shows total (not leg-split) distance | Drop photo proof, WebSocket/push-only fanout | — |
| 5. Super Admin console | Live orders/hr + free/total riders, 30s alert bell with looping chime + desktop notifications + durable log, 1-click manual assign on the same guard pattern | — | Auto-remediation (re-dispatch) behind stale alerts | — |

---

## 1. Database & State Machine (Supabase/Postgres)

### 1.1 Order status enums & transitions — **BUILT**

- `checkout.orders` enum: `0001_mvp_schemas.sql:29` — `create type order_status as enum ('Processing','Shipped','Delivered','Cancelled')`; extended by `0015_partner_control.sql:15-18` (`NEW`, `PACKED`, `RETURNED`), `0056_seller_order_decisions.sql:5` (`REJECTED`), `0177_order_lifecycle_and_admin_alerts.sql:13-14` (`ACCEPTED`, `OUT_FOR_DELIVERY`).
- Delivery job enum: `0042_delivery.sql:50` (`delivery_order_status`: ASSIGNED/ACCEPTED/REJECTED/ROUTE_COMPLETE/…), closed values documented and pinned by `server/gateway/internal/delivery/zone_health.go:103-108`; `RTO` added by `0194_delivery_pickup_otp_rto.sql`.
- Lifecycle gate (single source of truth): `server/gateway/internal/checkout/lifecycle.go:19-27` (`NEW→ACCEPTED→PACKED→OUT_FOR_DELIVERY→Delivered`; `REJECTED`/`Cancelled` terminal). Enforced on every seller/superadmin status write at `server/gateway/internal/checkout/repo.go:1108-1113` (`CanOrderTransition` → `ErrOrderStatusConflict`).
- Case mapping for the mixed-case TitleCase enum: `checkout/handler.go:1843-1852` (`canonicalOrderStatus`), tested in `checkout/manage_test.go:90-107`.
- Rider stop lifecycle is forward-only and idempotent: `delivery/models.go:94-118` (`validStopTransition`).

### 1.2 Drop completion → `Delivered` atomic — **BUILT**

- `server/gateway/internal/delivery/repo.go:1249-1481` (`UpdateStop`) runs in **one transaction**: stop row update (1319-1341), shift-earnings credit (1344-1351), route completion `ROUTE_COMPLETE` (1401-1406), rider load/counters (1421-1428), payout materialization (`completePayoutTx` 1432), incentives (1437), referral (1440), face-check scheduling (1446), and the customer order flip to `Delivered` via `syncCheckoutLifecycle(..., "Delivered", "OUT_FOR_DELIVERY", "PACKED", "Shipped")` at **1449-1453**.
- `syncCheckoutLifecycle` (`repo.go:1499-1508`) writes `checkout.orders.status` with a source-status guard (`o.status::text = any($3)`) so a replayed event can never reopen a delivered order.
- Referral payout rides the same transaction via the `WithDeliveredHook` composition root: `delivery/repo.go:26-32`, wired at `server/gateway/internal/server/router.go:168`, implemented in `rewards/referral.go:153-187`.
- Pickup leg mirrors `OUT_FOR_DELIVERY` in the same transaction (`repo.go:1352-1358`); failed pickup/final-route cancels the customer order in-transaction (1359-1386, 1467-1474).

### 1.3 Conditional update / double-assign races — **BUILT with one nuance**

- Accept: `delivery/repo.go:1160-1183` (`AcceptOrder`) — conditional update `where order_id=$1 and rider_id=$2 and status='ASSIGNED' and (expires_at is null or expires_at > now())`, load-increment + conflict in a transaction. A late/expired accept loses.
- Fallback re-offer: `repo.go:1221-1246` (`ReassignOrder`) — conditional `where status='REJECTED'` + `dispatch_attempts` incremented atomically; offer windows 45s (`handler.go:1472`, `1911`).
- Admin manual re-allocate: `delivery/admin_repo.go:281-294` — conditional `status in ('ASSIGNED','REJECTED') and not (excluded_rider_ids ? $2)`, plus a rider-row capacity lock for the immediate path (269-280).
- **Nuance (not broken):** there is no `WHERE assigned_rider_id IS NULL`-style guard because jobs are created pre-assigned (`CreateOrder` insert, `repo.go:1114-1129`); protection for the *first* assignment is the idempotence check `HasCustomerOrder` (`handler.go:1404-1410`), which is a read-then-insert, not a conditional write. Two concurrent `DispatchOrder` calls for the same customer order can both pass `HasCustomerOrder` before either inserts (the insert has no unique key on `customer_order_id` alone). Concurrency is covered for order placement (`place_order_concurrency_test.go`) but the dispatch-create path itself has no DB-level uniqueness guard.
- Expire-sweeper is multi-instance safe by design: `handler.go:1933-1936` ("the conditional reject makes exactly one worker win a given order").

### 1.4 `delivery.zones` ops columns — schema **BUILT**, consumers **MISSING**

Columns added by `0246_zones_h3_partitioning.sql:21-31`: `zone_cash_head_id/_name/_phone/_upi`, `pricing_override_json`, `manual_surge_amount_paisa`, `manual_surge_expires_at`, `spillover_enabled`, `spillover_wait_seconds` (check 0..900 at 54-57), `neighbor_zone_ids`, `soft_launch_phones`.

Places they are actually **read**:
- Admin list/detail projection: `delivery/zones_admin.go:830-836` (select incl. surge-expiry null-out at 833-834), scanned at 848-853.
- Zone create (copy-from-district defaults): `zones_admin.go:1073-1081`.
- Zone controls PATCH: `zones_admin.go:1341-1366` (`UpdateZoneControls`), with manual-surge auto-expiry at 658 (`expireManualSurge`).
- Zone demand read of `unserved_h3_demand`: `zones_admin.go:1388`.

Places they are **not** read (i.e. dead weight):
- Dispatch never consults `spillover_enabled`/`spillover_wait_seconds`/`neighbor_zone_ids` — `candidateRiders` (`handler.go:1316-1362`) filters only by hub-zone status (`DispatchZoneFilter`, 1322). No k-ring/neighbor-expansion code exists anywhere (repo-wide grep: the only `spillover|neighbor` hits are zones_admin + migration + docs).
- `pricing_override_json` is read by nothing outside zones_admin (repo-wide grep).
- `manual_surge_amount_paisa` never reaches rider payout: `delivery/payout.go:157-178` computes surge from night window / weather / festival settings only (`NightSurgePaisa/WeatherSurgePaisa/FestivalSurgePaisa`, `payout.go:13-15`); `ComputeRiderPayoutWithSurge` (181-188) passes through the customer-billed checkout surge, not the zone's manual surge.
- `zone_cash_head_*` is never consumed by any COD handover flow (only admin CRUD).

**Label: PARTIAL** — schema + admin console complete; the dispatch/pricing engine ignores all of it.

### 1.5 `delivery.unserved_h3_demand` — **PARTIAL (no writer)**

- Schema: `0246_zones_h3_partitioning.sql:113-120` (`h3_cell` PK, `hit_count`, `last_seen_at`, desc index), RLS enabled at 159.
- Only consumer: `zones_admin.go:1388` (read for the zone demand view).
- No Go code writes to it. The migration comment (line 111-112) claims "a deduped counter in Valkey is flushed here" — there is no such flush in the codebase (repo-wide grep for `unserved` shows only the table, the test, and this one read). The outside-polygon fix is already available at that moment in `zone_resolver.go:209-215` (the `matched=false` branch) but is discarded.
- **Label: MISSING** (the writer half).

### 1.6 prep time, `dispatch_at`, offer TTL, OTP columns

| Item | Status | Evidence |
|---|---|---|
| Seller prep time (`estimated_prep_mins`) | **BUILT** | `0213_hours_override_and_food_rush.sql:42-45` — `checkout.orders.estimated_prep_mins smallint check 0..180`, frozen at placement; store-level rush buffer `directory.stores.rush_prep_buffer_mins` (same migration); applied to the delivery offer ETA in `admin_repo.go:187-208` (`RushPrepBufferMins`) and `handler.go:1464-1471`. |
| `dispatch_at` (JIT hold) | **MISSING** | No `dispatch_at` column exists on `checkout.orders` or `delivery.delivery_orders` (repo-wide grep hits only `dispatch_attempts`). Dispatch fires immediately at pack time (`checkout/handler.go:1515-1520` comment, `1776-1800` call to `DispatchOrder`). |
| Offer TTL/expiry | **BUILT** (hardcoded 45s) | `delivery_orders.expires_at` (`repo.go:1119`), set to `time.Now().Add(45 * time.Second)` at `handler.go:1472` and re-offer `1911`; expiry gate on accept `repo.go:1174`. Not configurable (Swiggy ref: 15-30s). |
| 4-digit pickup OTP | **BUILT** | `0194_delivery_pickup_otp_rto.sql:9-12` — `delivery_stops.pickup_otp_code/_hash/_expires_at/_attempts`; mint 4-digit 1000-9999, 2h TTL, 5-attempt cap in `delivery/handover.go:20-27,74-81`; seller reads it via `fetchSellerPickupOtp` (`platform/app/seller/orders/page.client.tsx:13,191-202`); per-split 4-digit `pickup_otp` on `checkout.order_splits` (`0221_order_splits_and_payment_mode.sql:29-30`). |
| 4-digit drop (customer) OTP | **BUILT** | `delivery_stops.customer_otp_hash`/`otp_expires_at`/`otp_attempts` (`repo.go:1325-1336`), issued at job creation (`repo.go:1133-1149`), re-armed at `AT_CUSTOMER` (`repo.go:1326-1336`, 30-min TTL `handover.go:29-32`), verified in `handler.go:2284-2332`. |

---

## 2. Go Gateway, Valkey & Dispatch Engine

### 2.1 Valkey usage — **PARTIAL**

- **No geo structures.** Repo-wide grep for `GEOADD|GEOSEARCH` returns nothing. Rider position is a plain JSON string key `delivery:rider:{id}:location` with TTL 300s: `platform/cache/cache.go:299-308`, `TTLDeliveryRiderLocation = 300s` at `cache.go:563-566`. GPS does **not** hit Postgres on the hot path — the heartbeat handler reads/writes Valkey, with a low-frequency Postgres mirror (`delivery.rider_heartbeats`) used by the stale-rider alert (`alerts/alerts.go:99-106`) and the 0042 design note (`0042_delivery.sql:14,186`).
- **`SET NX EX` locks exist but are not used for dispatch**: `cache.AcquireLock` (`cache.go:843-858`, `SetNX`) is wired to checkout idempotency (`0006_idempotency.sql:2-3`), not to rider assignment. Dispatch relies purely on Postgres conditional updates (see 1.3).
- **Candidate scan is Postgres + per-rider GET**: `handler.go:1317-1318` lists up to 200 online riders (`ListFilter{OnlyOnline: true, Limit: 200, StateCode: stateCode}`) from `delivery.delivery_boys`, then one Valkey `GETJSON` per rider (1342-1344). No `GEOSEARCH` radius query, no availability set. At the current rider count this works; it does not scale and it silently caps the pool at 200.
- Shift bookkeeping is Valkey-backed (`cache.go:326-336`, `TTLDeliveryShiftSince/Online` at 577-578).

### 2.2 `zone_resolver.go` & `/delivery/geo/resolve-zone` — **PARTIAL**

- Route: `handler.go:72-74` (`g.Get("/delivery/geo/resolve-zone", h.resolveZone)`).
- H3 resolution: **7** by default (`0246_zones_h3_partitioning.sql:16` `resolution smallint not null default 7`, check `in (7,8)` at 50-53). The resolver is resolution-agnostic on the wire: exact membership via stored cells `zone_resolver.go:76-89` (`exactZone`), fix→cell via `geo.GeoCell` (198).
- Fallback: outside every polygon returns `matched=false` + nearest 5 real DB zones ranked by H3 cell-centre distance (`zone_resolver.go:62-68`, `94-120`, `209-215`). Never free text, never a geocoding call.
- **Caching: NONE.** `resolveZoneAt` (197-216) runs `ZoneByCell` + `NearestZoneCandidates` against Postgres on every rider heartbeat-driven call; no Valkey read/write in the resolver, no `boundary_version`-keyed memo. (`ZoneByCell` itself: `delivery/repo.go:2518+`, GIN-indexed so cheap today.)
- **Pause/failure handling: PARTIAL.** SQL errors propagate to `writeErr` (187-191). A fix inside a `PAUSED` zone still returns `matched=true` with `status:"PAUSED"` (`zoneMatch` at 148-160) — the resolver tells the truth, but there is no pause-specific guidance in the payload, and PAUSED zones are only excluded from *candidate* hubs (`handler.go:1311-1315`), not from order matching.

### 2.3 Rider selection — **PARTIAL (state-wide pool)**

- Pool is **state-scoped, not zone-locked**: `handler.go:1316-1322` — `ListFilter{StateCode}` + `DispatchZoneFilter(stateCode)`; the zone filter only *removes* riders whose `hub_zone` is DRAFT/PAUSED/ARCHIVED (comment 1311-1315, skip at 1338). A rider in any zone of the same state can receive a Trichy order.
- Pending-offer de-dup so one rider can't accumulate offers: `handler.go:1326-1335` (`PendingOfferRiderIDs`).
- Scoring: road-time insertion heuristic with detour credit + capacity headroom + rating tiebreak — `delivery/dispatch.go:199-262` (`PickRiderWithStops`), multi-stop reopt via Held-Karp `OptimizeGlobalRoute` (278-440) with fallback `OptimizeStopSequence` (448-501).
- Road times: Google Routes matrix, hard-fail (never straight-line) in production — `dispatch.go:19-86,114-168`; wired at `router.go:169` (`NewRoutesMatrix`). `StraightLineMatrix` is an explicit dev/test type only (`dispatch.go:30-40`).
- **No k-ring spillover, no zone preference order**: no code touches `neighbor_zone_ids` or `spillover_*` in the dispatch path (see 1.4).
- **Zone stamping gap**: the auto-dispatch path builds `Order` without `ZoneID` (`handler.go:1474-1480`) so `delivery_orders.zone_id` stays NULL for auto jobs; only the manual path stamps it (`admin_repo.go:308-313`, comment 249-251). Zone live-orders/unassigned counts therefore undercount auto-dispatched jobs.

### 2.4 Background workers / tickers

| Requirement | Label | Evidence |
|---|---|---|
| a) JIT hold (`dispatch_at = accepted_at + max(0, prep_min − est_first_mile_min)`) | **MISSING** | No `dispatch_at` column and no worker implements the formula. Dispatch runs synchronously at pack; the prep buffer is only added to the offer ETA (`handler.go:1464-1471`). A rider *can* be sent to wait at a store mid-prep (the pack-time comment claims the opposite of the intent: `checkout/handler.go:1515-1517`). |
| b) Offer timeout / auto-release / re-offer | **BUILT** | `RunExpiry` 15s ticker started at composition root (`handler.go:1977-1999`, `router.go:193-194`); `ExpireOffers` sweeps `ASSIGNED AND expires_at <= now()` (`repo.go:1596-1609`), rejects conditionally, re-offers to the next candidate with `dispatch_attempts+1` and `excluded_rider_ids` (`handler.go:1856-1931`, `repo.go:1221-1246`); chain stops at `DELIVERY_MAX_DISPATCH_ATTEMPTS` (default 5, `platform/config/config.go:149`). TTL is hardcoded 45s (see 1.6). |
| c) Seller acceptance timeout / escalation | **PARTIAL** | Detection only: `STALE_SELLER_ACCEPT` (NEW > 3 min) written to `admins.order_alerts` by the 30s worker (`alerts/alerts.go:24-30,75-79,219-257`; started `router.go:282-285`). No auto-cancel, no auto-escalation to another store, no auto-refund — an order can sit NEW forever until a human acts. |
| d) 5-minute stale-order detection | **BUILT (detection; no auto-remedy)** | `STALE_NO_RIDER` (ACCEPTED/PACKED > 5 min with no live job) `alerts.go:80-88`; plus `STALE_PICKUP` (assigned pickup PENDING > 10 min, 89-98) and `RIDER_UNREACHABLE` (assigned rider heartbeat stale > 5 min, 99-106). Upsert/auto-resolve in one tx with unique partial index (110-154). **Gap:** a PACKED order that got no rider at pack time is never retried automatically — dispatch runs once (`HasCustomerOrder` short-circuits any later attempt, `handler.go:1404-1410`); recovery is manual admin assign or the alert bell. |

### 2.5 Error handling — **BROKEN at one call site, otherwise structured**

- Dispatch errors are typed and mapped to structured HTTP codes: `writeErr` mapping including `geofence_too_far`, `payment_not_received`, `pickup_otp_required` (`handler.go:2479-2485`); `no_rider_available` 503 on the admin assign endpoint (1385-1387). Routes-matrix failures are logged in detail and fail closed (`dispatch.go:80-86`).
- **BROKEN:** the checkout auto-dispatch call discards the error: `checkout/handler.go:1780` — `_, _ = h.delivery.DispatchOrder(ctx, contracts.DeliveryDispatchRequest{…})` inside a loop (1776-1800). A Routes outage or a DB error during dispatch is **never logged, returned, or alerted** — the order silently waits for a human, and the only signal is the 5-minute `STALE_NO_RIDER` bell.
- Sweeper errors are logged, not swallowed: `handler.go:1986-1987`, `1992-1993` (`slog.Warn`).

---

## 3. Seller App / WebView

### 3.1 New-order arrival — **BUILT (push + poll; no WebSocket)**

- FCM push: `client/mobile/src/services/sellerPush.ts:161-213` (`onMessage` → beep + `onOrder` callback, 177-186; cold-start + opened-app handlers 183-202; token injection for the portal 148-156).
- Portal poll: `GET /seller/orders` every **12s** (30s idle), ETag 304-aware, failed poll keeps the last good slice — `client/web/platform/src/lib/api/hooks.ts:147-163`.
- Bridge contract: a fresh NEW order posts `faazio:new-order` `start|stop` to the native shell, which owns the sound — `hooks.ts:184-192`; the native side rings via `playSellerOrderAlert` (`sellerPush.ts:118-124`, comment 119-121 acknowledges "the WebView cannot ring reliably while backgrounded").
- **Fallback when backgrounded:** the app receives the FCM notification (which navigates/beeps on tap) and the portal poll resumes when the WebView is alive again. There is **no** WebSocket and no documented fetch-on-`AppState-active` for the orders board (the setup page does have a visibility re-read, `app/seller/setup/page.client.tsx:90-93`, but the orders page does not). Long-background sessions rely entirely on push delivery being configured.

### 3.2 Alert loop — **BUILT**

- The native alarm loops every **3 s** (beep + buzz) until stopped: `sellerPush.ts:96-116` (`startSellerOrderAlarm`/`stopSellerOrderAlarm`, `ALARM_EVERY_MS = 3_000`).
- The portal starts it when a NEW order arrives and stops it when the NEW queue empties (i.e. on accept/reject): `hooks.ts:178-192`.

### 3.3 Prep presets / one-tap Ready / rider ETA / item mute

| Item | Label | Evidence |
|---|---|---|
| Prep-time preset buttons 10/15/20/+5 | **PARTIAL** | A per-*store* Kitchen Rush sheet has presets `[10, 15, 20]` — `platform/app/seller/restaurant-status/page.client.tsx:27` (`RUSH_PREP_PRESETS`), page context 20-23. There is **no per-order** prep picker on the order card (the order card actions are Reject / Accept / Mark packed / Pickup OTP: `app/seller/orders/page.client.tsx:33-37,133-158`), and no "+5 min" increment anywhere. |
| One-tap "Ready" | **PARTIAL** | One-tap "Mark packed" exists (`ACCEPTED → PACKED`, which is the dispatch trigger — `orders/page.client.tsx:33-37`, `api/index.ts:2260-2262`), but there is no explicit "Ready" state distinct from packing. |
| Live rider ETA display | **MISSING** | No ETA/rider field on the seller order card (grep for `eta|Rider` over `app/seller/orders` returns only the "dispatches a rider" comment, `page.client.tsx:28-31`). |
| Item-level out-of-stock mute | **MISSING** | Out-of-stock is only a full-order reject reason (`REJECT_BY_SECTOR` at `page.client.tsx:57-61`); item-level muting is a catalog-availability feature, not reachable from the incoming order. |

---

## 4. Delivery Partner App (React Native)

### 4.1 GPS ping frequency — **PARTIAL (uniform 120 s, no active-leg boost)**

| State | Frequency | Evidence |
|---|---|---|
| Online, foreground | Every **120 s** JS interval (`HEARTBEAT_MS = 120_000`), only while `AppState === 'active'` | `client/mobile/src/features/delivery-partner/availability.ts:14,25-39`; immediate beat on re-activation (129-133) |
| Online, backgrounded (Android) | Foreground service wakes the headless task every **120 s** | `services/deliveryTracking.ts:1-6`; native `DeliveryTrackingService.kt` / `DeliveryHeartbeatTaskService.kt` (`android/app/src/main/java/com/faazio/`) |
| Online, backgrounded (iOS) | CoreLocation watch throttled to **120 s**, no distance filter so a stationary rider still beats | `services/deliveryBackgroundLocation.ts:7-16,23,58-106` |
| Action beats | One-off beat before geofenced `AT_PICKUP`/`DELIVERED` and before OTP verify (`RouteScreen.tsx:216-222,239-244,306-311`) | ensures the Valkey fix is fresh at the door |
| Offline | Everything stops; the Valkey key lapses after 300 s and dispatch skips the rider | `availability.ts:109-127` (stop on `!online`); TTL `cache.go:563-566` |

- **No differentiation** between idle/online and carrying an active order — the cadence is 120 s in every online state, and geofence checks (`checkGeofence`, `handler.go:2032-2037`) tolerate it only because of the pre-action beats. Swiggy-style active-leg cadence (10-30 s) is not implemented.

### 4.2 Offer Card — **BUILT (one gap: no leg-split distances)**

- Payout, payment mode, route distance/ETA, active-order context: `screens/AcceptRejectScreen.tsx:178-194, 229-256`.
- Server-authoritative countdown from `expiresAt` with link/local fallbacks: `AcceptRejectScreen.tsx:69-102, 28` (`DEFAULT_WINDOW_SECONDS = 45`); progress bar 190-194; expiry auto-reject keeps the chain moving (121-125, 104-119).
- Accept/Reject wiring to the gateway: `gateway.acceptDeliveryOrder`/`rejectDeliveryOrder` at `AcceptRejectScreen.tsx:127-144, 104-119`, double-tap guarded by a synchronous `settled` ref (45-48, 127-131).
- In-cockpit offer sheet (with the swiped accept): `delivery/IncomingOfferHost.tsx:23-24, 35-117` — polls dispatch every **8 s** while online with no active job (55-75), 30 s countdown stamped from the server deadline (84-106), swipes guarded in the last second (comment 30-34).
- **Gap:** the card shows `totalDistanceMeters` only (182, 241-244). The pickup-approach leg distance is computed server-side (`handler.go:1458-1462`) but not itemized as "pickup distance / drop distance" on the card.

### 4.3 Active-leg progression — **BUILT**

Five-stage cockpit (`delivery/stage.ts:8-23, 40-55`) driven by the stop statuses. Per-leg actions in `delivery/screens/OrderDetailsScreen.tsx`:

- Arrived at store → `AT_PICKUP` (353-356); **"Sealed package collected" checkbox gate** (329-345); **Slide-to-pick-up** gated on the seal (360-367).
- Arrived at customer → `AT_CUSTOMER` (370-378); **Slide-to-deliver** → plain `DELIVERED` for prepaid/no-OTP, else opens `VerificationModal` for the drop OTP / COD cash-vs-UPI handover (380-394).
- RTO: failed-drop → `Customer unreachable?` → RTO flow (395-405) and swipe-to-hand-back (409-416); progress stepper `components/ProgressStepper.tsx`.
- Navigation leg: `onNavigate` per stop (318, 326) via `components/navigateToStop.ts`; pickup OTP entry sheet `screens/PickupOtpSheet.tsx` (+ scanner) used from `RouteScreen.tsx:239-247`.
- Geofence + OTP enforced server-side (`handler.go:2032-2037`, `2284-2332`), pickup QR/OTP gate `repo.go:1278-1281`.

**Missing:** **drop photo proof** — no photo capture/upload anywhere in the drop flow (grep over `src/delivery` + `features/delivery-partner` finds camera code only in the face-KYC gate, `delivery/face/FaceGateScreen.tsx`). Swiggy/Zomato parity expects an optional delivery photo at the door.

### 4.4 Hardcoded mocks, fallback timers, silent catches

See the consolidated list in §6. Highlights specific to this app: the preview-only `PREVIEW_DELAY_MS = 8_000` simulated-dispatch hold (`IncomingOfferHost.tsx:24, 98-103` — correctly gated by `isPreviewBuild()`), local 30 s/45 s countdown fallbacks (`IncomingOfferHost.tsx:23`, `AcceptRejectScreen.tsx:28`), and best-effort `catch(() => undefined)` around heartbeats and offer loads.

---

## 5. Super Admin Console (Ops & Assign Riders)

### 5.1 `orders/hr` (rolling 60 m) and free/total riders — **BUILT (live, no mocks)**

- Backend: rolling 60-minute order rate per zone counted from `checkout.orders` — `delivery/zone_health.go:29-31` (`zoneOrdersPerHourWindowMinutes = 60`), `260-274` (`zoneOrdersPerHour`, cancelled excluded, same zone CTE as the health read). Free/busy rider counters `zoneHealthCounts` (208-219); the zone list/detail carry the same counters (`zones_admin.go:941-948`, `996-1001`).
- Console: `app/admin/super/zones/page.client.tsx:1176-1196` ("Orders/hr (60m)", "Free riders", "Unassigned" stat cards wired to the health API, loading state "…"), totals 1819-1820; map hover tooltip same fields `src/components/admin/ZoneLeafletFallback.tsx:151-152`, `zoneMapShared.ts:382-398`. No static/mock values found.

### 5.2 Stale-order alerts → chime, browser notifications, notification log — **BUILT**

- Durable log: `admins.order_alerts`, one open row per (order, kind), auto-resolved — `alerts/alerts.go:110-154` (upsert with `on conflict (customer_order_id, kind) where resolved_at is null`), 30 s worker (`router.go:282-285`).
- Bell: `src/components/admin/AdminAlertBell.tsx` — polls `GET /admin/alerts` every 30 s (59-66); **looping 880 Hz chime every 8 s** while items are open, AudioContext unlocked on first gesture (116-159); **one browser notification per new item** via `showDesktopAlert` (161-170); ack suppresses the ring but the row persists until it resolves (77-92, header comment 1-7). Notification-permission prompt deliberately lives in the header control, not the bell (161-163).
- Thresholds are hardcoded module vars (`alerts.go:24-30`): 3 min seller-accept, 5 min no-rider, 10 min pickup, 5 min rider-stale. Matches the brief's 5-minute stale-order rule for the console.

### 5.3 1-click manual rider assign — **BUILT**

- UI: the Assign Rider page is folded into Zones → "Assign Riders" dispatch tab (`app/admin/super/zones/page.client.tsx:145-148, 749-764`; `nav.ts:96-101`).
- Backend: `adminOrderRiders` lists eligible riders nearest-first by road distance (`admin_handler.go:76-80`), fare preview before confirming (`admin_handler.go:65-72`), and the allocation writes through `ReallocateOrder` (`admin_repo.go:246-304`) — conditional update on job status + excluded-rider guard + rider-row capacity lock in one transaction, i.e. the **same guard pattern** as the auto-dispatch accept (`repo.go:1160-1183`). It is a separate function from auto-dispatch's `CreateOrder` (not literally the same code path), but the concurrency protections are equivalent.
- Riders are deliberately not district-restricted for manual assign (`admin_handler.go:76-77`).

---

## 6. Silent failures, mocks, and hardcoded values

| # | Where | What |
|---|---|---|
| 1 | `checkout/handler.go:1780` | **Auto-dispatch error discarded** — `_, _ = h.delivery.DispatchOrder(...)`. No log, no retry, no alert. Highest-impact silent failure in the lifecycle. |
| 2 | `delivery/zone_health.go:270-272` | `zoneOrdersPerHour` ignores the QueryRow error (`_ =`) and returns 0 — an outage renders as zero demand, indistinguishable from a quiet zone. |
| 3 | `features/delivery-partner/availability.ts:25-32` | Heartbeat failure swallowed by design (`catch {}` — comment says the Valkey key expires and dispatch skips the rider; correct, but no telemetry). |
| 4 | `services/deliveryBackgroundLocation.ts:75-77` | iOS background heartbeat `.catch(() => undefined)`. |
| 5 | `services/sellerPush.ts:78-94, 210-212` | Seller order beep/push setup is all best-effort with silent catches. |
| 6 | `screens/AcceptRejectScreen.tsx:28` | `DEFAULT_WINDOW_SECONDS = 45` local countdown fallback if the server and deep-link both omit `expiresAt`. |
| 7 | `delivery/IncomingOfferHost.tsx:23-24` | `OFFER_SECONDS = 30` local fallback and `PREVIEW_DELAY_MS = 8_000` (preview-only simulated dispatch, gated by `isPreviewBuild()`). |
| 8 | `delivery/handler.go:1472, 1911, 2432` | Offer TTL hardcoded `45 * time.Second` (server + push payload `ttl`), not configurable. |
| 9 | `alerts/alerts.go:24-30` | Alert thresholds hardcoded as package vars (test-overridable, not env-configurable). |
| 10 | `delivery/handler.go:1317` | `Limit: 200` candidate cap — silently truncates the dispatch pool. |
| 11 | `delivery/repo.go:1597` | `ExpiredAssignments` batch silently capped at 25 per 15 s tick. |
| 12 | `delivery/admin_repo.go:187-208` | `RushPrepBufferMins` returns 0 on any read failure ("a data gap must never hold a dispatch") — documented, but silent. |
| 13 | `docs/architecture/delivery-forensics.md:41` | No rider reject-count limit exists: dispatch eligibility ignores rejection history (`repo.go:155`); `excluded_rider_ids` is per-job only. |
| 14 | `client/web/Delivery app vite Reference./` | A separate Lovable/TanStack delivery web reference app with mock stores (`mocks/*.ts`) sits in-tree. It is not wired into any build or the RN app, but it is a mock-bearing directory that will confuse audits and should be moved/archived. |

---

## 7. Minimum PR order to reach Swiggy/Zomato parity
(Go + Postgres + Valkey only — no Kafka, no ML)

**P0 — stop losing orders silently**
1. **Fix the auto-dispatch error swallow** (`checkout/handler.go:1780`): log with the order id, and upsert an `STALE_AUTO_DISPATCH` alert into `admins.order_alerts` on failure. One-file change, zero risk.
2. **Auto-dispatch retry sweeper**: extend the existing `RunExpiry` 15 s loop (or a sibling 30 s ticker) to re-run `DispatchOrder` for PACKED orders with no delivery job older than 60 s, honoring `excluded_rider_ids` + `DELIVERY_MAX_DISPATCH_ATTEMPTS`. This makes STALE_NO_RIDER self-healing instead of bell-only.
3. **JIT dispatch hold**: add `checkout.orders.dispatch_at timestamptz` (computed at accept: `accepted_at + max(0, estimated_prep_mins*60s − est_first_mile)`), have `packSellerOrder` write it, and let the sweeper in (2) dispatch when `dispatch_at <= now()`. Reuses everything already built; no new worker process.
4. **Configurable offer TTL**: promote `45 * time.Second` to `DELIVERY_OFFER_TTL_SECONDS` (default 30) in `platform/config/config.go`; thread it into `handler.go:1472/1911/2432` and the client fallbacks (`AcceptRejectScreen.tsx:28` already reads the server value first).

**P1 — zone-aware dispatch (consumes the columns 0246 already shipped)**
5. **Zone-scoped candidate pool with k-ring spillover**: resolve the store's `zone_id` (one `zone_h3_cells` lookup, or stamp it at checkout), filter candidates by `delivery_boys.zone_id = store zone`; if the pool is empty and `spillover_enabled`, widen to `neighbor_zone_ids` after `spillover_wait_seconds` (implement the wait as a `dispatch_at`-style delay or a sweeper stage). Falls back to the current state-wide pool for zones with no cells.
6. **Stamp `zone_id`/`zone_boundary_version` on auto-dispatch** (currently only the manual path does, `admin_repo.go:308-313`) so zone live-orders/unassigned counts are truthful.
7. **Consume `manual_surge_amount_paisa` and `pricing_override_json`** in `ComputeRiderPayout`'s surge input (and the customer fee, for the pricing override) — otherwise the console switches are decorative.
8. **`unserved_h3_demand` writer**: in `zone_resolver.go`'s `matched=false` branch, `HIncrBy` a Valkey counter `delivery:unserved:{cell}` and flush to the table on the expiry sweep.
9. **Zone resolver cache**: memo `ZoneByCell` results in Valkey (`faazio:v1:delivery:zone:{cell}`, short TTL or purge on `UpdateZoneControls`/boundary publish) — the rider heartbeat path currently hits Postgres per fix.

**P2 — seller and rider surface parity**
10. Seller per-order prep picker (10/15/20/+5, writes `estimated_prep_mins` for that order only) + rider ETA chip on the order card (rider location is already in Valkey; expose a scoped seller endpoint) + item-level out-of-stock mute on the order card.
11. Offer card leg-split (pickup approach vs drop distance — both already computed at `handler.go:1454-1462`) and optional drop-photo proof (new `media` upload keyed to the DROP stop, surfaced in admin drill-in).
12. GPS cadence: 30 s while carrying an accepted order, 120 s idle (one conditional in `availability.ts`/native service); raises geofence fidelity and customer ETA quality.

**P3 — scale-out**
13. Valkey `GEOADD delivery:riders:{zone}` on heartbeat + `GEOSEARCH` in `candidateRiders` once rider count makes the 200-row Postgres scan the bottleneck (keep the Postgres conditional updates as the source of truth).
14. Rider reject-rate throttle (docs flag the absence, §6 #13) and per-job advisory lock (or `SELECT … FOR UPDATE SKIP LOCKED`) on `ReallocateOrder` if two operators ever fight over one order.

---

### Assumptions & scope notes
- Only the production surfaces were audited as live: `client/mobile` (RN customer/seller/delivery entries), `client/web/platform` (Next.js console/portal), `server/gateway` (Go chi). `client/web/landingpage`, `client/web/Delivery app vite Reference./`, and `data/` fixtures are demo/reference and excluded from "built" claims.
- Line numbers refer to the working tree at audit time; the repo has no uncommitted changes assumed.
- "Swiggy/Zomato-style reference" behaviors were taken from the request's own checklist items (offer TTL, OTP gates, zones/spillover, JIT hold, console chimes) rather than any external source.
