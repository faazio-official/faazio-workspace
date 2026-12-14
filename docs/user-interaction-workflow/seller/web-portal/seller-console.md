# Seller console + portal auth

**App / route:** `client/web/platform` · `/` → `/login` → role home (`/seller`, `/admin/district`,
`/admin/super`). There is no role picker: `/` server-redirects to `/login`, and the login page
identifies the role (on sign-in or on session restore) and sends the user to `homeFor(role)`.
**Status:** Partial (auth shell shipped; remaining pages still on the pre-frame shells)
**Trigger:** Browser login, seller app WebView, or a session restore on page load. A seller's
`SELLER` credential is auto-provisioned on application approval (see
[`../onboarding/index.md`](../onboarding/index.md)); a superadmin can still issue/reset one at
`/admin/super/credentials`.

## Steps

1. Cold start (`client/mobile` seller app only): the native splash (layer 1) hands off to the JS
   **layer-2 splash** (`SplashFallback`) — Faazio wordmark on Faazio Blue with the bottom
   **"Product of FA CREATORS"** credit. The WebView mounts behind it (loading `/login`, which the
   portal middleware redirects to `/seller/*` when the refresh cookie is live), and the splash is
   only dropped once the portal's **auth has resolved** — `SellerWebViewScreen` calls
   `onPortalReady` when the WebView navigates to a `/seller/*` route, when the portal posts
   `faazio:auth-resolved` (a signed-out restore), or after a 5 s fallback
   (`PORTAL_AUTH_RESOLVE_TIMEOUT_MS`; `SPLASH_MIN_DISPLAY_MS` 1.2 s floor). A returning seller
   therefore sees splash → dashboard, never the login page flashing first.
2. `app/page.tsx` redirects `/` to `/login`. `middleware.ts` checks for the refresh cookie
   (`faazio_prt` / `__Host-faazio_prt`) on `/seller/*` and `/admin/*`; absent → redirect to
   `/login?next=…`.
3. `/login` calls `signIn` → `POST /api/auth/portal/login` → gateway `POST /auth/portal/login`.
   In `?mode=add` the form stays up for an already signed-in seller, and the route puts the session
   in its own slot (`faazio_pat.<slot>` / `faazio_prt.<slot>`, with `faazio_active_slot` pointing at
   it); re-entering an account that is already signed in joins that account's own slot instead of
   taking a second one.
4. The gateway verifies credentials (`admins.portal_users`) and mints a portal HS256 JWT
   (`iss=faazio-portal`, `aud=portal`) + rotating refresh session.
5. `setAuthCookies` stores `faazio_pat` (15 min) and `faazio_prt` (30 d) as HttpOnly cookies.
6. `providers.tsx` calls `restoreSession` on mount; `armProactiveRefresh` /
   `armVisibilityRefresh` keep the session fresh. `refreshTokensSingleflight` dedupes concurrent
   refreshes. While the restore is in flight (`sessionStatus === "unknown"`), `/login` renders a
   branded loading state instead of the form and `RoleGate` renders its loading shell instead of
   "Sign in to continue", so a signed-in refresh never flashes unauthenticated UI.
7. `RoleGate` + `src/lib/auth/permissions.ts` route the role to its home:
   `homeFor()` → `/seller`, `/admin/district`, or `/admin/super`.
8. Seller console pages read/write via `src/lib/api/*` → `/api/gateway/[...path]` (the proxy
   forwards cookies and retries once after rotation).
9. Logout calls `POST /api/auth/portal/logout` and clears cookies.

**An added or switched account is the active one immediately.** `signIn` records the slot the login
route returned (`recordSignedInAccount`) before any profile or store read — `recordSellerProfile`
(`GET /sellers/me`) and `recordActiveStore` (`GET /seller/stores`) write to `activeAccountSlot()`, so
a slot left over from the previous account stamped the new seller's shop onto the previous card. It
also clears the account-scoped store state (`activeStoreId`, `sellerStores`, `sellerStoresLoaded`, and
a bumped `sellerStoresSeq` so a read still in the air is dropped) plus both HTTP body caches
(`clearLiveCache`, `clearConditionalBodies`), then enters the console by a **full navigation**
(`window.location.assign("/seller")`) rather than a route push: the page boots as the new account, so no
slice or poll of the previous one paints its shop or its orders. `/seller` itself redirects to
`/seller/orders`. `switchAccount` does the same. Until the new account's `GET /seller/stores` answers,
no page is scoped to a shop at all (`useActiveStore` has no list to reconcile against), which is why
the reload — not a soft push — is what guarantees the previous seller's shop never appears.

