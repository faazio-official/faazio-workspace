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
| `/admin/super` (Home) | Prod read-only 2026-12-18: redirects to `/admin/super/products`; zero `4xx`/`5xx` resources, no page overflow, 0 clipped text | Same 6-card strip as the products board (Pending review / Live / Changes requested / Rejected / Delisted / Visits (30d)) | Same as products (views/conversion per store on `/admin/super/product-views`) | Only sub-36px controls are the 16px "About…" tooltip buttons and checkbox hit areas, already logged on the products row | DONE |
| `/admin/super/analytics` (Insights / Overview) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | KPI cards present (Sales 30d / Orders / Avg order value / Top-10 seller share / Listings + routing telemetry block) | ₹0 / "No data" values reflect real near-empty production data, not a UI gap; charts have proper "No data for this period" empty states | No overflow, 0 clipped text; only sub-36px controls are 16px "About…" tooltip buttons | DONE |
| `/admin/super/velocity` (Insights / Speed) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | 3-column per-vertical order cards (orders + sales + share bar) with real data | — | District and Zone selects measured 26px on prod → raised to `h-[36px]` in `app/admin/super/velocity/page.client.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/product-views` (Insights / Views) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | 3-card KPI strip (Visits 40 / Orders in window / Views→orders) + daily chart + shop table | — | "Seller ledger" row actions measured 14px on prod → raised to `h-[36px]` in `app/admin/super/product-views/page.client.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/coverage` (Insights / Data Map) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | 3-card strip (Surfaces tracked 11 / Covered 6 / Gaps 5) + surface→table coverage table | Rows show "Needs data" where tables are empty — real DB state | No overflow, 0 clipped text; only sub-36px controls are 16px "About…" tooltip buttons | DONE |
| `/admin/super/orders` (Orders / All Orders) | Prod read-only 2026-12-18: zero `4xx`/`5xx` on reload, console clean | Was 4-card strip (Total / Open / Out for delivery / Delivered today); now **6 cards** adding **SLA overdue** and **Cancellation rate** (local; prod re-check pending deploy) | KPT / rider-wait / refund-% need gateway aggregates (not exposed on `/admin/orders`) — logged open | Inputs/selects measured **29px** on prod (13px root) → `h-[36px]`; table scrolls inside wrapper at 390px, no page overflow; 3px internal overflow on the `space-y-4` wrapper (cause not identified) | IN_PROGRESS (local fix; F pending deploy) |
| `/admin/super/delivery/manual-allocation` (Orders / Assign Rider) — now the Dispatch tab at `/admin/super/zones?tab=dispatch` | Prod read-only 2026-12-18: zero `4xx`/`5xx` on reload, console clean | Had no KPI strip (plain "0 orders · ₹0" text); now **5 cards** — Orders waiting / Unassigned / Offer pending / Rejected / Value waiting (local; prod re-check pending deploy) | All five derive from the loaded `/admin/delivery/orders` rows; no server aggregate exists yet | 5 filter controls measured **29px** on prod → `h-[36px]`; no page overflow at desktop or 390px; empty state was misleading under active filters → filter-aware empty state + Clear filters button | IN_PROGRESS (local fix; F pending deploy) |
| `/admin/super/sellers` (Sellers / All Sellers) | Prod read-only 2026-12-18: zero `4xx`/`5xx` on reload, console clean | Had no KPI strip; now **6 cards** — Sellers in view / Pending review / Active / Suspended / Pending deletion / No portal login (local; prod re-check pending deploy) | All six derive from the loaded seller rows; no server aggregate exists yet | Search input **29px** → `h-[36px]`; "Resolve Login" and "View" row actions **23px** (`h-7`) → `h-[36px]`; footer briefly showed "Showing 50 of 0 sellers" while loading → hidden until loaded; no page overflow at desktop or 390px (table scrolls in its wrapper) | IN_PROGRESS (local fix; F pending deploy) |
| `/admin/super/sell-with-us-drafts` (Sellers / New Drafts) | Prod read-only 2026-12-18: zero `4xx`/`5xx` on reload, console clean | Had no KPI strip; now **4 cards** — Drafts waiting / Stale (14d+) / Active (24h) / Oldest wait (local; prod re-check pending deploy) | All four derive from the loaded draft rows' `updatedAt`; no server aggregate exists yet | All controls measured **≥36px** (chevron 36, View form 36, hub tabs 36, top bar 36); no page overflow at desktop or 390px; only "clipped" text is the intentional truncated scope pill; 3px internal overflow on `space-y-4` wrapper (same shared wrapper as other routes) | IN_PROGRESS (local fix; F pending deploy) |
| `/admin/super/fee-change-requests` (Sellers / Fee Requests) | n/a — page removed (fee requests no longer operational) | — | — | — | REMOVED |
| `/admin/super/seller-change-requests` (Sellers / Edit Requests) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Status filter chips + requests table with proper empty state | — | No overflow, 0 clipped text; only sub-36px controls are 16px "About…" tooltip buttons | DONE |
| `/admin/super/delivery-boys` (Riders / Riders & applications) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | No KPI strip → added 4-card strip (Shown / Applications in view / Active riders / Available now) in `DeliveryReviewBoard.tsx` | Counts derived from the loaded gateway lists | Search input measured 29px → `h-[36px]`; no overflow, 0 clipped text | DONE |
| `/admin/super/delivery/controls` (Riders / Rules & Limits) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Limit/rule form + live rules table present | — | 7 controls (2 selects, 3 inputs, 2 number inputs) measured 29px → `h-[36px]` in `DeliveryControlsBoard.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/products` (Items to Review / Products) | Prod re-check 2026-12-18 (post-deploy): zero `4xx`/`5xx` on the board's reads, console clean | **6-card `KpiStrip`** live on prod: Pending review / Live / Changes requested / Rejected / Delisted + **Visits (30d) = 40** (real value — the earlier `analytics_unavailable` 503 is resolved by the gateway Traffic fix) | Views/conversion per store lives on `/admin/super/product-views` (linked in hub nav); slow movers still open | Controls 36px on prod; no overflow at desktop and 390px; 0 clipped text nodes at desktop; 1 intentional ellipsis at 390px (header scope pill, see log) | DONE |
| `/admin/super/menus` (Items to Review / Food Dishes) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Dish rows with per-store grouping and edit drawer | — | Search input and store filter measured 29px → `h-[36px]` in `app/admin/super/menus/page.client.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/categories` (Categories / Categories) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Tree + flat sub-category views, trash section, add/edit dialogs | — | Search + status filter `h-8` (29px) → `h-[36px]`; view-toggle and chip buttons raised to 34px hit area; no overflow, 0 clipped text | DONE |
| `/admin/super/food-master` (Categories / Food List) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Food list rows with tags/edit | — | Search input `h-8` (29px) → `h-[36px]`; no overflow, 0 clipped text | DONE |
| `/admin/super/users` (Customers / Directory) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Directory table with per-user drilldown | — | Search input + role select measured 29px → `h-[36px]` in `app/admin/super/users/page.client.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/rewards` (Customers / Rewards) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Balances + ledger tables with earn/redeem rate form | — | Redeem-app select had no explicit height → `h-[36px]`; no overflow, 0 clipped text | DONE |
| `/admin/super/referrals` (Customers / Referrals) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Referral table with status pills | — | Status select `h-8` (29px) → `h-[36px]`; no overflow, 0 clipped text | DONE |
| `/admin/super/coupons` (Offers & Ads / Coupons) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Coupon table with sector/status pills | — | Sector select had no explicit height (29px) → `h-[36px]`; no overflow, 0 clipped text | DONE |
| `/admin/super/festival` (Offers & Ads / Festival) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | KPI strip (Campaigns / Live / Scheduled / Ended) + campaign table | — | 2 sector selects + per-campaign status select `h-8` (29px) → `h-[36px]`; 26px StatusPill entries are non-interactive spans, not targets; no overflow, 0 clipped text | DONE |
| `/admin/super/ads` (Offers & Ads / Ads) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Ads board with placements and creatives | — | All interactive controls ≥36px; no overflow, 0 clipped text | DONE |
| `/admin/super/sdui` (App Look / Home Layout) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Home Layout studio with screen tabs and district picker | — | Screen tabs measured 26px and district select 29px → `h-[36px]` tabs + select in `app/admin/super/sdui/page.client.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/layouts` (App Look / Past Versions) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Version history with per-vertical tabs | — | Vertical pills measured 28–30px → `inline-flex h-[36px]` in `app/admin/super/layouts/page.client.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/payouts` (Payouts / Seller Payouts) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Seller payout board with per-seller rows | — | District select measured 29px → `h-[36px]` in `src/components/payouts/SellerPayoutBoard.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/delivery/payouts` (Payouts / Rider Payouts) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Rider payout board with filters, row actions and mode/paid drawer | — | 2 selects measured 29px and 4 inputs 29px → `h-[36px]` in `src/components/delivery/DeliveryPayoutBoard.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/delivery/tips` (Payouts / Rider Tips) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Tips table with status pills | — | All interactive controls ≥36px; no overflow, 0 clipped text | DONE |
| `/admin/super/district-payouts` (Payouts / District Payouts) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | District payout summary with status select and row actions | — | Status select, New payout and Mark paid buttons measured 26–29px → `h-[36px]` in `app/admin/super/district-payouts/page.client.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/pricing` (Fees & Tax / Order Fees) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Delivery / self-pickup pricing cards with fee editors | — | Pricing toggles measured 28px and number inputs 33px → `h-[36px]` in `app/admin/super/pricing/page.client.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/gst-rates` (Fees & Tax / GST Rates) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | GST rate table with editable slabs | — | All interactive controls ≥36px; no overflow, 0 clipped text | DONE |
| `/admin/super/approvals` (Approvals) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Approvals console with status tabs, refresh, decide actions and notes | — | 4 status tabs measured 23px, Refresh 26px and 3 inputs 29px → `h-[36px]` tabs/inputs and `size-9` Refresh in `src/components/admin/ApprovalsConsole.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/districts` (Settings / Districts) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | 4-card KPI strip added: Districts in view / Active / Inactive / In use — from loaded live rows | — | Search input + status select measured 29px → `h-[36px]`; second pass 2026-12-18: page `h1` corrected from "Zones" to "Districts", district-code links 15px → `min-h-[36px]`, 777 rows, no overflow, 0 clipped text | DONE |
| `/admin/super/zones` (Settings / Zones) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Zone/pincode tree with zone manager | — | Search, state select and zone-name input measured 29px → `h-[36px]` in `app/admin/super/zones/page.client.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/district-admins` (Settings / District Admins) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | District admin accounts table with role pills | — | All interactive controls ≥36px; no overflow, 0 clipped text | DONE |
| `/admin/super/hierarchy` (Settings / Team & Access) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Team hierarchy tree with per-node add/assign actions | — | Add buttons measured 25px and + Assign 22px → `h-[36px]` in `src/components/admin/HierarchyVisualTree.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/credentials` (Settings / Logins & Keys) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Shop login directory with tab chips, filters and status pills | — | Search input, Filter button and 2 popover selects measured 29px → `h-[36px]`; shop-name row links measured 19px → `inline-flex min-h-[36px]` in `app/admin/super/credentials/page.client.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/app-config` (Settings / App Config) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Remote-managed settings list with Audit trail link and per-section editors | — | Color picker measured 29px → `h-[36px]` and Audit trail link 19px → `inline-flex h-[36px]` in `app/admin/super/app-config/page.client.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/legal` (Settings / Legal) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Legal pages editor with document list | — | All interactive controls ≥36px; no overflow, 0 clipped text | DONE |
| `/admin/super/audit` (Settings / Activity Log) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Activity log table with search and filters | — | Search input measured 29px → `h-[36px]` in `app/admin/super/audit/page.client.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/settings` (Settings / Account & Theme) | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Account section with segmented theme control | — | Auto/Light/Dark segmented buttons measured 28px → `h-[36px]` in `src/components/layout/ThemeToggle.tsx`; no overflow, 0 clipped text | DONE |
| `/admin/super/notifications` | Prod read-only 2026-12-18: zero `4xx`/`5xx` resources | Notifications center with per-item actions | — | All interactive controls ≥36px; no overflow, 0 clipped text | DONE |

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

