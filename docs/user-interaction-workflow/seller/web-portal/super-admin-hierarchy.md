# Super admin — hierarchy (delegated admins)

**App / route(s):** portal `/admin/super/hierarchy` (`app/admin/super/hierarchy/page.client.tsx`)
**Status:** Shipped (server + UI); migration `0179` must be applied.
**Authority:** `docs/architecture/admin-hierarchy.md`

## Trigger

The owner needs someone else to run part of the console — a support lead, a catalog reviewer, a zonal
manager — without handing over the owner account.

## Steps

1. Owner opens **Governance → Hierarchy**. The page loads `GET /admin/hierarchy/capabilities` (the
   registry, baselines, risk) and `GET /admin/hierarchy/admins` (every delegated admin they can see).
2. **New sub-admin** opens the drawer: name, email, role (`SUPER_SUB_ADMIN` or `SUPER_ZONAL_ADMIN`),
   a temporary password (the account must change it on first sign-in).
3. **Districts** — leave the switch off for a global sub-admin, or turn it on and pick districts for
   a zonal admin. An empty list means the creator's own scope.
4. **Access ends** — optional `datetime-local`, sent as RFC3339. Empty means no end date.
5. **Limits** — optional `maxSubAdmins` (how many further sub-admins they may add) and
   `maxPayoutAmount` in ₹ (sent in paisa).
6. **Permissions** — tick capabilities in the matrix. Role baselines show as *role default* and
   cannot be unticked; `owner-only` rows are disabled; `high impact` rows are flagged.
7. **Create** → `POST /admin/hierarchy/admins`. Success appends the row and toasts; a refusal (owner
   only, quota, out-of-scope district, duplicate email) shows the gateway message inline.
8. **Edit** reuses the drawer → `PATCH /admin/hierarchy/admins/{id}`. Changes apply on the target's
   next request (token grant version), no sign-out.
9. **Pause / resume** → `PATCH {active}`. A paused account is refused by auth middleware.
10. **Remove** asks for an inline confirm, then `DELETE /admin/hierarchy/admins/{id}`.
11. **History** opens `GET /admin/hierarchy/admins/{id}/history` — every grant change with actor,
    role, timestamp, before/after.

## Errors and empty states

- No permission: `AdminShell` shows the no-access state for this route when the session lacks
  `portalUsers.read`.
- Empty list: explains that no sub-admins exist yet.
- Failed load: error panel with **Try again**.

## Out of scope on this page

Credential viewing and the last-super guard stay owner-only; they are not offered here.