**A dead slot is never replaced by slot 0.** `activeSlot` has no default: a call whose pointer is
missing, or names a slot with no tokens, answers `401 session_expired` instead of running as slot 0's
cookies (the other signed-in seller). The route that cleared the pointer says which slot went
(`X-Portal-Slot-Cleared`), and the console marks that card expired and drops the pointer at once.
`GET /api/auth/portal/me` returns the server's own `activeSlot` + `validSlots`, and `restoreSession`
reconciles the saved cards against them on boot, reload and expiry recovery — pruning cards whose slot
has no cookie, and switching onto the first live account when the active one expired, rather than
showing a password form while other accounts are signed in.

**A card belongs to its seller.** A shop row carries its `sellerId`, and a card is only renamed by a
read for that same seller: another seller's shop is ignored, a card stamped with another seller's id is
removed instead of overwritten, and the shop list is filtered to the signed-in session's seller before
it can become the console's scope.

## State

- `usePortalStore` (client store) + HttpOnly cookies (tokens never exposed to JS).
- `src/lib/portal/auth.ts` — login/restore/refresh/logout/password.
- `src/lib/portal/server.ts` — cookie contract and refresh singleflight.

## Data path

- `POST /auth/portal/login|refresh|logout`, `GET /auth/portal/me`, `PUT /auth/portal/password` →
  `admins.portal_users`, `admins.portal_sessions`.
- All console reads/writes → gateway endpoints listed in the seller/catalog/orders docs.
- No bundled demo rows; a disconnected gateway yields an empty state, not fixtures.

## Mobile layout contract

- Below `md` the seller content is **fluid full-width** (the old 430px centred strip left dead
  gutters on tablets/landscape); at `md` it switches to the persistent `SellerDesktopShell` sidebar
  beside a `max-w-[1024px]` column. The floating bottom nav is `md:hidden` and stays a centred
  `max-w-[430px]` dock.
- Mobile type is **not** the 13px desktop root: `html:has(.font-seller)` raises the root to 16px
  below `md` (admin routes keep 13px). Fields stay pinned to 16px to prevent iOS focus auto-zoom.
- `--seller-nav-gap` + `--seller-nav-h` (`src/styles.css`) are the single source of truth for the
  nav height/gap; the nav carries `h-[var(--seller-nav-h)]`, and `main` bottom padding + every
  fixed action bar/FAB derive from them plus `env(safe-area-inset-bottom)`.
- The bottom nav is hidden on `/seller/explore` (that page is the navigation itself). Its labels
  are plain single words shop owners already use. The third tab is sector-aware: Food shops get
  **Menu** → `/seller/menus`; Mart/Pharmacy shops get **Offers** → `/seller/offers`. Orders mode is
  Orders / Stock / Menu|Offers / Reviews and Hub mode is Products / Ads / Menu|Offers / Payments;
  the round switch reads Shop / Orders. `/seller/offers` deliberately stays out of `HUB_MODE_PATHS`, so
  opening it keeps the Orders-mode bar and the Offers tab highlighted. Spacing follows the
  4px grid and derives from `--seller-nav-h` / `--seller-nav-gap`.
- The desktop sidebar is **capability-based**, not just relabelled: `sellerNavItems(sector)` shows
  **Menu** (`/seller/menus`) only for `FOOD` and **Offers** (`/seller/offers`) for the other sectors,
  and **Prescriptions** (`/seller/prescriptions`) is rendered only for `PHARMA`. Hiding the entry is
  paired with a route guard: `/seller/prescriptions` itself shows an "only available for Pharmacy
  shops" empty state + a link to `/seller/stores` when the active shop is not a Pharmacy, so a seller
  who switches from Pharma to Food while on that page is never stranded on a broken screen.
- Mobile headers (`OrdersTopBar`, `HubHeader`, `OutletHeader`) share one hairline bottom border,
  `px-4` padding and the `env(safe-area-inset-top)` offset; action clusters are `shrink-0` so the
  shop name truncates instead of crowding the icons. In `OrdersTopBar` the shop-name bar (name +
  area) is the `StoreSwitcher` trigger, while the `Online`/`Offline` chip beside it is a separate
  link to `/seller/restaurant-status` — the two are distinct targets, never one control.
