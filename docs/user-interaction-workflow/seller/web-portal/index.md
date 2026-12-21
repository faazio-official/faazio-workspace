# Seller web portal — domain index

**Status:** Partial (real hydration loading; ~15 pages still on pre-frame shells)
**App:** `client/web/platform` (Next.js App Router)
**Routes:** `/seller/*` (seller console), `/admin/district/*`, `/admin/super/*`
**Trigger:** Browser login at `/login`, or the seller app WebView.

## Flows

| Flow | Doc |
|---|---|
| Portal auth + seller console shell | [seller-console.md](./seller-console.md) |
| Seller products list (+ scroll-to-reload) | [products.md](./products.md) |
| Product-first festival offers (Mart/Pharmacy) | [../catalog/offers.md](../catalog/offers.md) |
| Restaurant dish creation + publish (section → leaf sub-category, photo, Publish/Draft) | [menu-creation.md](./menu-creation.md) |
| Dish add-ons (create, link, review) | [addons.md](./addons.md) |
| Seller self-serve ads — prepaid CPC 3-step wizard + campaign board (`/seller/ads`) | [ads.md](./ads.md) |
| Super Admin self-serve ads — rate card + wallets + campaigns (`/admin/super/ads`) | [super-admin-ads.md](./super-admin-ads.md) |
| Shop page ads (`STORE_TOP`) — **RETIRED** (banners are super-admin SDUI now) | [shop-page-ads.md](./shop-page-ads.md) |
| Super admin banner authoring (one poster per surface: Home / Mart / Food / Pharma) — in App layout | [super-admin-home-layout.md](./super-admin-home-layout.md) |
| Seller notifications inbox | [notifications.md](./notifications.md) |
| Seller shop status (open/closed, reason) + rush mode | [seller-status.md](./seller-status.md) |
| Seller reviews + complaints + reply | [reviews.md](./reviews.md) |
| Super Admin stale-order alerts + manual immediate allocation (bell, chime, ack; `immediate` allocation) | [super-admin-order-alerts.md](./super-admin-order-alerts.md) |
| Alert permission recovery + FCM token registration (browser 3-state + Android seller shell `window.FaazioShell`) | [notifications.md](./notifications.md#alert-permission--fcm-recovery) |
| Seller settings (profile, bank, notifications, sub-users, security) | [settings.md](./settings.md) |
| Seller change requests — bank account, cash on delivery, shop details → Super Admin review | [change-requests.md](./change-requests.md) |
| Seller ledger + product visits + payout cycle + per-store customer visibility (superadmin View → ledger, daily visits, settings) | [seller-insights.md](./seller-insights.md) |
| Platform-fee request history (read-only; sellers can no longer file one) | [fee-change-requests.md](./fee-change-requests.md) |
| Team invite acceptance | [accept-invite.md](./accept-invite.md) |
| District admins (roster, vertical scope, invite hand-over) | [district-admin-roster.md](./district-admin-roster.md) |
| Rider controls — health, blocks, blackmarks, incentive rules (`/admin/*/delivery/controls`) | [rider-controls.md](./rider-controls.md) |
| District admin invite acceptance (set own password) | [district-admin-invite-accept.md](./district-admin-invite-accept.md) |
| Super admin delegated hierarchy (sub-admins, capability matrix, scope, expiry, limits, history) | [super-admin-hierarchy.md](./super-admin-hierarchy.md) |
| District admin team (district sub-admins) | [district-admin-team.md](./district-admin-team.md) |
| Super admin approvals queue (maker–checker for over-limit actions) | [super-admin-approvals.md](./super-admin-approvals.md) |
| Super admin category taxonomy + mandatory GST + inline sub-categories + header labels / main app header + 7-day trash (soft delete, restore, bulk delete forever) | [super-admin-categories.md](./super-admin-categories.md) |
| Super admin platform settings (TCS %, FaazioCoins, SLA) + embedded account security + appearance | [super-admin-settings.md](./super-admin-settings.md) |
| Super admin GST rate slab master | [super-admin-gst-rates.md](./super-admin-gst-rates.md) |
| Super admin FOOD master data (atomic cuisine taxonomy, carousel map, store rules, sample dishes) | [super-admin-food-master.md](./super-admin-food-master.md) |
| Super admin district coverage (district master CRUD) | [super-admin-district-coverage.md](./super-admin-district-coverage.md) |
| Super admin global catalog + seller product requests | [super-admin-products.md](./super-admin-products.md) |
| Super admin notifications inbox + outbox (product review alerts) | [super-admin-notifications.md](./super-admin-notifications.md) |
| Super admin all orders (customer delivery lookup) | [super-admin-orders.md](./super-admin-orders.md) |
| Super admin users directory (find a customer by phone) | [super-admin-users.md](./super-admin-users.md) |
| Super admin seller credential hand-over (approve → share login) | [credential-handover.md](./credential-handover.md) |
| Super admin Accountings — FILING/INTERNAL basis, adjustments, consistency, exports (`/admin/super/accountings`) | [accountings.md](./accountings.md) |

## Route groups

| Group | Routes |
|---|---|
| Seller console | `/seller` → `/seller/orders`, `products`, `products/new`, `products/[id]/edit`, `inventory`, `menus`, `pricing`, `orders`, `orders/[id]`, `order-history`, `prescriptions`, `payments`, `offers`, `promotions` (→ offers), `ads`, `analytics`, `stores`, `fee-history`, `reviews`, `settings`, `support`, `notifications`, `onboarding`, `outlet-info`, `restaurant-status`, `rush-hour`, `explore` |
| District admin | `/admin/district` + analytics, addons/queue, audit, blood, content, coupons, customers, delivery-boys, delivery/manual-allocation, delivery/payouts, fee-change-requests, festival, orders, pricing-audit, products, products/queue, sellers, sellers/[id], settings, support |
| Super admin | `/admin/super` + ads, analytics, app-config, audit, categories, food-master, coupons, coverage, credentials, delivery-boys, delivery/payouts, district-admins, districts, districts/[code], fee-change-requests, seller-change-requests, festival, gst-rates, orders, orders/[id], payouts, products, rewards, sdui, sellers, settings, users, zones (+ `?tab=dispatch` manual allocation) |

## State

- `usePortalStore` (client store) + HttpOnly cookies (tokens never exposed to JS).
- `src/lib/portal/auth.ts` — login/restore/refresh/logout/password/email.
- `src/lib/portal/server.ts` — cookie contract and refresh singleflight.
- `src/lib/api/*` hooks (all seller state is server-backed; there is no client-only seller store).

## Data path

- All reads/writes go through `src/lib/api/*` → same-origin `/api/gateway/[...path]`.
- Auth: `/api/auth/portal/login|refresh|logout|me|status`, HttpOnly cookies (`faazio_pat`,
  `faazio_prt`), 15 min access / 30 d refresh.
- No Server Actions; no bundled demo rows.

## Success / error / empty

- **Success:** role home / console page renders live gateway data.
- **Loading:** real `usePortalLoading()` (first gateway hydration) — no fabricated latency. While
  `restoreSession()` is in flight (`sessionStatus === "unknown"`) `/login` and `RoleGate` show a
  branded skeleton instead of the form / "Sign in to continue", so a signed-in refresh never flashes
  unauthenticated UI.
- **Error:** `not_configured` / `gateway_unreachable` / `portal_auth_unavailable` diagnostics; `401`
  bounces to `/login`. Toast-only actions report success without a gateway write (see Known gaps).
- **Empty:** honest empty states; no fixtures.

## Known gaps

- Support tickets, shop status, rush mode, review replies and order fulfilment are gateway writes.
  Remaining gaps: toast-only admin actions, manual invite-link delivery (no email provider),
  `lowStock`/`campaigns` having no event producer yet, and district-admin vertical-scope flags
  stored but not yet enforced by gateway authorization. See
  [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Linked docs

- `docs/architecture/web-portal.md`
- `docs/RUNBOOKS/PORTAL_AUTH.md`
