# Forensic Report — Admin Hierarchy, Sub-Admin Creation, Role/Scope Management

Forensic inspection of `client/web/platform`, `server/gateway` and `server/supabase/migrations`.
Read-only pass: findings only, no changes proposed as code.

Companion authority: [admin-hierarchy.md](admin-hierarchy.md) (the design the findings are checked against).

---

## 0. Executive summary

There are **three separate admin-management surfaces on the web platform plus a credentials board and a district master**, each backed by a different gateway API, and the database supports **two tiers (Jilla, Zone) that no UI and no create-endpoint can produce**.

| Surface | Path | Component | Gateway API | Roles it manages |
|---|---|---|---|---|
| Hierarchy (delegated) | `/admin/super/hierarchy`, `/admin/district/team` | `HierarchyConsole` | `/admin/hierarchy/*` | `SUPER_SUB_ADMIN`, `SUPER_ZONAL_ADMIN`, `DISTRICT_SUB_ADMIN` |
| District admins | `/admin/super/district-admins` | `DistrictAdminAccounts` + `DistrictAdminDrawer` | `/district-admins*` | `DISTRICT_ADMIN` (roster + login) |
| Portal credentials | `/admin/super/credentials` | `CredentialsPage` | `/admin/portal-users*`, `/admin/seller-credentials` | every login row: `SUPER_ADMIN`, `SUPER_SUB_ADMIN`, `SUPER_ZONAL_ADMIN`, `DISTRICT_ADMIN`, `DISTRICT_SUB_ADMIN`, `SELLER` |
| District master | `/admin/super/districts` | districts page | `/admin/districts*` | geography (not people) |
| Approvals (maker–checker) | `/admin/super/approvals` | approvals page | `/admin/approvals*` | parked destructive actions |
| Customer directory | `/admin/super/users` | users page | `/customers` | read-only customers (grouped under "Governance" nav) |

Roles that exist in auth + DB but **cannot be created from any UI or endpoint**: `JILLA_ADMIN`, `JILLA_SUB_ADMIN`, `ZONAL_ADMIN`, `ZONAL_SUB_ADMIN` (see §3.4, §4.5).

---

## 1. UI components, navigation & overlapping admin pages (`client/web/platform`)

### 1.1 Shell and nav config

- `src/components/layout/nav.ts`
  - `NavItem` interface with optional `capability` gate — lines 46–58.
  - `activeNavHref` longest-prefix matching — 60–79.
  - `DISTRICT_ADMIN_NAV` — 120–142. Relevant: **Team → `/admin/district/team`** (line 122, capability `portalUsers.read`).
  - `SUPER_ADMIN_NAV` — 144–182. Governance group: **Hierarchy → `/admin/super/hierarchy`** (146), Approvals (147), **District admins → `/admin/super/district-admins`** (148, capability `districtAdmins.read`), **Credentials → `/admin/super/credentials`** (149), App config (150), Legal (151), **Users → `/admin/super/users`** (152, capability `portalUsers.read` — but the page is a read-only *customer* directory), **District coverage → `/admin/super/districts`** (153, capability `districts.read`).
- `src/components/layout/AdminShell.tsx`
  - `scope: "DISTRICT" | "SUPER"`; RoleGate allow lists — 106–113:
    - DISTRICT: `["DISTRICT_ADMIN", "DISTRICT_SUB_ADMIN", "SUPER_ADMIN"]`
    - SUPER: `["SUPER_ADMIN", "SUPER_SUB_ADMIN", "SUPER_ZONAL_ADMIN"]` — **no `JILLA_ADMIN` / `ZONAL_ADMIN`**.
  - Capability-filtered sidebar — 74–77; deep-link refusal with `NoAccess` card — 81–82, 273–280, 311–326.
  - ⌘K command palette — 95–104, 285–306. Mobile drawer — 166–174.
  - `mustChange` redirect to `/security` (first-login password rotation) — 85–89.
  - SUPER_ADMIN "Return to super admin" link when browsing the district console — 200–209.
- `src/components/layout/RoleGate.tsx`, `MobileNavDrawer.tsx`, `SidebarNavLink.tsx` — supporting nav primitives.

### 1.2 `/admin/super/hierarchy` — every rendered element

Entry: `app/admin/super/hierarchy/page.client.tsx` (18 lines): `PageHeader` "Hierarchy" + `SectionCard` wrapping `<HierarchyConsole scope="super" />` (lines 2–17).

`src/components/admin/HierarchyConsole.tsx` (684 lines, shared with the district team page via `scope: "super" | "district"`, line 59, 171):

- **Header** 336–349: `Users` icon, title ("Delegated admins" / "Your team", 329), subtitle (330–333), **"New sub-admin" button** (345–348) — disabled until the capability catalog loads (`disabled={!catalog}`).
- **Loading** 351–356; **error + retry** 358–366; **empty state** 368–378 (`ShieldCheck` icon + copy).
- **Roster list** 380–475: one `<li>` per admin (sorted by display name, 191–197):
  - Name, role `Badge` (`ROLE_LABEL` 83–87), status `Badge` (`statusOf` 160–164: Paused / Expired / Active) — 386–398.
  - Meta line: permission count, district count, expiry date — 401–407.
  - Row actions 409–470: **History** (icon button → dialog), **Edit** (opens Sheet), **Pause/Resume** (toggleActive 290–301 → `updateAdmin(active)`), **Remove** with inline confirm/cancel (444–469 → `deleteAdmin` 303–315).
- **Create/Edit Sheet** (the "New sub-admin" drawer) 477–639:
  - Header 479–486: title / description ("temporary password, then set their own").
  - Create-only fields 489–539: **Name** (492–499), **Email** (500–509), **Role select** (510–527, options from `ROLES` 61–81: super scope → `SUPER_SUB_ADMIN`, `SUPER_ZONAL_ADMIN`; district scope → `DISTRICT_SUB_ADMIN` only), **Temporary password** (528–538, type=text, client validation ≥ 8 chars at 246–248).
  - Role hint line 542.
  - **Districts** section 544–571: super-scope "Limit to specific districts" `Switch` (546–558) + `ScopePicker` (559–570; district scope forces exactly one district — validation 249–251).
  - **Access ends** (`datetime-local`) 573–583; **Max sub-admins they may add** 584–593; **Payout limit per approval (₹)** 594–605 (limit serialization `limitsFrom` 124–133 — money stored in paise).
  - **Permissions**: `CapabilityMatrix` 608–620 (catalog from `GET /admin/hierarchy/capabilities`).
  - Form error 622–626; footer Cancel / **Create sub-admin** / Save changes 629–637.
  - `save()` 243–288: create → `createAdmin` (268–278, sends `districtCode` only for `DISTRICT_SUB_ADMIN`, line 275); edit → `updateAdmin` (257–262) with capabilities/districts/limits/expiresAt only.
  - **History Dialog** 641–681 (`adminHistory` per subject, newest first).