- The shop label is fixed, not a switcher: one account owns exactly one vendor (0149), so the
  trigger always renders plain text. With no shop yet (or while the list is loading) it renders the
  same plain text and rows that arrive without a `storeId` are dropped. A persisted `activeStoreId` that no longer names one of the seller's shops is reconciled to a real
  shop on load, so a switch never scopes the console to a ghost vendor. `PageHeader`'s `right` slot
  keeps its content on one line (`shrink-0`, `whitespace-nowrap`) and the title truncates first —
  the `Add shop` action on `/seller/stores` never wraps under its icon.
- Product rows on `/seller/products` are viewport-clamped (`min-w-0 max-w-full overflow-hidden`):
  the image + chevron + status pill are `shrink-0` and pinned, while the name, `category · productId`
  and price truncate via `min-w-0`. The image is `h-12 w-12` below `sm` and `h-14 w-14` at `sm`+, so
  a long name ellipsizes instead of pushing the right side out of the viewport. See
  [products.md](./products.md).
- All fixed action bars use the shared `FixedActionBar` (`src/components/sellers/kit.tsx`), which
  also aligns to the content column (right of the sidebar) at `md` and sits at `z-40`.
- Overlays are layered **header 30 · fixed bar / nav 40 · sheet 50 · mode-switch overlay 60**, and the
  seller `Sheet` is rendered through a portal into `document.body`. That portal is not cosmetic: a
  sheet opened from a sticky header (`OrdersTopBar`, `HubHeader`, `PageHeader` — all `sticky z-30`) is
  otherwise painted inside the header's stacking context and lands **under** the floating bottom nav,
  which hides and click-throughs its last rows (this is what hid the account switcher's
  **Add account** and **Log out all accounts** rows).
- **Keyboard rule.** The sheet is positioned from the *visible viewport box*
  (`useVisibleViewport`: `top = visualViewport.offsetTop`, `height = min(layout, visualViewport.height)`),
  never from `innerHeight - visualViewport.height - offsetTop` — that sum collapses to zero as soon as
  the browser scrolls the visual viewport to reveal the focused field, which is how the category sheet
  ended up under the keyboard. The panel is `max-h-[calc(100%-0.5rem)]` of that box, its body is the
  only scroller (`overscroll-contain`), a focused field is scrolled into view, and the footer stays
  pinned above the keyboard. `app/layout.tsx` asks Android Chrome for
  `interactive-widget=resizes-content`.
- **One-tap popups.** A single-select popup applies and closes on the same tap — the products status
  filter dropped its separate **Done**; payments *Select cycle*, order-history *date range* and the menus
  *Status* sheet already behaved that way. The account switcher keeps **Add account** / **Log out all
  accounts** in the sheet footer, never as the last scrolled rows.
- **One picker per job.** `CategoryPicker` (`src/components/sellers/CategoryPicker.tsx`) is the only
  category picker: it opens on the list (no auto-focused keyboard), searches on demand, ticks the
  current pick and closes on one tap. `products/new`, `products/[id]/edit` and the food dish form use
  it, so the dish form picks section + sub-category in one sheet instead of two native pickers.
- Sheets carry `role="dialog"` / `aria-modal`, lock the page behind them, restore focus to the trigger
  on close, and only the topmost sheet answers Escape (a picker opened from a dish form never closes
  the form too).
- Sticky headers (`HubHeader`, `OrdersTopBar`, `PageHeader`, order-history) respect
  `env(safe-area-inset-top)`. `PageHeader` always ends with an Explore escape (except on Explore
  itself), so no detail/settings page is a mobile dead end.
- Settings' `UnderlineTabs` wrap instead of hiding tabs in a scroll row.
- Hub-mode tab bar includes `/seller/onboarding` and `/seller/fee-history`; landscape phones ≥ `md`
  get the desktop sidebar. The sidebar and the link to `/seller/explore` no longer list
  **Business Hub**, **Analytics**, **Inventory**, **Promotions**, **Stores**, **Platform fee** or
  **Fee requests**, and **Pricing** is labelled **Price history**
  (route unchanged). Those routes still render when opened by URL or from an in-page shortcut;
  the mobile tab bar carries no **Home**/Analytics entry either — hub mode anchors on **Products**
  (`/seller/products`), and `/seller/analytics` is reachable by URL or from the Reviews page link.

