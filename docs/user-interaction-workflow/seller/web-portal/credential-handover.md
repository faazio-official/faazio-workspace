# Super admin — seller credential hand-over (approve → share the login)

**App / route(s):** portal `/admin/super/sellers`, `/admin/district/sellers/[id]`,
`/admin/super/credentials`
**Status:** Shipped
**Trigger:** A seller application is approved (by a district admin after KYC, or by a super admin
overriding from the platform sellers board). Approval auto-provisions the seller's portal login, so
the approving admin must be able to hand that login to the seller — usually over WhatsApp.

## Why this flow exists

The gateway mints the login **server-side on approval** (`setStatus`/`verifyKYC` →
`ProvisionSellerLogin`): a `SELLER` `admins.portal_users` row scoped to `seller_id`, `must_change=true`,
password from `crypto/rand`, Argon2id-hashed at rest (`password_hash` is the sign-in authority).
Since 0181 a second, sealed copy (`password_view`, AES-256-GCM under `PORTAL_PEPPER`) is written
whenever the password is set — console create/reset/mint, a holder change, or invite acceptance — so
**Portal credentials → View** can show the current password. Rows whose password predates the archive
have no copy.

Before this flow the super-admin board used a fire-and-forget `PATCH` and discarded that response:
the seller was activated with a login whose password nobody had seen. The board now awaits the call
and surfaces the credential.

## Steps

### A. Approve from the platform sellers board (`/admin/super/sellers`)

1. Open **Platform → Sellers**, filter by status/state/district, find the applicant.
2. Press **Activate**. The button enters an "Activating…" state while the `PATCH` is in flight.
3. A sheet opens with the one-time login: **email**, **temporary password** (only when
   `credential.created` is true), and the actions:
   - **Copy login** → `email\npassword` on the clipboard.
   - **Share on WhatsApp** → opens `wa.me/<contact phone>` pre-filled with the portal URL, email and
     temporary password. With no usable phone on file the message is copied instead and a toast says so.
4. Closing the sheet discards the password from the page, but it stays retrievable: **Portal
   credentials → View** shows the same password again (flow B).

Edge cases rendered by the same card:

- `credential.created = false` — an existing login for that seller was reused and its password was
  **not** changed, so only the email is copyable.
- `credential.skipped = true` — no login was minted (typically `contact_email` already belongs to
  another account). The card states the reason and links to `/admin/super/credentials`, where the seller
  is a row on the single board (flow F) with a one-click retry.
- The gateway can refuse an activation; the row rolls back to its previous status and an error toast
  shows the server message, so the UI never claims a status the DB does not have.

### F. Create a login (`/admin/super/credentials`)

An approval's provisioning is best-effort: a missing/invalid contact email, or one that already belongs
to another portal login, only **skips** it — the seller is still approved. Since `0209` that verdict is
persisted on the account (`sellers.sellers.login_state` = `PENDING_APPROVAL` | `PROVISIONED` |
`SKIPPED` | `FAILED`, with the exact `login_block_reason`).

1. **One table** lists every issued login **and** every seller that still has none — `No login yet`
   (`ACTIVE`, provisioned was skipped) or `Awaiting approval` (`PENDING_REVIEW`) — with the seller's
   **Web** / **App** source badge and the exact block reason. Rows that need work sort above the
   issued logins. The **Sellers** / **Admins** / **Trash** tabs, the one search box (shop, owner, phone,
   email) and the **Filter** popover (state, district) apply to the whole board.
