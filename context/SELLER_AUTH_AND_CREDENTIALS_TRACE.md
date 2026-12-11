# Seller Web Portal — Auth / Account Context & Super-Admin Credentials Search: Forensic Trace

Read-only trace of `client/web/platform` + `server/gateway`. Every claim below is anchored to
`file:line`. No assumptions are made where the code is silent — those gaps are called out explicitly
as **GAP**.

Scope:

1. Seller shell/header/sidebar, store switcher, active-store persistence.
2. Login, session token storage, refresh flow, logout, profile metadata.
3. `/admin/super/credentials` page: fetch, row shape, search wiring.
4. Gateway route + SQL behind the credentials list.

---

## 0. Executive summary

| Question | Answer |
|---|---|
| Where is seller logout? | Desktop sidebar footer (`desktop-shell.tsx:69-78`); on mobile, `/seller/explore` (`explore/page.client.tsx:156-166`) — plus settings re-auth paths (`settings/page.client.tsx:371,421`) |
| Where is the "Store Switcher"? | `StoreSwitcher.tsx:8-31` — a **presentational wrapper only**; migration 0149 made it one-account-one-vendor, so there is no popover and no switching (`StoreSwitcher.tsx:2-5`) |
| Any account switcher? | None. No multi-account storage, no account list, no switch UI anywhere in the portal |
| Where are tokens stored? | **HttpOnly cookies only** — `faazio_pat` (15 min), `faazio_prt` (30 d, session-only when "stay signed in" is off), `faazio_remember` (`lib/portal/server.ts:8-18`) |
| Does JS ever see a bearer? | No. Same-origin `/api/gateway` proxy injects it (`app/api/gateway/[...path]/route.ts:63-77`) |
| Active shop stored where? | zustand `persist` → `localStorage["faazio.portal.v1"].activeStoreId` (`lib/api/store.ts:138-162`, `lib/config.ts:19`) + native bridge `window.__faazio.vendorId` (`lib/appContext.ts:65-80`) |
| Does login return shop/owner/phone/vertical? | No. Only `id,email,name,role,sellerId,stateCode,districtCode,subRole,…` (`internal/portal/handler.go:113-141`) |
| Where do shop name / vertical come from? | `GET /seller/stores` (`shells.tsx:192,266`, `api/index.ts:2897-2974`) |
| Where do owner name / phone / contact email come from? | `GET /sellers/me` (`api/index.ts:2348-2356`, `types.ts:86-99`) |
| Credentials list endpoint | `GET /admin/portal-users` (`api/index.ts:235-239` → gateway `internal/portal/handler.go:78`) |
| Credentials search server-side? | **No.** SQL is `where deleted_at is null … limit 200` with no join and no predicate (`internal/portal/repo.go:251-274`) |
| Credentials search client-side matches | `name`, login `email`, role label, scope id only (`credentials/page.client.tsx:236-253`) |
| Can it search shop / owner / phone / shop email? | **No** — the fields are not in the row type and never joined |

---

## 1. Seller console: shell, header/sidebar, store state

### 1.1 Layout & shell

| Element | Location |
|---|---|
| Seller layout | `client/web/platform/app/seller/layout.tsx:4-6` → `<SellerAppShell>{children}</SellerAppShell>` |
| Shell (single owner of chrome) | `src/components/sellers/shells.tsx:362-419` |
| Role gate | `shells.tsx:390` — `RoleGate allow={["SELLER"]}` |
| Push bridge | `shells.tsx:391` — `<SellerPushBridge />` |
| Desktop sidebar | `shells.tsx:393` — `<SellerDesktopShell />` (`hidden … md:flex`, `desktop-shell.tsx:29`) |
| Mobile frame + floating tab bar | `shells.tsx:394-414`; `SellerBottomNav` `shells.tsx:408-413` (`className="md:hidden"`) |
| Viewer banner | `shells.tsx:397-401` |
| Status banner (review / not live) | `SellerStatusBanner` `shells.tsx:329-356`, mounted `:402` |
| Store-switch progress cue | `shells.tsx:403-405` (`useStoreSwitching`) |
| Orders-mode / hub-mode tab sets | `ordersNav` `shells.tsx:45-54`, `hubNav` `shells.tsx:59-68`, mode resolution `HUB_MODE_PATHS` `:74-90` |
| Mode-switch full-screen overlay | `SwitchingOverlay` `shells.tsx:95-105`, triggered `:381-387,416` |
| Page frame (sticky header + bottom clearance) | `src/components/sellers/frame.tsx:38-73`, `StickyActionBar` `:12-31` |

### 1.2 Profile menu, logout, store label — exact render sites

Desktop sidebar (`src/components/sellers/desktop-shell.tsx`):

- `:33-50` header block: wordmark `:35`, **account name** `:36-38` (`{session?.name ?? "Partner"}`),
  then `<StoreSwitcher caption="Active shop">` `:41` containing `activeStore?.name` `:43-45` and
  `<SectorBadge sector={activeStore.sector} />` `:46`.