## Success / error / empty

- **Success:** role home renders live data. A returning seller cold-starting the app goes
  splash → dashboard (auth resolved before the splash drops).
- **Error:** `not_configured` / `gateway_unreachable` / `portal_auth_unavailable` diagnostics on the
  login page; 401 bounces to login. If auth never resolves, the splash releases after the 5 s
  fallback and the sign-in page shows. A rejected credential shows `Invalid email or password.`; a
  `5xx` or an unreachable gateway shows `Unable to sign in right now. Please try again.` — the form
  never shows the request reference, which is logged with the full verdict
  (`console.error("[portal-login]", {code, status, message, requestId})`).
- **Empty:** honest empty states.

## Sector isolation (client + server)

Every operational `/seller/*` route derives its query from `(activeStore.id, activeStore.sector)`,
and every mutating gateway path validates the store's sector in SQL before writing a sector-owned
table:

- `directory.menus` / `directory.addons` / `directory.menu_addon_links` (FOOD-owned) — `UpsertMenu`,
  `SetMenuStatus`, `DeleteMenu`, `CreateAddon`/`UpdateAddon`/`SubmitAddonForReview`/`SetAddonStatus`,
  `LinkAddon`/`UnlinkAddon` all require `directory.stores.app = 'FOOD'` inside the write statement, so
  a Mart/Pharmacy shop cannot write the Food catalog even by guessing a venue id.
- `promo.festival_optins` — the opt-in handler requires the product to be listed under the seller's
  named active store **and** `catalog.products.app = directory.stores.app`.
- `/seller/inventory` renders separate Food and Retail components (see
  [`../catalog/inventory.md`](../catalog/inventory.md)); `/seller/products` defaults its sector filter
  to the active shop (see [products.md](./products.md)).

`/seller/stores` and the org-level analytics views stay deliberately cross-store.

**Store profile + order availability (`/seller/stores`).** Each vendor card edits name/Tamil name
(typing transliterates English into Tamil with a suggestion dropdown), description/Tamil description,
open/close times, pin, live/veg flags and licences. The **platform fee %** and **Pure vegetarian**
controls are FOOD-only — MART and PHARMA cards never render them (the fee stays in the DB because
settlement still uses it). The **Vendor live in the app** toggle is **locked** (`disabled`, aria-disabled,
dimmed) while `approvalStatus !== 'ACTIVE'` and the shop is not already live, with the line "Locked
until Super Admin verifies your store details." — the database CHECK
`stores_live_requires_active_approval` (`0201`) refuses the write even if the UI were bypassed, and the
gateway answers `403 store_not_approved`. Once approved the toggle explains the state ("On — customers
can see this shop and its items." / "Off — this shop is hidden from customers.") and shows the derived
**Open/Closed** badge plus
the open–close window, which is enforced at order time (`CreateOrder` → `409 store_closed`). FOOD
vendors additionally set **Instant delivery** and **Schedule / pre-order** availability (`0142`): a
minimum-notice minutes field and optional HH:MM time slots. Saving calls `PUT /seller/stores/{id}`;
the gateway validates the clock pair and the values reach the customer Food feed from the same
`directory.stores` row (the store→venue mirror was dropped with `directory.dining_venues` in `0206`),
so the change is visible immediately. The retired **Restock
defaults** and **Compliance defaults** blocks are removed (`0155`/`0156`).

**Per-item selling windows (`0195`).** The product form (`/seller/products/new`,
`/seller/products/[id]/edit`) and the dish drawer on `/seller/menus` each carry a **Selling hours**
block: up to 8 IST windows, empty = inherit the shop's open/close hours (the inherit line spells
that window out in 12-hour form), with an **Add window** button and inline validation (start ≠ end,
no duplicates). Each window is a card labelled **Window N** with a **From** row and a **To** row;
every row asks for the time in 12-hour form — hour `1`–`12`, minutes in 5-minute steps, and an
explicit **AM / PM** segmented control (the chosen half of the day is filled in brand blue and
carries `aria-pressed`) — plus a live summary line, e.g. `7:00 AM – 10:30 AM IST`, that adds
*(ends the next day)* when the To clock is earlier than From. The pickers only ever write the
stored 24-hour `HH:MM` pair, so `07:00`–`22:00` and an overnight `22:00`–`02:00` keep their exact
meaning. The block is
optional — a listing with no window is sellable whenever the shop is open. Saving go through
`PUT /seller/products/{id}` (`availabilitySlots`) and `POST`/`PUT /seller/menus` and is **instant**:
the write never resets `ACTIVE` back to `PENDING_REVIEW` and needs no Super Admin approval. The
listing's review card says so ("Saves instantly — changing the window never sends the listing back
for review"). The outlet-info page shows the enforced window as `HH:MM – HH:MM IST`.