- **What the drawer does NOT have**: no delegation flags control, no vertical (MART/FOOD/PHARMA) scope, no password generator, no Jilla/Zone scope picker, no search/pagination of the roster, no per-row "issue/rotate password" or invite link (that only exists on the credentials board).

`src/components/admin/CapabilityMatrix.tsx` (195 lines): searchable grouped checkbox matrix; group labels 17–56; search 100–109; per-group All/Clear 124–140; rows show "role default" chip for baseline capabilities (166–169), "high impact" for `destructive` (170–174), "owner only" chip and a disabled checkbox for `owner-only` (175–179, `disabled` at 158).

`src/components/admin/ScopePicker.tsx` (98 lines): free-text search → district badge chips with remove buttons (43–61); empty selection copy explains "every district is in scope" (63–66). **Districts only — no State / Jilla / Zone picker anywhere in the platform UI.**

### 1.3 `/admin/super/district-admins` — every rendered element

`app/admin/super/district-admins/page.client.tsx` (633 lines), component `DistrictAdminAccounts`:

- **PageHeader + "Assign admin" button** 231–246 (opens `DistrictAdminDrawer`).
- **Coverage card** 248–266: covered/total districts, active admins, pending invites, coverage progress bar.
- **Uncovered-district chips** 268–291: click → locks the drawer to that district and opens it (277–281).
- **Roster SectionCard** 293–500: state `Select` (299–311), search `Input` (312–318), `Table` (337–499) with columns District / Name / Email / Access / Created / Last active / Status / Actions.
  - Access column renders `VerticalAccessBadges` (376–386; component in `DistrictAdminDrawer.tsx` 472–525 — struck-through MART/FOOD/PHARMA badges + unavailable-viewer counts from 0178).
  - Status `StatusPill` stack 391–405: ACTIVE/DEACTIVATED + INVITE EXPIRED / PENDING_INVITE / TEMP PASSWORD / LOGIN / NO LOGIN.
  - Row actions 407–493: **Edit** (opens inline Sheet), **New invite link** (`resendDistrictAdminInvite` 412–422), **Issue login → deep link** `/admin/super/credentials?email=…&role=DISTRICT_ADMIN&district=…` (423–431), **Deactivate/Reactivate** (432–450), **Delete** with `AlertDialog` (451–491).
- **Edit Sheet** 518–628: name/email/phone (526–549), district `Select` (551–568), vertical checkboxes Mart/Food/Pharma (570–585), Save (587–608), "Recent activity" from the local audit store (610–624).
- **Drawer** `src/components/admin/DistrictAdminDrawer.tsx` (525 lines): success panel with invite link / temp password copy + "Add another / Done" (222–283); create form: district Combobox (locked when opened from a chip, 286–307), name/email/phone with duplicate lint (309–361), **login mode Select — "Send invite" / "Set temporary password" / "No login yet"** (363–383, options 50–66), password field with **Copy + Regenerate** buttons using a 16-char generator (385–418; `generatePassword` 41–45, `PASSWORD_CHARS` 39, `MIN_PASSWORD = 12` at 38), **vertical access checkboxes** Mart/Food/Pharma (420–441), submit 445–452.

### 1.4 `/admin/super/credentials` — every rendered element

`app/admin/super/credentials/page.client.tsx` (1107 lines), component `CredentialsPage`:

- Tabs **Sellers / Admins / Trash** with counts (81–87, rendered 608–617); search box (600–607); state + district filter popover (618–681).
- Table 712–885: rows are either an issued login (`PortalCredential`) or a seller login gap (`SellerCredentialGap`, ranked first, 361–367). Role labels incl. "District sub admin", "Super zonal admin", "Super sub admin" (`roleLabel` 95–110); scope column 112–118, 577–581.
- Row actions 803–878: **View** (reveal stored password, dialog 1033–1105, 0181), **Reset** (AlertDialog 909–969 with generator + "Require a password change on first sign-in" checkbox, hidden for SUPER_ADMIN 943–958), **••• menu** → Deactivate/Activate, Delete (reason + trash, 971–996); Trash rows → **Restore** (804–812).
- Create surface: `PortalCredentialCreateSheet` + `CredentialReadyDialog` (888–907, component in `src/components/sellers/PortalCredentialCreateSheet.tsx`) and `SellerLoginProvisionSheet` (1019–1027).
- Deep-link intake from district-admins (246–257).

### 1.5 Other pages under `app/admin/super/`

All folders: `ads, analytics, app-config, approvals, audit, categories, coupons, coverage, credentials, delivery-boys, delivery/payouts, district-admins, district-payouts, districts(+[code]), fee-change-requests, festival, food-master, gst-rates, hierarchy, layouts, legal, notifications, orders(+[id]), payouts, pricing, product-views, products, referrals, rewards, sdui, sell-with-us-drafts, seller-change-requests, sellers(+[id]), settings, users, velocity, zones`. Manual allocation has no folder of its own any more: it is the `?tab=dispatch` view of `zones` (`app/admin/super/zones/page.client.tsx`), with `admin/super/delivery/manual-allocation` a redirect.

Admin-people-relevant ones:
- `/admin/super/users/page.client.tsx` — **customer directory only** (search/state/district/pagination, "Read-only" header, lines 94–98); grouped under Governance nav, a naming trap.
- `/admin/super/districts/page.client.tsx` (634 lines) — district master CRUD (`createDistrict/updateDistrict/toggleDistrict/restoreDistrict/purgeDistrict/deleteDistrict`, imports 50–57), incl. vertical switches + trash after 0222.
- `/admin/super/approvals/page.client.tsx` — maker–checker queue (API in §2.3).
- `/admin/district/team/page.client.tsx` (18 lines) — `HierarchyConsole scope="district"` (District sub-admin management by the district admin).