- `:52-67` nav (grouped by `sellerNavItems(activeStore?.sector)`, `:22`).
- `:69-78` **logout** — one button, `showToast`-free, `void signOut().finally(() => router.push("/login"))` `:71-73`.
  This is the only logout control in the desktop chrome; there is no dropdown profile menu.

Mobile headers (`src/components/sellers/shells.tsx`):

- `OutletHeader` `:184-228`: `<StoreSwitcher caption={showData ? "Showing data for" : undefined}>` `:197`
  wrapping the shop name `:198`; bell → `/seller/notifications` with unread badge `:200-211`;
  round avatar (initials) → `/seller/outlet-info` `:212-218`; sector subtitle `:220-224`.
- `HubHeader` `:231-254`: header with `OutletHeader showData` `:241`, `actions` `:242`,
  "Explore more" hamburger `:243-249`.
- `OrdersTopBar` `:257-297`: `<StoreSwitcher>` shop name + area `:265-268`; online/closed chip →
  `/seller/restaurant-status` `:269-285`; `extra` `:286`; hamburger `:287-293`.
- `OrdersHeaderIcons` `:299-322` (scan / search).
- `initialsFor()` `:173-180` — the "avatar" is derived initials, **no logo image exists**.
- Hamburger target `src/components/sellers/hamburger.tsx:7-16` → `/seller/explore`.

The mobile "profile menu" is therefore the Explore route
(`app/seller/explore/page.client.tsx`):

- `:101-117` header: search toggle `:105-111`, avatar = first letter of `session?.name` `:112-114`.
- `:156-166` **Sign out** tile → `signOut().finally(() => router.push("/login"))` `:158`.
- `:129-155` grouped tile grid (nav), `:118-128` search input.

Additional `signOut()` call sites: `app/seller/settings/page.client.tsx:371` (email changed, re-sign-in)
and `:421` (password changed, re-sign-in); both then `router.push("/login")`.

### 1.3 The "Store Switcher" is not a switcher

`src/components/sellers/StoreSwitcher.tsx`:

- `:2-5` header comment: *"Fixed shop label for the seller console. Faazio is one-account-one-vendor
  (0149): an account owns exactly one shop, so there is nothing to switch. This used to be a
  multi-shop popover; it is now a presentational wrapper."*
- `:8-18` props `caption` / `children` / `align` — `align` accepted only for call-site compatibility
  (`:16-17`), no popover, no state.
- `:19-30` renders `<div>` + optional caption + children.

Call sites: `desktop-shell.tsx:41-48`, `shells.tsx:197-199`, `shells.tsx:265-268`.

### 1.4 Active-store state & persistence

| Concern | Location |
|---|---|
| Store definition | `src/lib/api/store.ts:42-85`; `activeStoreId` `:50`, `storeScopeVersion` `:51-53`, setter `setActiveStoreId` `:84` |
| Persist middleware | `store.ts:138-162` (`persist(...)`) |
| Storage backend | `store.ts:154-162` — `window.localStorage` (SSR stub `:156-160`) |
| Storage key | `config.storageKey` = `"faazio.portal.v1"` (`src/lib/config.ts:19`) |
| Setter side-effects | `store.ts:143-150` — early-return if unchanged `:145`, `notifyVendorChange(id)` `:148`, bump `storeScopeVersion` `:149` |
| What is **not** persisted | `store.ts:163-188` — `session: null`, `sessionStatus`/`hydrated` stripped, `subUsers`/`notificationPreferences` reset |
| Native bridge | `src/lib/appContext.ts:65-80` — sets `window.__faazio.vendorId` `:67`, dispatches `faazio:vendor-change` `:69`, `postMessage({type, storeId})` `:74-76` |
| Injected native context | `appContext.ts:18-25` (`vendorId` doc `:22-24`), event constant `:41`, auth-resolved event `:43-53` |
| Resolution / reconciliation | `src/lib/api/hooks.ts:1059-1082` — keep persisted id if owned by a live shop, else prefer `window.__faazio.vendorId`, else `stores[0]`, then persist (`:1070-1078`) |
| Effective active store | `hooks.ts:1079-1080` — `find(...) ?? stores[0]` |
| Scope convenience hook | `useSellerScope` `hooks.ts:1085-1105` (`sellerId` from `session?.sellerId` `:1094`) |
| Switching cue | `useStoreSwitching(ms=400)` `hooks.ts:1108-1118` (no-op while `storeScopeVersion === 0`, `:1112`) |
| Shop list source | `useSellerStores()` `hooks.ts:265-296` → `api.fetchSellerStores()` `src/lib/api/index.ts:2897-2974` → `GET /seller/stores` (`:2937`) |
| Shop list gateway route | `server/gateway/internal/directory/handler.go:76-78` (`g.Get("/seller/stores", h.sellerStores)`), handler `:329-338` (`managementScope` → seller scope, `:330-337`) |
| `SellerStoreSummary` shape | `api/index.ts:2836-2890` — `storeId,name,nameTa,descTa,sector,address,phone,hours,deliveryTime,instantDelivery,…,isLive,platformFeePct,approvalStatus,fssai…,latitude/longitude,openTime/closeTime,isOpen,manualClosed,rushUntil` |

