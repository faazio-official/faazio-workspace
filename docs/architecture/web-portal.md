# Web Portal (Next.js) — architecture deep dive

> **Legacy pointer note:** references below to `user-interaction-workflow/*`, `PAGE_CATALOG.md` or
> `PENDING_WORK.md` are historical provenance only. Those files were consolidated into
> `docs/flows/INDEX.md` and `docs/MASTER_AUDIT.md`.

The Faazio Partner Portal is the seller / district-admin / super-admin console. It
renders from a Zustand store that is hydrated from the Go Chi gateway when
`NEXT_PUBLIC_GATEWAY_URL` is set (`client/web/platform/src/lib/api/sync.ts`); there are no bundled
demo rows (the `src/data/**` domain seeds were removed — `src/data/types.ts` is the only source file
left). Reference data (states, districts, ad placements, taxonomy categories) is read live from
`GET /geo/states`, `GET /geo/districts`, `GET /ads/placements` and `/categories` — never from client
literals. Dashboard trends and rankings (super, district, seller analytics) are **real ledger
aggregates** from `GET /analytics/series` + `GET /analytics/ranks` (`internal/analytics` over
`checkout.orders`/`order_items`) — the old seeded client-side series was deleted. **Portal auth is the only auth mode** — the
portal signs in against gateway-native credentials (HttpOnly cookies, no token in
`localStorage`). A superadmin issues seller and district-admin logins from
`/admin/super/credentials`; both carry a scope (`seller_id` or `state_code`) that the
gateway enforces on every request. The session projection is never persisted and is
re-fetched from the cookie on load. See "Data + auth" and "Portal auth" below.

## Locations

| Path | Role |
| --- | --- |
| `client/web/platform/` | **Shipping app** — Next.js App Router. All future portal work lands here. |
| `client/web/vite-reference/` | Original Vite + TanStack Start app, kept read-only as a visual diff baseline. `MIGRATION_NEXTJS.md` there is the hand-off contract. |
| `client/web/landingpage/` | Marketing landing page (TanStack Start + Nitro, deployed on Vercel). Separate app; see its own README/AGENTS. |

## Stack

Next.js (App Router) + React 19, Tailwind CSS v4 via `@tailwindcss/postcss`, the
same shadcn/ui (new-york, slate) components, Zustand, TanStack Query provider,
Recharts, Zod, react-hook-form, sonner, lucide-react.

## Routing contract

Every console page lives under `client/web/platform/app/**` (one `page.tsx` per route). The full
map is grouped below; `(sector)` marks pages that only make sense for one sub-app. URLs extend the
Vite reference (all 3 consoles).

**Root + auth**

| Route | Page |
| --- | --- |
| `/` | redirect → `/login` (no role picker; the portal has one sign-in entry) |
| `/login` | gateway-native portal sign-in (any role); identifies the role on sign-in/restore and redirects to `homeFor(role)` |
| `/security` | password rotation for any portal role (forced when `mustChange`, i.e. scoped roles only) |
| `/accept-invite/admin` | **public** — a district admin accepts their invite and sets their own password (token in `?token=…`); no session required |
| `/admin/super/credentials` | superadmin issues/disables every login and resets any role's password |

**Seller console — own data (`app/seller/**`)** — ads, catalog, pricing, promotions, offers, stores,
menus, orders, prescriptions, returns, reviews, payments, analytics, support, settings,
onboarding. This is where paid hero campaigns (`seller/ads` wizard) and organic offers are authored.
The campaign wizard's **what→where** placements map 1:1 to the paid mobile surfaces documented in
`docs/architecture/mobile-app.md` (home and Mart hero surfaces): `MART_HERO`/`FOOD_HERO` (house hero carousels) — the former `STORE_TOP`
restaurant-profile band was removed in `0152`, so a seller target now resolves to an app-wide hero
or a product rail only.

**Mobile shell.** Below `lg`, the admin console (`AdminShell`) hides its desktop sidebar and shows the
shared `MobileNavDrawer` — a touch-friendly, grouped nav drawer with active-route tones that closes on
navigation, backdrop tap, or `Esc`; `viewport-fit=cover` is set in the root layout. The seller console is
mobile-first instead (see `SellerAppShell` below). The React Native seller app is a WebView over the
seller console
(`client/mobile/src/features/seller-partner/SellerWebViewScreen.tsx`). It loads the portal's `/login`
directly; `/login` skips the form when a live HttpOnly-cookie session already exists (straight to
`homeFor(role)`). While `restoreSession()` is still in flight the portal paints a branded loading
state — `/login` shows a skeleton instead of the form and `RoleGate` shows its loading shell instead
of "Sign in to continue" (both keyed off `sessionStatus === "unknown"`) — so a signed-in refresh never
flashes unauthenticated UI. The native shell holds its splash until the WebView reaches `/seller/*`
(see `mobile-app.md`). The native layer injects its
FCM token into `window.__faazioPushToken` and the portal bridge (`window.FaazioShell`) for
permission checks/asks/settings; `SellerPushBridge` registers the token through
`/api/gateway/notifications/register` tagged `platform: "android_shell"` and removes it on sign-out.
Browser consoles use the same 3-state alert manager (`src/lib/notifications/alertManager.ts`), an
on-demand FCM Web SDK token with `/firebase-messaging-sw.js` (`platform: "web"`), and a live
Permissions API/focus re-check so an existing blocked admin is guided back without a reload. Portal
sign-out is the only seller session authority (HttpOnly cookies). The sign-out control renders on
every viewport: the desktop sidebar (`SellerDesktopShell`) on ≥ `md` and a **Sign out** row at the
bottom of the mobile Explore hub (`app/seller/explore`) — so the native WebView app can log out at
mobile widths. `signOut()` unregisters the device push token, clears the HttpOnly cookies and nulls
the portal session; the WebView's `clearCache` on the `/login` transition only wipes the HTTP cache —
the session teardown itself is server-side.

**Active shop, one per account (0149).** An account owns exactly ONE vendor
(directory.stores, unique per seller_id), so the console has no shop switching. Every seller page
resolves its shop through `useActiveStore` (`fetchSellerStores` → `GET /seller/stores`), which
returns the account's single store; `activeStoreId` (localStorage) is still persisted so the
native seller shell can inject `window.__faazio.vendorId` and the store-scoped hooks keep one
shape. `signIn` clears it (with `sellerStores`, its sequence and the per-shop write epochs) before
the console boots, so an account added or switched in this browser never inherits the previous
seller's shop. `StoreSwitcher` (`src/components/sellers/StoreSwitcher.tsx`) is now a fixed label: the hub
header, the orders header and the desktop sidebar render the shop name with no popover and no
`setActiveStoreId` affordance. `setActiveStoreId` remains the single scope funnel (bumps
`storeScopeVersion`, calls `notifyVendorChange` to sync `window.__faazio.vendorId`, fires
`faazio:vendor-change`, posts to the native shell). The `/seller/outlet-info` profile stays
reachable via the shop-initials avatar.

