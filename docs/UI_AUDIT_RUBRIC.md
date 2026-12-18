# Super Admin UI & Metrics Audit Rubric

Scope: every route under `/admin/super` (`client/web/platform/app/admin/super/`).
Companion tracker: `docs/SUPERADMIN_AUDIT.md`. Operating rules: `client/web/AGENTS.md` →
"Super Admin audit & release workflow".

Grounded in enterprise admin-console patterns from Swiggy Partner / Swiggy Catalyst, Zomato
Partner / RestaurantHub, Stripe, Linear and NN/g data-table research (sources at the end).

## 1. Above-the-fold KPI cards (mandatory on every operational page)
Every operational list/detail page — Overview, Orders, Sellers, Riders, Products, Menus, Customers,
Offers & Ads, Payouts, Fees & Tax, Approvals, Zones, Settings — MUST open with **4–5 concise KPI
cards** (Stripe-style: summary cards above a dense table, the table is the truth). Each card answers
one of four questions, in this order of placement:

1. **What is happening right now?** — live volume/state (e.g. open orders, active sellers, items live).
2. **What is broken or stuck?** — failures/exceptions (pending review, breached SLA, failed payouts, stockouts).
3. **What needs action?** — queue depth needing an operator (items awaiting approval, unresolved disputes).
4. **How does it compare to baseline?** — delta / trend vs prior period (`+12% vs 7d`, arrow + sign, colour as signal only).

Rules for KPI cards:
- One verdict per screen: the single most important number sits top-left, largest type; the page
  must pass the five-second test.
- Values use `tabular-nums`; units lighter than values; consistent precision; honest zeros (`0`,
  never blank or `null`).
- Consistent card height in a row (`getBoundingClientRect().height` equal within 1px).
- Every KPI must come from a real gateway query over Postgres — no client-side invented numbers,
  no fixture arrays. If the metric is not collected yet, design the event pipeline (§4) instead of
  faking it.
- Max 5 cards (`Miller's 7±2`, and practical dashboard guidance caps top-level KPIs at 3–5).

## 2. Cognitive psychology & scientific UI laws
- **Hick's Law** — the time to choose grows with the number of options. Cap primary toolbar
  actions (one primary CTA + ≤3 secondary) and group filters cleanly (search, status, date range
  preset) instead of a control wall. Hide advanced filters behind a "More filters" disclosure.
- **Miller's Law** — chunk dense inspector details into tabbed/sectioned cards, **5±2 items per
  group**. Never one long undifferentiated detail column.
- **Fitts's Law** — frequent actions get large targets near the entity they act on; destructive
  actions get distance plus a confirm step. Minimum target height **≥ 36px** (44px ideal for touch).
  Row actions live inline on the row, not hidden behind a remembered menu.
- **Gestalt Proximity & Similarity** — consistent grid, card padding, badge semantics (same colour
  = same meaning everywhere), muted gridlines, and `tabular-nums` for every number, currency and
  count. Hierarchy comes from type weight and whitespace first; borders are a last resort.
- **Nielsen: Visibility of System Status** — explicit loading skeletons matching final layout;
  honest empty states (never a blank screen, always a next step); inline error banners with Retry;
  real empty-array formatting (`[]`, never `null` crashing `.map()`); applied filters visible as
  removable chips; sortable columns show direction; pagination beats infinite scroll for admin
  tables.
- **Progressive disclosure** — keep table rows scannable (most important column first / left);
  deep diagnostics, raw logs, audit history and secondary metadata live in drawers/tabs opened
  from the row. Summary → detail on demand.
- **Colour is a signal channel** — reserve colour for state (success/warning/danger/delta); brand
  colour belongs to chrome, never to data. Text contrast ≥ 4.5:1.

## 3. DOM geometry audit standard (no vision-model guessing)
Run in the browser on the live route at `1440×900`:
- `document.documentElement.scrollWidth > clientWidth` → horizontal overflow.
- For each text/badge/cell: `scrollHeight > clientHeight + 1` or `scrollWidth > clientWidth + 1` → clipped.
- Pairwise rect intersection on nav tabs, toolbar buttons, KPI cards, table headers/cells → overlap.
- Tab strip / toolbar: check no unintended wrap (`rect.top` values differ across sibling tabs/buttons).
- KPI row: all card heights equal within 1px; no card shorter than its neighbours.
- Buttons/tabs/inputs: `rect.height < 36` → too-small click target.
- Table headers vs body cells: column x-positions align within 1px.
- Record every console error/warning and every `4xx`/`5xx` (URL, method, status, response snippet) verbatim.