**Active store is NOT in the URL and NOT a React context** — it is one zustand slice persisted to
`localStorage`, echoed to the native shell. There is exactly one slot; nothing supports "current
account + current shop per account".

### 1.5 Multi-shop / multi-account feasibility (derived)

- The console is keyed on `session.sellerId` + one `activeStoreId`; the shop list is fetched per
  session (`hooks.ts:265-296`).
- The switcher UI was deliberately deleted in 0149 (`StoreSwitcher.tsx:2-5`), so any new "switch
  store" or "switch account" surface must be **built**, not restored.

---

## 2. Authentication, session tokens, refresh, logout

### 2.1 Sign-in path

| Step | Location |
|---|---|
| Form | `app/login/page.client.tsx:76-334`; submit `:221-227` |
| `submit()` | `:125-163` |
| Role guard (native seller app only) | `:110-117` and `:134-139` via `isBlockedInNativeSellerApp` (`lib/appContext.ts:162-164`) |
| `mustChange` → `/security` | `:141-149`, `NEXT_KEY` stash `:144` |
| Post-success | `hydrateFromGateway()` `:153`, toast `:154`, `router.replace(next \|\| homeFor(role))` `:156` |
| Deep-link safety | `safeNext()` `:60-66`, `initialNext()` `:70-74`, `NEXT_KEY = "faazio.next"` `:50`, cleared `:151` |
| Returning-session redirect | `:106-123` |
| Status diagnostic | `fetchPortalStatus()` `:91-103`, `diagnosticCopy` `:28-48` |
| Remember checkbox | `:274-283` (`remember` default `true`, `:84`) |

Client API: `signIn()` `src/lib/api/index.ts:165-174` → `loginPortal()` `src/lib/portal/auth.ts:144-152`.

### 2.2 Endpoint chain

```
POST /api/auth/portal/login          (Next route, same-origin)
  → POST {GATEWAY}/auth/portal/login (gateway)
  → HttpOnly Set-Cookie ×3            (faazio_pat, faazio_prt, faazio_remember)
  → 200 { user, expiresIn, requestId } (no tokens in the body)
```

- Next handler: `app/api/auth/portal/login/route.ts:20-108`
  - body parse/validate `:47-61`, `remember` default on `:63`
  - gateway call `:67-75`
  - response `:100-104`
  - cookies `:105-106`
- Gateway route: `server/gateway/internal/portal/handler.go:73` (`Register`), login handler `:221-310`;
  token mint `:298-308`; `expiresIn = AccessTTL` `:499`.
- Other portal auth routes (all under `/auth/portal/`, public per `internal/server/router.go:478-484`):
  `refresh`, `logout`, `me`, `password`, `email`, `accept-invite`, `accept-admin-invite`.

### 2.3 Token storage contract

`src/lib/portal/server.ts:1-3` states the invariant: *tokens live in HttpOnly cookies, never in
localStorage; every call is proxied same-origin so XSS cannot read a bearer.*

| Cookie | Constant | Lifetime | Notes |
|---|---|---|---|
| `faazio_pat` | `ACCESS_COOKIE` `:8` | `ACCESS_MAX_AGE = 15*60` `:10` | always persistent (`setAuthCookies` `:77`) |
| `faazio_prt` | `REFRESH_COOKIE` `:9` | `REFRESH_MAX_AGE = 30*24*3600` `:11` | session-only when "stay signed in" is off (`:78`, `:67`) |
| `faazio_remember` | `REMEMBER_COOKIE` `:18` | `"0"` ⇒ browser-session refresh cookie | read server-side only (`:88-90`) |

Cookie attributes: `httpOnly: true`, `secure` in production, `sameSite: "lax"`, `path: "/"`
(`:53-69`). Clearing: `clearAuthCookies` `:81-85`.

Gateway-side TTLs (`server/gateway/internal/portal/tokens.go`):

- `AccessTTL = 15 * time.Minute` `:23`
- `RefreshIdleTTL = 30 * 24 * time.Hour` (sliding, reset on rotation) `:26`
- `RefreshAbsoluteTTL = 180 * 24 * time.Hour` (family hard cap, set at login, never extended) `:29`
- `ReuseGrace = 30 * time.Second` `:32`

Sessions table columns & meanings: `internal/portal/repo.go:86-99`
(`expires_at` sliding idle `:91`, `absolute_expires_at` hard cap `:94`, `reuse_grace_until` `:96`,
`rotated_to_hash` `:98`).

