# Revenue Forensics — Total Sales (GMV) & Platform Revenue Breakdown

> Point-in-time read-only forensic audit of how **Total Sales (GMV)** and **Platform Revenue**
> (commission / platform fee, ads fee, delivery charge cut-out) are stored, computed and displayed,
> across `client/web/platform`, `server/gateway` and `server/supabase/migrations`. Point-in-time
> evidence, not an authority. All money is **int8 paisa** (`0001_mvp_schemas.sql:4`) unless noted.

## 1. Where sales figures appear in the Super Admin portal

| Page | Endpoint(s) | Fields rendered |
|---|---|---|
| `/admin/super/analytics` | `GET /analytics/series?scope=global&days=` (hooks `useAnalyticsSeries`, `src/lib/api/hooks.ts:1152`), `GET /analytics/ranks?days=` (`hooks.ts:1231`), `GET /analytics/routing` (`hooks.ts:1256`) + hydrated store slices (`useOrders`, `useProducts`, `useSellers`, `useStates`) | KPIs `Sales (Nd)` = Σ `gmvPaisa` of series (`app/admin/super/analytics/page.client.tsx:48,99-124`), `Orders` = Σ `orders`, `Avg order value` = gmv/orders (`:113-116`), `Top-10 seller share` = ranks.sellers (`:117-121`), `Listings` = products.length (`:122`); `Sales trend` GmvTrend (`:191-193`); `Sector mix` computed **client-side** from the hydrated orders slice `o.amountPaisa` (`:69-74,194-203`); `Category performance` = Σ `catalog.products.price_paisa` — catalogue value, **not sales** (`:60-67,215-221`); `Seller concentration` table from ranks (`:223-253`) |
| `/admin/super` (Home) | `GET /admin/analytics/financials` (`useFinancials`, `hooks.ts:1181`; handler `analytics/handler.go:36,115-123`), `GET /admin/analytics/velocity` (`:89`) | KPIs `totalSalesPaisa`, `platformRevenuePaisa` ("Fee + platform GST"), `sellerPayoutPaisa`, `gstPaisa`, `rainSurgePaisa`, `discountPaisa` (`app/admin/super/page.client.tsx:192-211`); Payments split `onlinePaisa/codCashPaisa/codUpiPaisa` + `tipPaisa` (`:214-242`); Orders by app `velocity[].gmvPaisa` (`:244-283`) |
| `/admin/super/payouts` | `GET /admin/seller/payouts` (`SellerPayoutBoard.tsx:57-72`) | `SellerPayoutSummary`: `grossPaisa`, `commissionPaisa`, `tcsPaisa`, `tdsPaisa`, `adsDeductedPaisa`, `netPaisa`, `paidPaisa`, `balancePaisa` (`payouts/repo.go:74-95`) |
| `/admin/super/ads` | `GET /ads/orders` (`hooks.ts:1498`), `GET /ads/rate-card` (`:1509`), `GET /ads/admin/sellers?query=` (`:1514`), `GET /ads/admin/sellers/{id}` (`:1523`) | KPI `Sales deducted` = **client-side Σ `order.spentPaisa`** (`app/admin/super/ads/page.client.tsx:90,103`); per-seller `spendPaisa` (`:181`, from `ads.sales_deductions`, `ads/repo.go:1137-1168`) and `netPayablePaisa` (`ads/handler.go:665-670`) |
| `/admin/super/districts/[code]` | `GET /analytics/series?scope=state&code&days=30` (`page.client.tsx:56`) | `GMV (30d)`, `Orders (30d)` (`:165-177`), GmvTrend (`:180-185`) |
| `/admin/super/orders` | `GET /admin/orders` (`useAdminOrders`, `hooks.ts:203`) | per-order `amountPaisa` (= `coalesce(total_charged_paisa, total_paisa)`, `checkout/repo.go:839`) + `tipPaisa` (`app/admin/super/orders/page.client.tsx:342,347`) |
| `/admin/super/orders/[id]` | `GET /admin/orders/{id}` | `amountPaisa`, line `unitPrice*qty` (`page.client.tsx:132,190-191`) |
| `/admin/super/velocity` | `GET /admin/analytics/velocity` | per-vertical `orders`, `gmvPaisa` (`page.client.tsx:22,95`) |
| `/admin/super/festival` | `GET /analytics/ranks` | `Opted-in sales (30d)` from `ranks.products.gmvPaisa` (`page.client.tsx:59,82,99`) |
| `/admin/super/sellers/[id]` | `GET /admin/sellers/{id}/ledger` (`page.client.tsx:238-249`) | `totals.gmvPaisa/feePaisa/netPaisa` (`:473-478`); fee = `gmv × stores.platform_fee_pct/100` (live rate) (`insights.go:157-194,271`) |
| `/admin/super/product-views` | `GET /admin/product-views` | per-store `gmvPaisa` (`page.client.tsx:134`; `insights.go:281-353`) |
| `/admin/super/delivery/payouts` | `GET /admin/delivery/payouts` (`src/lib/api/delivery.ts:349`) | rider `totalPaisa/paidAmountPaisa/balancePaisa` per job |
| `/admin/super/delivery/tips` | `GET /admin/delivery/tips` (`src/lib/api/index.ts:6287`) | `totalTipPaisa`, per-rider `tipPaisa` (`page.client.tsx:56`; SQL `delivery/payout_repo.go:353-363`) |
| `/admin/super/users` | `GET /admin/customers`, `GET /admin/users/{id}/360` | `totalSpendPaisa`, `c.spendPaisa`, `s.totalPaidPaisa`, `o.totalChargedPaisa`, `o.tipPaisa` (`page.client.tsx:151,221,373,469-470`) |
| `/admin/super/zones` | zone health read | `codCollectedPaisa`, `manualSurgeAmountPaisa` (`page.client.tsx:983,996,1037,1140`) |
| `/admin/super/district-payouts` | `GET /admin/payout-accounts` | bank-account review queue only — **no revenue totals** (`page.client.tsx:18-33`) |

