# Delivery partner app — interaction workflows

**Product:** Faazio Delivery Partner (separate partner product)
**Entry:** `client/mobile/index.delivery.js` → `src/DeliveryPartnerApp.tsx` →
`src/features/delivery-partner/DeliveryPartnerNavigator.tsx`
**Routes:** `PhoneEntry`, `OtpVerify`, `Register`, `SubmissionSuccess`, `Main` (persistent rider
cockpit shell), `OrderDetails` (single-order trip cockpit), `AcceptReject` (modal, opened by push/deep
link or the incoming-offer sheet), `FaceGate` (on-device face enrol/check-in — see
`verification/index.md`), `ShiftSlots` (three-day hourly slot booking — see `shifts/index.md`),
`Route` (all carried orders at once), `ZoneMap` (dispatch-zone map),
`PaymentQr` (collect-at-door QR), `Notifications`, `ActiveCall` (full-screen masked call),
`EarningsDetail`, `EditProfile`, `Settings`, `Support`; the three tabs inside `Main` are `Feed` ·
`Pocket` · `More`.
**Navigation:** the authenticated rider area is a persistent `@react-navigation/bottom-tabs`
navigator (`src/delivery/CockpitTabs.tsx`) hosted by the single `Main` stack screen. Its custom tab bar
(`CockpitTabBar` in `src/delivery/Shell.tsx`) renders the two-tier header (duty toggle, alerts,
help, avatar — the SOS button was removed; riders use the support tile in `More`), the
raised active-order HUD that links to `OrderDetails`, and three tab buttons; the
incoming-offer sheet (`IncomingOfferHost`) is mounted once above the tabs, so an offer can land on any
tab.
**Auth:** Firebase phone OTP (shared with the customer app) + rider application status.
**Data:** `GatewayClient` delivery methods only; no fixtures as live data.

## Visual layer (Vite reference + rider-first upgrade)

The rider UI was first restyled to the mobile view of `client/web/Delivery app vite Reference.`
(full-bleed cards on `surface`/`card`, hairline `border`, status pills, a persistent bottom tab bar
with a raised active-order CTA), then upgraded to a rider-first system in W93:

- **Direction:** `docs/UI_DESIGN_SYSTEM.md` §1 (Delivery partner app) — cool-graphite neutrals, one
  accent (Faazio Blue `#1627E9`), green only for online/delivered/cash-in-hand.
- **Signature:** the `DPRouteRail` (pickup → drop → …N line with an icon per stop) on the
  offer card, active-route card and Route screen.
- **All authenticated pages:** the compact `DeliveryHeader` — Faazio logo, `Delivery` + hub/zone
  subtitle, ONLINE/OFFLINE duty toggle, one unread-alerts bell, and a GPS-permission warning strip
  when location is blocked — so availability and alerts are reachable everywhere. Onboarding/auth
  pages (`PhoneEntry`, `OtpVerify`, `Register`, `SubmissionSuccess`) have no bar.
- **Home (map-first cockpit):** a ~52 %-height map zone outside the scroll (`DeliveryMap`: numbered
  stop pins, decoded polylines, hub coverage ring, static fallback card) with a state-driven sheet
  over it — off duty shift totals, idle searching radar, or the dark-navy active-task card (step
  pill, stacked pickup/drop, distance + payout, **Open route** / **Navigate** / call customer) — plus
  offer cards with the server countdown and a three-number shift strip with honest waiting copy.
- **Route:** the same map pinned above the scrolling stop list, with per-order polylines, an OTP
  **Resend code** action at `AT_CUSTOMER`, and an RTO **Return to store** card.
- **Reference used as vocabulary, not a blueprint:** no Active/History split on the Home tab and no
  Gigs/Bazaar/Offers-matrix tabs — the Orders/Earnings/Alerts tabs own those and Gigs/Bazaar have no
  gateway. No invented data.
- **Tokens/primitives:** `client/mobile/src/theme/deliveryTokens.ts` (anchored on `parentRamp`;
  text roles via `DP_TYPE`, including `micro` and the OTP `code` role — **no `kicker`/eyebrow role**)
  and `client/mobile/src/components/shared/dp/` (`DPRouteRail`, `DPOrderCard`, `DPTabStrip`,
  `DPFadeIn`, `DPKpiCard`, `DPStat`/`DPStatStrip`, `DPSectionHeader`, `DPBackLink`, `DPButton`, ...).
  Feature-level shared pieces live in `features/delivery-partner/components/` (`DeliveryHeader`,
  `DeliveryTabBar`, `DeliveryMap`, `PayoutBreakdownCard`, `CallCustomerButton`). Headers are title-only: `DPPageHeader`/`DPSectionCard` carry **no kicker/eyebrow
  label above a title**. Delivery screens carry **no raw hex and no local font sizes** — colours
  resolve through `DELIVERY`/`DP_TONE`, text through `DP_TYPE`; shared order helpers live in
  `features/delivery-partner/order.ts` and money formatting in `features/delivery-partner/format.ts`.

