# Admin hierarchy and capability authorization (0179)

**Status:** Shipped (server + portal UI). Migration `0179` (same release: `0180` users-list index, `0181` sealed password view).
**Code:** `server/gateway/internal/platform/auth` (registry, enforcement), `internal/platform/authz`
(route → capability map), `internal/hierarchy` (grant CRUD), `internal/approvals` (maker–checker),
`client/web/platform/src/components/admin/` (matrix, scope picker, consoles).

This is the authority for who may do what in the partner portal. The older
`src/lib/auth/permissions.ts` role matrix is no longer the gate on its own: the gateway decides, and
the client mirrors it for navigation only.

## Roles

| Role | Created by | Console | Scope |
|---|---|---|---|
| `SUPER_ADMIN` | seed / owner | `/admin/super` | everywhere; holds `*` |
| `SUPER_SUB_ADMIN` | owner | `/admin/super` | global, limited to granted capabilities |
| `SUPER_ZONAL_ADMIN` | owner | `/admin/super` | granted capabilities, narrowed to listed districts |
| `DISTRICT_ADMIN` | owner (`admins.district_admins`) | `/admin/district` | own district/state |
| `DISTRICT_SUB_ADMIN` | district admin | `/admin/district` | one district, limited to granted capabilities |
| `STATE_ADMIN` | seed | `/admin/district` | state |
| `SELLER` | seller onboarding | `/seller` | own seller |

Only owners can create, edit, expire or delete `SUPER_*` and `DISTRICT_ADMIN` rows. A district admin
may create its own `DISTRICT_SUB_ADMIN` only when the district row's delegation flags allow it, only
inside its own district, and only within its `maxSubAdmins` limit.

## Capability registry

`server/gateway/internal/platform/auth/capabilities.json` is the single definition of every
capability (`key`, `label`, `description`, `scope`, `risk`). The generated TS mirror is
`src/lib/auth/capabilities.generated.ts` (`npm run gen:capabilities`); a drift test fails the build
when the two diverge.

- Role baselines live in the same file (`roles`). `SUPER_ADMIN` is `*`.
- `risk: "owner-only"` capabilities can never be granted to a delegated admin — the gateway rejects
  them, and the matrix shows them disabled. `audit.purge`, credential view and the super seed guard
  stay owner-only.
- The effective set is **role baseline ∪ live grant**.

## Enforcement

`auth.Require` is the gate on the admin surface. It looks the request up in `authz` by method and
`chi` route pattern:

- mapped route → the identity must hold the capability, else `403 {"code":"forbidden","capability":…}`
- unmapped route → fail closed for delegated roles
- `SELLER` keeps its existing per-handler ownership checks

`authz` also maps the admin routes that sit outside `/admin` (`/audit-logs`, `/district-admins`,
`/state-admins`, `/settlements`, `/seller-drafts`, `/seller-inquiries`, …) — those were role-gated
only, which locked every delegated role out.

`internal/server/admin_routes_test.go` walks the real router and fails the build when an admin route
is missing from the map, or a map entry no longer exists on the router. That test is the phase-3
acceptance gate and runs in `.github/workflows/server-gateway.yml` as a named step.

## Grants

`portal_users` carries the grant: `capabilities`, `scope_districts`, `grant_version`,
`grant_expires_at`, `grant_limits`, `parent_user_id`, `delegation_flags`, `granted_by`. Every change
writes an `admins.grant_history` row (before/after, actor, kind). Grants are minted **into the portal
token** at sign-in; the client polls the session so a change lands without a reload. Bumping
`grant_version` is what invalidates an old token's cached grant.

- `grant_expires_at` — an expired grant denies at request time (`grantExpired`), the row is not deleted.
- `grant_limits` — `maxSubAdmins` and `maxPayoutAmount` (paisa). Enforced at the point of action.
- `delegation_flags` — per-vertical / per-feature switches the owner sets on a district row.
- Paused (`active = false`) and must-change accounts are refused by `auth.Middleware`.

The last active `SUPER_ADMIN` cannot be demoted, paused or deleted — a Postgres trigger raises.

## Approvals (maker–checker)

`internal/approvals` stores a request (capability, action, payload, requester) and replays the
registered action only after a second identity approves. The gate sits between the delegated admin's
`grant_limits` and the action: over-limit work is queued instead of executed. Rejection and execution
failure are recorded on the request; nothing partial is written.

## Portal UI

- Navigation is filtered by capability (`nav.ts` per-item `capability`, `AdminShell`); a deep link
  the grant does not include renders the no-access state instead of the page.
- **Hierarchy** (`/admin/super/hierarchy`) and **Team** (`/admin/district/team`) render
  `HierarchyConsole` with a capability matrix (role defaults shown locked, owner-only disabled) and
  a district scope picker.
- **Approvals** (`/admin/super/approvals`) lists the queue by status and decides with an optional
  note.

## Cloudflare / cache note

No new cache key or TTL. A grant change does not purge anything; the session endpoint reads through
and the client polls it.
