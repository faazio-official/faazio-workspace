# Incentives, referrals, health & own payment QR

**Status:** Implemented.

## Trigger

Rider opens the **Pocket/More** tab (`src/delivery/screens/MoreScreen.tsx`) or the **Feed** tab (`src/delivery/screens/FeedScreen.tsx`); opens the **Payment QR** screen (`src/delivery/screens/PaymentQrScreen.tsx`); or taps the referral card in More.

## Steps

1. **Incentives (More):** the "Milestone bonuses" card renders the active rules from the gateway with `current/threshold` progress and earned total. When `incentive_restricted_until > now()` the gateway returns `restricted: true` and the card shows "Incentives paused" instead of any slab. Loaded via `gateway.getDeliveryIncentives()` in `MoreScreen.tsx`.
2. **Daily progress (Feed):** `FeedScreen.tsx` fetches the same status and passes the `DAILY_ORDERS` rules to `deliveryProgress(completed, rules)`; the segmented block count and next-bonus label come from those rules, never a hardcoded slab.
3. **Referral (More):** the referral modal shows the rider's own code (`referralCode`), shares it via the system share sheet, and offers an "Enter a referral code" input that calls `gateway.applyDeliveryReferral(code)` then updates the rider store and reloads referral status.
4. **Own QR (Payment QR):** the screen shows the rider's `upiQrUrl` when set, otherwise the hub QR from app config. "Upload my QR" picks a photo (`react-native-image-picker`), uploads it via `gateway.uploadShopPhoto` → `POST /media/avif`, confirms it as owner type `QR` (`confirmMedia`), resolves its public URL (`resolvePublicMediaUrl` → `GET /media/resolve`) and saves it with `gateway.updateDeliveryUPIQR(url, assetId)` → `PUT /delivery/me/upi-qr`.

## State

`useDeliveryPartnerStore` (`rider`, `setRider`). Incentives, referral info and QR upload state are local to their screens.

## Data path

`GatewayClient.getDeliveryIncentives` → `GET /delivery/incentives` → `delivery.incentive_rules` + `delivery.rider_incentives` + period counts.
`getDeliveryReferral` / `applyDeliveryReferral` → `GET /delivery/referrals` / `POST /delivery/referrals/apply` → `delivery.rider_referrals`, `delivery.delivery_boys.referral_code`.
`updateDeliveryUPIQR` → `PUT /delivery/me/upi-qr` → `delivery.delivery_boys.upi_qr_url` / `upi_qr_asset_id`.

## Success / error / empty

- No active rules → "No incentives running". Restricted → "Incentives paused". Rules fetched but no completed trips yet → progress 0, next bonus shown.
- Referral apply failure (invalid code, own code, already referred) shows the gateway error in an alert.
- QR upload failure keeps the previous QR visible and shows the error text; if neither own nor hub QR is resolvable the screen shows "QR unavailable" with Retry.

## Admin side

District and super admins manage rider health, order blocks, incentive restrictions, blackmarks and incentive rules from **Rider controls** (`/admin/district/delivery/controls`, `/admin/super/delivery/controls`; `DeliveryControlsBoard.tsx`). Creating a `FACE_MISMATCH` or severe blackmark blocks orders for 24h and restricts incentives for 7 days on the rider immediately.
