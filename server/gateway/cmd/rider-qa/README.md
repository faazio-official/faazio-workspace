# Rider QA — live gateway orchestrator

`cmd/rider-qa` drives the live gateway as real personas (customer, seller, admin, riders) with no
emulator and no fixtures. It does not bypass auth: it mints legacy-Supabase HS256 tokens with the
gateway's own `SUPABASE_JWT_SECRET` (from `server/gateway/.env`, never printed), so every request
passes the real `auth.Middleware`; rider identity is the token's `phone` claim.

## Prerequisites
- Running gateway.
- Rider must be `ACTIVE` (`/delivery/me`); onboarding is portal work.
- Real QA customer with a saved address, plus a seller/product that serve the store.
- `SUPABASE_JWT_SECRET` in `server/gateway/.env` or the environment.

## Run
```bash
cd server/gateway
go run ./cmd/rider-qa --scenario=full-trip --gateway=https://api.faazio.com \
  --rider-phone=9876543210 --customer-phone=9123456780 \
  --seller-id=<uuid> --product-id=<uuid> --address-id=<uuid>
```
Flags: `--scenario` (`full-trip`, `fleet-cascade`, `stacked-orders`, `chaos-guards`),
`--rider-pool` (extra ACTIVE rider phones), `--store-lat/-lng`, `--drop-lat/-lng`, `--json`,
`--env-file`. Exit code is 1 on any failed check.

## Scenarios
- **full-trip**: COD order → seller NEW→ACCEPTED→PACKED → auto-dispatch → rider accept → pickup OTP
  → AT_CUSTOMER → OTP from the customer inbox → DELIVERED → payout row. The rider beats at the
  stop's own coordinates before each geofenced transition (pickup, handover).
- **fleet-cascade**: riders staggered 250 m apart with 10 s heartbeats; nearest wins, each rejection
  re-scores to a different rider with attempts incremented.
- **stacked-orders**: one rider up to `maxCapacity`; active list, route sequence, no over-assignment.
- **chaos-guards**: bad coordinates, offline accept, unknown order, pack-before-accept, double
  accept, bad stop status, deliver-before-pickup, wrong OTP, duplicate idempotency key, plus a
  pickup arrival and a handover attempted from 5 km away (`422 geofence_too_far`; the refused
  handover does not consume the OTP attempt, so the correct code still completes it).

## Audited gaps
- Rider routes are `/delivery/*`; there is no `/rider/*` prefix. Flavour is `delivery`
  (`com.faazio.deliverypartner`), not `com.faazio.rider`.
- No WebSocket/SSE: offers arrive via FCM push plus polling (`/delivery/active`, `/notifications`).
- Seller states are NEW → ACCEPTED → PACKED; there is no PREPARING.
- Server-side geofencing exists only as the configurable arrival/completion radius
  (`DELIVERY_GEOFENCE_MAX_METERS`, default 250 m, applied when the rider heartbeat and the stop
  coordinates both exist). There is no continuous in-trip trail validation or speed check.

## Tests
`go test ./cmd/rider-qa/ -count=1` — `TestMintedTokenPassesGatewayVerifier` runs the issuer against
the gateway's own `auth.Middleware`; `TestVerifyDeliveryOTPPayloadMatchesGateway` decodes the
handover call with unknown fields rejected (the gateway's own rule);
`TestCallResultIsARealNilOrAnAPIError` pins that a 2xx call returns a real nil, not a typed-nil
`*apiError`; `TestStopViewPoint` pins the stop-coordinate fallback the geofenced stops rely on.