### 2.4 How every request is authorized

- Client: `src/lib/api/http.ts:73-82` builds `/api/gateway<path><query>` on the current origin
  (`:76-77`); headers are only `Accept`, `Content-Type`, `X-Idempotency-Key` (`:85-91`). **No
  `Authorization` header is ever set by the browser.**
- Proxy: `app/api/gateway/[...path]/route.ts:32-155`
  - `runtime = "nodejs"`, `dynamic = "force-dynamic"`, `maxDuration = 30` `:19-23`
  - method allow-list `:25,50-53`; path traversal guard `:54-58`; target build `:59`
  - `access = accessCookie(req)` `:63`
  - `Authorization: Bearer <token>` set server-side `:66-69`
  - ETag passthrough (conditional reads) `:70-73,120-124`
  - response headers `Cache-Control: no-store` `:116-119`; `X-Next-Cursor` `:120-121`
  - binary vs JSON buffering `:132-147`
- `remote` helpers (`get/post/put/patch/delete/postBinary`) `http.ts:190-204`; `writeAwaited` `:210-218`;
  every non-GET write calls `notifyPortalWrite()` `http.ts:124-128`.

### 2.5 401 → refresh (three layers)

**Layer 1 — Next proxy retries once** (`app/api/gateway/[...path]/route.ts:79-106`):

1. First attempt with the current access cookie `:81`.
2. On `401` → `refreshTokensSingleflight(refreshCookie(req), id)` `:83`.
3. Transient failure ⇒ keep the refresh cookie, answer `503 gateway_unavailable` `:85-93`.
4. Terminal failure ⇒ `401` + code (e.g. `invalid_refresh`) + `clearAuthCookies` `:94-99`.
5. Success ⇒ rotate in memory and replay the request once `:100-105`.
6. Rotated cookies written on the response `:153` (and on the 304 path `:126-130`).

**Layer 2 — server-side single-flight** (`src/lib/portal/server.ts`):

- `refreshTokens()` `:188-226` — 5 s abort (`REFRESH_TIMEOUT_MS` `:185`), gateway
  `POST /auth/portal/refresh` `:198-207`, classification:
  - missing cookie ⇒ terminal `no_refresh_token` `:189-193`
  - network / timeout ⇒ transient `gateway_unavailable` `:208-210`
  - malformed body ⇒ transient `bad_gateway_response` `:216-218`
  - `400`/`401` ⇒ **terminal** `:222-224`
  - `5xx`/other ⇒ transient `:225`
- `refreshTokensSingleflight()` `:238-255` — keyed by `sha256(refresh)[:16]`, 10 s TTL (`:236,245-249`),
  entry dropped on settle (`:250-253`).
- `RefreshResult` contract documented `:170-181` (`terminal` ⇒ clear, non-terminal ⇒ keep).

**Layer 3 — proactive keep-alive** (`src/lib/portal/auth.ts`):

- `PROACTIVE_REFRESH_RATIO = 0.8` `:188`; `TRANSIENT_RETRY_MS = 30_000` `:189`;
  `VISIBILITY_MIN_INTERVAL_MS = 60_000` `:190`.
- `proactiveRefresh()` `:201-224` — `POST /api/auth/portal/refresh` `:205`, re-arm at 80% of the new
  access lifetime `:208`, transient re-arm at 30 s `:215`.
- `armProactiveRefresh` `:227-233`, `cancelProactiveRefresh` `:235-239` (in-memory only, `:226`).
- `armVisibilityRefresh` `:243-258` — `visibilitychange` + `focus`, throttled.
- `ACCESS_FLOOR_SECONDS = 15*60` `:132` used when a route omits `expiresIn`.
- Wired at boot: `app/providers.tsx:33-70` (`restoreSession()` loop with backoff `1s/3s/8s`
  `:22,36-60`, visibility restore + `revalidatePortal()` `:62-67`).

**Route handlers that rotate cookies:**

| Route | File | Behaviour |
|---|---|---|
| `POST /api/auth/portal/refresh` | `app/api/auth/portal/refresh/route.ts:17-50` | single-flight rotate `:24`; transient `503` + `terminal:false` `:26-35`; terminal `401` + clear `:36-41`; success sets both cookies preserving `remember` `:43-49` |
| `GET /api/auth/portal/me` | `app/api/auth/portal/me/route.ts:23-108` | valid access → `/auth/portal/me` `:44-61`; non-401 upstream error ⇒ transient, cookies kept `:63-72`; missing/expired access → refresh fallback `:82-107` |
| `POST /api/auth/portal/login` | `app/api/auth/portal/login/route.ts:20-108` | sets cookies `:105-106` |