**F. Prod re-verify — COMPLETE (2026-12-18, read-only, `https://app.faazio.com/admin/super/products`)**
- Reloaded prod at desktop (1190px viewport) and 390px; navigation + measurement only, zero mutations.
- Network: **zero `4xx`/`5xx`** in `performance` resource entries across the reload.
- KPI strip live on prod; all section labels present (Pending review / Changes requested / Delisted /
  Visits). **`Visits (30d)` now renders a real value — 40** (the earlier `analytics_unavailable` 503
  is resolved by the gateway `Traffic()` fix, commit `b1d74ef4`). Card shows an honest number, not `—`.
- Geometry: `scrollWidth == clientWidth` at both widths (no horizontal overflow); filter pills and
  status buttons measure **36px** on prod; inputs 36px; **0 clipped text nodes** at desktop. At 390px
  exactly one span clips: the header scope pill `GLOBAL · All districts` (47px shown of 106px) —
  intentional `text-overflow: ellipsis` / `nowrap` / `overflow-x: hidden`, visible and stable, not a
  defect. Minor nicety (not fixed, logged): the pill exposes no `title`/`aria-label` carrying the
  full text when truncated.
- Tracker row marked DONE. Per workflow, stop for "next" (candidate: `/admin/super/orders`).

### `/admin/super/orders` — 2026-12-18 (A, B, C, D local; F pending deploy)

