# Platform-fee change requests (removed)

**App / route:** none. The seller portal page `/seller/fee-change-request`, its Money/Stores entry
links, the seller mobile `SellerPlatformFeeRequest` screen and the gateway endpoint
`POST /sellers/{id}/platform-fee-request` were **removed** first; the admin review boards
(`/admin/super/fee-change-requests`, `/admin/district/fee-change-requests`, the
`FeeChangeRequestsBoard` component and the portal API helpers
`listFeeChangeRequests`/`approveFeeChangeRequest`/`rejectFeeChangeRequest`) were **removed** after,
since no seller client can file a request any more. `/seller/fee-history` remains, read-only.

**Status:** Removed. Fee changes are made only by an admin editing the shop's fee directly
(`PUT /seller/stores/{id}/fee`, admin-only).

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
  `/admin/super/fee-change-requests`) were removed; the mobile `FeeChangeRequestsScreen` is the only
  remaining review surface and now points at the same dead endpoints (cleanup tracked separately).

## Data path

- `GET /sellers/{id}/platform-fee-requests` → `sellers.seller_fee_change_requests`
  (RLS/scope: the owning seller, or an admin for the seller's district/state).
- `PATCH /seller/fee-change-requests/{id}/approve|reject` → `APPROVED` copies `requested_fee_pct`
  onto `directory.stores.platform_fee_pct`; `REJECTED` stores `review_reason`.
- No endpoint inserts a seller-filed request any more, and the admin review UI is gone from the
  portal; `PENDING` rows stay inert in the table.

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