**A stale scope can never point at a shop the account does not own.** `useActiveStore`
reconciles the persisted/injected `activeStoreId` against the fetched shop list and falls back to
the account's store, persisting that choice. Creating a second vendor is rejected: the repository
returns `ErrVendorExists` and the gateway answers `409 vendor_exists` ("this account already owns a
vendor — one account, one vendor"), backed by the `stores_one_per_seller_uniq` index. A seller who
wants a second shop signs up as a new account through onboarding.


**A stale scope can never point at a shop the account does not own.** `useActiveStore`
reconciles the persisted `activeStoreId` against the fetched shop: when the id no longer names the
seller's shop (vendor deleted, or a different seller signed in on the same browser), it falls back to
the injected `vendorId` if owned, else the account's store, and persists that choice — so no
store-scoped page is left filtered by a ghost vendor. Rows without a `storeId` are dropped; the
label renders as plain text while the list loads or when the account owns no shop yet. Because
`notifyVendorChange` runs inside the Zustand `setActiveStoreId` updater — i.e. during a render — each
of its hops (CustomEvent listeners, the native `postMessage` bridge) is individually guarded, so a
throwing bridge can no longer abort the store update and take the page down to the route error
boundary ("Something went wrong on our end").

**Store scoping is client-side, not a per-shop refetch.** `hydrateFromGateway` (`src/lib/api/sync.ts`)
fetches the seller's list slices **unfiltered** (`GET /seller/orders`, `/seller/pricing`,
`/seller/inventory`, `/seller/menus`) — the gateway list endpoints carry no `storeId` query and return
every shop — so a shop switch never asks the gateway for new rows. Admin roles hydrate the same
`orders` slice from their role-isolated boards instead: `GET /admin/orders` (SUPER_ADMIN, every
district) or `GET /admin/district/orders` (DISTRICT_ADMIN, SQL-scoped to the caller's district). The data hooks are memos keyed on
`JSON.stringify(filter)`; pages pass `storeId`/`venueId` from `useSellerScope()`, and the filter key
change recomputes the slice client-side. All seller pages already scoped by shop now stay scoped on
switch; this change also closed the gaps that shipped unscoped: hero campaigns + product rails
(`listHeroCampaigns`/`listAdSlots` resolve a row's store via its target product/dishes/store),
the CampaignWizard target picker (`useProducts`/`useMenus`), and the inventory Menu tab
(`useMenus`). The Reviews page is **not** store-scoped: `ReviewRecord` carries no `storeId` and there
is no seller-scoped reviews hydration/endpoint, so it stays seller-wide (inert in production until a
reviews slice is added). The subtle 2px bar under the seller shell header after a switch ("Showing
data for" re-scope cue) comes from `useStoreSwitching`.

**Licences (0069, 0076, 0207).** `directory.stores` persists the FOOD FSSAI (`fssai_number`/`fssai_cert_key`/
`fssai_cert_asset_id`) and the PHARMA drug-selling licence
(`drug_license_number`/`drug_license_cert_key`/`drug_license_cert_asset_id`). The drug licence is
**optional at submission** and may be attached later; when one half is supplied the gateway requires
the number + document together, and an admin verifies them during review. The FOOD licence is
**mandatory**: the onboarding form (portal and mobile) will not file a Food shop without a 14-digit
number and its certificate, and since `0207` the database refuses to publish one (`is_live`) without
them — a Food shop can be filed and reviewed without a licence only if it was filed before that
constraint, and the Stores console is where it is attached. The onboarding form uploads documents to
the seller's private Storage; `POST /seller/stores` persists the trio and `PUT /seller/stores/{id}` /
the Stores console let the seller edit it after creation. An admin corrects **any** of the three licences
from the shop card on the district review page and the Super Admin seller page: the FOOD FSSAI pair, a
Mart shop's registration certificate (which the gateway keeps in the same `fssai_*` pair, `0068`) and a
PHARMA drug licence in its own pair, written through `PATCH /sellers/{id}/stores/{storeId}` — the
gateway pairs a number with its certificate and accepts a certificate-only correction that keeps the
stored number, and `0207` still refuses a write that would leave a live Food shop on an invalid number.

**Sector-aware console chrome.** The seller UI is sector-aware rather than Zomato-flavoured. A shared
vocabulary (`src/lib/sector.ts` — `sectorLabel` / `sectorIcon` / `sectorChip` / `orderStatusLabel`) plus
the `SectorBadge` kit primitive render "Mart / Food / Pharmacy" instead of raw enum strings. Food-only
surfaces are gated to FOOD shops (the "Kitchen" tab label, kitchen reject reasons, the vegeterian/`isVeg`
toggles, dish/cuisine menus fields); the status page title, `/seller/rush-hour` and the Orders strip's
rush button are **not** gated — `rush_until` and the active-hours columns are sector-agnostic, so a Mart
or Pharma shop opens early / stays open late with the same saved window; the prescriptions queue is gated
to PHARMA shops (nav entry hidden **and** the page itself
guarded, so switching away from a Pharmacy shop while on `/seller/prescriptions` shows a "Pharmacy
shops only" empty state instead of a broken screen); the bottom nav, desktop sidebar and
Explore catalog grid swap **Menu** for **Offers** (`/seller/offers`) on Mart/Pharmacy shops;
`/seller/inventory` renders two separate sector views (Food dish availability + add-ons vs retail
stock qty/ETA — see `src/components/sellers/inventory/`), and `/seller/products` defaults its sector
chips to the active shop and re-derives them on a `StoreSwitcher` change; rest of
the chrome uses neutral copy
("New"/"Packed" vs "Preparing"/"Ready", "Pending orders", "Store status", `BookOpen` for the Menu
nav/tiles instead of `UtensilsCrossed`).

**Seller console reference redesign (phased).** The seller console is being ported to the visual language
of `client/web/seller app vite reference` (restaurant partner app) — Figtree, Faazio Blue `--brand`
accent (unified with the console accent; see `docs/UI_DESIGN_SYSTEM.md` §5), softer
success/info/warning tints, dark pill bottom nav, bottom Sheet interactions and inline SVG charts.
The seller-only token/utility layer lives at the bottom of `src/styles.css` (`.font-seller`, `bg-promo`,
`bg-info-gradient`, `no-scrollbar`, `animate-sheet`, `animate-fade`, `animate-popover-in/out`,
`animate-success-pulse`, `press-scale`, `knob-stretch`, `stagger-rows`, `--color-brand/-soft`,
`--color-info/-soft`, `--color-success-soft`, `--color-warning-soft`, `--color-nav`, `--color-nav-foreground`,
`--radius-3xl/4xl`); admin consoles keep IBM Plex Sans + Faazio blue. New seller-only primitives live in
`src/components/sellers/` (`kit.tsx`, `charts.tsx`, `promo.tsx`, `shells.tsx`, `hamburger.tsx`,
`desktop-shell.tsx`) and are never imported by admin routes.

**Motion.** The console is CSS-first, with one tree-shaken JS layer for shared-layout transitions:
motion tokens live in `src/styles.css` (`--ease-entrance`/`--ease-move`, `--motion-press/menu/enter/exit/move/stagger`,
keyframes `popover-in/out`, `success-pulse`; global reduced-motion guard) and mirror in `src/lib/motion.ts`.
`components/motion/MotionProvider` wraps the app in `MotionConfig reducedMotion="user"` + `LazyMotion`
(`domMax`, `strict` → use `m`, never `motion`) for `layoutId` shared indicators and cross-fades.
Radix overlays enter in the menu band and exit ~20% shorter; press is `active:scale-[0.97]`; moving
switch/toggle thumbs stretch `1.12`; custom overlays (`MobileNavDrawer`, `StoreSwitcher`, seller
`Sheet`) animate from their trigger. See `docs/UI_DESIGN_SYSTEM.md` §3 Pass 9.

`app/seller/layout.tsx` renders `SellerAppShell` (`src/components/sellers/shells.tsx`), and the old
width-1440 `SellerShell` (plus its `VendorSwitcher`) is removed. Below `md` the seller content is fluid
full-width with a floating dark pill tab bar (a centred `max-w-[430px]` dock, hidden on
`/seller/explore`) and an explore icon that opens `/seller/explore`; the seller-only root is raised to
16px below `md` (`html:has(.font-seller)`) so mobile type/tap targets are not scaled to the desktop
13px density. On ≥ 768px a persistent left sidebar (all sector-aware seller nav groups — the first
entry is **Home** → `/seller/analytics`) sits beside a wider `max-w-[1024px]` content column.
The pill nav is mode-aware like the reference app: **Orders mode** tabs (Orders / Stock /
Menu|Offers / Reviews) vs **Hub mode** tabs (Home / Ads / Menu|Offers / Payments, mapped onto the
platform's `hub`/`ads`/`menus`|`offers`/`payments` routes), with an animated
`SwitchingOverlay` on the round "Home" / "Orders" switch button. The third tab is sector-aware:
Food shops get **Menu** → `/seller/menus`; Mart/Pharmacy shops get **Offers** → `/seller/offers`
(product-first campaign opt-in). Labels are single plain words shop
owners already use; the nav follows the 4px spacing grid with `--seller-nav-h`/`--seller-nav-gap`.
`/seller` redirects to `/seller/orders`
(orders stay the first page you land on); the hub mode's **Home** tab and every hub link resolve to
`/seller/analytics`, and `/seller/hub` is permanently redirected there (`next.config.ts`) so an old
bookmark or deep link still lands on a real page. Restaurant-status-ish UI state
(online/rush/delivery) is not server data, so it lives in a small persisted Zustand slice `src/lib/sellerUi.ts`.

**Hub-mode headers match the reference HubShell.** Hub surfaces (`hub`, `analytics`, `ads`, `payments`,
`menus`, `reviews`) render the sticky `HubHeader` from `src/components/sellers/shells.tsx`: the
`OutletHeader` (shop name — its chevron opens the `StoreSwitcher` — plus "Showing data for" eyebrow)
plus the reference's bell → `/seller/notifications`, round shop-initials avatar → `/seller/outlet-info`,
and the explore icon → `/seller/explore`; pages pass `actions` (analytics period pills, a sector-aware
menus "Add dish"/"Add item", payments "Print statement") and an optional sticky tab row.
Orders/operations surfaces keep `OrdersTopBar` (whose shop name also opens the `StoreSwitcher`) +
`OrdersHeaderIcons` (`orders`, `inventory`) and detail/edit screens keep `PageHeader`. The
`StoreSwitcher` trigger is width-constrained (`w-full` inside its `flex-1` root) so a long shop
name/address truncates instead of overflowing and covering the online chip, QR/search icons or
hamburger on narrow mobile headers.
(`promotions`, `products`, `orders/[id]`, `explore`, `settings`, `stores`, `support`, …).
`PageHeader` appends a persistent explore icon (except on `/seller/explore` itself), so settings/detail
routes are never mobile dead ends.
`notifications` and `outlet-info` were added as lightweight pages (a mark-all-read notification list and
a read-only shop profile) so the new header links never 404.

All seller routes are converted to the reference kit (`src/components/sellers/`): `orders`,
`orders/[id]`, `inventory`, `order-history`, `restaurant-status`, `rush-hour`, `explore`,
`products`, `products/new`, `products/[id]/edit`, `menus`, `reviews`, `payments`, `analytics`,
`pricing`, `promotions`, `returns`, `prescriptions`, `settings`, `stores`, `support`, `onboarding`,
`ads` (incl. `ads/components/CampaignWizard` chrome), `notifications`, `outlet-info`.
None import `@/components/patterns/*` or recharts
any more (patterns remain for admin consoles; seller pages that keep a pattern import use
`ImageUploader` only). Order rows resolve their store from the order's own `storeId`/`vendorStoreIds`
and — when a seller owns one shop — that shop (`src/lib/api/sync.ts`), and the seller's directory
stores are hydrated from `GET /seller/stores` so scoped lists resolve their sector. The store wire
carries no city column, so `StoreRecord.city` stays empty and the order boards show the vendor's
**district** (`OrderRecord.districtName`, admin boards) instead of labelling a district as a city.

**Seller app is seller-only (defense in depth).** The native seller app never accepts an admin
session. At sign-in, `/login` checks `isBlockedInNativeSellerApp(role)` (every role except `SELLER`)
and, on a match, signs the session straight back out (`signOut()` → clears the HttpOnly cookies) and
shows the same generic `Invalid email or password.` copy as a bad password — the app never reveals
that the credentials were valid-but-admin. The `/login` returning-session effect does the same for a
pre-existing admin cookie, so an admin can never loop into a blocked route; the shells' `RoleGate`
also signs out any admin session it encounters. The web portal is unchanged: a plain browser has no
`window.__faazio`, so admins sign in normally.

**Sign-in copy + legal links.** The `/login` card keeps the `FaazioWordmark` and leads with a
`Welcome back` heading plus the muted subtitle `Sign in to continue to Faazio` (not role-specific),
and beneath the button a muted acceptance row reads `By continuing, you agree to our Terms & Conditions and
Privacy Policy`. Both are links driven by `src/lib/config.ts` and always resolve: `termsUrl`
(`NEXT_PUBLIC_TERMS_URL`, defaulting to the landing page `/terms`) and `privacyUrl`
(`NEXT_PUBLIC_PRIVACY_URL`, defaulting to the landing page `/privacy`). In a plain
browser they open a new tab; inside the native seller WebView the targets are external origins, so
`SellerWebViewScreen` routes them to the system browser (`onShouldStartLoadWithRequest` →
`openExternal`) instead of navigating in-app.

**Native app detection + route restriction.** Before the portal hydrates the shell injects
`window.__faazio = { app: 'seller' | 'customer' | 'delivery', platform, webview: true }`. The portal
reads it via `src/lib/appContext.ts` (never the user-agent — unreliable), exposes it on `<html>`
(`AppContextDetector` → `data-faazio-app` / `data-faazio-webview` / `.faazio-app-seller`), and, in a
native seller WebView, rejects admin sign-in (above) and blocks any non-seller-scoped route (e.g. a
deep link to `/admin/*`) with a branded "Not available in the Faazio Seller app" panel. The native
shell independently refuses to load `/admin/*` URLs (and surfaces the same branded block if one
slips through). This is a UX guard only — the edge middleware can't see `window.__faazio`, so the
real security boundary stays the gateway JWT (`app_role` / `iss=faazio-portal`). A plain browser has
no `window.__faazio` and keeps the full portal.

**Offline / gateway-unavailable UX.** `src/components/patterns/OfflineState.tsx` is a branded
full-screen state with **Try again**; the session gate uses it for the silent-reconnect ("Reconnecting...")
and the login page uses it when `fetchPortalStatus()` reports the gateway unreachable, so a dead
gateway never shows a raw 503 or a blank page.

A separate **connectivity** layer (`src/lib/connectivityStore.ts`, `navigator.onLine` + `online`/
`offline` events, no dependency) sits above that and is mounted once in `app/providers.tsx` via
`src/components/layout/OfflineGuard.tsx`:

- **Toast** — `src/lib/hooks/useConnectivity.ts` raises the sonner "You're offline" toast when a
  foregrounded user drops connectivity and dismisses it on reconnect.
- **Navigation block** — Next App Router has no `routeChangeStart` event, so `OfflineGuard`
  intercepts internal `<a href>` (next/link) clicks in a document capture listener while offline,
  stores the destination, and covers the console with `patterns/OfflinePage.tsx`. Programmatic
  `router.push` callers check `useConnectivityStore().guardNavigation(href)` (wired in `AdminShell`'s
  command palette). Full page reloads / direct URL entry are server-side and render normally.
- **Auto-recovery** — on reconnect the stored route is pushed, so the page mounts and runs its usual
  HTTP reads; `src/lib/api/http.ts` also flips the store offline when a `fetch` throws.
- **Cold-start offline** — `OfflineGuard` renders `OfflinePage` instead of the console when
  `isOnline === false && !hasConnected`, so an offline cold start never shows a blank page.

| Route | Page | Sector |
| --- | --- | --- |
| `seller` | redirect → `seller/orders` (orders-first landing) | all |
| `seller/notifications` | live inbox from `GET /notifications` (`useNotifications`) with persisted read/mark-all-read; rows deep-link via `data.deepLink` or kind (orders, products, prescriptions) | all |
| `seller/outlet-info` | read-only shop profile from `GET /seller/stores` (address + map link, hours, delivery time, links to stores/reviews/settings) | all |
| `seller/ads` | product-rail campaigns only (`HOME_TOP` / `SPONSORED_SHOWCASE` / `SECTOR_RAIL`) + campaign KPIs and the rail request list. The storefront `STORE_TOP` playlist and the `CATEGORY_TOP` category picker were **removed** on 2026-11-29 (migration `0152`); the wizard now offers the four hero banners it can still be used for only as a placeholder, because banners are authored by the super admin | all |
| `seller/products` | catalog list — seller products+stock hydrate from `GET /seller/pricing` + `GET /seller/inventory` | all |
| `seller/products/new` | create listing — sector fixed from registration, store picked from the seller's own `GET /seller/stores` and restricted to live stores (stale offline selection falls back to a live store; no-live-store state links to Stores), category from the **approved GST category master**, no MRP/ETA inputs, live seller "What you keep" deduction preview (platform fee, platform GST, TCS, TDS); submit persists through `POST /seller/products` (seed mode keeps the local demo path) | all |
| `seller/products/[id]/edit` | listing editor — name/desc/category persisted via `PUT /seller/products/{id}`, photos via the media link, `upsertPrice` for money; delete soft-deletes into the trash; no MRP field, GST note | all |
| `seller/products/trash` | deleted listings (`GET /seller/products/trash`) with a days-left countdown; `POST /seller/products/{id}/restore` within the 7-day window, then auto-purged | all |
| `seller/inventory` | sector router — FOOD renders `FoodInventoryView` (dish listed/delisted + add-on linking over `directory.menus`/`directory.addons`), MART/PHARMA render `RetailStockInventoryView` (hydrated from `GET /seller/inventory`; qty/ETA writes `PUT /seller/inventory/{productId}`, plus a read-only Rx badge on prescription rows) | all |
| `seller/pricing` | price — hydrated from `GET /seller/pricing`; edits `PUT /seller/pricing/{productId}` (MRP retired by `0079`) | all |
| `seller/promotions` | festival opt-ins + live price — hydrated `GET /seller/promotions` (campaigns + own opt-ins), `sectorScoped` to the active shop; opt-in `POST /seller/promotions/optin` (server re-checks product↔store↔sector) | all |
| `seller/offers` | product-first festival offers — same campaigns/opt-ins, scoped to the active non-food store; validates the discount against the seller-readable `GET /promo/sector-caps` before `POST /seller/promotions/optin`. **Sector guard** (`ProductInCampaignSector`) rejects a cross‑sector opt‑in with `403 forbidden`. | MART · PHARMA |
| `seller/stores` | store profile | all |
| `seller/fee-history` | the seller's own fee-change history (`GET /sellers/{id}/platform-fee-requests`, server-scoped) with `old% → requested%`, requested-at, the seller's own note and status; empty state "No fee change requests found". Requests can no longer be filed from the portal or the seller app | all |
| `seller/menus` | dish menus (+ authoritative MRP strike); **FOOD guard** (`directory.stores.app = 'FOOD'`) blocks writes from other sectors; the guard also applies to `directory.addons` and `directory.menu_addon_links`. | FOOD |
| `seller/orders` · `seller/orders/[id]` | order queue + detail (hydrated `GET /seller/orders`; NEW cards use the explicit accept/reject endpoints) | all |
| `seller/order-history` | past-orders search (order id + date range sheet) over the same `/seller/orders` data | all |
| `seller/restaurant-status` · `seller/rush-hour` · `seller/explore` | online/offline + delivery settings, rush-mode timer, and the grouped "all tools" grid that opens from the hamburger (mirrors the sector-aware seller nav) | all |
| `seller/prescriptions` | Rx quote → READY reveal | PHARMA |
| `seller/returns` · `seller/reviews` · `seller/payments` | after-sales — settlement ledger (platform fee, TCS, TDS 0.1%, product GST) | all |
| `seller/analytics` · `seller/support` · `seller/settings` · `seller/onboarding` | console | all |

**District admin console (`app/admin/district/**`)** — district-scoped oversight (campaigns, coupons and ads remain state-level; delivery allocation and payouts are district-scoped). Seller-owned catalog/store/menu and Rx quote/status endpoints are strict (`0057`): district admins need a district claim, rows must resolve to a seller in it, and unowned/dining menus are super-admin-only.

| Route | Page |
| --- | --- |
| `admin/district` | dashboard |
| `admin/district/products` · `admin/district/products/queue` | catalog + review queue |
| `admin/district/sellers` · `admin/district/sellers/[id]` | seller directory + KYC review: full registration, masked payout account, private-bucket passbook/FSSAI links, platform-fee editor, per-document verify (PAN/GSTIN/FSSAI/passbook), reject with reason, **Registered details → Edit** also corrects the payout bank name/IFSC/account holder (`PUT /sellers/{id}/bank-account`, account number stays masked) and re-runs compliance so a fixed IFSC clears a stale `FAILED` block (the **Decision** card shows the blocking reason), **Verify KYC → ACTIVE** (compliance revalidated first) (no Razorpay Route account since `0077`; `internal/payouts` records manual mark-paid amounts instead). The **Vendors** card renders every `directory.stores` row from `GET /sellers/{id}` with its stored address, phone, hours, map pin (Google Maps link) and AVIF shop-photo gallery, plus the per-vendor fee editor. SUPER_ADMIN reaches the same detail page from `admin/super/sellers`; a role-gated **Return to super admin** link in the `AdminShell` header and `MobileNavDrawer` (shown only when `scope === "DISTRICT"` and `session.role === "SUPER_ADMIN"`) takes them back to `/admin/super`. |
| `admin/district/orders` | order oversight (district-scoped `GET /admin/district/orders`, role-isolated — the gateway enforces the caller's district, no client-side stateCode filter) |
| `admin/district/blood` | blood requests board (PHARMA) — server `blood.requests` with `contact`/`address`/`created_by` redacted for anon; moderation (`DELETE /blood-requests/{id}`) |
| `admin/district/customers` | district customer list (`GET /customers` scoped to the admin's state, `?q=` by name/phone/user id, shows the sign-in phone, `0110`) + activity trail |
| `admin/district/delivery-boys` | delivery-partner control plane (state-scoped): pending KYC queue, per-document verify and admin-side replacement upload (private R2 → `PUT /delivery/register/{id}/documents/{docType}/reupload`; the rider app has no re-upload screen), profile approve → super-admin activation, active-rider list (load/capacity) with on-demand Valkey location, suspend |
| `admin/district/delivery/manual-allocation` | district allocation board: PACKED orders with no job + unaccepted/rejected offers, rider picker sorted by road distance from the store, mandatory `AUTOMATED`/`MANUAL` payout mode (`GET /admin/delivery/orders`, `POST …/allocate`) |
| `admin/district/delivery/payouts` | district payout board: completed jobs (PENDING projected), mode/manual distance/fare editing before payment, `Mark Paid` (`GET /admin/delivery/payouts`, `PUT …/payout-mode`, `POST …/manual-fare`, `POST /admin/delivery/payouts/{orderId}/mark-paid` — amount-based `{amountPaisa}` since `0077`, `PARTIAL` until fully paid; legacy `POST /delivery/payouts/{orderId}/settle` still works) |
| `admin/district/coupons` · `admin/district/festival` | promo |
| `admin/district/pricing-audit` | price integrity |
| `admin/district/analytics` · `admin/district/content` · `admin/district/support` · `admin/district/audit` | console |

**Super admin console (`app/admin/super/**`)** — global control plane.

| Route | Page |
| --- | --- |
| `admin/super` | global dashboard — KPI strip + **district matrix** (sellers and active-admin coverage for all 42 TN/PY districts, uncovered-only filter) |
| `admin/super/orders` · `admin/super/orders/[id]` | **all orders** board — every order across all districts/states (`GET /admin/orders`, filters status/seller/store/state/q/from-to) with real customer name/phone; drill-in `GET /admin/orders/{id}` (line items + delivery rider) plus a super-admin **status override** (`PUT /admin/orders/{id}/status`) for the "customer called" flow |
| `admin/super/ads` | live ad **moderation** monitor (Live/Reported/CTR; Takedown/Restore) for hero campaigns + rail slot approve/reject |
| `admin/super/banners` | **banner authoring** — pick a surface (Home / Mart / Food / Pharma), upload any poster and crop it in a fixed 7:2 frame (drag to reposition, slide to zoom; only the visible region is encoded as a 1600×457 WebP in-browser), optional start–end window, a same-frame preview + "what ships now", then publish. The banner is image-only: no copy, call to action or coupon. Writes the control-plane `HERO_PROMO_BANNER` widget (`POST /admin/sdui/layouts/publish`); there is no Mongo house-fallback mirror. Sellers cannot buy banners |
| `admin/super/sdui` | Home/Mart/Food/Pharma SDUI layout editor (sections, productIds, house fallback banners, campaigns) |
| `admin/super/layouts` | **SDUI layout control plane** (`0148`): vertical/screen/district selector (PAN_INDIA fallback), fixed-slot map with keyboard-accessible reorder, JSON Import validated by Zod (strict schema 1.2), **Download UI** export, live phone-frame preview with a server-clock countdown, and a version timeline with one-click **Rollback** — every write hits `POST /admin/sdui/layouts/publish`/`rollback`, which flushes the `sdui:screen:*` Valkey keys |
| `admin/super/festival` · `admin/super/coupons` | promo authority |
| `admin/super/products` · `admin/super/sellers` | catalog/seller authority — the products board is the **global catalog** with seven counted tabs (Pending review / Changes requested / Active / Rejected / Delisted / Trash / All), search across product, store, seller and ID, sector + store filters, 25/50 group pagination, expandable per-option rows and inline approve / request changes / reject / delist / delete; bulk actions settle every group and report partial failures, and the 7-day trash groups siblings with Restore + Delete forever (`DELETE /seller/products/{id}/permanent`). The shared `ProductReviewDialog` stays editable on live listings, shows every option's selling price against its MRP, and can Delist with a note (see `docs/user-interaction-workflow/seller/web-portal/super-admin-products.md`); the seller list links into the shared KYC review detail and shows the platform fee |
| `admin/super/gst-rates` · `admin/super/coverage` | GST slab master + coverage — the named slab pick-list per sector (`tax.gst_rate_categories`, `0118`: name + sector + GST rate, `GET|POST /admin/tax/gst-rate-categories`, `PUT|DELETE /admin/tax/gst-rate-categories/{id}`; delete is a soft deactivate refused while a category links it). Categories link to a slab, never invent a rate — see `docs/flows/INDEX.md` |
| `admin/super/categories` | central category taxonomy (`taxonomy.categories`) — `ALL`/Mart/Food/Pharma/**Main app header** filter chips over the primary app, a **Main app header** table (`GET /admin/categories?header=MAIN_APP_HEADER`) for the standalone header-only categories plus the Mart/Pharma categories shared into the mobile main header, and create/edit/soft-delete. The sheet has **no parent-id input** — a new category is top-level (`parentId = null`) and its children are the inline sub-category rows the gateway binds as drill-in children (`parent_id = <this category>`); an edit omits `parentId`, so the repo keeps the stored parent. Every category (parent and each inline sub-category) carries a **mandatory GST pick** (`tax.category_gst_rates`, `0119`; FOOD is pinned to 5%, and a **Main app header** pool offers the combined active Mart + Pharma slab list), the header-label pills (`taxonomy.category_headers`, `0115`) and inline sub-category rows written in the same save; each sub-category row also requires a **Tamil name and Tamil description** (stacked row layout in a wider sheet). The primary app label is fixed and FOOD cannot be tagged `MAIN_APP_HEADER`. See `docs/user-interaction-workflow/seller/web-portal/super-admin-categories.md` |
| `admin/super/rewards` · `admin/super/users` · `admin/super/districts` | platform — `users` is the customer directory (`GET /customers?q=`, server-filtered by name/phone/user id, shows the sign-in phone, `0110`); `districts` is the **district coverage** master (`GET /admin/districts` + `GET /admin/districts/trash`, `POST`/`PUT`/`PATCH toggle`/`DELETE` + `restore`/`permanent` under `/admin/districts/*` — SUPER_ADMIN CRUD, soft delete with a 7-day trash, active toggle; the writable `admins.district_master`, `0114`/`0134`), and `districts/[code]` is the per-district drill-down (supply, campaigns, roster) |
| `admin/{district,super}/fee-change-requests` | seller-initiated platform-fee change review — district admins see their district, super admins every district; the seller's own reason (`seller_note`, `0106`) is shown under the shop name, approve applies the fee to the named vendor store, reject requires a reason (server-enforced one pending request per store, `0072`) |
| `admin/super/district-admins` | district-admin directory across **every** district (a district filter chip + roster search; coverage bar follows the filter). **Unified creation:** one slide-over (`DistrictAdminDrawer`, shared with the district drilldown) picks any district and creates the roster + (optionally, `issueLogin` default ON) the portal login atomically — either as an **invite** (one-time link the admin uses to set their own password), a **temporary password** shown once, or **no login yet**. Per-vertical scope (Mart/Food/Pharma) is chosen at creation. Duplicate email blocked on/off-server, duplicate phone soft-warned. Roster shows vertical badges and an Active / Pending invite / Invite expired status, with **New invite link** (rotates the pending token) and Issue login for roster-only rows. **Edit sheet** updates name/email/phone/districts + verticals via `PUT /district-admins/{id}`; deactivate/reactivate also use it. No state picker or state fallback |
| `admin/super/credentials` | create/view/reset/deactivate/delete portal logins in **one table**: every issued login and every seller that still has none (`0209` — awaiting approval, or an ACTIVE account whose provisioning was skipped, with the exact `loginBlockReason`), under the **Sellers** / **Admins** / **Trash** tabs, one search (shop, owner, phone, email) and one **Filter** popover (state, district). Each row carries a **Web** / **App** source badge for a seller login. **Create credential** opens one sheet: a seller is minted through `POST /sellers/{id}/provision-login` (a seller still in review is approved first) and a district admin through `POST /admin/portal-users`, and both end in the **Credential ready** dialog (copy + WhatsApp). A refused provisioning (`409 login_skipped`) that belongs to another seller's login offers **Override & Reset Login for This Seller** inside the warning: it re-issues the call with `forceOverride: true`, which reassigns that `admins.portal_users` row to this seller with a fresh password; an admin or staff login is never overridable. A row with no login offers **Create login** / **Approve & create login**; an issued one offers **View**, **Reset** (which opens the same ready dialog), and a `•••` menu with **Activate/Deactivate** and **Delete**: delete is a soft delete (0128) — the login stops authenticating immediately, its sessions are revoked, and it sits under **Trash** for 7 days with **Restore** (`purgeAt` tells when it is purged), then the gateway removes the row for good. Seller logins are minted on approval (`admin/super/sellers` Activate / district `verify-kyc`), which already returns the one-time password with Copy / Share on WhatsApp. See `credential-handover.md` |
| `admin/super/sellers` | platform-wide seller roster; **Activate** awaits `PATCH /sellers/{id}/status` and opens a sheet with the credential the activation minted (email + one-time temporary password, copy / WhatsApp), rolling the row back with the gateway's message on failure. An `ACTIVE` row whose `loginState` is `SKIPPED`/`FAILED` carries the **No portal login** badge with its `loginBlockReason`, **Resolve Login** (re-runs the activation: a freed address mints the login, a colliding one opens the collision dialog), **Retry Login** (the retry sheet) and **Assign / Reassign Login** — one confirmation, then `POST /sellers/{id}/provision-login` with `forceOverride: true` on the contact email, which repoints the colliding login at this seller and opens the same credential card. An approval whose contact email already owns another seller's login is refused **before** it commits (`409 login_email_conflict`), and that refusal opens the **Login email already in use** dialog (`SellerLoginCollisionDialog`) naming the existing account with its shop count and three fixes: **Merge store into existing account** (`POST /sellers/{id}/merge-into/{existingSellerId}` — the shops move under the existing login and appear in its Store Switcher), **Use a different login email** (same `PATCH` with `loginEmail`) and **Transfer login to this seller** (one confirmation, `forceOverride`). `admin/district/sellers/[id]` renders the same card from `verify-kyc` (`credential-handover.md`) |
| `admin/super/app-config` | central remote config — the SUPER_ADMIN-edited app settings every Faazio app reads on boot (`admins.app_config`, `0059`), `GET/PUT/DELETE /admin/app-config(/{key})`. PRIVATE/SECRET rows are masked, writes are audit-logged, and a change is picked up on the next app boot (`getAppConfig` on mobile) with no app-store release. Since `0077` it carries the **Delivery UPI QR upload** section (`GET/PUT /app-config/delivery-upi-qr`, super admin — riders show the QR at COD DROP stops) |
| `admin/super/settings` | platform settings (TCS %, FaazioCoins earn/redeem, dispatch SLA), **Account security** (the same password rotation as `/security`, embedded), and the console theme. The standalone `/admin/super/security` page and its nav entry were removed — security now lives here |
| `admin/super/delivery-boys` | all-India delivery-partner console — same review board, super-only activation and suspend/blacklist |
| `admin/super/zones` | H3 zone console with a **Dispatch tab** — `?tab=dispatch` folds the old `admin/super/delivery/manual-allocation` board in (filter by district/zone, rider picker by road distance, mandatory payout mode, stale age pills from `readyAt`/`expiresAt`), and `?zoneId=` pre-filters it to the zone clicked on the map. Guarded by `districts.read` **or** `delivery.dispatch`; the old path redirects here (temporary). The inspector's five tabs read `GET /admin/zones/{zoneId}/health` (also either-of): live/unassigned counts, free vs busy riders, the O2A/KPT/FM/LM stage averages over the last two hours (`null` → "—" when a stage has no sample, KPT flagged approximate), the 2-hour cancellation count and 15-minute trend, COD cash collected per rider (no handover ledger yet), and the zone's edit history from `admins.audit_logs`. Allocating to a rider parked in a DRAFT, PAUSED or ARCHIVED zone answers `409 zone_not_live` until the caller sends `allowInactiveZone: true` |
| `admin/super/delivery/payouts` | all-district payout board — settle automated/manual payouts, `Mark Paid` records the payment only (no Razorpay transfer). Since `0077` the mark is amount-based (`POST /admin/delivery/payouts/{orderId}/mark-paid`, `{amountPaisa}`) and `PARTIAL` until fully paid, with the balance carrying forward |
| `admin/super/payouts` | **Manual payouts page** (sellers + riders): seller records via `GET /admin/seller/payouts` (owed = gross − commission − TCS − TDS per seller per cycle, status PENDING/PARTIAL/PAID) + `POST /admin/seller/payouts/{sellerId}/mark-paid` (`{cycle, amountPaisa}`, super admin, balance carries forward); no Razorpay Route |
| `admin/super/analytics` · `admin/super/audit` · `admin/super/settings` | console |

> **Audit log retention (`0037`):** both audit pages (`admin/district/audit`, `admin/super/audit`) stay
> **read-only** — no UI edit/delete and no RLS delete policy. Rows are now a rolling **7-day window**:
> a gateway worker on Render purges `admins.audit_logs` older than 7 days nightly at **00:00 IST** (for
> all roles — SELLER, DISTRICT_ADMIN, SUPER_ADMIN), recording a surviving `AUDIT_PURGE` row. Copy reflects
> this ("Read-only, retained 7 days…"); a SUPER_ADMIN-only `POST /audit-logs/purge` manual trigger
> exists for staging/ops parity (same endpoint shape as `POST /media/gc`). No archive — purged rows are
> unrecoverable.

Every route is an interactive dashboard, so each route is split:

- `app/**/page.tsx` — **server** component. Exports `metadata` (from
  `pageMetadata()` in `src/lib/seo.ts`) and renders the client sibling.
- `app/**/page.client.tsx` — `"use client"` component holding the real UI, a
  byte-for-byte copy of the old route component with the TanStack wrapper removed.

Dynamic segments rename `$id` → `[id]` and read params via `useParams()` from
`next/navigation`. `__root.tsx` becomes `app/layout.tsx` (html/body + root
metadata + `src/styles.css`) plus `app/providers.tsx`
(QueryClientProvider + TooltipProvider + Toaster). `notFoundComponent` /
`errorComponent` become `app/not-found.tsx` / `app/error.tsx`. Their "Go home" action is
context-aware via `homeFor` / `homeForPath` (`src/lib/auth/permissions.ts`): a seller lands on
`/seller/orders` (the console default), admins on their district/super dashboard, and only public
routes fall back to `/`, which redirects to `/login` — never the marketing landing page from inside
the seller console.

## Help system (contextual "i" guidance)

Every page and every wired control carries a small "i" button that explains, in plain English, what
it does, which workflow it belongs to, what changes when the user acts, and **which Faazio app the
change reaches** (`Faazio app`, `Faazio Seller app`, `Faazio Delivery app`, `Partner Portal`).

All copy lives in `client/web/platform/src/lib/help/`:

- `hints.ts` — the types (`PageHint`, `ComponentHint`, `FaazioApp`), `PAGE_HINTS` (one per route),
  `SECTION_HINTS` (keyed by `SectionCard` title), `METRIC_HINTS` (keyed by `KpiCard` label),
  `CORE_COMPONENT_HINTS` (shell chrome + shared patterns + shared boards), the `componentHint()` /
  `routeHint()` / `scopedKey()` lookups, and the merged `COMPONENT_HINTS` registry.
- `componentHints.seller.ts`, `componentHints.district.ts`, `componentHints.super.ts` — the
  per-console page-scoped component copy, spread into `COMPONENT_HINTS` (per-console wins on a key
  clash). Keeping them in separate files lets each console be worked on independently.

Keying: a `COMPONENT_HINTS` key is either a **global id** (`shell:seller-search`,
`pattern:image-uploader`) for chrome/patterns that repeat on every page, or a **page-scoped**
`<pagePath>:<componentId>` built with `scopedKey(pathname, id)` (dynamic segments collapse to `:id`,
e.g. `/seller/products/:id/edit:name-input`). A **role-specific variant** is stored as
`<key>@<ROLE>` and wins over the generic entry for that role — used where one control means something
different to each role that can reach it (e.g. the seller KYC verification and the delivery boards,
which a `DISTRICT_ADMIN` sees scoped to their district and a `SUPER_ADMIN` sees platform-wide).

`src/components/patterns/ComponentHelp.tsx` is the wrapper: it resolves the key (accepts `id` for a
page-scoped lookup or `helpKey` for a global one), filters by the session role (`useSession()`), and
renders **nothing** when no copy exists — so it is always safe to drop beside any control.
`ComponentHelpBody` / `PageHelpBody` render the structured tooltip plus the app-tag chips.

To add help for a control: add an entry to the relevant registry file (or a `<key>@<ROLE>` variant)
and place `<ComponentHelp id="my-control" />` next to it; use a global `helpKey` for chrome that
appears on every page.

**Coverage.** Page-level help is on all 65 routes. Component-level help is wired across all three
consoles — the seller shell chrome, the shared patterns and boards (`ImageUploader`, delivery
review/allocation/payout boards, fee-change requests, account security), and the primary controls of
every seller, district-admin and super-admin page (main actions, form inputs/selects, filters, and
per-column decision headers). The **admin top bar is deliberately help-free** — the scope badge,
search, notification bell and account menu carry no "i" buttons, so the header stays quiet and
only the sidebar keeps a nav help affordance. Wiring further controls is incremental — add the hint
entry and the `ComponentHelp`.

## Migration decisions (the "ditto UI" fixes)

1. **Images stay plain `<img>`.** Vite resolves image imports to a URL string;
   Next resolves them to `{ src, width, height }`. `src/lib/media/productImages.ts`
   normalises every import through `toUrl()` so seeded product photos keep
   working. `next/image` is deliberately not used (`images.unoptimized: true`).
2. **One stylesheet, one location.** `src/styles.css` stays put (Tailwind v4
   `@theme` + tokens + utilities) and is imported from `app/layout.tsx`. It
   declares `@source "../src"` **and** `@source "../app"` so utilities used in
   `app/**` are scanned. Tailwind runs through `@tailwindcss/postcss`
   (`postcss.config.mjs`); the Vite plugin is gone.
3. **Hydration.** The Zustand store keeps its SSR-safe storage shim. A local
   `src/lib/hooks/useHydrated.ts` replaces the TanStack hook; shells and
   `RoleGate` render skeletons until hydrated, so no empty flash.
4. **Charts are client-only.** `src/components/patterns/Charts.tsx` exports
   `next/dynamic(..., { ssr: false })` wrappers around `ChartsImpl.tsx` so
   Recharts never runs during `next build` prerender; pages import the same
   named exports unchanged.
5. **Router API swap.** `Link to=` → `next/link` `href=`, `useNavigate()` →
   `useRouter().push()`, `useRouterState(pathname)` → `usePathname()`, in the
   shells (`SellerShell`, `AdminShell`), `RoleGate` and `PageHeader` only.
   Active-nav highlighting is computed manually with `activeNavHref` (exact
   match or the longest matching nav prefix), shared by the desktop sidebars
   and `MobileNavDrawer`.

## Accessibility / design-system polish (Hallmark sweep)

A Hallmark `polish` pass (2026-10-31, `src/styles.css` check stamp line 1) fixed
the console's Floor/Reflex tells in place — no component tree, route, prop or
handler changed:

- **Focus** — sidebar/drawer nav links get a `:focus-visible` ring
  (`focus-ring-ink` on the ink sidebar, `focus-ringed` on light surfaces; both
  `outline: 2px`, instant). Previously the sidebar links had no ring ≥ 3:1.
- **Overflow** — `html, body { overflow-x: clip }`, removing the 320px
  horizontal scroll on district pages.
- **Sticky** — the desktop shell is `lg:h-screen lg:overflow-hidden` and the
  content column (`<main>`) scrolls, so only one `sticky top-0` (the header, and
  `lg:static`) remains instead of two.
- **Contrast** — `--input`, `--success`, `--food` and `--pharma` were darkened
  to clear the 3:1 edge / 4.5:1 text thresholds (`--input` now
  `oklch(0.66 0.02 258)`, `--success` `oklch(0.5 0.13 163)`). The `--tone-*`
  label hues this pass darkened were removed entirely in the Unslop pass below.
- **Size** — the 13px root scaled Tailwind rem sizes (`h-8` → 26px, `text-xs` →
  9.75px); `Button`/`Input` control heights are now px (`h-[32px]`/`h-[36px]`)
  and functional labels moved off `text-[10px]` / `uppercase tracking-*`.

## Unslop pass (console design system)

An Unslop pass (2026-11-01) removed the AI-default chrome that had accumulated
across the console, without changing any route, feature, prop contract or data:

- **Colour** — the six per-group `--tone-*` hues and the `toneFor()` string hash
  are gone. `src/lib/ui/tones.ts` resolves every legacy tone to the neutral
  roles (`TONE_VAR` → `--color-primary` / `--color-muted-foreground`), so one
  cool graphite ramp and Faazio blue (the single accent) carry the whole
  console. Sector colours MART/FOOD/PHARMA stay, and only in sector labels and
  the sector-mix chart.
- **Surfaces** — removed `--gradient-brand`, `--gradient-header`, the `wash`,
  `rail` and `lift` utilities and `--shadow-glow`. The primary `Button` is now
  solid brand blue with a visible focus ring instead of a gradient with a glow;
  `SectionCard`/`PageHeader` headers are a plain hairline, not a tinted rail.
- **Data-viz** — `KpiCard` is a figure, its change and the comparison only
  (sparklines removed). `ChartsImpl` uses one accent lead over neutral ramp
  steps (the legacy 7-hue bars and 6-hue donut are gone); `StatusDonut` takes an
  optional per-label colour map so the sector chart keeps its semantic colours.
- **Type** — IBM Plex Sans with IBM Plex Mono for figures and codes, loaded in
  `app/layout.tsx`; titles and labels step down from `font-semibold` to
  `font-medium`. `.num` now renders tabular mono — the console's signature
  detail (district codes, order ids, money).
- **Copy** — the seller greeting headline and the "at a glance / deterministic
  mock series" descriptions are replaced with plain, page-specific copy.
  `StatusPill` humanises raw enums (`PENDING_REVIEW` → `Pending review`) and
  renders as quiet text with a toned dot, not a glowing pill.
- **Empty data** — `ChartsImpl` renders a quiet "No data for this period"
  placeholder (dashed hairline, no axis frame) when a series has no rows, so an
  empty slice never draws a bare grid. `FilterChip` humanises its label the same
  way `StatusPill` does, so filter rows read as prose rather than raw enums.
- **Help affordances** — every `ComponentHelp`/`InfoHint` button and its copy is
  kept. `SectionCard` skips its title-derived hint when the page already passes
  a `ComponentHelp` into `actions` (detected at any depth by `containsHelp`), so
  a section header never shows two identical "i" buttons. `InfoHint` triggers
  align inline with their label instead of being pushed to the card edge.
- **KPI strips** — `KpiStrip` picks a column count from a literal class map so a
  strip of 5 or 6 reads as one row and no card is stranded alone on its own row.

## Theming (auto / light / dark)

Every role gets a theme setting. It is a property of the browser, not the
account, so one preference applies across the seller console, the district
console and the super admin console on that device.

- **Tokens, not variants.** `src/styles.css` defines every surface token twice:
  `:root` is light, `.dark` is dark. Components read tokens only, so both themes
  are complete and no component needs a `dark:` variant to look right. Adding a
  token means adding it to `:root` **and** `.dark`, then registering it in
  `@theme inline`.
- **Resolution.** `src/lib/theme.ts` owns the three-way rule (`auto` follows
  `prefers-color-scheme` live, `light` and `dark` are explicit) plus the
  `localStorage` key `faazio.theme`. `src/lib/hooks/useTheme.tsx` is the React
  binding (`ThemeProvider` + `useTheme`), mounted in `app/providers.tsx`.
- **No flash.** `themeInitScript` is injected inline in `<head>` from
  `app/layout.tsx` and puts the resolved class on `<html>` before first paint;
  `<html>` carries `suppressHydrationWarning`. The provider adopts the stored
  value after mount, so server and first client render agree.
- **Controls.** `src/components/layout/ThemeToggle.tsx` exports
  `ThemeSegmentedControl` (Settings pages, three labelled options) and
  `ThemeMenu` (the shell header icon menu). Both shells render `ThemeMenu`.
- **Settings surfaces.** `/seller/settings` (editable Profile, Bank, Notifications,
  Sub-users and Security sections plus Appearance; the six sections render via `UnderlineTabs` at
  `md`+ and **stack full-width below `md`** so narrow screens need no horizontally scrolled tab
  strip (pure Tailwind classes, no viewport hook); bank uses `GET`/`PUT /sellers/{id}/bank-account`,
  profile uses `PATCH /sellers/{id}`, notifications use `GET`/`PUT /seller/notifications/preferences`,
  sub-users use `GET`/`POST /seller/sub-users` + `POST /seller/sub-users/{id}/resend` + `DELETE
  /seller/sub-users/{id}` (tables from `0097`/`0098`; the invite returns a one-time accept link the
  owner shares, `/accept-invite?token=…` completes it — see
  `docs/flows/INDEX.md`),
  and appearance is browser-local; **Security** rotates the seller's own sign-in email
  (`PUT /auth/portal/email`, re-auth popup) and password (`PUT /auth/portal/password`), see
  `docs/flows/INDEX.md`),
  `/admin/super/settings` (Appearance section) and `/admin/district/settings`
  (new page, added to `DISTRICT_ADMIN_NAV`).
- **The sidebar is a surface, not a slab.** The shells use the `--sidebar-*`
  tokens (`bg-sidebar`, `border-sidebar-border`, `text-sidebar-muted`,
  `bg-sidebar-active`), so the nav sits one quiet step from the content in both
  themes. `--ink-*` is now reserved for the genuinely dark help popover and the
  seed banner; painting the shell with it is what produced the black-sidebar /
  white-content split.
- **Overlays.** Dialog, sheet, alert-dialog, drawer and the mobile nav scrim use
  `bg-overlay`, which is a neutral scrim per theme instead of a fixed black.
- **Browser chrome.** The two media-scoped `<meta name="theme-color">` tags in
  `app/layout.tsx` follow the OS, not the stored preference, so an explicit
  Light choice under a dark OS would paint dark browser chrome above a light
  page. `applyTheme` rewrites both metas to the resolved theme's `--background`
  (`#f6f8fb` / `#1b1e26`), and `themeInitScript` does the same before first
  paint so the chrome never flashes the wrong colour.
- **Verify.** `npm run check:theme` (`node scripts/check-theme.mjs`) asserts the
  resolution matrix, that the pre-paint script implements the same rule, and
  that it syncs the chrome colour (12 checks).

## Data ownership

The portal reads records from the gateway-hydrated Zustand store through `src/lib/api/*`
(`hooks.ts` reactive reads, `index.ts` mutations). Pages never import `src/data/**`
directly (`src/data/types.ts` is the only remaining source file, and it holds types only,
mirroring `@data/types` on mobile). This is the same seam as the mobile `GatewayClient`.

Mutations write optimistically to the store first, then push the change to the
gateway through `pushWrite()` (`src/lib/api/index.ts` → `writeAwaited` in `src/lib/api/http.ts`)
when configured. Every money/status/Rx/menu/order/rewards write is **awaited with rollback**:
on a rejected write the pre-mutation snapshot is restored and a toast surfaces the error, so a
change that did not persist can never linger on screen. (`writeBehind` remains the offline no-op
used when `NEXT_PUBLIC_GATEWAY_URL` is unset; seed mode reconciles on the next hydrate.)
Write bodies send **whole rupee** integers (the mapper divides paisa by 100). Listing creation
(`seller/products/new`) awaits `POST /seller/products` and adopts the server id/status before inserting
the local row + stock, so a rejected listing never lingers. The seller listing
editor (`seller/products/[id]/edit`) persists name/description/category through `updateProduct`
(`PUT /seller/products/{id}`) and photos through the media link, and routes **price through
`upsertPrice`** (`PUT /seller/pricing/{id}`) so money edits reach `catalog.products` +
`inventory.stock`; the inventory console writes stock/ETA through `PUT /seller/inventory/{id}`.
Delete calls `DELETE /seller/products/{id}` (soft delete) and the row is restorable from
`seller/products/trash` for 7 days via `POST /seller/products/{id}/restore` before the gateway
purges it. The **products + stock** slices hydrate from
`GET /seller/pricing` (price + identity) and `GET /seller/inventory` (qty/ETA) for the `SELLER`
role **and for admins** (the gateway scopes those reads to the admin's district), so the seller
console and the admin catalog/review queues read live gateway rows instead of seed fixtures.
Rejecting a listing from `admin/*/products/queue` collects a required note and sends
`{ status: "REJECTED", reason }`; the gateway persists it in `catalog.products.review_reason`
(`0087`) and the seller sees the note on their product list and edit screen. The Food menu editor
(`seller/menus`) likewise writes an optional **MRP** (list price, rupees) alongside the selling price
through `upsertMenu` → `POST`/`PUT /seller/menus/{venueId}/{dishId}`; the gateway rejects `mrp < price`
(400) so the authored strike is always `mrp_paisa > price_paisa` and the mobile "Recommended & Offers"
rail can trust it. A menu with no MRP shows no strike (honest, never synthesized).

A production build with `NEXT_PUBLIC_GATEWAY_URL` unset renders a fixed
`SEED MODE — not connected to gateway` badge (`SeedModeBanner`), so seed data can
never masquerade as live data. Dev builds stay quiet.

### Tamil translation fields

Products, categories, stores, menu dishes and dish add-ons carry optional Tamil display copy
(`0107` product/category, `0108` directory). The portal is the only place that authors it:

| Surface | Route | Fields |
|---|---|---|
| Product | `/seller/products/new`, `/seller/products/{id}/edit` | Name (Tamil), Description (Tamil) |
| Category | `/admin/super/categories` | Name (Tamil), Description (Tamil) — optional on the parent; **mandatory on every inline sub-category** |
| Store | `/seller/stores`, `/seller/onboarding` | Tamil shop name, Tamil description |
| Menu dish | `/seller/menus` | Tamil item name, Tamil description |
| Add-on | `/seller/inventory` (create sheet) | Tamil name, Tamil group |

Every field uses `tamilFieldError` from `src/lib/tamil.ts` — Tamil letters, digits, whitespace and
light punctuation only, blank means "not translated" — and a non-Tamil character blocks Save (inline
hint on the form pages, toast on the store/menu/add-on sheets). Save omits an empty field so the
column stays `''` (the store profile is the exception: it sends the trimmed value, so clearing the
field clears the translation), and the gateway re-validates
(`internal/platform/locale.IsTamilText`) before writing. The inputs carry `lang="ta"` so the browser
picks a script-capable font. Translations are display-only: the English name remains the identity
shown in portal lists (the Tamil name renders as a secondary line once authored). Product Tamil copy
**is** searchable — `catalog.products.search_vec` indexes `name_ta`/`desc_text_ta` (`0108`).

### Home SDUI publish (`admin/super/sdui`)

The **App layout** page is the control surface for the customer app's section rails. It hydrates the
published screen document from `GET /admin/sdui/layout` (SUPER_ADMIN, `no-store`) and
publishes the whole screen — sections plus hero widgets and header theme — through one call,
`POST /admin/sdui/layouts/publish`. The gateway (`internal/sdui` → `ControlHandler`) writes a new
row in `admins.sdui_layout_versions` keyed by `(vertical, screen, district)`, moves the pointer and
reads the document back so every editor field round-trips. Every load re-reads that surface's own
document, so a screen or district switch never leaves Main Home's rails on Mart; the page sends the
version it loaded as the publish's base, so a save written against a document another admin has since
published is refused `409` instead of overwriting it (nothing is reloaded, so the operator's unsaved
edit is never discarded behind their back). A publish purges that surface's
compiled Valkey keys and Cloudflare feed/layout URLs. The UI single-flights publish and leaves edits dirty with an explicit
error banner/toast on any failed write. The page edits section titles and `productIds` (id-only refs to
`catalog.products`) and the vendor-campaign rows; `storeIds`/`chips` are shown as a read-only count. Its
**Hero banner** dialog is the single poster editor for the active surface: upload (7:2 cropper →
`POST /admin/sdui/media`) or paste an https poster, optional `faazio://` tap route and optional UTC
schedule, then publish the canonical `hero_home` / `hero_mart` / `hero_food` / `hero_pharma`
`HERO_PROMO_BANNER` widget (or clear it). There is no separate `/admin/super/banners` route; the
section-plane `heroCarousel` section was retired and is refused on publish. The portal's
`SduiSection`/`SduiLayout` types mirror the gateway `contracts` doc so a published layout round-trips
without remapping.

### Seller hero campaigns (`seller/ads`, `admin/super/ads`)

The seller **Ads** page owns the **self-serve** hero creative surface (`ads.campaigns`, `0027`/`0028`):
a five-step `CampaignWizard` (**what → where → creative → when → review**) replaces the old
approval-gated flow. Step 1 picks a target scoped to the seller (Products / Dishes / My Stores, read
from the hydrated `useProducts`/`useMenus`/`useStores` slices — only the seller's own
products hydrate (`GET /seller/pricing`), never the full catalog).

**Rails only since `0153`.** The seller `ads` page shows the seller's product-rail placements and
rolled-up KPIs; the five-step hero wizard (`CampaignWizard`) was deleted together with the
`/ads/campaigns*` routes and the `heroCampaigns` store slice. A seller cannot create a banner: every
banner on Home, Mart, Food and Pharma is published by Faazio from the super-admin console.
`admin/super/ads` is a **rail live monitor** — placement, seller, product, impressions, CTR, status,
with Approve/Reject (`setAdStatus` → `PUT /ads/slots/{id}`). Banner moderation no longer exists here;
the hero authoring surface is the App layout page (`/admin/super/sdui` → **Hero banner**).

### Pharma quote → READY reveal (`seller/prescriptions`)

The prescriptions page is the control surface for the W24 quote workflow
(`db-schema.md` §12.12). Opening a row shows a drawer with the seller-safe header
(name only until READY), the Rx image keys resolved on demand via
`fetchPrescriptionImages` (short-lived signed URLs — the private bucket is never
public), a quote editor (name/qty/MRP/price/discount, live total), and an audit
trail. `savePrescriptionQuote` replaces the priced lines (→ `QUOTED`);
`setPrescriptionReady` is gated on ≥1 line and a positive total, matching the
server, and flips the Rx to `READY` — after which the customer's phone/address
appear under an amber "PII revealed — audited" banner and the customer is
notified. `Fulfil`/`Cancel` follow the same optimistic + write-behind path.

## Data + auth

`src/lib/config.ts` is the only module that reads env. Two integrations are
env-gated and degrade to local seed mode when unset:

- **Gateway reads** — `src/lib/api/http.ts` is the single fetch seam (bearer auth,
  query builder, error envelope, defensive snake→camel). `src/lib/api/sync.ts`
  implements `hydrateFromGateway()`: it best-effort fetches the gateway-owned
  slices (sellers, promo, ads, payouts, admins, prescriptions, blood,
  SDUI, reviews, seller orders, and — partner completion — customers, menus, support tickets,
  rewards rates/ledger) and writes them into the store. Prescription rows carry
the quote lines, `quotedTotal`, reveal fields and status history; the seller
projection is name-only until `READY`/`FULFILLED`. Order rows carry the portal lifecycle
(`NEW`→`PACKED`→`SHIPPED`→`DELIVERED`, plus `CANCELLED`/`RETURNED`; gateway `REJECTED` maps to the
portal's `CANCELLED` bucket). NEW cards call the explicit rollback-safe
`PUT /seller/orders/{id}/accept` / `reject` decisions; later stages advance with
`PUT /orders/{id}/status`. A PACKED order shows **Pickup OTP**, which fetches
`GET /seller/orders/{id}/pickup-otp` (the 4-digit code from the delivery context, 0194) for the
seller to read to the rider at handover; the rider types it into the Pickup OTP sheet. Pickup
handover is OTP-only. The seller orders
slice is hydrated from `GET /seller/orders` for a seller (the
customer name is intentionally not exposed — cards show the order id); admin roles hydrate it from
their role-isolated boards (`GET /admin/orders` / `GET /admin/district/orders`), which **do** carry
the real customer name/phone. Either way the board reflects real gateway rows.
  In **development** an empty remote slice keeps the seeded rows (demo fallback); in
  **production** (`NODE_ENV=production`) an empty but successfully-fetched slice clears the local
  slice, so sellers/admins never see phantom demo rows. The gateway speaks **whole
  rupees**; the portal stores **paisa**, so the mapper multiplies by 100.
  The `admin/district/customers` page adds an on-demand **activity trail** panel per selected customer
  (`useUserTrail` → admin-only `GET /admin/user-trail?userId=`, ID-only `user_events`). Both customer
  pages (`admin/super/users`, `admin/district/customers`) are live server-filtered reads of
  `GET /customers`, whose `?q=` matches name, phone and user id; the sign-in phone is shown per row
  (`0110`, `db-schema.md` §12.40).
  District-scoped pages read `districtCode` **straight from the session** (no hardcoded fallback):
  `GET /sellers` is already scoped server-side by the caller's district claim — or by the parent
  state for a legacy state-scoped admin — so a fabricated district (e.g. `?? "TCH"`) filtered out
  every returned row. A DISTRICT_ADMIN JWT only carries `district_code` when the login's
  `admins.portal_users.district_code` is set (migration `0065` seeds the roster, not the login).
  Hydration is **role-gated to mirror the gateway's `RequireRole` matrix** — a session only polls
  the endpoints its role may read, so a denied endpoint never fires. Admin-only surfaces (coupons,
  sector caps, audit logs, rewards rates + ledger) hydrate for `DISTRICT_ADMIN`/`SUPER_ADMIN`;
  `/settlements` + `/payouts` hydrate for `SELLER`/`SUPER_ADMIN`; seller-console slices
  (`/seller/pricing`, `/seller/inventory`, `/seller/stores`) hydrate for `SELLER` only;
  `/district-admins` + `/admin/sdui/layout` stay SUPER_ADMIN-only. Unauthorized roles keep the seed
  slice (previously a SELLER polled the admin-only promo/rewards/audit endpoints and a
  DISTRICT_ADMIN polled the seller-led settlement/payout endpoints, so every sign-in and tab
  refocus fired a batch of 401s that `safe()` swallowed).
- **Auth (portal-only)** — `src/lib/api/index.ts` `signIn` calls
  `src/lib/portal/auth.ts`, which talks only to same-origin `/api/auth/portal/*` route
  handlers. The tokens live in HttpOnly cookies and every data call goes through
  `/api/gateway/*`, so no bearer token is readable by JavaScript (see the next section).
  There is no demo directory, no GoTrue/Supabase Auth client and no `X-Dev-*` override.
- **Multi-account sign-in is a full reload.** `?mode=add` keeps the form up for an already
  signed-in seller, and the login route places the session in its own slot (`faazio_pat.<slot>` /
  `faazio_prt.<slot>`, with `faazio_active_slot` pointing at it; a re-login of an account that is
  already signed in joins its own slot instead of taking a second one). `signIn` records that slot as
  the active card (`recordSignedInAccount`) **before** any profile or store read — `recordSellerProfile`
  and `recordActiveStore` key their write on `activeAccountSlot()`, so a slot left over from the
  previous account stamped the new seller's shop onto the previous card — clears `activeStoreId` +
  `sellerStores` (bumping `sellerStoresSeq`, so a `GET /seller/stores` still in the air cannot repaint
  the old shops) and drops both HTTP body caches (`clearLiveCache`, `clearConditionalBodies`). The
  console then lands through `window.location.assign(…)`, not a route push, so no slice of the previous
  account survives the switch; `switchAccount` does the same.
- **No slot means no session — never slot 0.** `activeSlot(req)` returns `number | null` and the
  gateway proxy answers `401 session_expired` (`Session expired. Please sign in again.`) when the
  pointer is missing or names a slot with no tokens, instead of running the call as slot 0's cookies
  (another seller's live session). Every route that clears the pointer sets
  `X-Portal-Slot-Cleared: <slot>` (`all` for a full clear), and the browser's reads hand that header
  to `src/lib/portal/slotEvents.ts`, which marks that card expired, drops the pointer and clears both
  body caches at once. `GET /api/auth/portal/me` answers the server's own account state — `activeSlot`
  plus `validSlots` (every slot still holding a refresh token) — and `restoreSession` reconciles the
  saved cards against it on boot, reload and expiry recovery: a card whose slot has no cookie is pruned,
  the pointer is written from the server's answer, and a dead pointer with other live slots recovers by
  switching onto the first one instead of showing a sign-in form. A browser with no pointer at all but
  slot 0's unsuffixed cookies (a pre-switcher session) is adopted and re-pointed.
- **A switcher card is owned by its seller.** `GET /seller/stores` carries `sellerId` per shop
  (`SellerStoreSummary.sellerId`), and `recordActiveStore` / `recordSellerProfile` /
  `healActiveAccountCard` refuse a write whose seller does not match the card: a shop row naming
  another seller is ignored, and a card already stamped with another seller's id is removed rather than
  overwritten. `upsertAccount` drops an owner-less `shopName`/`sector` patch for the same reason, and
  `useActiveStore` filters the live shop list to the signed-in session's seller, so another account's
  shop can never become the console's scope or name its card.
- **Sign-in errors are user-friendly; the ref is developer-only.** `portalErrorMessage` never appends
  the `(ref: <uuid>)` request id: `invalid_credentials` (and the gateway's raw
  `invalid email or password`) read as `Invalid email or password.`, a `5xx` or a dead connection
  reads `Unable to sign in right now. Please try again.`, and `rate_limited` asks the user to wait a
  minute. The full verdict — `code`, `status`, `message` and `requestId` — goes to
  `console.error("[portal-login]", …)` via `logPortalError`, where the ref matches the gateway's own
  `X-Request-Id` log line.
- **Media** — `src/lib/media/productImages.ts` uploads through the gateway media registry to
  Cloudflare R2 and stores an `r2:<key>` reference, resolving it to the CDN origin at render.
  Without a configured gateway it falls back to a data URL for local development.
  An `r2:<key>` value is never a browser-loadable URL: every render site goes through
  `resolveImage`/`productImage` (falling back to the product emoji or an `ImageOff` icon), and the
  seller console reads (`/seller/products`, `/seller/pricing`, `/seller/inventory`) receive an
  already-resolved `imageUrl` with the raw `imageKey` kept for the edit round-trip.
- **Seller photos are locked to 1:1 and WebP** — a pick or drop in `ImageUploader`
  (`seller/products/new`, `seller/products/[id]/edit`) or the inline dish uploader
  (`app/seller/menus/page.client.tsx`) opens `src/components/media/SquareImageCropModal.tsx`
  first: a fixed 1:1 frame with pointer drag and a 1–3× zoom clamp (no aspect handles),
  drawn by the same geometry `squareCropFile` encodes, so the preview is the saved file.
  `src/lib/media/imageCompression.ts` writes WebP at quality 0.82, scaled to at most
  1024×1024 (JPEG on white only when the browser cannot encode WebP), and the real
  `width`/`height` ride along on `POST /media/upload`. The gateway stores those dimensions
  and answers `400 not_square` for a non-square `PRODUCT`/`MENU` asset (2 px rounding
  tolerance); `/media/confirm` re-checks the stored pair. Customer surfaces that show the
  result are 1:1 `cover`: Mart cards (grid and rail), the Mart detail hero, and the
  `90×90` search row thumbnail.

Bootstrap (`app/providers.tsx`) restores the session then hydrates. Copy
`client/web/platform/.env.example` to `.env.local` (gitignored — the real local value lives there;
`.env.example` is the committed template and must never be edited with a real origin):

```bash
NEXT_PUBLIC_GATEWAY_URL=        # e.g. http://localhost:8080 (server-side upstream)
NEXT_PUBLIC_MEDIA_CDN_BASE=     # optional R2 CDN origin (defaults to the gateway's /assets path)
NEXT_PUBLIC_TERMS_URL=          # optional Terms & Conditions link on /login (defaults to the landing page /terms)
NEXT_PUBLIC_PRIVACY_URL=        # optional Privacy Policy link on /login (defaults to the landing page /privacy)
```

`NEXT_PUBLIC_GATEWAY_URL` must be a bare `http(s)` origin with no path, credentials, query or
fragment; the portal's same-origin proxy appends endpoint paths. `gatewayBase()` rejects malformed
values, and `scripts/check-env.mjs` blocks them during builds. `NEXT_PUBLIC_*` is inlined by `next build`,
not read at request time: after changing it you must **rebuild/redeploy** the portal. The env guard warns
in dev and fails the build when `NEXT_PUBLIC_GATEWAY_URL` is unset, so a build can never ship with every
auth route returning `503 not_configured`.

**Transactional email (district-admin invites).** The gateway cannot open outbound SMTP on Render, so
it POSTs the invite facts to the portal's server-only route `app/api/internal/email/district-admin-invite`
(`src/lib/portal/invite-email.ts`), which sends the mail with **nodemailer**. The route fails closed
(`503 disabled` without `OTP_EMAIL_SECRET`, `503 smtp_unconfigured` without a complete SMTP
identity), authenticates the gateway with a constant-time compare of the `x-portal-email-key` header,
rate-limits per admin id, validates the recipient and only lets the invite link point at
`PORTAL_PUBLIC_URL`. Env (`client/web/platform/.env.example`): `SMTP_HOST`, `SMTP_PORT` (587),
`SMTP_SECURE` (false = STARTTLS), `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_SENDER`, `SMTP_REPLY_TO`,
`OTP_EMAIL_SECRET` (must equal the gateway's `PORTAL_INVITE_EMAIL_SECRET`), `PORTAL_PUBLIC_URL`.
The runtime also accepts the earlier `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` / `PORTAL_EMAIL_SECRET`
names, so an existing deployment keeps working after a rename. `OTP_STORE_DSN` is reserved for the
email-OTP store — no portal route reads it yet.
Unset SMTP keeps the copyable-link fallback: the response carries `inviteEmail.error` and the UI says
email is unavailable. Send from a domain with SPF + DKIM + DMARC and a plain-text + HTML body with a
listed postal address, or the message lands in spam.

## Portal auth (gateway-native)

The portal is the only auth mode. There is **no new IdP**: the gateway already owns
`RequireRole` and `admins.audit_logs`, so it also stores the credentials
(`admins.portal_users`, migrations `0032` + `0033` + `0034` + `0038`) and mints the tokens. Three roles are
issued: `SUPER_ADMIN` (seeded operationally, global), `DISTRICT_ADMIN` (a 3-letter district
`state_code`), and `SELLER` (a `seller_id`). The superadmin issues the scoped logins from
`/admin/super/credentials`; the token claims (`app_role`, `seller_id`, `state_code`) are
re-validated by `auth.PortalVerifier` on every request.

```
browser                        Next.js route handlers                 Go gateway
  |  POST /api/auth/portal/login   |                                      |
  |------------------------------->|  POST /auth/portal/login             |
  |                                |------------------------------------->| Argon2id verify + lockout
  |                                |<-------------------------------------| access JWT (15 m) + refresh (30 d)
  |  Set-Cookie faazio_pat/prt     |  (HttpOnly, Secure, SameSite=Lax)    |
  |<-------------------------------|                                      |
  |  GET /api/gateway/<path>       |  Authorization: Bearer <cookie>      |
  |------------------------------->|------------------------------------->| RequireRole + scope check
  |                                |  401 -> rotate refresh once, retry   |
```

- **Endpoints** (all gateway-native, see `docs/architecture/monolith-breakdown.md` §1):
  `POST /auth/portal/{login,refresh,logout}`, `GET /auth/portal/me`, `PUT /auth/portal/password`,
  `PUT /auth/portal/email`
  (any role), plus the superadmin credential surface
  `GET|POST /admin/portal-users`, `GET /admin/portal-users/trash`, `PUT /admin/portal-users/{id}`,
  `PUT /admin/portal-users/{id}/password`, `DELETE /admin/portal-users/{id}`,
  `POST /admin/portal-users/{id}/restore`. `PUT /auth/portal/password` also seals the holder's new
  password so `GET /admin/portal-users/{id}/password` can reveal it. Creating/resetting a scoped
  credential defaults to
  `must_change=true` (`forceChange:false` opts out) and revokes that user's refresh sessions; a
  superadmin is reset with the password active immediately (`must_change=false`). `DELETE` is a soft
  delete (`0128`): the row moves to the trash, stops authenticating, and is restorable for 7 days
  before the hourly purge removes it — the last active superadmin and the caller's own login are
  refused (`last_super_admin` / `self_delete`).
- **Unified district-admin creation (`/admin/super/district-admins`, `0036`; district-mandatory since `0065`; vertical scope `0130`; invite lifecycle `0131`)** — `POST /district-admins` is the
  single creator and **requires a district** (state-only scope is retired; `state_code` is derived from the district, never a fallback input). A shared slide-over (`src/components/admin/DistrictAdminDrawer.tsx`) is mounted on the roster page (any district) and on the district drill-down (district locked). `issueLogin:true` (default) mints the roster **and** the `DISTRICT_ADMIN` portal login in one atomic server call and returns both; three hand-over modes: **invite** (`inviteMode` — server mints a one-time link, the admin sets their own password at `/accept-invite/admin?token=…`), **temporary password** (shown once, `must_change` locked `true`), or **no login yet** (roster-only; one-click Issue login). Per-vertical scope (`martAccess`/`foodAccess`/`pharmaAccess`) is chosen in the same drawer. Duplicate **email** (portal-email/roster-email, case-normalized) is hard-blocked with role-specific `409` codes and the client mirrors the check pre-submit (red inline error, form kept). Duplicate **phone** (seller/roster, digit-normalized) is a **soft warning** — amber pre-submit hint + `201 warnings[]` after create; shared lines are allowed by policy, so it never blocks. Pending invites show a **New invite link** action that rotates the token (`POST /district-admins/{id}/resend-invite`) and copies the new link.
- **Cookie proxy** — `app/api/auth/portal/{login,refresh,me,logout,password,email}/route.ts` set the
  `faazio_pat` (access, 15 min) and `faazio_prt` (refresh, 30 d idle) HttpOnly/SameSite=Lax cookies;
  `app/api/gateway/[...path]/route.ts` injects the bearer server-side and rotates the refresh
  token on a 401. This is the XSS win: an injected script cannot read the token. A third,
  non-secret `faazio_remember` cookie records the login form's "Stay signed in" checkbox: absent or
  `1` → persistent 30-day refresh cookie; `0` → the refresh cookie is browser-session-only (shared
  PCs), and every rotation route (`me`/`refresh`/`gateway/[...path]`) preserves that choice.
- **Session lifetimes (GCP model, `0038`)** — refresh families behave like `accounts.google.com`
  sessions: a 15-minute access token, a **30-day sliding idle** (`refresh`/`me` rotate on every
  request that touches the gateway), a **hard 365-day absolute cap** set once at login and never
  extended (an abandoned family dies even when a thief keeps refreshing it), and a **30-second
  reuse grace** that makes a concurrent two-tab / gateway-proxy rotation idempotent instead of a
  "theft". `rotated_to_hash` links each rotation to its child, so a replayed token inside the grace
  window gets a fresh sibling pair (`PORTAL_REFRESH_GRACE`, response header `X-Refresh-Reused`),
  never a family nuke. True replay *outside* the window still revokes the family
  (`invalid_refresh_reuse`). Policy lives in `server/gateway/internal/portal/tokens.go`:

  | Lifetime | Value | Notes |
  |---|---|---|
  | Access | 15 min | HS256 JWT, `jti` denylisted on logout |
  | Idle (sliding) | 30 d | reset on every rotation |
  | Absolute (hard cap) | 365 d | fixed at login, never extended |
  | Reuse grace | 30 s | tunable 10–60 s; replay inside = idempotent, after = theft |
- **Transient vs terminal refresh** — `refreshTokens()` (in `src/lib/portal/server.ts`) classifies
  every refresh failure: only gateway `401`/`400` are `terminal` (the refresh really died → the
  route clears the cookies); network errors, timeouts (5 s AbortSignal), `5xx` and malformed
  bodies are `transient`. All three restore routes (`me`, `refresh`, `gateway/[...path]`)
  **keep the cookies on transient** and return `503`; they only `clearAuthCookies` on terminal.
  So one Cloudflare blip or gateway cold-start can never delete a still-valid session.
- **Client restore semantics** — `restorePortalSession()` returns `ok | transient | signed_out`.
  On a transient the client (a) does not clobber a live session, (b) shows a "Reconnecting…" gate
  (`RoleGate`, driven by the store's `sessionStatus`) instead of the login prompt, and (c) retries
  indefinitely with capped backoff (`providers.tsx`: 1 s / 3 s / 8 s, then every 30 s) — a transient
  outage never forces `signed-out`; only a terminal `signed_out` verdict does. Once signed in, boot
  hydration (`hydrateFromGateway()`) retries every 30 s until at least one slice lands.
  `src/lib/api/http.ts` also retries a single
  `503` request once after 1 s (throttled "Reconnecting…" toast) before throwing. `session` is
  still never persisted.
- **Single-flight rotation (P3.1)** — `refreshTokensSingleflight()` in `src/lib/portal/server.ts`
  coalesces every concurrent 401-triggered refresh onto ONE upstream `/auth/portal/refresh`, keyed
  by a 16-hex sha256 of the refresh cookie with a 10 s TTL (in-process map — no Valkey key, so the
  cache doc is untouched). Combined with the server's 30 s reuse grace this makes two tabs / a wide
  cold-start spawn genuinely idempotent.
- **Proactive keep-alive (P3.2)** — the client never waits for a 401: after login/me it arms a
  timer at ~80% of the access token's life (`armProactiveRefresh`, client-side single-flight),
  restores on tab `visibilitychange`/`focus` throttled to once a minute (`armVisibilityRefresh`),
  and re-arms after every rotation (transient failures retry at 30 s). The `expiresIn` floor is
  echoed by the `login`/`refresh`/`me` routes; nothing is persisted — the timer is in-memory only.
- **Auth guard + deep links (P3.3)** — `middleware.ts` (edge) redirects `/seller/*` and `/admin/*`
  with no `faazio_prt` (or future `__Host-faazio_prt`) cookie to `/login?next=<path>`. The login
  page validates `next` (internal path only, no open redirect; a target that resolves back to
  `/login` is rejected so signing in can never navigate to the form again), "Stay signed in" maps to
  `faazio_remember`/`remember`, and a forced password rotation stashes `next` in `sessionStorage`
  (`faazio.next`) so the deep link survives the `/security` round-trip. A live session never renders
  the form: the page holds its branded loading state and `router.replace`s to `next || homeFor(role)`
  (never `push`, so Back cannot return to the submitted form). On a genuinely dead session
  (`invalid_refresh`, `session_expired_*`, `invalid_refresh_reuse` from `/api/gateway`) `http.ts`
  redirects once to `/login?next=…` — authorization denials (wrong role, now `403`) never do.
- **First-login confinement** — the access token carries `must_change`. Until the password is
  rotated, the gateway refuses every path outside `/auth/portal/*` (`403 password_change_required`)
  and the shell redirects to `/security`, so a temporary password cannot reach the control plane.
  `SUPER_ADMIN` is exempt (the claim is never set for it): a superadmin password is always active,
  and any active superadmin can reset any role's password from `/admin/super/credentials`.
  A `DISTRICT_ADMIN` login minted by the unified creator always has `must_change=true` (locked —
  the temporary password is single-use by design).
- **Refresh rotation** — opaque `faazio_pr_*` tokens are stored only as SHA-256 hashes
  (`admins.portal_sessions`) with `ua_hash`/`ip_hash` one-way fingerprints, single-use-per-family
  with the reuse grace above. A rotation consumes the presented row (atomic `WHERE used_at IS
  NULL AND revoked_at IS NULL AND expires_at > now() AND absolute_expires_at > now()`) and inserts
  a child pinned to the same family + absolute cap; the idle timeout revokes **only that row**, so
  one lapsed device never logs the others out. `POST /auth/portal/logout` also denylists the access
  `jti` in Valkey until it expires.
- **Password policy** — Argon2id (t=3, m=64 MiB, p=1) with a 16-byte salt and the
  `PORTAL_PEPPER` HMAC; at most 4 derivations run concurrently per instance so a public
  login spray cannot exhaust container memory. Newly-issued scoped credentials start with
  `must_change=true`; the portal forces `/security`, which rotates the password and revokes every
  existing session. Seeded superadmins start with `must_change=false` (never confined) and may
  rotate voluntarily from `/security`. After `changePortalPassword` succeeds the page auto
  re-authenticates with the new password (`signIn`) and redirects to `homeFor(role)` — the session
  is replaced in one step instead of forcing a manual `/login` round-trip (fallback: sign-out →
  `/login`), and validation errors (`weak_password`, `invalid_current_password`) are surfaced.
- **Email change** — a signed-in seller **owner** rotates their own sign-in email from
  `/seller/settings` → Security (the UI today; `PUT /auth/portal/email` is also available to
  `SUPER_ADMIN` via the API, but `/security`, which is password-only, has no email form yet). A
  seller sub-user cannot change it (the roster owns the key; `403 email_change_not_allowed`). The
  endpoint is open to `SELLER` and `SUPER_ADMIN`; a
  roster-bound `DISTRICT_ADMIN` is refused (`403 email_change_not_allowed`) because the district
  roster deactivates the login by `lower(email)`. The endpoint re-verifies the **current password** (a
  stolen access token alone cannot move the login identity), rejects a duplicate
  (`409 email_taken`, the `lower(email)` unique index is the authority) and an unchanged address
  (`400 email_unchanged`), then updates `admins.portal_users` and **revokes every refresh session +
  denylists the presented `jti`** (the login identifier changed). The page then re-authenticates in
  place with the new email + the password just entered (`signIn` + `hydrateFromGateway`), so no
  zombie session is left behind; fallback: sign-out → `/login`. Audited as `PORTAL_EMAIL_CHANGE`.
  No new migration — the `email` column already exists. The approval provisioner is idempotent by
  `seller_id`, so a re-approval after an email change reuses the existing login instead of minting a
  second one on the old address.
- **Throttling** — per-IP (10/min) + per-email (5/min) Valkey counters (hashed keys) plus a
  durable 5-failure → 15-minute `locked_until`; failures return a generic
  `invalid_credentials` (no user enumeration). Cloudflare adds an edge WAF rule on
  `POST /auth/portal/*` (see the portal-auth runbook).
- **Secrets** — `PORTAL_JWT_SECRET` and `PORTAL_PEPPER` are Render env vars (never committed);
  provisioning/rotation/unlock steps live in `docs/RUNBOOKS/PORTAL_AUTH.md`.
- **Diagnostics** — `GET /api/auth/portal/status` is an unauthenticated, rate-limited probe that joins
  the two dashboards: it reports `portalEnabled` (build-time `NEXT_PUBLIC_GATEWAY_URL`),
  `gatewayBaseHost` (hostname only), `gatewayReachable` (`GET /health`) and `gatewayAuth`
  (`ok` | `portal_auth_unavailable` | `unreachable`, from a zero-credential `POST /auth/portal/login`
  dry-run). The login page calls it on mount and shows a pre-submit banner, so the three distinct
  `503` origins are distinguishable without DevTools. Every route echoes an `X-Request-Id` (propagated
  to the gateway as `X-Request-Id`), so one Worker log line correlates with the Render request log.
- **Error codes** — `src/lib/portal/auth.ts` preserves the gateway/route `code` on a `PortalError`.
  The login page renders code-specific copy: `not_configured` (build has no gateway URL),
  `gateway_unavailable` (gateway unreachable), `portal_auth_unavailable` (Render secret missing),
  `portal_unavailable` (credential tables/migration missing); `invalid_credentials` stays generic
  (no enumeration).

## Landing-page design system

The marketing landing page (`client/web/landingpage/`) keeps its own design
system in `src/styles.css` (Tailwind v4 `@theme inline`), deliberately stripped
to a **single brand accent**:

- **Brand accent** resolves to the Faazio Blue anchor `--brand-blue` (see
  `docs/UI_DESIGN_SYSTEM.md` §5) as `--brand` / `--primary`, plus a soft
  `--brand-soft` tint for subtle fills. The old
  per-sector accents (green CTA, food orange, pharma teal, donor amber) were
  removed; every section renders on the brand accent + neutrals.
- **Display type**: `Instrument Serif` for headings (`--font-display`);
  **body**: `Instrument Sans` (`--font-sans`); figures in `IBM Plex Mono`
  (`--font-mono`). All load via Google Fonts in `src/routes/__root.tsx`.
- **Theming**: the landing page resolves `auto` / `light` / `dark` exactly like
  the portal. `src/lib/theme.ts` holds the rule and the pre-paint script,
  `src/lib/hooks/useTheme.tsx` is the React binding mounted in
  `src/routes/__root.tsx`, and `src/components/theme-toggle.tsx` is the header
  control. It shares the `faazio.theme` storage key with the portal, so a
  visitor's choice carries across both surfaces. `npm run check:theme` guards
  the contract (14 checks).
- **Favicon**: `public/favicon.ico` *and* `public/favicon.svg` come from the same
  `scripts/generate-brand-icons.py` run as the portal (the SVG embeds the 64×64
  raster as base64), cache-bust `?v=5`, shared by the landing page and this
  portal.

## Verify

Run from `client/web/platform/`:

```bash
npm run ts:check   # tsc --noEmit
npm run build      # next build (must prerender all routes with no errors)
npm run lint       # eslint (prettier is `npm run format`, not a lint error)
npm test           # vitest run (logic tests, e.g. src/lib/api/__tests__/createProduct.test.ts)
```

## Deployment (Cloudflare Workers)

The portal is a standard Next.js App Router app deployed to **Cloudflare Workers** with
`@opennextjs/cloudflare` (worker `faazio-portal`). GitHub Actions
(`.github/workflows/deploy-portal.yml`) ships **only the build that passed `Verify` on `main`**: it is
triggered by `Verify` completing on `main` (`workflow_run`, conclusion `success`) and skips unless
that commit touched `client/web/platform/**` (manual `workflow_dispatch` ships directly). GitHub
Actions does the build — `npm run build:worker` (`opennextjs-cloudflare build`) — and
`npm run deploy:worker` (`opennextjs-cloudflare deploy -- --keep-vars`) uploads that build output
(`.open-next`) to the Worker. Cloudflare never builds the app, so no Workers Builds quota is consumed;
CI runs Node 22 (`engines.node >=22.19.0`, matching Wrangler's minimum).
The workflow needs repository secrets `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` (Edit
Cloudflare Workers), and `app.faazio.com` is attached as the Worker's custom domain. No custom
server or separate output bundle is required.

Readiness config that ships with the app:

- **`wrangler.jsonc`** — Worker `faazio-portal`, entry `.open-next/worker.js`, assets binding
  `ASSETS` → `.open-next/assets`, self service binding `WORKER_SELF_REFERENCE`, compatibility flags
  `nodejs_compat` + `global_fetch_strictly_public`, observability enabled.
- **`open-next.config.ts`** — static-assets incremental cache with cache interception; the portal has
  no ISR and needs no R2/D1/Durable Object cache.
- **`next.config.ts`** — security headers on every route (`X-Content-Type-Options`,
  `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`), `images.unoptimized`,
  redirects, and `initOpenNextCloudflareForDev()` for local `next dev`.
- **`public/_headers`** — same security headers for static assets plus
  `Cache-Control: public, max-age=31536000, immutable` for `/_next/static/*`.
- **`public/robots.txt`** — `Disallow: /`; the console is private and every route
  also carries `metadata.robots: { index: false, follow: false }`.
- **Brand assets** — `src/components/brand/FaazioWordmark.tsx` exports
  `FaazioWordmark` (the vector letterforms, copied verbatim from the landing
  page `client/web/landingpage/src/components/faazio-logo.tsx`) for the
  header/sidebar/login lockups (wordmark-only — no tile in the console chrome).
  The placeholders they replaced: `app/page.client.tsx` (the raw `F` tile),
  `SellerShell`, `AdminShell` and the login screen all show the wordmark alone
  (the collapsed seller/admin rail shows no brand mark). `public/` carries the
  generated icon set — `favicon.svg` (64×64 raster in an SVG wrapper),
  `favicon.ico` (multi-size 16/32/48),
  `favicon-16x16`/`favicon-32x32`,
  `apple-touch-icon.png` (opaque full-bleed), `android-chrome-192x192`
  (`any`) / `android-chrome-512x512` (full-bleed, maskable-safe) — wired via
  `app/layout.tsx` `metadata.icons` (cache-bust `?v=5` for the ico/svg,
  `?v=4` for the PNGs) + `metadata.manifest` (`/site.webmanifest`), plus
  `viewport.themeColor` (the brand accent — see `docs/UI_DESIGN_SYSTEM.md` §5).
  The whole raster set is generated by `scripts/generate-brand-icons.py`
  (dev-only, python3 + Pillow) from the transparent `Fa` mark at
  `client/mobile/src/assets/adaptive-icon.png`, filled white on the
  `#1627E9 → #2F80ED → #2A9FD6` tile; it writes both this portal's `public/`
  and the landing page's `public/` in one run. `src/styles.css` provides the
  `.brand-wordmark` sizing token (20px for 14px chrome).

No secrets are baked into the build: `NEXT_PUBLIC_*` values are read at build time and inlined into
the Worker bundle, so a build with them unset renders in seed mode. Set them as GitHub Actions
repository variables (`vars.NEXT_PUBLIC_*`, listed in `docs/RUNBOOKS/RELEASE.md` → "Portal env
vars"); the workflow falls back to `NEXT_PUBLIC_GATEWAY_URL=https://api.faazio.com`.

Set `NEXT_PUBLIC_GATEWAY_URL` to the gateway origin. The route handlers run on the Worker's Node
runtime (`nodejs_compat`) and call the gateway server-side, so the gateway's `ALLOWED_ORIGINS` can
stay exact (the browser only ever talks to the portal origin). The invite-mailer env (`SMTP_*`,
`OTP_EMAIL_SECRET`, `PORTAL_PUBLIC_URL`) are Cloudflare Worker runtime secrets/vars
(`npx wrangler secret put <NAME>`), read at request time — the key-by-key table is in
`docs/RUNBOOKS/RELEASE.md` → "Portal env vars". The gateway still needs `PORTAL_JWT_SECRET` +
`PORTAL_PEPPER` and migrations `0032` + `0033` + `0034` + `0038` applied before the first login
(deploy order in `docs/RUNBOOKS/PORTAL_AUTH.md`).
## Freshness and new deployments

The portal never asks the user to reload. Two mechanisms keep a long-lived tab (the seller app's
WebView is never closed) current:

- **Data.** `src/lib/api/freshness.ts` is a small bus with two signals: a gateway write
  (`notifyPortalWrite`, fired from `http.ts` after every successful POST/PUT/PATCH/DELETE) and a
  resume (`notifyPortalResume`, fired on `visibilitychange`→visible, window focus, `online`, and the
  native shell's `window.__faazioResume`). `PortalAutoRefresh` (`src/lib/api/revalidate.ts`, mounted
  in `app/providers.tsx`) re-runs the one hydration pass shortly after a write — single-flight,
  debounced 700 ms, at most once per 8 s — so every store-backed slice re-reads. Every live read in
  `src/lib/api/hooks.ts` also carries `usePortalDataVersion()` in its effect deps, so boards that
  fetch their own page (products/pricing, orders, inquiries, seller roster, fee requests,
  notifications, districts, GST, trash) re-fetch on the same signals. Reads are uncached above
  (seller/admin reads bypass Valkey), so a refetch shows the write immediately.
- **Builds.** `next.config.ts` inlines a build id (`NEXT_PUBLIC_PORTAL_BUILD`, defaulting to the
  commit SHA, else a build stamp). `GET /api/version` (`app/api/version/route.ts`, `force-dynamic`,
  `no-store`) reports the id of the deployment that is live. `useDeploymentWatch`
  (`src/lib/portal/appVersion.ts`) polls it every 60 s and on each resume; a mismatch reloads
  automatically when the tab is hidden or no form control is focused, and otherwise offers a
  "A new version is available — Reload" toast so a half-filled form is never discarded. One
  automatic reload per deployment id (sessionStorage guard), so a persistent mismatch cannot loop.

A checkout with no build stamp (`local-*`) still works: the id matches on both sides, and
`/api/version` is simply never compared against a real deployment.