**A. Live prod read-only audit** (`https://app.faazio.com/admin/super/orders`, 1440×900 and 390×844;
navigation, reload and DOM measurement only, zero mutations):
- Network: zero `4xx`/`5xx` in `performance` entries on reload. Console (`pageConsole`): clean.
- Production data visible: 32 rows; KPIs rendered Total orders 32 / Open 10 / Out for delivery 1 /
  Delivered today 0. Note: `GET /admin/orders` is capped at 200 rows (`limit` max 200 in
  `internal/checkout`), so "Total orders" is loaded-row count, not a server aggregate.
- Geometry: `scrollWidth == clientWidth` at desktop and 390px (no page overflow). Table scrolls inside
  its `overflow-x-auto` wrapper at 390px (938px content in 313px viewport) — intended.
- Finding (touch targets): search input, seller input and all 4 `SelectTrigger`s measure **29px** tall
  (13px root ⇒ `h-9` = 29.25px). KPI cards equal height (83.55px) and stack 2-col from `sm`, 1-col at
  390px. Status/payment `FilterChip`s already 36px (shared fix from Products).
- Finding (internal overflow, unverified cause): the `space-y-4` page wrapper reports `scrollWidth`
  3px above `clientWidth` at both widths (919 vs 916; 318 vs 315). Not fixed — root element not
  identified.