### 1.6 Reusable primitives in `src/components/ui/` and `src/components/patterns/`

- **Motion**: `src/components/motion/MotionProvider.tsx` (25 lines) — single `MotionConfig` + `LazyMotion domMax` `strict` (m components only), default transition `DURATION.enter` / `EASE.entrance` from `@/lib/motion`; `reducedMotion="user"`.
- **Drawer/sheet shells**: `src/components/ui/sheet.tsx`, `ui/drawer.tsx`, `ui/dialog.tsx`, `ui/alert-dialog.tsx`, `ui/command.tsx` (palette) — all shadcn-style. Working examples: HierarchyConsole's `Sheet` (477–639), DistrictAdminDrawer (211–458), sdui studio `src/components/sdui/studio/VersionDrawer.tsx`.
- **Stepper**: no generic stepper in platform `ui/` or `patterns/`; the only stepper pattern in the repo is mobile-only (`client/mobile/src/delivery/components/ProgressStepper.tsx`, `blood-donor/StepperHeader.tsx`).
- **Badges/status**: `ui/badge.tsx`; `patterns/Pills.tsx` — `SectorPill` (11–18) and `StatusPill` (97–105) with a large status→tone map (30–88) that already covers `PENDING_INVITE`, `TEMP_PASSWORD`, `NO_LOGIN_YET`, `AWAITING_APPROVAL`, etc.
- **Data states**: `patterns/DataState.tsx` (`DataShell`, `EmptyState`), `patterns/OfflineState.tsx`, `patterns/OfflinePage.tsx`, `patterns/SuccessPulse.tsx`.
- **Form primitives**: `ui/input, label, select, switch, checkbox, popover, dropdown-menu, table, pagination, tabs, textarea, input-otp`; `patterns/Combobox.tsx` (searchable select used by DistrictAdminDrawer), `patterns/FilterChip.tsx`, `patterns/InfoHint.tsx`, `patterns/ComponentHelp.tsx` (inline help).
- **SVG/illustration**: no illustration/SVG pattern set on platform; `sdui/studio/WidgetThumbnail.tsx`, `patterns/Charts.tsx` / `ChartsImpl.tsx` (charts), `patterns/ImageUploader.tsx`, `media/SquareImageCropModal.tsx` are the graphics-adjacent pieces.

### 1.7 Dead ends & multi-page jumps (UI)

1. **Jilla / Zone tiers are unreachable**: DB + Go constants + capability baselines support `JILLA_ADMIN` / `ZONAL_ADMIN` (+ sub variants), but `HierarchyConsole`'s role list (HierarchyConsole.tsx 61–81) and the gateway's create whitelist (repo.go 526–566) only accept `SUPER_SUB_ADMIN`, `SUPER_ZONAL_ADMIN`, `DISTRICT_SUB_ADMIN`. No page, drawer or endpoint creates a Jilla or Zone admin.
2. **Delegation flags have no UI**: creating a district sub-admin requires the district admin to hold `hierarchy.districtTeam.allow` **and** the `canManageSubAdmins` delegation flag (repo.go 552–554). The capability can be ticked in CapabilityMatrix, but the flag lives in `delegation_flags` and can only be set via `PATCH /admin/hierarchy/admins/{id}` `{"delegation": …}` (repo.go 642–651; API supports it, `hierarchy.ts` `UpdateAdminPatch.delegation` line 71) — **HierarchyConsole never sends `delegation`** (its patch payload is capabilities/districts/limits/expiresAt/active, 257–262). So the district-sub-admin flow dead-ends unless the owner hand-calls the API.
3. **Two creation paths for the same DISTRICT_ADMIN surface overlap**: `/district-admins` creates roster+login; `/admin/super/credentials` can also create logins (`POST /admin/portal-users`, role `SELLER|DISTRICT_ADMIN` only, portal/handler.go 1047–1067). The roster page's "Issue login" jumps to the credentials page via query string (district-admins page.client.tsx 423–431 → credentials 246–257) — a multi-page hop.
4. **Vertical scope split-brain**: District-admin verticals live on the roster (`mart_access/food_access/pharma_access`, 0130) *and* on the district master (`mart_enabled/…`, 0222), while delegated roles in `/admin/hierarchy` have **no vertical scope at all**.
5. **Password policy split**: hierarchy temp password ≥ 8 chars (repo.go 516–518; HierarchyConsole.tsx 246–248, 536) vs ≥ 12 chars + common-password block everywhere else (portal/handler.go 31, admins/handler.go 260, DistrictAdminDrawer.tsx 38). No generator in the hierarchy drawer.
6. **Role-label collision**: UI "Zonal admin" = `SUPER_ZONAL_ADMIN` (HierarchyConsole.tsx 69–72) while the platform also defines a *different* `ZONAL_ADMIN` role (auth.go 52–55). `ROLE_LABEL` in `src/lib/auth/permissions.ts` (54–58) lists only 4 roles; Jilla/Zonal labels are missing.
7. **Users page** is a customer directory but is nav-grouped under Governance with the `portalUsers.read` capability (nav.ts 152) — misleading IA.

---

## 2. Frontend API layer & types (`client/web/platform/src/lib/api/`)

### 2.1 Hierarchy + approvals — `src/lib/api/hierarchy.ts` (161 lines)

Types:
- `DelegableRole = "SUPER_SUB_ADMIN" | "SUPER_ZONAL_ADMIN" | "DISTRICT_SUB_ADMIN"` (line 6).
- `DelegatedAdmin` (8–28): `userId, email, displayName, role, districtCode?, stateCode?, active, mustChange, capabilities, effectiveCapabilities, scopeDistricts?, parentUserId?, delegationFlags?, grantVersion, grantExpiresAt?, grantExpired, grantLimits?, grantedBy?, createdAt?`.
- `CapabilityMeta` (30–37): `key, label, description, scope, risk: "normal"|"destructive"|"owner-only", dependsOn?`.
- `HierarchyCatalog` (39–42): `{ capabilities, baselines: Record<string,string[]> }`.
- `GrantHistoryEntry` (44–51): `{ changeKind, actorUserId, actorRole, before, after, createdAt }`.
- `CreateAdminInput` (53–63): `{ email, displayName, role, districtCode?, districts?, capabilities, limits?, expiresAt?, password? }`.
- `UpdateAdminPatch` (65–72): `{ capabilities?, districts?, limits?, expiresAt?, active?, delegation? }`.