**Gateway side of rotation:** `internal/portal/handler.go:311-457` — session verdict
(`revoked` / `absolute` / `grace` / `theft` / `idle`) `:326-346`; rotation `:439-446`;
reuse → revoke family + `invalid_refresh_reuse` `:414-419`.

**Client-side dead-session handling** (`src/lib/api/http.ts`):

- `DEAD_SESSION_CODES` `:45-51` — `no_refresh_token`, `invalid_refresh`, `invalid_refresh_reuse`,
  `session_expired_absolute`, `session_expired_idle`.
- `bounceToLogin()` `:56-62` — one shot per page load, preserves `?next=`.
- Applied only for `401` + dead code `:155-158`; comment `:41-44` states any other `401`/`403` must not
  bounce. `ApiError` carries `status/code/conflictingRole/conflictingId` `:10-22`.

### 2.6 Logout

Client `signOut()` — `src/lib/api/index.ts:212-220`:

1. `DELETE /notifications/register` (drop this device's push token) `:213-215`
2. `logoutPortal()` `:216`
3. `cancelProactiveRefresh()` `:217`
4. `dropLiveData()` — clear ETag cache + SWR store `:218` (`:206-210`)
5. Clear local session → `signed-out` `:219`

`logoutPortal()` — `src/lib/portal/auth.ts:260-266` (best-effort, never throws).

Next handler — `app/api/auth/portal/logout/route.ts:13-35`: reads access/refresh cookies `:14-15`,
calls gateway `/auth/portal/logout` with `{refreshToken}` `:23-27`, clears all cookies regardless
`:32-34`.

Gateway — `internal/portal/handler.go:504-529`: revokes the refresh family `:514-519`, denies the
access `jti` in cache `:520-526`, audits `PORTAL_LOGOUT` `:527`.

### 2.7 Profile metadata — what login actually returns

Gateway DTO `userDTO` — `internal/portal/handler.go:113-141`:

```
id, email, name, role, mustChange, active, sellerId?, stateCode?, districtCode?, subRole?,
inviteStatus?, inviteExpiresAt?, lastLoginAt?, createdAt?, deletedAt?, deleteReason?, purgeAt?,
capabilities?, scopeDistricts?, parentUserId?, delegationFlags?, grantExpiresAt?, grantVersion?
```

Built by `toUserDTO()` `:154-186` (effective capabilities `:173`, truncation/purge `:181-184`).

Client projection `PortalUser` → `AuthUser` — `src/lib/portal/auth.ts:6-21`, `:84-101`
(`accountId ← id`, `name ← name || email` `:88`). Type: `src/data/types.ts:56-80`.

**GAP (by design, not oversight):** login/session carries **no** `shopName`, `ownerName`, phone,
avatar/logo or vertical. Confirmed by the DTO above and by the absence of such fields in `AuthUser`
(`types.ts:56-80`).

Where the missing pieces come from instead:

| Needed data | Source | Evidence |
|---|---|---|
| Shop name in chrome | `activeStore.name` from `GET /seller/stores` | `shells.tsx:192,198,266`; `desktop-shell.tsx:43-45` |
| Vertical / sector | `SellerStoreSummary.sector ← row.app` | `api/index.ts:2836-2843`, `:2943`; used `shells.tsx:46,222,259-261` |
| Shop phone / address / hours | `SellerStoreSummary` | `api/index.ts:2844-2846`, `:2905-2908` |
| Owner name | `GET /sellers/me` → `SellerRecord.ownerName` | `api/index.ts:2348-2356`; `types.ts:87` |
| Shop display name (account level) | `SellerRecord.shopName` | `types.ts:86` (`"the account's display name: its first shop's name (owner-name fallback), server-derived"`) |
| Contact phone / contact email | `SellerRecord.contactPhone` / `contactEmail` | `types.ts:91`, `:99` |
| Shop list / store id | `SellerRecord.storeId`, `vendorCount`, `vendorApps` | `types.ts:121-122`, `:127` |
| Avatar / logo | **none** — initials derived from the shop name | `shells.tsx:173-180`, `:217`; `explore/page.client.tsx:112-114` |

Hooks: `useSellerMe()` `hooks.ts:405-431` (`GET /sellers/me`), used by the status banner
`shells.tsx:330-335`; gateway route `internal/sellers/handler.go:166` (`r.With(auth.Require).Get("/sellers/me", h.me)`),
handler `:389-…`; rollup SQL `internal/sellers/repo.go:477-488`
(`coalesce((select st.name from directory.stores st …), s.owner_name)` `:481-482`), used by
`sellerSelectWithVendors` `:485-488`.

### 2.8 What an Instagram-style "Switch Account / + Add Account" requires (derived from the above)

1. **Tokens cannot be stored per account.** There is exactly one cookie slot per browser
   (`server.ts:8-18`) and JS never sees the tokens (`server.ts:1-3`, `http.ts:85-91`). A client-side
   "saved sessions" list is architecturally impossible today.
2. Options that fit the existing design:
   - **server-side slots** — e.g. `faazio_prt.<slotId>` + an active-slot cookie, selected by the
     proxy (`app/api/gateway/[...path]/route.ts:63`) and by `/api/auth/portal/{login,refresh,me,logout}`;
   - **re-login per switch** — store only non-secret display data per account and prompt for a password.
3. **Display data per account** must be cached from `login.user` (`id,email,name,sellerId`) plus
   `GET /sellers/me` (`shopName,ownerName,contactPhone,contactEmail`) and `GET /seller/stores`
   (`sector,name,address`). Nothing today persists a list of accounts: `partialize`
   (`store.ts:163-188`) strips the session and keeps a single `activeStoreId`.
4. **Expiry handling already exists** — a dead refresh returns a terminal `401` with
   `no_refresh_token` / `invalid_refresh` / `session_expired_idle` / `session_expired_absolute`
   (`http.ts:45-51`, `server.ts:222-224`), which is exactly the signal a switcher would use to force
   re-login for one saved account.

---

## 3. Super-admin credentials page — frontend

### 3.1 Files

| Path | Lines | Role |
|---|---|---|
| `app/admin/super/credentials/page.tsx` | 11 | metadata only (`:4-7`) + `<PageClient />` (`:9-11`) |
| `app/admin/super/credentials/page.client.tsx` | 992 | whole page |

### 3.2 Data fetch

- `load()` `:145-160`: `Promise.all([listPortalCredentials(), listDeletedPortalCredentials()])`
  `:149-152` → `setCreds(live)` / `setTrashed(trash)` `:153-154`, error string `:155-156`.
- Mount effect `:162-164`.
- Seller roster refresh `:169-183`: `fetchSellers()` → `usePortalStore.getState().set({ sellers })`
  `:172-179`; best-effort (`.catch` keeps hydrated roster `:177-179`).
- Endpoints (`src/lib/api/index.ts`): `GET /admin/portal-users` `:235-239` (returns `res.users ?? []`);
  `GET /admin/portal-users/trash` `:241-242`.
- Helpers imported `credentials/page.client.tsx:60-72`: `createPortalCredential`,
  `deletePortalCredential`, `fetchSellers`, `listDeletedPortalCredentials`, `listPortalCredentials`,
  `resetPortalCredentialPassword`, `restorePortalCredential`, `revealPortalCredentialPassword`,
  `setPortalCredentialActive`, `districtAdminConflictMessage`.
- **GAP:** there is no `/admin/super/credentials` API route. `/admin/super/credentials` is only the
  Next.js page path; the data route is `/admin/portal-users`.

### 3.3 Row object — exact fields

`PortalCredential` — `src/data/types.ts:630-653`:

```
id, email, name, role,
sellerId?,              // scope for a SELLER login
districtCode?, stateCode?,
active, mustChange,
subRole?,               // STAFF | VIEWER for a seller sub-user, empty for owner/admin
inviteStatus? ("pending" | "active" | "expired"), inviteExpiresAt?,
lastLoginAt?, createdAt?,
deletedAt?, deleteReason?, purgeAt?
```

**Not present:** `shopName` / `storeNames`, `ownerName`, any phone field, shop `contactEmail`,
logo/avatar, sector.

Field meanings as rendered: `name` is the **credential holder's** display name, `email` is the
**login** email. `scopeLabel()` `:98-102` renders `sellerId` for SELLER, `districtCode ?? stateCode`
for DISTRICT_ADMIN, `"Global"` otherwise.

### 3.4 Table & controls

| UI | Location |
|---|---|
| Role tabs (`SELLER` / `DISTRICT_ADMIN` / `SUPER_ADMIN` / `ALL`) | `ROLE_TABS` `:84-90`; chips `:451-466`; counts `:256-260` |
| Deleted toggle | `:468-472`; hint `:473-477` |
| Search input | **`:480-487`** — `<Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name, email or scope…" aria-label="Search credentials">` |
| State filter (SELLER + DISTRICT_ADMIN) | `:488-502` |
| District filter (SELLER only) | `:503-519` |
| "N of M shown" | `:520-524` |
| Table columns | `:554-577` → Role, Scope, Name, Email, Last sign-in \| Deleted, Status, Actions |
| Row rendering | `:580-666` |
| Actions | View `:628-635` (reveal password dialog `:914-987`), Reset `:636-647` (`:835-884`), Deactivate/Reactivate `:648-650`, Delete `:651-661` (`:886-912`), Restore (trash) `:617-626` |
| Create sheet | `:672-833` (role `:686-700`, seller select `:702-720`, district select `:721-749`, name `:751-758`, email `:759-768`, temp password `:769-804`, force-change `:805-821`) |
| Revoked/created handlers | `submitCreate` `:268-304`, `toggleActive` `:306-316`, `submitReset` `:318-340`, `openView` `:345-364`, `submitDelete` `:376-406`, `submitRestore` `:408-425` |
| Password generation | `generatePassword()` `:92-96`, `PASSWORD_CHARS` `:80`, `MIN_PASSWORD = 12` `:79` |

### 3.5 How search is wired — client-side only

- `query` state: `:119` (`useState("")`).
- Input: `:480-487`. **No debounce, no `useSWR`, no server call, no `?q=`** — the only consumer of
  `query` is the memo below.
- Filter memo: `:236-253`

```ts
const filtered = useMemo(() => {
  const q = query.trim().toLowerCase();
  return rows.filter((c) => {
    if (tab === "SELLER") { state/district filters }        // :239-241
    else if (tab === "DISTRICT_ADMIN") { state filter }       // :242-244
    if (!q) return true;                                      // :245
    return (
      c.name.toLowerCase().includes(q) ||                      // :247
      c.email.toLowerCase().includes(q) ||                     // :248
      roleLabel(c.role).toLowerCase().includes(q) ||           // :249
      scopeLabel(c).toLowerCase().includes(q)                  // :250
    );
  });
}, [rows, query, tab, stateFilter, districtFilter, stateOf, districtOf]); // :253
```

- Scope/state joins that *are* computed: `sellerById` `:218`, `districtState` `:219-222`,
  `stateOf` `:223-229`, `districtOf` `:230-234` — they read **only** `stateCode` / `districtCode`
  from the seller row, although `SellerRecord` already carries `shopName` (`types.ts:86`),
  `ownerName` (`:87`), `contactPhone` (`:91`), `contactEmail` (`:99`) in the browser.
- Result: **searching by shop name, owner name, phone number (with/without `+91`/spaces) or shop
  contact email is not implemented**; only the credential's own name, login email, role label and
  scope id match. `filtersActive` `:254` drives the empty-state copy `:531-552`.

---

## 4. Super-admin credentials — backend route & SQL

### 4.1 Route registration

`server/gateway/internal/portal/handler.go:73-88`

```go
r.Group(func(g chi.Router) {
    g.Use(httpx.MaxBytes(maxBodyBytes))
    g.Use(auth.RequireRole(auth.RoleSuperAdmin))                 // :77
    g.Get("/admin/portal-users", h.listCredentials)               // :78
    g.Get("/admin/portal-users/trash", h.listDeletedCredentials)  // :79
    g.Get("/admin/sellers/{id}/devices", h.sellerDevices)         // :80
    g.Post("/admin/portal-users", h.createCredential)             // :81
    g.Put("/admin/portal-users/{id}", h.setCredentialActive)      // :82
    g.Put("/admin/portal-users/{id}/password", h.resetCredentialPassword)  // :83
    g.Get("/admin/portal-users/{id}/password", h.revealCredentialPassword) // :84
    g.Delete("/admin/portal-users/{id}", h.deleteCredential)      // :85
    g.Post("/admin/portal-users/{id}/restore", h.restoreCredential) // :86
})
```

CORS/preflight exemption for the prefix: `internal/server/router.go:483-484`
(`strings.HasPrefix(path, "/admin/portal-users")`).

### 4.2 Handler

`listCredentials` — `handler.go:531-548`

1. `auth.IsPortal(ctx)` guard `:532-535` (defence in depth on top of `RequireRole`).
2. Trash sweep before listing `:536-537` (`PurgeDeleted(ctx, CredentialTrashWindow)`).
3. `h.repo.List(ctx)` `:538-542` → `portal_unavailable` on error.
4. Response `{"users": [userDTO...]}` `:543-547`.

`listDeletedCredentials` — `:552-568` (same shape, `ListDeleted`).

**The handler never reads `r.URL.Query()`** — there is no `q`, no role filter, no state/district
filter and no pagination on the server.

### 4.3 SQL

`internal/portal/repo.go`:

**Columns** — `userColumns` `:116-123`

```sql
user_id, email, display_name, password_hash, role, active, must_change,
failed_attempts, locked_until, last_login_at, password_changed_at,
coalesce(seller_id, ''), coalesce(state_code, ''), coalesce(district_code, ''),
coalesce(sub_role, ''), coalesce(sub_user_id, ''), coalesce(invite_status, 'active'),
invite_expires_at, created_at, deleted_at, coalesce(delete_reason, ''),
coalesce(capabilities, '{}'), coalesce(scope_districts, '{}'), coalesce(parent_user_id, ''),
coalesce(delegation_flags, '{}'::jsonb), coalesce(grant_version, 0), grant_expires_at,
coalesce(grant_limits, '{}'::jsonb), coalesce(granted_by, '')
```

**List** — `:251-274`

```sql
select <userColumns>
  from admins.portal_users
 where deleted_at is null
 order by created_at desc
 limit 200
```

**Trash** — `:278-301`

```sql
select <userColumns>
  from admins.portal_users
 where deleted_at is not null
 order by deleted_at desc
 limit 200
```

**Scan** — `scanUser()` `:303-318` (31 destination fields, matching the column list).

### 4.4 Answers to the specific SQL questions

| Question | Answer |
|---|---|
| Is `sellers.sellers` joined? | **No.** The only relation in the statement is `admins.portal_users` (`repo.go:255-260`) |
| Is `directory.stores` joined? | **No.** Same statement; no subquery either |
| Are there `WHERE` predicates on name / phone / email? | **No.** The only predicate is `deleted_at is null` (`:258`) |
| Is `q` accepted? | **No** — `List(ctx)` takes no filter argument (`:251`) and the handler ignores the query string (`handler.go:531-548`) |
| How many rows can the page ever see? | At most 200 live + 200 trashed (`:260`, `:287`) |
| Does the response carry shop/owner/phone? | **No** — DTO `handler.go:113-141`, `toUserDTO` `:154-186` |

### 4.5 What *is* available for a server-side search (for planning only)

- `admins.portal_users.seller_id` → `sellers.sellers.seller_id` (account: `owner_name`,
  `contact_phone`, `contact_email`, `state_code`, `district_code`).
- `admins.portal_users.seller_id` → `directory.stores.seller_id` (shop: `name`, `phone`,
  `address`, `app`/sector).
- The seller rollup precedent already exists in the sellers repo: `vendorRollupColumns`
  `internal/sellers/repo.go:477-483` and `sellerSelectWithVendors` `:485-488`, which resolves a shop
  name via `coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id …), s.owner_name)`
  (`:481-482`).
- Normalized phone matching would need the same normalization the sellers context already uses
  (last-10-digits), which the credentials SQL does not apply anywhere today.

---

## 5. Consolidated gap list

1. **No account switcher, no multi-account storage** — one HttpOnly cookie slot
   (`lib/portal/server.ts:8-18`), single `session` in zustand (`lib/api/store.ts:42-85`), session
   stripped from persistence (`:163-188`).
2. **No store switcher UI** — deleted in migration 0149 (`StoreSwitcher.tsx:2-5`).
3. **Login carries no shop/owner/phone/avatar/vertical** — must be composed from
   `GET /sellers/me` + `GET /seller/stores` (`handler.go:113-141`, `api/index.ts:2348-2356`,
   `:2897-2974`).
4. **Credentials row type has no shop/owner/phone fields** (`types.ts:630-653`).
5. **Credentials search is client-side only, over ≤200 rows, matching 4 weak fields**
   (`credentials/page.client.tsx:236-253`).
6. **Gateway list endpoint joins nothing and accepts no `q`**
   (`internal/portal/repo.go:251-274`, `internal/portal/handler.go:531-548`).
7. **The seller roster needed for shop/owner/phone matching is already in the browser** but is used
   only for `stateCode`/`districtCode` (`credentials/page.client.tsx:216-234`).

---

## 6. File index (all paths relative to the repo root)

Client (`client/web/platform`):

- `app/seller/layout.tsx`
- `app/login/page.client.tsx`
- `app/seller/explore/page.client.tsx`
- `app/seller/settings/page.client.tsx`
- `app/admin/super/credentials/page.tsx`, `page.client.tsx`
- `app/providers.tsx`
- `app/api/auth/portal/{login,refresh,logout,me}/route.ts`
- `app/api/gateway/[...path]/route.ts`
- `src/components/sellers/{shells.tsx,desktop-shell.tsx,frame.tsx,hamburger.tsx,StoreSwitcher.tsx}`
- `src/components/layout/RoleGate.tsx`
- `src/lib/portal/{auth.ts,server.ts}`
- `src/lib/api/{http.ts,index.ts,hooks.ts,store.ts,sync.ts}`
- `src/lib/{config.ts,appContext.ts}`
- `src/data/types.ts`

Server (`server/gateway`):

- `internal/portal/handler.go` — routes `:73-88`, DTOs `:113-186`, login `:221-310`,
  refresh `:311-457`, logout `:504-529`, list `:531-568`, create/reset/reveal/delete/restore `:570-…`
- `internal/portal/repo.go` — `PortalUser` `:18-70`, `userColumns` `:116-123`, `List` `:251-274`,
  `ListDeleted` `:278-301`, `scanUser` `:303-318`, session SQL `:673-685`
- `internal/portal/tokens.go` — TTLs `:19-34`
- `internal/portal/status.go`, `purge.go`, `subuser_login.go`
- `internal/server/router.go` — portal repo/handler wiring `:151-152`, `:284`, `:288-296`; CORS `:478-484`
- `internal/directory/handler.go` — `GET /seller/stores` `:78`, `sellerStores` `:329-338`
- `internal/sellers/handler.go` — `GET /sellers/me` `:166`, `me` `:389-…`
- `internal/sellers/repo.go` — vendor rollup `:477-488`