- 390px: one clipped span = header scope pill `GLOBAL · All districts` (intentional ellipsis, same as
  Products).

**B. Rubric mapping** — rubric asks "what needs my action now" + cancellations. SLA due time already
exists on every `OrderRecord` (`slaDueAt`) and is shown in the "Due by" column, but no KPI exposed it.

**C. Fix** (`client/web/platform/app/admin/super/orders/page.client.tsx`):
- `KpiStrip` 4 → 6 cards: Total orders / Open / **SLA overdue** (open, non-returned, `slaDueAt` in the
  past) / Out for delivery / Delivered today / **Cancellation rate** (% of loaded rows).
- Breached rows: "Due by" cell rendered in `text-destructive` with `title="SLA breached"`.
- Touch targets: the 6 filter controls `h-9` → `h-[36px]` (same fix as Products).
- Honest cap note: when the API returns its 200-row maximum, a caption above the table says "Showing
  the latest 200 orders — narrow with the filters to see older ones."
- Not changed: no backend/API change; "Total orders" remains loaded-row count (documented above).

**D. Local verification** — baseline before edit: `npx vitest run` 26 files / 182 tests passed.
After edit: `npx tsc --noEmit` exit 0; `npx vitest run` 182/182 passed. Not run: `next build`,
Playwright E2E, gateway tests (no local stack session). Visually not re-rendered locally after edit
(fix verified on prod read-only measurements + type check only); **F prod re-verify pending deploy**.