Endpoints (base `remote` from `./http.ts`):

| Function | Method + path | Lines |
|---|---|---|
| `listAdmins()` | `GET /admin/hierarchy/admins` → `{admins}` | 74–77 |
| `getAdmin(id)` | `GET /admin/hierarchy/admins/{id}` | 79–81 |
| `createAdmin(input)` | `POST /admin/hierarchy/admins` | 83–85 |
| `updateAdmin(id, patch)` | `PATCH /admin/hierarchy/admins/{id}` | 87–89 |
| `deleteAdmin(id)` | `DELETE /admin/hierarchy/admins/{id}` | 91–93 |
| `adminHistory(id)` | `GET /admin/hierarchy/admins/{id}/history` | 95–100 |
| `hierarchyCatalog()` | `GET /admin/hierarchy/capabilities` | 102–104 |

Approvals (same file): `ApprovalRequest` (108–123), `ApprovalAction` (125–131), `listApprovals` → `GET /admin/approvals/` (133–137), `listApprovalActions` → `GET /admin/approvals/actions` (139–142), `decideApproval` → `POST /admin/approvals/{id}/decide` (144–153), `raiseApproval` → `POST /admin/approvals/` (155–161).

**Not represented anywhere in the client API layer**: `scope_jillas`, `scope_zones`, per-role vertical scope, sub-role types for the Jilla/Zonal tiers.

### 2.2 Portal credentials + district admins — `src/lib/api/index.ts` (5884 lines)

Portal credentials (380–468):
- `CreatePortalCredentialInput` (382–391): `{ email, name, role: "SELLER" | "DISTRICT_ADMIN", sellerId?, districtCode?, stateCode?, password, forceChange? }`.
- `listPortalCredentials(q)` → `GET /admin/portal-users?q=` (398–403); `listDeletedPortalCredentials` → `/admin/portal-users/trash` (406–411); `createPortalCredential` → `POST /admin/portal-users` (414–418); `setPortalCredentialActive` → `PUT /admin/portal-users/{id}` (421–423); `resetPortalCredentialPassword` → `PUT /admin/portal-users/{id}/password` (427–437, returns `mustChange`); `revealPortalCredentialPassword` → `GET /admin/portal-users/{id}/password` (442–448); `deletePortalCredential` → `DELETE /admin/portal-users/{id}` body `{reason}` (454–463); `restorePortalCredential` → `POST /admin/portal-users/{id}/restore` (466–468).

District admins (4574–4793):
- `CreateDistrictAdminInput` (4574–4583): `{ name, email, phone, districtCode, issueLogin, inviteMode?, password?, martAccess, foodAccess, pharmaAccess }`.
- `DistrictAdminCreateResult` (4592–4603): `{ admin, credential?, inviteToken?, inviteExpiresAt?, inviteEmail?, warnings? }`.
- `districtAdminInviteUrl(token)` → `${origin}/accept-invite/admin?token=…` (4606–4609).
- `createDistrictAdminWithLogin` → `POST /district-admins` (4617–4654, atomically roster + login; optimistic store update + client-side audit records).
- `resendDistrictAdminInvite` → `POST /district-admins/{id}/resend-invite` (4660–4679).
- `districtAdminDuplicateHint` (4689–4713) — pre-submit email/phone lint against creds/sellers/roster.
- `districtAdminConflictMessage` (4716–4738) — maps 409 codes `email_used_by_super_admin`, `email_used_by_seller`, `email_has_district_login`, `email_has_district_roster`, `weak_password`, `invalid_phone`, `unknown_district`.
- `updateDistrictAdmin` → `PUT /district-admins/{id}` (4745–4778, optimistic w/ rollback); `deleteDistrictAdmin` → `DELETE /district-admins/{id}` (4784+).
- `sync.ts:307–309` hydrates the roster from `GET /district-admins` only for `SUPER_ADMIN`.

Shared types — `src/data/types.ts`:
- `DistrictAdminVerticalScope` (717–722), `DistrictAdmin` (725–744, incl. `inviteStatus: "pending"|"active"|"expired"`, `inviteExpiresAt`), `PortalCredential` (746–788, incl. `subRole`, trash fields `deletedAt/deleteReason/purgeAt`, joined seller identity `shopName/storeNames/ownerName/contactPhone/contactEmail`, `source`, `loginState`, `loginBlockReason`).

Auth-side client helpers: `src/lib/auth/capabilities.generated.ts` (generated by `scripts/gen-admin-capabilities.mjs` from `server/gateway/internal/platform/auth/capabilities.json`; drift-tested) — baselines include `JILLA_ADMIN` (658+), `JILLA_SUB_ADMIN` (684), `ZONAL_ADMIN` (685+), `ZONAL_SUB_ADMIN`. `src/lib/auth/permissions.ts` `ROLE_LABEL` covers only SUPER_ADMIN / SUPER_SUB_ADMIN / SUPER_ZONAL_ADMIN / DISTRICT_SUB_ADMIN (54–58).

---

## 3. Go gateway (`server/gateway`)

### 3.1 Wiring — `internal/server/router.go` (800 lines)

- `admins.NewHandler(...)` 292–302 (with `Provisioner`, invite mailer, vertical-coverage reset, cache); `portal.NewHandler` 303; **`hierarchy.NewHandler(hierarchy.NewRepo(d.Pool, portalHasher))` 310**; `approvals.NewHandler` 312; `districts.NewHandler` 342–344.
- Global middleware chain 96–233: CORS → throttles → body limits → `auth.Middleware` (222) → `auth.EnforceSubUserReadOnly` (225) → **approvals maker–checker gate (228–229)** → `purgeOnWrite` (233).
- `sensitiveThrottle` rate-limits `POST /auth/portal/*` and `/admin/portal-users` at concurrency 10 (612–632).
- Cache invalidation table `writeInvalidation` 393–449: portal-credential writes purge `cache.PortalUserBoardPrefix()` (438–442). **Hierarchy writes (`/admin/hierarchy/*`) are not in the table.**

### 3.2 Auth model — `internal/platform/auth/*`