## Page frame (single owner of clearance)

- Every `/seller/**` page that has been migrated renders `SellerPageFrame`
  (`src/components/sellers/frame.tsx`): one sticky `PageHeader` (optional `back` → `router.back()`)
  plus the bottom clearance calc. `StickyActionBar` pins the primary action above the floating
  bottom navbar.
- The shell `<main>` adds the base bottom padding only for legacy pages; when a page frame is
  present (`has-[[data-seller-frame]]`) the shell padding is zeroed, so clearance is never stacked.
- `/seller/promotions` server-redirects to `/seller/offers` (festival opt-ins are the offers
  surface). `/seller/inventory?tab=addons` opens the add-on tab directly.
- `settings` → Bank tab accepts an optional **UPI ID** and writes it with
  `PUT /sellers/{id}/bank-account` (`upiId`), validated server-side as a VPA.
- Live seller writes: `support` tickets, `restaurant-status`, `rush-hour`, `reviews` replies and
  `orders` accept/pack/advance/reject/return all go to the gateway; there is no toast-only
  fulfillment action left (the former fake KOT/print toast was removed — no print rail exists).

## Known gaps

- `hub` checklist is client-only (presentation of server status, no independent state).
- Toast-only admin actions: district `content` publish, `orders` escalate, `pricing-audit` contact,
  super `settings` save.
- See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Auto refresh (no manual reload)

- **Trigger:** any gateway write (this tab or another device), return to the tab, reconnect, or the
  native seller shell resuming (`window.__faazioResume`).
- **Steps:** write lands → `notifyPortalWrite` → 700 ms debounce → one hydration pass (single-flight,
  ≥8 s apart) → every store slice and every live board re-reads.
- **New deployment:** `/api/version` returns the live build id; a mismatch reloads the page
  automatically when the tab is hidden or no field is focused, else shows
  "A new version is available — Reload" and keeps the form contents.
- **Success:** lists and boards show the change without a manual reload. **Error:** a failed
  re-hydration leaves the existing slices untouched (no empty-state flash).

## Linked docs

- `docs/architecture/web-portal.md`
- `docs/RUNBOOKS/PORTAL_AUTH.md`
- `docs/architecture/monolith-breakdown.md` (portal auth row)


## Update 0212 — Notifications is the 4th mobile tab

The mobile bar is now **Orders · Shop · Money · Notifications** (`sellerTabs()` in
`src/components/sellers/shells.tsx`). Notifications used to light the Money tab; it now owns its own
route (`/seller/notifications`, removed from `money.matches`) and shows an unread pill (`99+` capped)
from `useUnreadNotifications()` — the same 60 s counter the header bell reads, so the tab and the bell
never disagree. The desktop sidebar keeps its own `Notifications` row (`src/components/layout/nav.ts`).

## The console's language lives on the account

`/seller/money` carries the **App language** card (`SellerLanguageCard`), and it is the only place the
console's language is chosen — never the top mobile header and never `StoreSwitcher`, so a header stays
a header. Choosing a row writes `useSellerLocale().setLanguage` (localStorage
`faazio:sellerLanguage`, which repaints the shell and every page below it with no reload) and then
saves the same choice on the seller's portal account: `PUT /api/auth/portal/preferences` (same-origin
route) → gateway `PUT /auth/portal/preferences` → `admins.portal_users.preferred_language`
(`en` / `ta` / `kn` / `hi` / `ml`, migration `0214`). On mount the card reads
`GET /api/auth/portal/preferences` and applies the account's saved language, so a seller who signs in
on another device reads the console in the language they picked instead of only in the browser they
picked it in. Both directions are best-effort: a failed read leaves the device's language alone, and a
failed write still leaves the seller with the language they chose on that device. A language the
platform does not ship is refused by the gateway (`400 unsupported_language`) rather than stored.
Currency, order numbers, timestamps, GST/FSSAI codes and SKUs are never translated by any of this.