**E. Migration** — none needed (display-only over existing `/admin/orders` fields).

**F.** Pending deploy — not claimed.

### `/admin/super/delivery/manual-allocation` (now `/admin/super/zones?tab=dispatch`) — 2026-12-18 (A, B, C, D local; F pending deploy)

**A. Live prod read-only audit** (`https://app.faazio.com/admin/super/delivery/manual-allocation`,
1440×900 and 390×844; navigation, reload and DOM measurement only, zero mutations):
- Network: zero `4xx`/`5xx` in `performance` entries on reload. Console (`pageConsole`): clean.
- Data visible: empty state — "0 orders · ₹0", "Orders awaiting allocation — Nothing waiting / Every
  delivery-ready order in this scope already has a rider."; banner "DISTRICT PAYOUT ACCOUNT — No
  verified district payout account yet."
- Geometry: `scrollWidth == clientWidth` at desktop and 390px (no page overflow, no clipped text).
- Finding (touch targets): District select, Status select, Store ID, From and To date inputs all
  measure **29px** tall (13px root ⇒ `h-9`).
- Finding (missing KPI strip): the page has no `KpiStrip`; a single muted "0 orders · ₹0" line sits
  at the right edge of the filter row and drops to its own row at 390px.
- Finding (empty state): when a filter is active the same "Every delivery-ready order in this scope
  already has a rider" message shows, which is false under an active filter and offers no next step.

**B. Rubric mapping** — "what needs my action now" for allocation: Unassigned (no offer out yet) and
Rejected (rider declined, needs re-allocation). All derivable from the loaded rows' `status` and
`orderValuePaisa`.

**C. Fix** (`client/web/platform/src/components/delivery/ManualAllocationBoard.tsx`; shared by the
SUPER and DISTRICT scopes):
- `KpiStrip` 5 cards: Orders waiting / Unassigned / Offer pending / Rejected / Value waiting (`…`
  while loading). Removed the now-duplicate "N orders · ₹X" text line.
- Touch targets: the 5 filter controls `h-9` → `h-[36px]`.
- Filter-aware empty state: with any filter set → "No orders match these filters" + Clear filters
  button (also added to the filter row when filters are active); without filters the existing
  "Nothing waiting" copy stays.
- Not changed: no backend/API change.

**D. Local verification** — baseline before edit: `npx vitest run` 26 files / 182 tests passed.
After edit: `npx tsc --noEmit` exit 0. Not run: `vitest` after edit, `next build`, Playwright E2E,
gateway tests. Not visually verified locally: the built-in check browser is not available in this
build and the local portal requires a real session; **prod re-check F pending deploy**.

**E. Migration** — none needed.

**F.** Pending deploy — not claimed.

### `/admin/super/sellers` — 2026-12-18 (A, B, C, D local; F pending deploy)

**A. Live prod read-only audit** (`https://app.faazio.com/admin/super/sellers`, 1440×900 and 390×844;
navigation, reload and DOM measurement only, zero mutations):
- Network: zero `4xx`/`5xx` in `performance` entries on reload. Console (`pageConsole`): clean.
- Data visible: 50 sellers loaded ("Showing 50 of 50 sellers"), tabs All Sellers / New Drafts / Fee
  Requests / Edit Requests, status chips All / Pending review / Active / Suspended / Rejected /
  Pending deletion. Before load finished the desktop board showed skeleton rows with footer
  "Showing 50 of 0 sellers" and "Load more (0 left)".
- Geometry: `scrollWidth == clientWidth` at desktop and 390px (no page overflow). Table scrolls
  inside its own wrapper at 390px (intended); status chips wrap to two rows at 390px.
- Finding (touch targets): search input **29px**; per-row "Resolve Login" button and "View" link both
  **23px** (`h-7`).
