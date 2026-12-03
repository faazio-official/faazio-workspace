# District admin — team (district sub-admins)

**App / route(s):** portal `/admin/district/team` (`app/admin/district/team/page.client.tsx`)
**Status:** Shipped (server + UI); migration `0179` must be applied.
**Authority:** `docs/architecture/admin-hierarchy.md`

## Trigger

A district admin needs day-to-day help (order desk, catalog review) inside their own district.

## Steps

1. District admin opens **Overview → Team**. Same console component as the owner's hierarchy screen,
   scoped to `DISTRICT_SUB_ADMIN` rows only.
2. **New sub-admin**: name, email, temporary password. The role is fixed to `DISTRICT_SUB_ADMIN`.
3. **District** — exactly one, picked from the district list. The gateway additionally clamps it to
   the creator's own district.
4. Optional **access ends** and limits, as on the owner screen.
5. **Permissions** — only what the district row's delegation flags allow can be granted; baselines
   show locked; `owner-only` rows are disabled. The gateway rejects anything above the creator's own
   grant.
6. **Create / edit / pause / remove / history** — same requests as the owner screen
   (`/admin/hierarchy/admins*`), authorized by `DISTRICT_SUB_ADMIN` management capabilities.

## Errors

- Quota (`maxSubAdmins`) or out-of-scope district → gateway message shown inline in the drawer.
- No `portalUsers.read` → no-access state.