## 4. Enterprise metrics collection standard (Customer App → Go → Postgres)
Event taxonomy (snake_case, server-timestamped, idempotency key per client event):
| Layer | Event | Key payload |
|---|---|---|
| Discovery | `surface_view`, `product_impression` | surface, store/product id, position, session_id |
| Discovery | `product_click`, `search_zero_result` | product id / query, results_count, filters |
| Cart | `add_to_cart`, `remove_from_cart` | product id, qty, price_paisa, store id |
| Checkout | `checkout_start`, `checkout_abandon` | cart value, step, failure reason |
| Order | `order_placed`, `order_accepted`, `order_cancelled`, `order_refunded` | order id, seller id, reason, actor |
| Kitchen / rider | `prep_time_sample` (KPT), `rider_accept_to_pickup`, `rider_wait_at_store` | order id, seconds |
| SLA | `sla_breach` | order id, stage, threshold_seconds, actual_seconds |
| Ads | `ad_impression`, `ad_click`, `ad_attributed_order` | campaign, spend_paisa, order value |
| Money | `payout_reconciled` | payout id, gross, commission, TCS, TDS, net, margin |

Pipeline shape:
1. **Customer/seller/rider trigger** — `client/mobile` (or seller/rider app) emits via the
   existing analytics seam; never PII, never payments in plain logs.
2. **Go gateway ingestion** — validated event endpoint writes to an append-only, indexed
   `analytics_events` table (or rollup job for high-volume counters); queries expose
   `/admin/.../stats` aggregations per route.
3. **Postgres rollup** — idempotent migration (`CREATE TABLE IF NOT EXISTS`, indexes on
   `(event, created_at)`, `(entity_id, event)`), lightweight daily/hourly rollup tables rather than
   scanning raw events in request path; safe defaults, zero destructive DDL.
4. Metric already in existing tables → write the aggregation SQL/endpoint directly; do not add an
   event until the gap is confirmed.

Per-domain metric checklist (from Swiggy/Zomato partner benchmarks):
- **Products / Menus** — views, unique viewers, add-to-cart rate, purchases, conversion %,
  stockout frequency, margin, refund rate, top items, slow movers, hour-of-day demand.
- **Orders** — order volume, KPT/prep time, rider wait time, SLA breaches, cancellation %,
  disputes, refund %, AOV, hour heatmap.
- **Riders** — acceptance rate, idle vs busy time, active cash-in-hand, earnings/hour, delivery SLA.
- **Sellers** — daily sales (gross/commission/net), rating trend, complaints, menu drift, outlet rollup.
- **Payouts / Fees** — gross, commission, TCS/TDS, refunds, net margin, reconciliation exceptions,
  downloadable statements.
- **Ads / Offers** — spend, ROAS, attributed orders, redemption rate.

## 5. Sources
- Swiggy Catalyst Market Intelligence dashboard (30+ metrics across business/operations/funnel/spend): https://blog.swiggy.com/swiggy-catalyst/stay-ahead-of-the-game-with-swiggys-market-intelligence-dashboard/
- Swiggy vs Zomato partner dashboard comparison (item sales, KPT signals, payouts, TCS/TDS): https://restaurantdaily.ai/blog/swiggy-zomato-analytics-dashboards-comparison
- Admin dashboard design principles (Stripe table-first, Linear restraint, Miller's law, Fitts's law, five-second test): https://adminlte.io/blog/admin-dashboard-design/
- NN/g Data Tables (find/compare/view/act, sortable indicators, pagination): https://www.nngroup.com/articles/data-tables/
- SaaS admin panel UX (progressive disclosure, 3–5 critical metrics, inline actions): https://taqwah.agency/blog/saas-admin-panel-design-guide
- MenuMetrics (Swiggy/Zomato menu-item analytics: views → add-to-cart → KPT funnel, low-performing-item flags): https://www.menumetrics.com/blog/how-to-use-data-to-optimize-your-menu-for-swiggy-and-zomato
