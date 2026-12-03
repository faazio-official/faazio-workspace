# Super admin — district admins (roster, vertical scope, invite hand-over)

**App / route(s):** portal `/admin/super/district-admins`
(`app/admin/super/district-admins/page.client.tsx`) and the district drill-down
`/admin/super/districts/[code]` (`app/admin/super/districts/[code]/page.client.tsx`). Both mount the
shared slide-over `src/components/admin/DistrictAdminDrawer.tsx`.
**Status:** Shipped
**Trigger:** SUPER_ADMIN opens **Governance → District admins**, clicks **Assign admin** on the roster
page, or clicks **Assign admin** / the empty-roster CTA on a district drill-down.

## Steps

1. **Roster read.** The page loads `GET /district-admins` (every district; the store is also hydrated
   at login) and `GET /admin/portal-users` (the logins, for the invite/lifecycle badges and the
   pre-submit one-person-one-role lint). A **state** filter (`All states` default) + search narrow the
   table; the coverage bar follows the selected state (`covered / districts-in-state`) instead of a
   hardcoded district.
2. **Assign.** *Assign admin* opens the drawer. There is no state/district filter in the drawer: one
   **searchable district dropdown** (`Combobox`, filter by district name or code) picks the district.
   From a drill-down the district is shown locked to the URL's `code`, and an uncovered-district chip
   opens it locked to that district.
3. **Form.** District (searchable dropdown), Name, Email, Phone (10-digit, prefix-normalised), **Login** mode
   (`Send invite` / `Set temporary password` / `No login yet`) and **Vertical access** (Mart / Food /
   Pharma, all on by default). Email duplicates are blocked inline before submit; a shared phone is an
   amber soft warning.
4. **Submit.** `createDistrictAdminWithLogin()` → `POST /district-admins` writes the roster row and —
   for invite/password modes — the `DISTRICT_ADMIN` portal login in **one transaction**:
   - `inviteMode:true` → the server mints a one-time, 7-day token, stores only its SHA-256 hash, and
     returns the raw token once. The gateway then emails the invite through the portal's nodemailer
     route and the result rides back as `inviteEmail` (`{sent, recipient?, error?}`). The drawer says
     **Invite emailed** (or **Invite link** with an "email unavailable" note when SMTP is unset) and
     always shows the link + copy button.
   - `password` mode → the login is created with `must_change` locked true; the temporary password is
     shown once with a copy button.
   - `issueLogin:false` → roster only (No login badge + one-click **Issue login** later).