## 2. Backend analytics (server/gateway)

- Mounting: `GET /analytics/series` + `GET /analytics/ranks` for **any signed-in portal account**;
  financials/velocity/product-views/routing/ledger are SUPER_ADMIN-only
  (`internal/analytics/handler.go:26-41`).
- **Series SQL** (`analytics/repo.go:96-101`): `from checkout.orders o where o.placed_at >= $1 and
  o.status not in ('Cancelled','REJECTED','RETURNED')`, bucketed
  `to_char((o.placed_at at time zone 'Asia/Kolkata')::date)` (`:97`); GMV =
  `sum(o.total_charged_paisa)` (`:92`); product scope = `sum(oi.unit_price_paisa*oi.qty)` (`:94`).
  Window `days` clamped 1–90, default 30 (`handler.go:74-83`); floor
  `time.Now().UTC().AddDate(0,0,-days)` (`repo.go:62`) — **UTC floor vs IST buckets mismatch** on
  day 0.
- **Ranks** (`repo.go:119-195`): sellers join `directory.stores s on s.id = any(o.vendor_store_ids)`
  and sum the **whole order's** `total_charged_paisa` per seller → a multi-seller order is counted
  in full for **each** seller (`:126-131`); same for states. Seller-rank Σ ≠ global Σ.