- **Role constants** `auth.go:33–56`: `SELLER`, `DISTRICT_ADMIN`, `SUPER_ADMIN`, `SUPER_SUB_ADMIN`, `SUPER_ZONAL_ADMIN`, `DISTRICT_SUB_ADMIN`, **`JILLA_ADMIN`**, **`JILLA_SUB_ADMIN`**, **`ZONAL_ADMIN`**, **`ZONAL_SUB_ADMIN`** (Jilla/Zone tier marked "0222"). Helpers `IsAdminRole` (60–68), `IsSuperFamilyRole` (71–78).
- **`Identity`** struct (87–133): `UserID, Role, SellerID, StateCode, DistrictCode, SubRole("STAFF"|"VIEWER"), Jti, Portal, MustChange, Phone, Email`, vertical scope (`VerticalSet, MartAccess, FoodAccess, PharmaAccess` — 0130, only on DISTRICT_ADMIN tokens), `Capabilities` (effective set minted into the token), `ScopeDistricts` (zonal district set), `ParentUserID`, `DelegationFlags`, `GrantVersion`, `GrantExpired`.
- **`DelegationFlags`** (136–141): `canManageSubAdmins`, `canManageDistrictRecord`, `canCreateZonalAdmins`, `canAssignZonalDistricts`.
- **`Require`** (238–257): 401 without identity; enforces the `authz` route→capability map (403 naming the missing capability). **`RequireRole`** (269–302): legacy role lists, with a fallback for delegated roles to the authz map. **MustChange confinement** (216–221): a first-login token may only hit `/auth/portal/*` (SUPER_ADMIN exempt).
- **Capability registry** `capabilities.go`: JSON-embedded single definition (19–20); `Capability{Key, Label, Description, Scope("global"|"district"), Risk("normal"|"destructive"|"owner-only"), DualControl, DependsOn}` (36–44); `Delegable()` = risk ≠ owner-only (47); `RoleBaseline` (132–147, `*` = all); `EffectiveCapabilities` (151–175: baseline ∪ grant, never widened past baseline for `SELLER`/`DISTRICT_ADMIN`, grant drops everything on expiry); `DelegableSubset` (179–201); `RequireCapability` middleware (233–245).
- **Route → capability map** `internal/platform/authz/authz.go` (211 lines). Admin-people entries:
  - `districtAdmins.read` → `GET /district-admins` (56); `districtAdmins.manage` → `POST /district-admins`, `PUT|DELETE /district-admins/{id}`, `POST /district-admins/{id}/resend-invite` (57–59).
  - `portalUsers.read` → `GET /admin/portal-users`, `/admin/portal-users/trash`, `GET /admin/seller-credentials` (64–65); `portalUsers.manage` → `POST /admin/portal-users`, `PUT /admin/portal-users/{id}`, `DELETE`, `POST …/restore`, `PUT …/password`, `GET …/password` (66–69).
  - **Hierarchy (0179)** 131–139: `portalUsers.read` → `GET /admin/hierarchy/admins`, `GET /admin/hierarchy/admins/{id}`, `GET /admin/hierarchy/capabilities`; `portalUsers.manage` → `POST /admin/hierarchy/admins`, `PATCH`, `DELETE`; `audit.read` → `GET /admin/hierarchy/admins/{id}/history`; `approvals.read` → `GET|POST /admin/approvals/`, `GET /admin/approvals/actions`; `approvals.decide` → `POST /admin/approvals/{id}/decide`.
  - Coverage test `internal/server/admin_routes_test.go` (18–71): every admin route must be mapped or the build fails; `POST /district-admins/accept-invite` is token-authorised (18–21).
- **Capability keys** `capabilities.json` (149 lines): hierarchy keys `hierarchy.subAdmins.manage`, `hierarchy.zonalAdmins.manage`, `hierarchy.zonalDistricts.assign` (dependsOn zonalAdmins.manage), `hierarchy.districtTeam.allow`, `hierarchy.delegation.manage` (**owner-only**) — lines 4–8; approvals 9–10; portalUsers/districtAdmins 12–15; audit 18–19; districts 20–21; coverage 22–23; plus ~60 operational keys (24–80). **Role baselines** 82–148: `SUPER_ADMIN: ["*"]` (83); `SUPER_SUB_ADMIN` (84–104) broad but no hierarchy.manage keys, `appConfig.read` only; `SUPER_ZONAL_ADMIN` (105–120); `DISTRICT_ADMIN` (121–128); `DISTRICT_SUB_ADMIN: []` (129); **`JILLA_ADMIN` (130–138, incl. `districtAdmins.read`)**; `JILLA_SUB_ADMIN: []` (139); `ZONAL_ADMIN` (140–145); `ZONAL_SUB_ADMIN: []` (146); `SELLER: []` (147).

### 3.3 `/admin/hierarchy` — `internal/hierarchy/handler.go` (234) + `repo.go` (814)

Routes (`handler.go:25–38`), all inside `auth.Require`:

| Method + path | Handler | Payload / response |
|---|---|---|
| `GET /admin/hierarchy/admins` | `list` (40–52) | → `{admins: Admin[]}` |
| `POST /admin/hierarchy/admins` | `create` (80–114) | body `createBody` 68–78: `{email, displayName, role, districtCode, districts[], capabilities[], limits{…}, expiresAt (RFC3339), password}`; 400 `invalid_expiry`; → 201 `Admin` |
| `GET /admin/hierarchy/admins/{id}` | `get` (54–66) | → `Admin` (absent ≡ invisible, repo.go 211–215) |
| `PATCH /admin/hierarchy/admins/{id}` | `update` (125–160) | body `updateBody` 116–123: `{capabilities?, districts?, limits?, expiresAt? (string|null), active?, delegation?}` (pointer fields = nil-safe); → `Admin` |
| `DELETE /admin/hierarchy/admins/{id}` | `delete` (162–173) | → `{ok:true}` |
| `GET /admin/hierarchy/admins/{id}/history` | `history` (175–187) | → `{history: HistoryEntry[]}` (cap 200, repo.go 476) |
| `GET /admin/hierarchy/capabilities` | `capabilities` (189–204) | → `{capabilities: Capability[], baselines: map[role][]key}` (5 roles listed, 197–200 — **JILLA/ZONAL baselines omitted here although the registry has them**) |

