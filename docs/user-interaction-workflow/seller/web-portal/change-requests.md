# Seller detail change requests (bank account, COD, shop details)

**Status:** Complete
**App:** `client/web/platform` (seller console + Super Admin)
**Routes:** `/seller/settings` (Bank & shop tab), `/admin/super/seller-change-requests`
**Trigger:** Seller opens **Settings → Bank & shop**, or Super Admin opens **Supply → Seller change
requests**.

## Why it exists

A change that moves money (the payout account) or a customer-facing promise (cash on delivery, the
shop's name/address/hours) is not applied by the seller. The seller files a **request**; a
SUPER_ADMIN applies or rejects it. The value in force is captured by the gateway when the request is
filed, so the reviewer always sees a real before/after.

## Steps (seller)

1. **Settings → Bank & shop** shows, in order:
   - the seller's own change requests (newest first) — `PENDING` reads "Waiting for review",
     `REJECTED` carries the reviewer's reason, `APPROVED` is done;
   - **Currently applied bank account** — beneficiary, masked account, IFSC, bank, UPI;
   - **Shop details** — name, address, phone, hours, owner and contact email.
   The **Cash on delivery** switch was removed from Settings (the seller can no longer flip
   `directory.stores.accepts_cod` here); a `COD_SETTINGS` request already filed still renders in
   the request list above and the Super Admin approval flow below is unchanged.
2. **Bank** → `Request a change` → fill beneficiary/account/IFSC (bank name and UPI optional) →
   `Send request`. The full account number is masked on the device; only the tail is sent.
3. **Shop details** → `Request a change` → edit any of the fields → `Send request`. Only the fields
   that changed travel, so an untouched field is never cleared on approval.
4. Every submit answers with the exact toast **"Change request submitted for Super Admin approval."**
   and the new row appears at the top of the request list.

At most one `PENDING` request per field group is allowed (per field, per account). A second attempt
while one is waiting is refused with `409 request_pending` — the console shows the failure toast and
the live value is untouched.

## Steps (Super Admin)

1. **Supply → Seller change requests** (`/admin/super/seller-change-requests`).
2. Filter **Waiting / Approved / Rejected / All**. Each row shows the seller, the shop, the change
   type, the **Current → Requested** pills (one per changed field), the seller's note, when it was
   filed and its status.
3. **Approve** — the gateway applies the payload and marks the request `APPROVED` in one transaction,
   purges the seller + shop-list cache subtrees and writes an audit row
   (`SELLER_CHANGE_REQUEST_APPROVED`). The seller sees the new value on the next read.
4. **Reject** — the dialog requires a reason (min 4 characters). The request becomes `REJECTED` with
   `reviewReason`, the live value is left exactly as it was, and the seller reads the reason under
   the change-request list.

## API

| Step | Call |
|---|---|
| Seller's own requests | `GET /sellers/{id}/change-requests` |
| File a request | `POST /sellers/{id}/change-requests` → `202` + the PENDING row |
| Seller bank edit (`PUT /sellers/{id}/bank-account`) | answers `202` + a PENDING `BANK_ACCOUNT` request for a seller; the reviewer roles keep the direct write |
| Review queue | `GET /admin/seller-change-requests?status=PENDING` |
| Decide | `PATCH /admin/seller-change-requests/{requestId}/approve` · `…/reject` |

Request types: `BANK_ACCOUNT` (`sellers.bank_accounts`), `COD_SETTINGS`
(`directory.stores.accepts_cod`), `SHOP_DETAILS` (`directory.stores` name/address/phone/open_time/
close_time + `sellers.sellers.owner_name`/`contact_email`). Table:
`sellers.seller_detail_change_requests` (migration `0212`).

## Success / error / empty

- **Success:** the request appears with `PENDING` at the top of the seller's list; the live values are
  unchanged until a Super Admin approves.
- **Error:** `409 request_pending` (a second request for the same field), `400 bad_request` (a
  full/unmasked account number, a bad IFSC or UPI, equal open/close times, an invalid email),
  `404 not_found` (a shop that is not this seller's). Every failure leaves the live value alone.
- **Empty:** "No change requests" on the admin board; nothing is rendered above the seller's forms
  until the first request exists.
