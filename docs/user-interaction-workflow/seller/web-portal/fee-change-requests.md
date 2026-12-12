# Platform-fee change requests (seller surface removed)

**App / route:** none. The seller portal page `/seller/fee-change-request`, its Money/Stores entry
links, the seller mobile `SellerPlatformFeeRequest` screen and the gateway endpoint
`POST /sellers/{id}/platform-fee-request` were **removed**. `/seller/fee-history` remains, read-only.

**Status:** Removed on the seller side. The admin review boards are unchanged.

## What a seller can no longer do

- Open `/seller/fee-change-request` (the page no longer exists) or reach it from
  `/seller/stores`, `/seller/money`, the Explore tiles or `/seller/fee-history`.
- Open the account card "Request a fee change" in the seller mobile app, or the "Request change"
  action on a live shop row in the seller registration screen.
- File a request: the gateway no longer mounts `POST /sellers/{id}/platform-fee-request`, so no
  seller client can insert a new `PENDING` row.

## What still works

- `/seller/fee-history` lists the caller's own requests from
  `GET /sellers/{id}/platform-fee-requests` (`old% → requested%`, requested-at, the seller's own
  `seller_note` and the status). It is a read: there is no create action on it.
- The district and super admin boards (`/admin/district/fee-change-requests`,
  `/admin/super/fee-change-requests`, and the mobile `FeeChangeRequestsScreen`) still list pending
  requests and approve or reject them.

## Data path

- `GET /sellers/{id}/platform-fee-requests` → `sellers.seller_fee_change_requests`
  (RLS/scope: the owning seller, or an admin for the seller's district/state).
- `PATCH /seller/fee-change-requests/{id}/approve|reject` → `APPROVED` copies `requested_fee_pct`
  onto `directory.stores.platform_fee_pct`; `REJECTED` stores `review_reason`.
- No endpoint inserts a seller-filed request any more; existing `PENDING` rows (0049/0072/0106) are
  still reviewable, so the approval path stays live.

## Success / error / empty

- **Success:** the history page reads the caller's rows; there is no submit action to succeed.
- **Error:** the gateway message is surfaced verbatim when the history read fails.
- **Empty:** "No fee change requests found" on `/seller/fee-history`.

## Known gaps

- **No cancel.** Status `CANCELLED` exists in the schema, but no endpoint or UI cancels a pending
  request.
- Fee/cover still have no seller editor: `PUT /seller/stores/{id}/fee` is admin-only by design, which
  is now the only way a shop's fee changes outside an admin approval.

## Linked docs

- [`../onboarding/store-setup.md`](../onboarding/store-setup.md) — vendor profile + fee authority
- [`../../../architecture/web-portal.md`](../../../architecture/web-portal.md) — seller/admin routes
- [`../../../architecture/db-schema.md`](../../../architecture/db-schema.md) §12.24 — `0049`/`0072`/`0106`