Body decode is strict (`DisallowUnknownFields`, 1 MiB cap) — 226–234. Error mapping 206–222: `ValidationError`→400 + code, `ErrForbidden`→403, `ErrConflict`→409, `ErrNotFound`→404.

**Repo rules** (`repo.go`):
- `Admin` response shape 56–76; `adminColumns` 127–129.
- **List visibility** 166–197: roles `SUPER_SUB_ADMIN, SUPER_ZONAL_ADMIN, DISTRICT_ADMIN, DISTRICT_SUB_ADMIN` only (SUPER_ADMIN rows never listed, comment 162–165); predicate — SUPER_ADMIN/SUPER_SUB_ADMIN see all; SUPER_ZONAL_ADMIN sees rows overlapping its `scope_districts`; DISTRICT_ADMIN/SUB_ADMIN see same-district rows + self. `visible()` mirror 219–241.
- **Create** 251–339: one tx; district-sub-admin quota from the caller's `grant_limits.maxSubAdmins` (default 10) — 276–296; id `"pu-"+hex` 807–814; inserts `password_hash` + `password_view` (sealed, 0181) + `must_change=true` 314–321; duplicate email → 409 (324–326); history "create" 329–333.
- **`normalizeCreate`** 506–574 — the hierarchy rules:
  - email/name/password ≥ 8 chars (510–518); limits validated (519); expiry future (522–524).
  - `SUPER_SUB_ADMIN`: requires capability `hierarchy.subAdmins.manage` + super role; district fields cleared (527–534).
  - `SUPER_ZONAL_ADMIN`: requires `hierarchy.zonalAdmins.manage` + `hierarchy.zonalDistricts.assign` + super role; ≥ 1 valid district (535–550).
  - `DISTRICT_SUB_ADMIN`: caller must be `DISTRICT_ADMIN` with `hierarchy.districtTeam.allow` **and** `delegation_flags.canManageSubAdmins`; district forced to the caller's own (551–563).
  - anything else → 400 `invalid_role` (564–566). **No JILLA_ADMIN/ZONAL_ADMIN branch.**
- `normalizeDistricts` 580–598 (dedupe, valid codes, ≥ 1); `normalizeCapabilities` 602–627 (unknown → 400, owner-only → 400, not-held-by-actor → 403).
- **`authorizeUpdate`** 630–730: self-edit banned (631–633); SUPER_ADMIN row never editable (634–636); `delegation` changes are owner-only (`hierarchy.delegation.manage`) and district-admin-only (642–651); district admin may only grant a subset of its own capabilities to its own sub-admins (657–668); `districts` only on SUPER_ZONAL_ADMIN, zonal can only shrink (670–689); limits only by super or owning district admin (691–698); reactivation of an expired grant refused (702–708); change kind for history 714–729.
- **`authorizeDelete`** 732–750: never self, never SUPER_ADMIN; super roles may delete any delegated row; district admin deletes its own-district sub-admin (needs `canManageSubAdmins`).
- `ValidateLimits` 752–767: only `maxPayoutAmount` (integer paise) and `maxSubAdmins`; soft delete (`deleted_at`) + history "status" 437–466.
- **History store**: `admins.grant_history` via `appendHistory` 784–791; read 469–494.

### 3.4 District-admin roster + invites — `internal/admins/*`

Routes (`handler.go:81–110`; role-gated `auth.Require` + authz map; accept-invite is public with a 4 KiB body cap):

| Route | Handler | Notes |
|---|---|---|
| `GET /district-admins?district=` | `listAdmins` 190–198 | → `DistrictAdmin[]` |
| `POST /district-admins` | `createAdmin` 218–307 | body 200–216 `{name, email, phone, districtCode, issueLogin?, password?, forceChange? (ignored — always forced), inviteMode?, martAccess?, foodAccess?, pharmaAccess?}`; validation 224–266: name 3–120, email, **10-digit Indian phone**, district required + known, temp password ≥ `minNewPasswordLen` (12) + not common; state derived `StateForDistrict` 249; 409 conflicts audited as `DISTRICT_ADMIN_CREATE_BLOCKED` with hashed email (275–283) → response `{admin, credential?, inviteToken?, inviteExpiresAt?, inviteEmail?, warnings?}` (292–306) |
| `PUT /district-admins/{id}` | `setAdminActive` 341–402 | pointer body 330–339 `{active?, name?, email?, phone?, districtCode?, martAccess?, foodAccess?, pharmaAccess?}`; identity+active in one tx via `Provisioner.UpdateIdentity` |
| `DELETE /district-admins/{id}` | `deleteAdmin` 472–484 | hard delete of the roster pair |
| `POST /district-admins/{id}/resend-invite` | `resendInvite` 404–431 | 409 `invite_not_pending` when not live-pending |
| `POST /district-admins/accept-invite` | `acceptInvite` 433–470 | **public, token-authorised**: `{token, password}`; ≥ 12 chars + not weak (451–454); errors `invite_invalid` |

Supporting files: `provision.go` (unified roster+login writer), `invite.go` / `invite_mailer.go` (one-time token, SMTP via portal deployment), `states.go` (district→state), `validate.go`, `purger.go`.

### 3.5 Portal credentials & first-login flows — `internal/portal/handler.go` (1374)

Routes (62–101):
- Unauthenticated (4 KiB cap): `POST /auth/portal/login` (263–353), `POST /auth/portal/refresh` (389–499), `POST /auth/portal/logout` (546–571).
- Any portal role: `GET /auth/portal/me` (1069–1080), `GET|PUT /auth/portal/preferences` (1092–1141), `PUT /auth/portal/password` (1143–1195), `PUT /auth/portal/email` (1203–1267; refused for DISTRICT_ADMIN and sub-users 1227–1239), device list/revoke.
- `auth.RequireRole(SUPER_ADMIN)`: `GET /admin/portal-users` (573–606), `GET /admin/portal-users/trash` (608–626), `GET /admin/seller-credentials` (665–696 — issued logins **and** unprovisioned sellers in one read), `POST /admin/portal-users` (708–784), `PUT /admin/portal-users/{id}` (790–839), `PUT /admin/portal-users/{id}/password` (846–892), `GET /admin/portal-users/{id}/password` (896–929), `DELETE /admin/portal-users/{id}` (938–993), `POST /admin/portal-users/{id}/restore` (997–1032).

