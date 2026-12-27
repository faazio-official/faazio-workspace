# Future reference — in-app voice, masked / toll-free calling

**Status: parked (disabled at runtime). Active experience is direct native `tel:` calling.**

Faazio uses direct phone numbers and the device dialer (`tel:` / `ACTION_DIAL`), like `mailto:`.
In-app voice (100ms/VoIP rooms), masked-number PSTN bridging and `1800`/toll-free placeholders are
kept in the tree as future reference; nothing calls them in production while their flags are off.

## Active direct-calling contract

- Customer ↔ seller: customer sees `directory.stores.phone` (never the owner's personal phone) from
  `ACCEPTED` through delivery. Empty/garbage `shop_phone` is projected as an honest
  `SHOP_PHONE_UNAVAILABLE` contact, never a fallback number.
- Customer ↔ rider: assigned rider's login phone while `OUT_FOR_DELIVERY` and the delivery job is
  `ACCEPTED`; hidden before assignment, on terminal states, after reassignment and on stacked jobs
  that belong to another rider.
- Seller ↔ customer: `checkout.users.phone` while the seller-scoped order is accepted through
  delivery (`GET /seller/orders/{orderID}` → `customerContact`).
- Seller ↔ rider: `delivery.delivery_boys.phone` while the delivery job is `ACCEPTED` and still
  assigned to the order (`riderContact`).
- Rider ↔ customer / rider ↔ shop: `customerPhone` on an accepted active DROP stop,
  `shopPhone`/`shopContact` on a PICKUP stop (kept visible through the RTO return leg).
- Policy lives in `server/gateway/internal/platform/contact/contact.go`; every projection goes
  through `CanExposeDirectPhone`, `Contact` and `Unavailable`.

## What is parked, and where

| Area | Location | Runtime state |
|---|---|---|
| Server flags | `internal/platform/config/config.go` — `EnableInAppVoice`, `EnableTollFreeMasking` | default `false` (`ENABLE_IN_APP_VOICE`, `ENABLE_TOLL_FREE_MASKING`) |
| Call routes | `internal/delivery/handler.go` (`/delivery/{orderID}/call`, `/delivery/calls/*`) behind `requireCalling` | return `501 FEATURE_DISABLED` while both flags are off |
| PSTN webhook | `POST /delivery/calls/pstn-webhook` | same `501` while disabled |
| Providers/controller | `internal/delivery/call_provider.go`, `call_handler.go` | retained; only select VOIP/PSTN when the matching flag is on |
| Mobile controller | `client/mobile/src/features/call/`, `features/{customer,delivery-partner}/calling/` | `CALLING_ENABLED = false` in `src/lib/config.ts`; bootstrap and `ActiveCall` routes gated |
| Active call screens | `features/customer/screens/ActiveCallScreen.tsx`, `features/delivery-partner/screens/ActiveCallScreen.tsx` | unreachable while the flag is false |

## Reactivating

1. Set the gateway flags (`ENABLE_IN_APP_VOICE=true` / `ENABLE_TOLL_FREE_MASKING=true`) and provider
   credentials.
2. Flip `CALLING_ENABLED` to `true`; the controller bootstrap and ActiveCall routes re-register.
3. Re-check the call-surface visibility windows against the direct-call policy before exposing any
   masked number; direct numbers remain the fallback.