2. **Create credential** in the header opens one sheet. A **Seller** is picked from a searchable list
   of the sellers on this board that have no login (their shop and contact email fill in; the login
   email stays editable) and is minted with `POST /sellers/{id}/provision-login`. A seller still
   awaiting approval is approved first (`PATCH /sellers/{id}/status` with `ACTIVE`) and the credential
   that approval minted is shown instead; an edited login email is sent with that same `PATCH` as
   `loginEmail`, so an address that already belongs to another portal login is overridden in one step
   (the seller's `contact_email` is never rewritten). When the approval's provisioning still comes
   back without a credential, the sheet immediately retries `POST /sellers/{id}/provision-login` with
   the typed address and opens **Credential ready** — never a second sheet and never an automatic
   notification or WhatsApp send (the hand-over stays a manual button). A **District admin** takes a
   district, a name, an email and a generated temporary password, minted with
   `POST /admin/portal-users`. Both end in the **Credential ready** dialog (copy email/password,
   WhatsApp hand-over).
3. On a row with no login, **Approve & create login** approves and opens that dialog, and
   **Create login** opens the sheet pre-filled for that seller.
4. A refused provisioning answers `409 login_skipped`: the sheet shows the exact reason and keeps the
   alternate login email editable. When the reason is **another seller's login** on that email, the
   warning carries one inline action — **Override & Reset Login for This Seller** — beside the still
   editable email input (`0209`). It calls the same endpoint with `forceOverride: true`, which
   reassigns that `admins.portal_users` row to this seller with a fresh password, and the **Credential
   ready** dialog opens at once. The seller who lost the login records `SKIPPED` ("Login reassigned by
   super admin") and reappears on the board as a seller that needs one. An email that belongs to an
   admin login, or to a seller **staff** credential, is refused just the same and never offers the
   override.
5. Every verdict is audited (`SELLER_LOGIN_SKIPPED` on a skip/failure, `SELLER_LOGIN_PROVISIONED` on
   success, `SELLER_LOGIN_REASSIGNED` on the seller that lost a reassigned login) and the board
   re-reads, so a retried seller moves out of the list the moment a login exists.
6. On `/admin/super/sellers` an `ACTIVE` seller whose `loginState` is `SKIPPED`/`FAILED` carries a
   **No portal login** warning badge with the exact `loginBlockReason` under it, plus three actions:
   **Resolve Login** (re-runs the activation: a freed address mints the login, a colliding one opens the
   collision dialog below), **Retry Login** (opens the same sheet, normally to mint on an alternate
   email) and **Assign / Reassign Login**, which after one confirmation calls
   `POST /sellers/{id}/provision-login` with `{forceOverride: true}` on the seller's `contact_email`
   and opens **Credential ready** at once — the login collision behind a recently approved shop that no
   sign-in can reach is fixed from the row itself, without first reproducing the refusal in the sheet.
7. The retry sheet (**Provision login**, opened from a row or **Retry Login**) offers the same
   **Override & Reset Login for This Seller** button on that refusal, so a super admin never hits a
   dead end there either.

### G. Resolve a login-email collision (`/admin/super/sellers`)

An approval no longer commits when the seller's contact email already belongs to another portal login:
`PATCH /sellers/{id}/status` answers `409 login_email_conflict` **before** the status change, naming the
account that holds the address (`existingSellerId`, `existingEmail`, `existingBusinessName`,
`existingStoreCount`), and the seller stays in review. **Activate** on a row, and **Resolve Login** on an
`ACTIVE` row whose login was skipped, both open the **Login email already in use** dialog:

1. The dialog names the account that already signs in with the address and how many shops it runs,
   and says that one login carries several Mart, Food or Pharma shops.
2. **Merge store into existing account** (recommended) — `POST /sellers/{id}/merge-into/{existingSellerId}`.
   Every shop of this application moves under the existing login, published, and appears in that
   merchant's **Store Switcher**; the second application is retired (`REJECTED`, `login_state='SKIPPED'`,
   `login_block_reason='Merged store(s) into …'`). No password is reset and nothing is handed over.
   When the merge is confirmed from the seller's detail page, the page navigates straight back to
   `/admin/super/sellers` instead of re-reading the retired seller.
3. **Use a different login email** — the typed address is sent as `loginEmail` on the same `PATCH`
   (or on `POST /sellers/{id}/provision-login` when the row is already `ACTIVE`); the account's
   `contact_email` is never rewritten.
4. **Transfer login to this seller** — one confirmation, then the same `PATCH` with
   `forceOverride: true` (or `POST /sellers/{id}/provision-login` with `{forceOverride: true}` when the
   row is already `ACTIVE`): the credential is repointed here and its password is reset, the previous
   owner records `SKIPPED` ("Login reassigned by super admin"), and **Credential ready** opens so the
   new password can be copied. Only for an abandoned older account.
5. Every outcome is audited (`SELLER_LOGIN_CONFLICT` on the refusal, `SELLER_MERGED` on the merge,
   `SELLER_LOGIN_PROVISIONED`/`SELLER_LOGIN_REASSIGNED` on the retries), the roster and the directory
   caches are purged for both accounts, so the merged shops appear on the very next read.

### B. View a credential password (`/admin/super/credentials`)

1. Switch to the **Sellers** role tab (or **All**) and find the credential row.
2. Press **View** (next to **Reset**). A dialog fetches
   `GET /admin/portal-users/{id}/password`, shows the password masked, and offers
   **Show/Hide** and **Copy**.
3. The gateway reveals the current password whether it was set by a superadmin or by the holder;
   every password set/change is sealed. A password that predates migration 0181 has no sealed copy,
   so the dialog explains this and offers **Reset to issue a viewable password**.
4. Every reveal is audit-logged as `PORTAL_USER_PASSWORD_VIEW` (actor + IP hash only, never the
   password).

### C. Reset a login (`/admin/super/credentials`)

1. Press **Reset** on the row. A fresh strong password is generated and applied with
   `PUT /admin/portal-users/{id}/password` (`forceChange`); its sealed copy is stored so **View**
   stays consistent, and the **Credential ready** dialog opens with the new password so it can be
   copied immediately.
2. Copy it and send it over the seller's contact phone (WhatsApp).
3. This is a real reset: any previous password stops working immediately and is no longer viewable.

### D. Delete a login (`/admin/super/credentials`)

1. Press **Delete** on a row. An optional reason can be recorded.
2. The login stops authenticating immediately and every session is revoked. It moves to the
   **Deleted** filter with a `purge` timestamp (`deletedAt + 7 days`).
3. **Restore** within 7 days brings it back **deactivated** — reactivate it deliberately. After the
   window the gateway purge removes the row permanently (the email becomes free to re-issue the
   instant it is deleted).
4. The last active super admin and the super admin's own signed-in login cannot be deleted
   (`last_super_admin` / `self_delete`).

### E. Approve from the district seller review (`/admin/district/sellers/[id]`)

**Verify KYC & activate** returns the credential from `POST /sellers/{id}/verify-kyc` and renders the
same card under **Seller login** — identical copy/WhatsApp hand-over.

## State

- Page-local `issued` (sellers board) holds the credential in memory only; dismissing clears it.
  Nothing is persisted client-side.
- `reassigning` (the sellers board row whose login is being taken over) is page-local too: it opens
  the one confirmation in front of `POST /sellers/{id}/provision-login` with `forceOverride: true`.
- `setSellerStatus` is an awaited `PATCH /sellers/{id}/status` with an optimistic status write and
  rollback on failure; it returns the parsed `credential` (or `null` in seed mode).
- `creds` on `/admin/super/credentials` is the live `GET /admin/seller-credentials` half of the board
  (trashed rows excluded) — `listSellerCredentials()` returns `{users, sellers}` — `gaps` is the second
  half (sellers with no login, `0209`), and `trashed` is `GET /admin/portal-users/trash`. Both halves
  render as rows of the **one** table: `Sellers` (logins + sellers without one, actionable rows first),
  `Admins` (district and super logins) and `Trash`. A seller login's state/district resolve through its
  `sellerId` on the seller account; a district-admin login's state resolves from its district master.
- `ready` (the credential a create, reset or approval just minted) is page-local, like `issued` on the
  sellers board: closing the dialog discards the plain-text password, and **View** re-reads the sealed
  copy from the gateway.
- `provisioning` (the alternate-email retry) is page-local too.
- `provisioning` (the retry sheet target) and `handover` (the credential a provisioning retry minted) are
  page-local, like `issued`.
- `override` (the colliding-login offer) is page-local in both provision sheets: a refusal that names
  another seller's login sets it, and editing the email or reopening the sheet clears it.
- `collision` on `/admin/super/sellers` (the seller, the `login_email_conflict` envelope and its
  `approve`/`recover` mode) is page-local too: it opens the collision dialog and is cleared on close, so
  a dismissed dialog leaves nothing armed.

## Data path

- `setSellerStatus()` → `PATCH /sellers/{id}/status` (optional `{reason, loginEmail, forceOverride}`) →
  `sellers/handler.go setStatus` → for `ACTIVE` without `loginEmail`/`forceOverride`, `loginCollision` →
  `portal/seller_login.go CheckSellerLoginConflict` (`collisionVerdict`, read-only) answers
  `409 login_email_conflict` **before** the write, so no seller is approved with a login that can only be
  skipped → `portal/seller_login.go ProvisionSellerLogin` → `admins.portal_users` (Argon2id via
  `PORTAL_PEPPER`), then `Repo.SaveLoginProvision` records the verdict in `sellers.sellers.login_state` /
  `login_block_reason` (`0209`). A `loginEmail` shapes that one mint's address only — `contact_email` is
  never rewritten and the mint sends no notification.
- `mergeSellerInto()` → `POST /sellers/{id}/merge-into/{targetSellerId}` (SUPER_ADMIN) →
  `sellers/handler.go mergeSellerInto` → `repo.go MergeSellerInto` in one transaction: both accounts are
  locked in `seller_id` order, the source's `directory.stores` rows are repointed at the target
  (`approval_status='ACTIVE'`, `is_live=true`, except a FOOD shop without a valid 14-digit FSSAI, which
  `0207` keeps offline), the source becomes `REJECTED` with `login_state='SKIPPED'` +
  `login_block_reason='Merged store(s) into {target}'`, and the response carries `storeIds`,
  `targetBusinessName`, `targetStoreCount`. The handler audits `SELLER_MERGED` and purges the sellers,
  seller-store and seller-menu subtrees plus each moved shop's `Store`/`StoreStatus` keys.
- `verifySellerKyc()` → `POST /sellers/{id}/verify-kyc` → same provisioner + verdict write.
- `provisionSellerLogin()` → `POST /sellers/{id}/provision-login` → `sellers/handler.go
  provisionSellerLogin` (admin-scoped, `ACTIVE` only, optional `{email, forceOverride}`) → the same
  provisioner → `200 {seller, credential}` or `409 login_skipped {reason, credential, conflictingRole,
  conflictingId}`. `forceOverride` calls `portal/repo.go ReassignSellerLogin` (the row is repointed at
  the seller with a fresh hash + sealed `password_view`, `must_change = true`, lockout/failure counter
  cleared), records `SKIPPED` on the seller that lost it and audits `SELLER_LOGIN_REASSIGNED`; an admin
  or seller staff login is never reassigned.
- `listSellerCredentials()` → `GET /admin/seller-credentials` → `portal/handler.go listSellerCredentials`
  → `repo.List` (issued logins, with `source`/`status`/`login_state`/`login_block_reason` joined from
  `sellers.sellers`) + `repo.ListUnprovisioned` (`sellers.sellers` rows with no live login, tagged
  `credentialState: AWAITING_APPROVAL` | `PROVISION_SKIPPED`), both under the same `q` search.
- `resetPortalCredentialPassword()` → `PUT /admin/portal-users/{id}/password` → `portal/repo.go`
  `ResetPassword` (hash + sealed `password_view`).
- `revealPortalCredentialPassword()` → `GET /admin/portal-users/{id}/password` →
  `portal/handler.go revealCredentialPassword` → `repo.PasswordView` → `portal/vault.go` `Open`
  (AES-256-GCM). 404 `password_unavailable` when no sealed copy exists.
- `deletePortalCredential()` → `DELETE /admin/portal-users/{id}` → `portal/repo.go` `SoftDelete`
  (trash + session revoke); `restorePortalCredential()` → `POST /admin/portal-users/{id}/restore` →
  `Restore`. The hourly `portal.Purger` and the on-list sweep run `PurgeDeleted` after 7 days.
- Migration `0128` adds `deleted_at`/`delete_reason` and swaps the email unique index to live rows
  only; migration `0181` adds `password_view`.
- No plaintext credential is stored: `password_view` is ciphertext, refreshed whenever a password is
  set/changed/reset (including `SetPasswordHash` and invite acceptance).

## Success / error / empty

- **Success:** sheet/card shows email + one-time password with copy and WhatsApp actions; a delete
  returns the purge instant.
- **Error:** activation failure rolls the row back and toasts the gateway's message; a failed reset
  toasts and leaves the row unchanged; a restore after the window is `410 trash_expired` and the row
  drops from the list.
- **Empty:** the role tab shows "No credentials here" (with the approval hint for sellers); the
  Deleted tab shows "Nothing deleted".

## Security notes

- The password is shown only in the response body and the admin's browser memory/clipboard — never in
  `localStorage`, the audit log, or the URL. The reveal dialog is masked until **Show** is pressed.
- `password_view` widens the blast radius of a database leak by design (the owner asked for a
  readable password): it is AES-256-GCM ciphertext under a key derived from `PORTAL_PEPPER`, so a DB
  dump alone reveals nothing, but anyone holding both the dump and the pepper can read every current
  password, including one the holder set. Rotating the pepper makes old copies unreadable (View then
  answers 500; Reset re-seals). The Argon2id `password_hash` remains the sign-in authority.
- Every reveal is audit-logged (`PORTAL_USER_PASSWORD_VIEW`); the log holds actor, role and IP hash
  only.
- The override never crosses roles: an admin login (`role != 'SELLER'`) and a seller staff credential
  (`sub_role` set) are refused even with `forceOverride`, so a seller application can never take over
  an admin sign-in or a staff login. The reassignment is audited (`SELLER_LOGIN_REASSIGNED`), the
  previous owner's row records `SKIPPED`, and the dark corner is the previous owner's live sessions:
  the override resets the password but, like every superadmin reset, does not revoke them.
- Every seller must change the password at first sign-in (`must_change`); the new password is sealed
  for superadmin View and the previous ciphertext is replaced.
- A trashed credential cannot authenticate (`deleted_at is null` guards every lookup) and no longer
  blocks its email (live-only unique index); deletes and restores are audit-logged
  (`PORTAL_USER_DELETE` / `PORTAL_USER_RESTORE`).