Constants 27–34: `maxPasswordLen = 128`, **`minNewPasswordLen = 12`**, per-IP 10 / per-email 5 login counters (1269–1280); last-active-SUPER_ADMIN guard (813–824, 962–977); trash window 7 days (36–38); `defaultForceChange` — forced rotation for every role except SUPER_ADMIN (1034–1041); `normalizeScope` — create accepts **only `SELLER` or `DISTRICT_ADMIN`** (1047–1067); `userDTO` 126–168 (incl. `subRole`, grant fields, joined seller identity).

**Temporary-password flow**: issued password → Argon2id `password_hash` + AES-256-GCM `password_view` (0181) + `must_change=true`; the user must call `PUT /auth/portal/password` (current + new, ≥ 12, not weak, 1143–1195) before anything outside `/auth/portal/*` (auth.go 216–221); the super admin's console can reveal/re-set via the 0181 endpoints.

### 3.6 Maker–checker approvals

Store + gate in `internal/approvals/approvals.go` (registry of dual-control actions), gate middleware mounted globally (router.go 228–229), routes above; DB table `admins.approval_requests` (§4.4). Grant-limit caps are read by the gate via `internal/server/grants.go` (`grantLimits.GrantLimit`, 17–37).

---

## 4. Database schema (`server/supabase/migrations`)

### 4.1 `admins.portal_users` — assembled schema

Created 0032, widened 0033 → 0048 → 0179 → 0128 → 0131 → 0181 → 0210 → 0222:

| Column | Type / constraint | Origin |
|---|---|---|
| `user_id` | `text PK` (gateway-generated `"pu-…"` slug) | 0032:18 |
| `email` | `text NOT NULL`; unique on `lower(email)` **over live rows only** | 0032:19, 0032:34–35, replaced 0128:41–44 |
| `display_name` | `text NOT NULL default ''` | 0032:20 |
| `password_hash` | `text NOT NULL` (Argon2id + pepper) | 0032:21 |
| `password_view` | `text` nullable (AES-256-GCM sealed copy for the console View action) | 0181:14–15 |
| `role` | `text NOT NULL default 'SUPER_ADMIN'`; `portal_users_role_check` — evolved: `('SUPER_ADMIN')` (0032:22–23) → `+ STATE_ADMIN, SELLER` (0033:13–15) → `+ DISTRICT_ADMIN` (0048:52–55) → `+ SUPER_SUB_ADMIN, SUPER_ZONAL_ADMIN, DISTRICT_SUB_ADMIN` (0179:12–19) → **minus STATE_ADMIN** (0210:46–53) → **`+ JILLA_ADMIN, ZONAL_ADMIN`** (0222:18–25) |
| `active` | `boolean NOT NULL default true` | 0032:24 |
| `must_change` | `boolean NOT NULL default true` | 0032:25 |
| `failed_attempts` | `integer NOT NULL default 0 check (>= 0)` | 0032:26 |
| `locked_until` | `timestamptz` | 0032:27 |
| `last_login_at`, `password_changed_at`, `created_at`, `updated_at` | `timestamptz` | 0032:28–31 |
| `seller_id` | `text → sellers.sellers ON DELETE CASCADE` | 0033:17–19 |
| `state_code` | `text`; `portal_users_state_code_check ~ '^[A-Z]{2}$'` | 0033:19, 31–36 |
| `district_code` | `text → admins.district_master ON DELETE RESTRICT`; `~ '^[A-Z]{2}[A-Z0-9]$'` | 0048:44–46, 74–77 |
| `capabilities` | `text[] NOT NULL DEFAULT '{}'` (GIN `portal_users_capabilities_idx`) | 0179:24, 36–37 |
| `scope_districts` | `text[] NOT NULL DEFAULT '{}'` (GIN `portal_users_scope_districts_idx`) | 0179:25, 38–39 |
| `scope_jillas` | `text[] NOT NULL DEFAULT '{}'` (GIN) | 0222:29–33 |
| `scope_zones` | `text[] NOT NULL DEFAULT '{}'` (GIN) | 0222:30–35 |
| `parent_user_id` | `text → portal_users(user_id) ON DELETE SET NULL`; partial btree index | 0179:26–27, 40–42 |
| `delegation_flags` | `jsonb NOT NULL DEFAULT '{}'` | 0179:28 |
| `grant_version` | `integer NOT NULL DEFAULT 1 check (> 0)` | 0179:29–30 |
| `grant_expires_at` | `timestamptz` | 0179:31 |
| `grant_limits` | `jsonb NOT NULL DEFAULT '{}'` | 0179:32 |
| `granted_by`, `granted_at` | `text` / `timestamptz` | 0179:33–34 |
| `deleted_at` | `timestamptz` (trash; purge function `admins.purge_deleted_portal_users` + optional pg_cron job) | 0128:25–28, 48–70 |
| `delete_reason` | `text NOT NULL DEFAULT '' check (octet_length <= 500)` | 0128:27–28 |
| `invite_status` | `text NOT NULL DEFAULT 'active' check (in 'pending','active','expired')` | 0131:12–16 |
| `invite_token_hash` | `text`; unique partial index | 0131:15, 18–20 |
| `invite_expires_at` | `timestamptz` | 0131:16 |

**`portal_users_scope_check`** (current, 0222:39–60):
- `SUPER_ADMIN | SUPER_SUB_ADMIN`: no seller_id/state/district and empty `scope_districts`;
- `SUPER_ZONAL_ADMIN`: `cardinality(scope_districts) > 0 OR cardinality(scope_jillas) > 0`;
- `JILLA_ADMIN`: no district/state, `cardinality(scope_jillas) > 0`;
- `ZONAL_ADMIN`: `district_code NOT NULL AND cardinality(scope_zones) > 0`;
- `SELLER`: `seller_id NOT NULL`;
- `DISTRICT_ADMIN`: `district_code IS NOT NULL OR state_code IS NOT NULL` (inactive legacy rows allowed by 0210:66–67);
- `DISTRICT_SUB_ADMIN`: `district_code NOT NULL`.

**`portal_users_parent_role_check`** (0222:63–68): a row with a parent must be `SUPER_SUB_ADMIN | SUPER_ZONAL_ADMIN | DISTRICT_SUB_ADMIN | ZONAL_ADMIN` — note **`JILLA_ADMIN` children are not expressible**.