- **Statuses**: excluded = `Cancelled`, `REJECTED`, `RETURNED` only (`repo.go:42`). Included =
  NEW/ACCEPTED/PACKED/Processing/SHIPPED/OUT_FOR_DELIVERY/**Delivered**. `payment_status` is **not**
  filtered — unpaid `PENDING_PAYMENT`/`FAILED` UPI orders count in GMV until cancelled.
- **Financials** (`analytics/finance.go:83-118`): **no date window** (all-time inside the
  State→Jilla→District→Zone→Seller geo slice). `totalSalesPaisa` = Σ `total_charged_paisa`;
  `platformRevenuePaisa` = Σ (`platform_fee_paisa + platform_gst_paisa`) (**the commission
  breakdown is already computed in Go, though the UI shows only the sum**); `sellerPayoutPaisa` = Σ
  (`taxable_value_paisa − product_tax_paisa − platform_fee_paisa − platform_gst_paisa`); `gstPaisa`
  = Σ (`product_tax_paisa + platform_gst_paisa`) (mixes pass-through GST with the platform's own
  liability); `DeliveryPayoutPaisa` = Σ `delivery_fee_paisa` — **misnamed, it is the customer-paid
  fee, not the rider payout**; `RainSurgePaisa` = Σ `delivery.delivery_payouts.surge_paisa`
  (`:108-116`, ledger error swallowed → 0); `DiscountPaisa` = `greatest(total_paisa +
  delivery_fee_paisa − total_charged_paisa, 0)` (`:89`); `TipPaisa` (`:90`); COD/UPI splits via
  `payment_mode` (`:92-97`). No ads revenue, no rider fare, no previous-period compare (the client
  derives the delta from the series, `src/lib/analytics/derive.ts periodDelta`).
- **Velocity** (`finance.go:135-198`): orders + `oi.unit_price_paisa*oi.qty` per
  `catalog.products.app`, top-5 categories.
- **ProductStats** (`finance.go:215-264`): 1/7/30/365-day intervals, item revenue, per-coupon split.
- **Payout board** (`internal/payouts/repo.go`): commission is **re-derived live** per line from
  `directory.stores.platform_fee_pct` (`sellerEarningsCTE :108-137`, line `:117`), only
  `status='Delivered' and total_charged_paisa>0` (`:122`); ads deducted per IST cycle from
  `ads.sales_deductions` (`:176-182,327-328`); `NetPayable` (`:455-485`) = delivered gross −
  commission − TCS − TDS − ads − paid. The **per-order snapshot is ignored here** — a later fee
  change rewrites the payout board (order row + invoice keep originals).
- **Ads** (`internal/ads/handler.go`): `GET /ads/summary` + `/ads/admin/sellers/{id}`
  (`:616-672`); spend = Σ `ads.sales_deductions` for the seller + IST cycle (`ads/repo.go:1137-1168`);
  `netPayablePaisa` from payouts.

## 3. Database reality

**GMV** — `checkout.orders` `0001_mvp_schemas.sql:159-171` (`total_paisa` product gross,
`placed_at`, `status`) + `0051_tax_invoices.sql:87-96` snapshot (`total_charged_paisa` = product +
delivery − coupon − card discount; **tip and coins excluded** — `taxmath/service.go:123,183-186`,
coins are tender via `checkout.payments.coins_redeemed` `0012_payments_pickup.sql:24-33`) +
`0054_weather_festival.sql:38-41` (`delivery_surge_paisa`) +
`0221_order_splits_and_payment_mode.sql:65-71` (`payment_mode`, `collected_mode`,
`collected_amount_paisa`) + `0077_manual_payouts_remove_route.sql:60-64` (`payment_status`) +
`0223_user360_referrals_item_overrides_and_offers.sql:234-236` (`coupon_code`, `tip_paisa`).
Per-seller snapshot: `checkout.order_splits` `0221:19-39` (`subtotal_paisa`, `product_tax_paisa`,
`platform_fee_paisa`, `platform_gst_paisa`, `seller_payout_paisa`). Invoice copy:
`tax.tax_invoices` `0051:57-79` (`coupon_discount_paisa`, `seller_net_paisa`). Returns/refunds:
`checkout.returns` `0015:273-284` — **no money column**; refund state only as
`checkout.payments.status='REFUNDED'` (`0080:10-12`) — refunded DELIVERED orders still count as
sales.

**Commission** — snapshot at order time (yes): `checkout.orders.platform_fee_paisa +
platform_gst_paisa` (`0051:90-91`) and `checkout.order_splits.*` (`0221:24-28`), written by
`checkout/service.go:783-817` from `taxmath.Compute` (per-line `%` of
`directory.stores.platform_fee_pct`, `0069_vendor_ownership.sql:15-17`; `taxmath/service.go:113-119`).
Rate card: `tax.platform_settings` `0051:43-52` (platform GST 18%, TCS 1%, TDS 0.1%). Payout board
re-derives live (`payouts/repo.go:108-137`).

**Ads revenue** — realized = `ads.sales_deductions` `0208:67-82` (`amount_paisa` per billed click,
`cycle` 'YYYY-MM' IST, `click_id` unique; indexes `:76-79`), mirrored in
`ads.ad_orders.spent_paisa` (`0160:68-78`). Wallet top-ups/refunds (`ads.wallets`,
`ads.wallet_ledger` `0160:31-49`) and legacy `ads.sponsored_slots`/`ads.campaigns` (`0015:171`,
`0027:38`) are **retired and read by nothing** (`0208:20-22`) — top-ups were never real money.
Rate card: `ads.rate_card` (`0160:53-65`, ₹2/₹4 CPC seed). No platform-level ads-revenue endpoint
exists (only per-seller cycle, `ads/repo.go:1137`).

**Delivery cut** — customer paid: `checkout.orders.delivery_fee_paisa` (`0051:92`; dynamic card
`tax.delivery_fee_settings` `0053:16-24` = ₹25/2 km + ₹8.50/km) + `delivery_surge_paisa`
(`0054:39`; knob `tax.order_pricing_settings.rain_surge_paisa` `0154:21`). Rider paid:
`delivery.delivery_payouts` `0052:30-46` (`base_rate_paisa`, `extra_km_charge_paisa`,
`surge_paisa`, `total_paisa`, `status`) keyed to `delivery.delivery_orders` (`0042:137-159`:
`customer_order_id`, `payout_amount_paisa` display-only, `calculated_fare_paisa`/`manual_fare_paisa`
`0055:23-31`), one job per seller split (`0221:55-59`). **`delivery_cut` is computable per order**:
`orders.delivery_fee_paisa + delivery_surge_paisa − Σ delivery_payouts.total_paisa (join
delivery_orders.customer_order_id)` — but `Financials` computes neither; it only sums the customer
fee under the name `DeliveryPayoutPaisa` (`finance.go:88`).

**Pass-throughs** — product GST `product_tax_paisa` goes to the seller (`0051:6-7`);
`platform_gst_paisa` is the platform's own liability on commission (`taxmath/service.go:117-119`);
`tcs_paisa`/`tds_paisa` withheld from seller (`0051:11-12`); `tip_paisa` is 100% rider money
(`delivery/models.go:351-353`) — all exposed or separable via `Financials`, none are platform
revenue.

**Indexes** — `checkout.orders(placed_at desc)` `0075_analytics_metrics.sql:7`;
`(user_id, placed_at desc)` `0001:172`; `(payment_mode, placed_at desc)` `0221:85-86`;
`payment_status` partial `0077:63-64`; coupon/tip partial `0223:238-241`; `order_splits`
order/seller/store `0221:37-39`; `ads.sales_deductions` seller+cycle / seller+created `0208:76-79`;
`wallet_ledger` seller `0160:49`. **Missing**: no `checkout.orders(status)` index, no
`directory.stores(district_code)` index (the geo filter `finance.go:43-71` probes stores per order
row), no `ads.ad_clicks(created_at)` index for revenue-by-window reads.

## 4. Summary table

| Metric | Exact DB Table.Column(s) | Snapshot at Order Time? | Currently Returned by API? | Missing / Edge Case |
|---|---|---|---|---|
| Total Sales (GMV) | `checkout.orders.total_charged_paisa` (+`total_paisa` fallback), `order_items.unit_price_paisa×qty`, `tax.tax_invoices.total_paisa` | Yes — durable snapshot (`0051:83-96`), written at placement (`service.go:798-817`) | Yes — `/analytics/series` + `/analytics/ranks` (`repo.go:92,127`), `/admin/analytics/financials` `totalSalesPaisa` (`finance.go:84`), `/admin/orders` `amountPaisa` (`checkout/repo.go:839`) | No `payment_status` filter (unpaid UPI counts); multi-seller ranks double-count; all-time `Financials` (no 7/30/90 window, no prev-period); tips/coins excluded from `total_charged` (correct) but coin-funded spend never enters the revenue ledger |
| Commission / Platform Fee | `checkout.orders.platform_fee_paisa + platform_gst_paisa`; `checkout.order_splits.platform_fee_paisa/platform_gst_paisa/seller_payout_paisa`; live rate `directory.stores.platform_fee_pct` (`0069:15-17`); `tax.tax_invoices.*` | Yes — per-order **and** per-seller-split snapshot (`0051:90-91`, `0221:24-28`) | Yes — `/admin/analytics/financials` `platformRevenuePaisa` (`finance.go:85`); payout board `/admin/seller/payouts` `commissionPaisa` (`payouts/repo.go:117,283`); seller ledger `feePaisa` (`insights.go:160`) | Payout board + seller ledger ignore the snapshot and re-derive from the **live** `platform_fee_pct` — a later fee change rewrites history there; snapshot only exists for orders ≥ 0051 (older rows 0) |
| Ads Revenue | `ads.sales_deductions.amount_paisa` (per billed click, IST cycle `0208:67-82`); mirror `ads.ad_orders.spent_paisa` (`0160:72`); rate card `ads.rate_card.cpc_paisa` | n/a — event-time ledger, click-unique (`click_id` unique, `0208:71`) | Per-seller only — `/ads/summary`, `/ads/admin/sellers/{id}` `spendPaisa` (`ads/repo.go:1137-1168`), `netPayablePaisa` (`ads/handler.go:665-670`); `/ads/orders` rows | No platform-level/date-windowed ads-revenue endpoint; the `/admin/super/ads` "Sales deducted" KPI is a client-side Σ over `/ads/orders` (`page.client.tsx:90`), unbounded; `ads.wallets/wallet_ledger/sponsored_slots/campaigns` are retired, no real money (`0208:20-22`) |
| Delivery Charge Cut-out | Customer paid: `checkout.orders.delivery_fee_paisa` (`0051:92`) + `delivery_surge_paisa` (`0054:39`), card `tax.delivery_fee_settings` (`0053:16-24`). Rider paid: `delivery.delivery_payouts.total_paisa/base_rate_paisa/extra_km_charge_paisa/surge_paisa` (`0052:30-46`) via `delivery.delivery_orders.customer_order_id` (`0042:139`) | Yes — customer fee + surge snapshotted per order; rider fare snapshotted per job (`payout_basis`) | Partially — `Financials` `DeliveryPayoutPaisa` sums only the customer fee (`finance.go:88`, misnamed) and `RainSurgePaisa` the rider surge (`:108-116`) | Cut-out **not computed anywhere**; `delivery_payouts` join optional (error → 0); rider incentives/penalties (`delivery.rider_incentives` `0239:91-105`, `rider_penalties` `0242:11`) sit outside `delivery_payouts` → margin overstates; multi-split order = N delivery jobs vs one customer fee; manual fare override replaces the automated fare (`0055:29`) |
| Net Platform Revenue | = Σ `platform_fee_paisa + platform_gst_paisa` + Σ `ads.sales_deductions.amount_paisa` + delivery cut (above) − platform-funded coupons/coins | Components snapshotted; the sum is not | Only pieces — `platformRevenuePaisa` (`finance.go:85`); ads per-seller; delivery cut absent | No single endpoint or page assembles it; pass-throughs (`product_tax_paisa`, `tcs/tds_paisa`, `tip_paisa`) must be excluded — `gstPaisa` in `Financials` already mixes pass-through product GST with the platform's own GST (`finance.go:87`) |

## 5. Findings

1. Every Super Admin money number is paisa on the wire; the payouts ledger alone divides to whole
   rupees (`payouts/repo.go:233-239`).
2. `Financials` is all-time — no 7/30/90-day window and no previous-period comparison; the "vs
   previous period" on `/analytics` is client arithmetic on the daily series.
3. GMV includes unpaid UPI orders (`payment_status` unfiltered) and multi-seller ranks double-count.
4. Platform-revenue pieces exist (`platform_fee_paisa + platform_gst_paisa` per order **and** per
   split) but ads, rider fares, incentives and the delivery cut are not assembled into a single
   "Net platform revenue" anywhere.
5. Refunds cannot be netted per order (no refund-amount column; `checkout.returns` has no money).