- Finding (missing KPI strip): no `KpiStrip`; status counts only exist as filter chips with no numbers.
- Finding (loading footer): "Showing 50 of 0 sellers" + "Load more (0 left)" rendered during the
  initial load because the footer only checked `rows.length > 0`.

**B. Rubric mapping** — "what needs my action now" for sellers: Pending review (decision waiting),
No portal login (active sellers whose login was skipped/failed), plus Active / Suspended / Pending
deletion for state at a glance. All derivable from loaded `status` and `loginState`.

**C. Fix** (`client/web/platform/app/admin/super/sellers/page.client.tsx`):
- `KpiStrip` 6 cards: Sellers in view / Pending review / Active / Suspended / Pending deletion / No
  portal login (`…` while loading; "in view" label is honest that counts are over loaded rows).
- Touch targets: search input `h-9` → `h-[36px]`; "Resolve Login" `h-7` → `h-[36px]`;
  "View" link `h-7` → `h-[36px]`.
- Footer now renders only when `rows.length > 0 && total > 0 && !boardLoading`.
- Not changed: no backend/API change.

**D. Local verification** — baseline before edit: `npx vitest run` 26 files / 182 tests passed.
After edit: `npx tsc --noEmit` exit 0; `npx vitest run` 26 files / 182 tests passed. Not run:
`next build`, Playwright E2E, gateway tests. Not visually verified locally: the built-in check
browser is unavailable in this build and the local portal requires a real session; **prod re-check
F pending deploy**.

**E. Migration** — none needed.

**F.** Pending deploy — not claimed.

### `/admin/super/sell-with-us-drafts` — 2026-12-18 (A, B, C, D local; F pending deploy)

**A. Live prod read-only audit** (`https://app.faazio.com/admin/super/sell-with-us-drafts`, 1440×900
and 390×844; navigation, reload and DOM measurement only, zero mutations):
- Network: zero `4xx`/`5xx` in `performance` entries on reload. Console (`pageConsole`): clean.
- Data visible: 1 draft (Fahad, masked phone, "Fa Shopping", stopped at "Business account (owner, shop
  & address)", last typed 03 Dec 02:39 am, Stale badge). Section header "1 half-filled application —
  1 untouched for over 14 days". Row actions: chevron (expand inline) and "View form" (dialog with
  "Dismiss draft", which explains dismiss only removes the autosave).
- Geometry: `scrollWidth == clientWidth` at desktop and 390px (no page overflow). At 390px the table
  scrolls horizontally in its wrapper (intended); "Stopped at" wraps inside its cell.
- Controls: chevron **36px**, "View form" **36px**, hub tabs **36px**, top bar **36px** — all pass.
  Only sub-36 control is the shared 16px `InfoHint` (documented team-wide pattern).
- Clipped text: only the scope pill `GLOBAL · All districts` (intentional ellipsis).
- Finding (missing KPI strip): no `KpiStrip`; counts exist only in prose + filter-less table.

**B. Rubric mapping** — "what needs my action": Stale drafts (untouched 14d+, dismiss), plus live
counts. Derivable from the loaded rows' `updatedAt`.

**C. Fix** (`client/web/platform/app/admin/super/sell-with-us-drafts/page.client.tsx`):
- `KpiStrip` 4 cards: Drafts waiting / Stale (14d+) / Active (24h) / Oldest wait (`…` while loading).
- Not changed: table, row actions, dialog, dismiss (already present and working); no backend/API change.

**D. Local verification** — baseline before edit: `npx vitest run` 26 files / 182 tests passed.
After edit: `npx tsc --noEmit` exit 0; `npx vitest run` 26 files / 182 tests passed. Not run:
`next build`, Playwright E2E, gateway tests. Not visually verified locally: the built-in check
browser is unavailable in this build and the local portal requires a real session; **prod re-check
F pending deploy**.

**E. Migration** — none needed.

**F.** Pending deploy — not claimed.

_Fee-change-requests route removed 2026-12-18 (no longer operational). Audit loop continues with the remaining routes._