**Last-super guard trigger** `admins.portal_users_last_super_guard` (0179:146–163): the last active SUPER_ADMIN can never be demoted/paused/soft-deleted.

Indexes: email live-unique, active, seller, state, district (0048:48–50), GINs on the three scope arrays + capabilities, parent partial (0179:36–42; 0222:32–35), trash (0128:36–37), invite token (0131:18–20). RLS enabled, all revoked from `anon/authenticated` (0032:58–71); the gateway connects as service_role and is the only writer.

### 4.2 `admins.portal_sessions`

0032:41–53: `token_hash PK (sha256)`, `session_id` (family), `user_id FK cascade`, `expires_at`, `used_at`, `revoked_at`, `ip_hash`, `created_at`; family/user/expiry indexes. Extended by 0038 (session lifetime) and 0183 (per-device) — filenames only; not read in depth.

### 4.3 `admins.district_admins` (roster, distinct from the login)

0048:11–34: renamed from `state_admins`; `district_code text → admins.district_master ON DELETE RESTRICT`; `(district_code, active)` partial + `(state_code, active)` indexes; legacy email/phone unique indexes renamed. 0130:10–17 adds `mart_access, food_access, pharma_access boolean NOT NULL DEFAULT true` + `district_admins_vertical_idx`.

### 4.4 Hierarchy support tables (0179)

- **`admins.grant_history`** 0179:83–95: `id bigserial PK`, `subject_user_id → portal_users cascade`, `actor_user_id`, `actor_role`, `change_kind check (in 'create','capabilities','scope','delegation','limits','expiry','status')`, `before_state/after_state jsonb`, `created_at`; `(subject_user_id, created_at desc)` index.
- **`admins.approval_requests`** 0179:99–121: `approval_id text PK`, `capability`, `action`, `payload jsonb`, `requester_id`, `requester_role`, `district_code`, `status check (pending|approved|executed|rejected|expired)`, `decider_id`, `decided_at`, `decision_note`, `executed_at`, `error_message`, `created_at`; partial pending index + requester index.
- Baseline backfill 0179:123–142 (SUPER_ADMIN / DISTRICT_ADMIN / STATE_ADMIN rows only; the Go registry remains authoritative).
- `admins.audit_logs.actor_role` check widened 0179:74–80, narrowed 0210:73–79, widened again 0222:71–77.

### 4.5 Jilla / Zone geography + district-owned verticals (0222)

- `admins.district_master`: `+ jilla_code text`, `+ zone_code text`, `+ mart_enabled, food_enabled, pharma_enabled boolean NOT NULL DEFAULT true`; `(jilla_code, district_name) WHERE is_active` and `(zone_code)` indexes (82–94).
- `directory.stores`: `+ jilla_code`, `+ zone_code` + indexes (98–104).
- Backfill from the per-admin `portal_users.vertical_access` jsonb when that column exists (111–151 — the column itself is checked defensively; only referenced here).
- **`admins.district_payout_accounts`** 0222:156–181: bank/UPI account per district with `status check (PENDING|VERIFIED|REJECTED)`, one VERIFIED row per district (unique partial), submitter index, RLS enabled.

### 4.6 How each admin role is represented today

| Role | Login row (`portal_users`) | Roster row (`district_admins`) | Created by | Scope data |
|---|---|---|---|---|
| `SUPER_ADMIN` | seeded manually (`tools/hash-password`); never created by any API; guard trigger | — | seed SQL only | global, empty scope |
| `SUPER_SUB_ADMIN` | POST /admin/hierarchy/admins (by a super role w/ `hierarchy.subAdmins.manage`) | — | hierarchy API only | `capabilities[]`, no district scope |
| `SUPER_ZONAL_ADMIN` | same, w/ `hierarchy.zonalAdmins.manage` + `zonalDistricts.assign` | — | hierarchy API only | `scope_districts[]` ≥ 1 |
| `DISTRICT_ADMIN` | `POST /district-admins` (roster+login in one tx) or `POST /admin/portal-users` (role=DISTRICT_ADMIN) | yes | district-admins page / credentials page | `district_code` (+ derived `state_code`), vertical flags on the roster row; token also carries 0130 vertical scope |
| `DISTRICT_SUB_ADMIN` | POST /admin/hierarchy/admins (only by a delegated-enabled district admin) | — | /admin/district/team | `district_code` = creator's; `parent_user_id`; capabilities ⊆ parent's |
| `STATE_ADMIN` | retired (0210) — historical rows converted to DISTRICT_ADMIN | — | — | — |
| `JILLA_ADMIN` / `JILLA_SUB_ADMIN`, `ZONAL_ADMIN` / `ZONAL_SUB_ADMIN` | role check + baselines + scope columns exist | — | **no creation path (UI or API)** | `scope_jillas[]` / `district_code + scope_zones[]` |

### 4.7 Related migrations not read line-by-line

`0034_portal_superadmin_no_force`, `0036_state_admin_identity_guard`, `0038_portal_session_lifetime`, `0046_district_master`, `0050_district_rls`, `0065_tiruchirappalli_district_admin`, `0073_geo_states_and_placements`, `0183_portal_session_device`, `0188_customer_district_scope` — related to the same area by name; not opened in this pass.

---

## 5. Consolidated dead-end / unification findings

1. **Single source of truth does not exist**: four pages × three APIs manage people. The credentials board already renders every role as rows (`roleLabel` covers SUPER_SUB/ZONAL/SUB), while Hierarchy and District-admins manage the same identities through different endpoints — the raw material for one unified page.
2. **Jilla/Zone tiers are schema-ready, API-absent, UI-absent** (roles in auth.go 47–55, DB 0222, capability baselines incl. `JILLA_ADMIN → districtAdmins.read` — but no create/update path and no parent-role clause for Jilla children).
3. **Delegation flag dead-end** (§1.7 item 2) — the district-sub-admin feature is effectively unusable from the console alone.
4. **Scope pickers are district-lists only**; State/Jilla/Zone pickers, vertical scopes for delegated roles, and a shared "generate temp password" primitive are missing; two password policies (8 vs 12) coexist.
5. **Cache gap**: `/admin/hierarchy/*` writes are absent from `writeInvalidation` (router.go 393–449).