5. **Roster actions.** **Edit** updates name/email/phone/district + verticals (`PUT
   /district-admins/{id}`; an email change mirrors onto the linked login). **Deactivate/Reactivate**
   flips the roster and its login (deactivating revokes the login's refresh sessions). **Delete**
   removes the roster and the linked login (7-day audit trail retained). A **pending** row shows
   **New invite link** (`POST /district-admins/{id}/resend-invite`) which rotates the token, emails
   the new link and still copies it; the toast says **New invite emailed** when the send succeeded and
   **New invite link copied** (with "email is unavailable") otherwise. A row whose `inviteExpiresAt`
   has passed is shown as **Invite expired** and can be re-invited the same way.
6. **Drill-down.** `/admin/super/districts/[code]` lists that district's admins with their vertical
   badges and Active / Pending invite status; the **Assign admin** button opens the drawer locked to
   the district.

## State

- `useDistrictAdmins()` — the roster slice (refreshed from `GET /district-admins` on mount).
- `listPortalCredentials()` — local `creds` state for the login badges + duplicate lint.
- Page-local: `query`, `stateFilter`, `lockedDistrict`, `drawerOpen`, `editing`/`draft` (edit
  sheet), `resending`.
- Drawer-local: `mode`, form fields, `created` (the one-time invite link / temp password), errors.

## Data path

- `createDistrictAdminWithLogin()` → `POST /district-admins` → `admins.district_admins` +
  `admins.portal_users` in one tx (`internal/admins` `Provisioner.Create`). Vertical flags →
  `mart_access`/`food_access`/`pharma_access` (`0130`). Invite → `invite_status='pending'`,
  `invite_token_hash`, `invite_expires_at` (`0131`).
- `resendDistrictAdminInvite()` → `POST /district-admins/{id}/resend-invite` → rotates the hash/expiry.
- `updateDistrictAdmin()` → `PUT /district-admins/{id}` → roster identity + active + verticals, login
  kept in sync by `lower(email)`.
- `deleteDistrictAdmin()` → `DELETE /district-admins/{id}` → roster + linked login removed in one tx.
- `districtAdminInviteUrl(token)` builds `/accept-invite/admin?token=…` (see
  [`district-admin-invite-accept.md`](./district-admin-invite-accept.md)).
- Vertical flags are enforced server-side: the login token carries the three flags and every
  district-admin moderation/list surface checks them (`auth.CanAccessVertical`/`AllowedVerticals`) —
  product, add-on, store fee/live/cover, seller/enquiry/fee-change decisions and queues, district
  orders, promo campaigns/opt-ins/caps, and blood-board moderation. A row outside the granted
  verticals answers `404` (not `403`) so its existence is not disclosed.
- **District availability (`0178`).** The unticked verticals are also the district's switch for the
  customer app: `GET /geo/districts` returns `verticals: {mart, food, pharma}` per district, on when
  at least one **active** district admin keeps the vertical ticked (all three stay on while the district
  has no active admin). The customer app then shows **"<Mart|Food|Pharma> from Faazio is not active in
  your area"** on that sub-app's home page instead of the feed
  ([authority](../../customer/home/sub-app-vertical-unavailable.md)) and POSTs
  `/geo/district-verticals/view` once per visit. Each visit is counted in
  `admins.district_vertical_views` (one row per district+vertical+sha256(account)); the roster's
  **Access** column strikes the switched-off app name and shows the district's distinct-customer count
  next to it (`GET /admin/district-verticals/views`, polled live; tooltip carries viewers, page loads
  and the reset rule). Every roster create/update/delete and every view report clears the counters of
  verticals that are live again, so a later switch-off starts from zero. A vertical that one admin
  unticked stays live while another active admin in the district keeps it.
- Invite delivery is the portal's nodemailer route (`/api/internal/email/district-admin-invite`) plus
  the copied link fallback; there is no WhatsApp provider. With SMTP unset the flow degrades to
  copy-only and reports `email_not_configured`.

## Success / error / empty

- **Success:** the admin appears in the roster immediately (store update) and, for invite/password
  modes, a login exists; the one-time secret (invite link or temp password) is shown once.
- **Duplicate email:** `409` with a role-specific code (`email_used_by_super_admin`,
  `email_used_by_seller`, `email_has_district_login`, `email_has_district_roster`) → inline field
  error, form kept.
- **Shared phone:** `201 warnings[]` — the admin is created and an amber note is shown.
- **Weak password:** `400 weak_password` (≥12 chars, not common) in password mode.
- **Empty:** "No admins yet" with the assign CTA; a filtered empty state offers to clear the filter.
- **Resend on a non-pending login:** `409 invite_not_pending` → toast.

## Known gaps

- Invite email depends on SMTP being set on the portal deployment; with it unset the flow degrades
  to a copied link and says so — see [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).
- The drill-down roster is read-only (edit/deactivate/delete live on the roster page).

## Linked docs

- [`district-admin-invite-accept.md`](./district-admin-invite-accept.md) (the invitee's side)
- `docs/architecture/db-schema.md` §12.46 (vertical scope + invite lifecycle)
- `docs/architecture/server-gateway-plan.md` (portal identity writes)
- `docs/architecture/monolith-breakdown.md` §1 (admins row)
- `docs/architecture/web-portal.md` (super-admin route table)
