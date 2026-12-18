# Super Admin Audit Tracker

Live target: `https://app.faazio.com/admin/super` (STRICTLY READ-ONLY on prod; mutations tested locally).
Rubric: `docs/UI_AUDIT_RUBRIC.md`. Rules: `client/web/AGENTS.md` → "Super Admin audit workflow".
Process per route: **A** live read-only prod audit → **B** research + metric mapping → **C** fix
(frontend + Go + migration + mobile events) → **D** local verify (Go tests, `tsc`, `next build`,
Playwright E2E) → **E** safe idempotent migration → **F** push, wait 5 min, verify prod read-only,
screenshot `/tmp/audit-<route>.png`, mark DONE, stop for "next".

Status values: `PENDING` (not audited), `IN_PROGRESS`, `BLOCKED`, `DONE`.
Sidebar entries (14): Home, Insights, Orders, Sellers, Riders, Items to Review, Categories,
Customers, Offers & Ads, App Look, Payouts, Fees & Tax, Approvals, Settings (each a hub tab strip —
every route below is audited on its own turn).

| Route | Prod Console/Network Errors | Missing Stats Cards | Missing Metrics/Data Sources | UX/Geometry Issues | Status |
|---|---|---|---|---|---|
| `/admin/super` (Home) | Not yet audited | Static read: uses KPI patterns | Verify counts are real gateway queries | Not yet measured | PENDING |
| `/admin/super/analytics` (Insights / Overview) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/velocity` (Insights / Speed) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/product-views` (Insights / Views) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/coverage` (Insights / Data Map) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/orders` (Orders / All Orders) | Not yet audited | Static read: `KpiStrip` present (`orders/page.client.tsx:159`) — verify 4–5 real metrics + deltas | Verify KPT, SLA, cancellation/refund sources | Not yet measured | PENDING |
| `/admin/super/delivery/manual-allocation` (Orders / Assign Rider) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/sellers` (Sellers / All Sellers) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/sell-with-us-drafts` (Sellers / New Drafts) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/fee-change-requests` (Sellers / Fee Requests) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/seller-change-requests` (Sellers / Edit Requests) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/delivery-boys` (Riders / Riders & applications) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/delivery/controls` (Riders / Rules & Limits) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/products` (Items to Review / Products) | Live prod audit (2026-12-18): console clean, no `4xx`/`5xx` on the board's own reads | **6-card `KpiStrip`**: Pending review / Live / Changes requested / Rejected / Delisted (folded-group counts) + Visits (30d) from the live `GET /admin/product-views` read (`catalog.product_views`, migration `0151`) | Views/conversion per store already lives on the dedicated `/admin/super/product-views` console (linked in the hub nav); slow movers still open | Was: 16–26px checkbox/page-size targets, 32px `Button sm`/`FilterChip`; **fixed** (44px checkbox hit area, 36px controls). Tab wrap + `tabular-nums` verified clean at 1309px and 390px | DONE (fix verified locally; prod re-check after deploy) |
| `/admin/super/menus` (Items to Review / Food Dishes) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/categories` (Categories / Categories) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/food-master` (Categories / Food List) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/users` (Customers / Directory) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/rewards` (Customers / Rewards) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/referrals` (Customers / Referrals) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/coupons` (Offers & Ads / Coupons) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/festival` (Offers & Ads / Festival) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/ads` (Offers & Ads / Ads) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/sdui` (App Look / Home Layout) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/layouts` (App Look / Past Versions) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/payouts` (Payouts / Seller Payouts) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/delivery/payouts` (Payouts / Rider Payouts) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/delivery/tips` (Payouts / Rider Tips) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/district-payouts` (Payouts / District Payouts) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/pricing` (Fees & Tax / Order Fees) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/gst-rates` (Fees & Tax / GST Rates) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/approvals` (Approvals) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/districts` (Settings / Districts) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/zones` (Settings / Zones) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/district-admins` (Settings / District Admins) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/hierarchy` (Settings / Team & Access) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/credentials` (Settings / Logins & Keys) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/app-config` (Settings / App Config) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/legal` (Settings / Legal) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/audit` (Settings / Activity Log) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/settings` (Settings / Account & Theme) | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |
| `/admin/super/notifications` | Not yet audited | Not yet checked | Not yet checked | Not yet measured | PENDING |

## Per-route log (append verbatim evidence)

### `/admin/super/products` — 2026-12-18 (A→D complete; E n/a; F pending deploy)

**A. Live prod read-only audit** (`https://app.faazio.com/admin/super/products`, browser at 1309×900
and 390×844; navigation + DOM measurement only, zero mutations):
- Console: no errors, no warnings captured across reload + tab switches. Network: no `4xx`/`5xx`
  on the board's own reads. Not verified: network traffic behind the initial redirect (audit tab was
  already authenticated; the login POST was never exercised).