Routes, screens, store actions, `GatewayClient` calls, timers, modals and validation rules are
preserved; the bottom nav moved from a per-screen footer to a real tab navigator under `Main`.

## Flow inventory

| Domain | Flow | Route(s) | Doc |
|---|---|---|---|
| Onboarding | Phone + OTP entry | `PhoneEntry`, `OtpVerify` | [onboarding/index.md](./onboarding/index.md) |
| Onboarding | Rider registration | `Register` | [rider-registration.md](./onboarding/rider-registration.md) |
| Onboarding | Vehicle + documents | `Register` | [vehicle-documents.md](./onboarding/vehicle-documents.md) |
| Onboarding | Application status | `SubmissionSuccess` | [submission-success.md](./onboarding/submission-success.md) |
| Verification | Face gate (enrol on first sign-in, re-check every session and on offer accept) — **Partial**: preview builds verify a simulated embedding | `FaceGate` | [verification/index.md](./verification/index.md) |
| Shifts | Hourly slot booking (three IST days) | `ShiftSlots` | [shifts/index.md](./shifts/index.md) |
| Availability | Online/offline + heartbeat | `Dashboard` | [availability/index.md](./availability/index.md) · [go-online.md](./availability/go-online.md) |
| Offers | Offer accept/reject | `AcceptReject`, `Dashboard` | [offers/index.md](./offers/index.md) · [delivery-offer.md](./offers/delivery-offer.md) |
| Offers | Route sequencing | `Route` | [route-sequencing.md](./offers/route-sequencing.md) |
| Fulfillment | Pickup | `Route` | [fulfillment/index.md](./fulfillment/index.md) · [order-pickup.md](./fulfillment/order-pickup.md) |
| Fulfillment | Customer handover / OTP / COD | `Route` | [customer-handover.md](./fulfillment/customer-handover.md) |
| Calling | Outgoing masked call (rider → customer) | `Route`, `Dashboard` → `ActiveCall` | [calling/index.md](./calling/index.md) · [calling/outgoing.md](./calling/outgoing.md) |
| Calling | Incoming masked call (customer → rider) — **Partial**: Android ring implemented; iOS customer CallKit and PSTN provisioning pending | `ActiveCall` (FCM full-screen-intent ring) | [calling/incoming.md](./calling/incoming.md) · [calling/edge-cases.md](./calling/edge-cases.md) · [calling/screens.md](./calling/screens.md) |
| Earnings | Payout ledger | `Payouts` | [earnings/index.md](./earnings/index.md) · [earnings-ledger.md](./earnings/earnings-ledger.md) |
| Earnings | Single-order breakdown | `EarningsDetail` | [earnings/earnings-detail.md](./earnings/earnings-detail.md) |
| Earnings | Incentives, referrals, health & own QR | More / Feed / PaymentQr | [earnings/incentives-referrals.md](./earnings/incentives-referrals.md) |
| Profile | Bottom nav + profile / settings / support / alerts / history | `Main` (`Dashboard`, `Payouts`, `OrderHistory`, `Notifications`, `RiderProfile`), `EditProfile`, `Settings`, `Support` | [more/index.md](./more/index.md) |

## Cross-cutting rules

- `Dashboard` resolves `GET /delivery/me` first; a non-ACTIVE rider is sent to `SubmissionSuccess`
  before `GET /delivery/active` is called (that endpoint rejects a non-ACTIVE rider with `409`).
- Heartbeats are foreground/background location writes (`POST /delivery/heartbeat`); a missed
  heartbeat is non-fatal (Valkey key expires and dispatch skips the rider).
- Calls are masked and server-authoritative: the gateway chooses VOIP vs PSTN_BRIDGING, enforces one
  open call per rider, and the app never receives or dials the customer's raw phone number. The call
  state machine, VOIP adapter, full-screen-intent ring (Android) and full-screen surface are shared
  with the customer app under `src/features/call/`; the delivery binding only supplies navigation and
  copy.
- No mock offers or payouts; empty states are honest.

## Known gaps

See [`../KNOWN_GAPS.md`](../KNOWN_GAPS.md). Delivery-specific gaps: Android background-location
best-effort limits (OEM battery optimisation; the app is Android/Play only) are documented in
`client/mobile/PENDING_WORK.md`. OTP handover is enabled (COD/UPI checkout orders)
and delivered through the notifications outbox. Delivery calling is **Partial**: both directions are
live server-side (rider `POST /delivery/{orderId}/call`, customer
`POST /orders/{orderId}/delivery-call`), the `incoming_call` push is data-only and high priority, and
the Exotel PSTN bridge plus fail-closed status webhook are wired; the iOS PushKit/CallKit ring is
implemented but device-unverified, and no provider credentials are provisioned
([calling/index.md](./calling/index.md)).

## Linked docs

- `docs/user-interaction-workflow/delivery/preview-build.md` — the `deliveryPreview` mock-preview APK (scenario rail, fixtures, isolation contract)
- `docs/architecture/mobile-app.md` (delivery partner)
- `docs/architecture/monolith-breakdown.md` (delivery row)
- `docs/RUNBOOKS/FIREBASE_AUTH.md`
