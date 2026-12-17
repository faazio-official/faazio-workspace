# Rider controls (district & super admin)

**Routes:** `/admin/district/delivery/controls` and `/admin/super/delivery/controls`
**Component:** `client/web/platform/src/components/delivery/DeliveryControlsBoard.tsx`
**API:** `client/web/platform/src/lib/api/delivery.ts`

## Trigger

Admin opens **Rider controls** in the Supply group of the sidebar (capability `riders.read`).

## Steps

1. **Active riders table** — loads active riders (`GET /admin/delivery-boys?status=ACTIVE`), showing health score (`healthScore`), active order block and incentive restriction with their end times. **Block 24h / Unblock** sets or clears `orderBlockedUntil`; **Restrict 24h / Lift restriction** sets or clears `incentiveRestrictedUntil` via `PUT /admin/delivery-boys/{id}/controls`.
2. **Blackmarks** — pick a rider and reason (`ADMIN`, `DELAY`, `FACE_MISMATCH`, `OVERRIDE_ABUSE`), optional note, **Add blackmark** → `POST /admin/delivery/blackmarks`. The table lists existing blackmarks with health delta and status; **Revoke** calls `POST /admin/delivery/blackmarks/{blackmarkId}/revoke` and reverses the health delta. A `FACE_MISMATCH` or severe blackmark blocks orders for 24h and restricts incentives for 7 days on the rider.
3. **Incentive rules** — enter title, metric (`DAILY_ORDERS`, `WEEKLY_ORDERS`, `REFERRALS`), threshold and bonus (₹) → `POST /admin/delivery/incentive-rules`. **Pause / Activate** toggles `active` via `PUT /admin/delivery/incentive-rules/{ruleId}`. These rows are the only source for the rider app's incentive cards.

## Success / error / empty

- Each action shows a toast on success or the gateway error on failure and reloads all three tables.
- Empty states: "No active riders", "No blackmarks", "No incentive rules".