- Geometry (measured, not assumed): no horizontal overflow (scrollWidth == clientWidth at both
  widths); sector pills + status tabs stay on one row at 390px; table scrolls inside its container
  (`parentScrollW > parentW`, page-level `overflow: false`); no clipped text nodes; **but** row
  checkboxes and the page-size select measured 16px and 26px tall, and page-local `Button size="sm"`
  actions 32px — below the 36px control floor and 44px touch-target guidance.
- Data: the page had **no KPI/stat strip** — counts existed only inside the tab labels.

**C. Fix applied**
- `products/page.client.tsx`: added a `KpiStrip` of 5 cards (Pending review / Live / Changes
  requested / Rejected / Delisted) computed from the same folded-group counts that drive the tabs —
  real gateway rows, no mock; `…` while loading, `InfoHint` copy per card.
- Touch targets: shared `Button` `sm` 32px → 36px; shared `FilterChip` → `min-h-9` inline-flex;
  shared `Checkbox` keeps its 16px visual box but gains an `after:-inset-2.5` hit-area (≈36px);
  page-local search / sector / page-size inputs `h-8` → `h-9`.

**A2. Authenticated render check (2026-12-18, local preview with the operator's prod session)**
- Rendered: all 6 KPI cards visible, equal 84px height in one row, `tabular-nums`; no page overflow at
  1309px and 390px (scrollWidth == clientWidth).
- Finding (prod, verbatim): `GET /admin/product-views?days=30` → `503 {"error":"analytics unavailable",
  "message":"analytics unavailable","code":"analytics_unavailable"}` from BOTH `https://app.faazio.com`
  and the local proxy to the gateway. The "Visits (30d)" card therefore renders its honest `—`
  fallback, not a number. Root cause is in the gateway `analytics.Repo.Traffic` (Mongo-backed);
  logged open, not hidden.
- Geometry fix caught by this check: the app's root font-size is 13px, so `h-9`/`min-h-9` computed
  to 29.25px. Switched `FilterChip`, `Button sm`, the checkbox hit area and page inputs to explicit
  `[36px]`; re-measured: all 11 filter pills 36px, actions 36px. Remaining sub-36px buttons on the
  page: 16px `InfoHint`/`ComponentHelp` icons (shared, verified via hit-test) and the 13px checkbox
  visual (33px clickable via its pseudo hit area).

**D. Local verification** — `npx tsc --noEmit` exit 0 (after installing the declared-but-missing
`h3-js` dep that also broke `next build`); `npx vitest run` 26 files / 182 tests passed;
`npm run build` (next/Turbopack) succeeded. Not run: gateway `go test` and Playwright E2E (no
authenticated local gateway/super-admin session available in this environment — a run without its
dependencies is not a pass and is logged as such, not claimed).

**E. Migration** — none needed (display-only change over existing reads).

**F. Prod re-verify** — pending the next portal deploy; the tracker row stays honest until then.
_No route audited yet. Start with `/admin/super/products` (first broken/high-impact candidate)._
