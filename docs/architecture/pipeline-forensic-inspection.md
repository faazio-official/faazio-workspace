# Faazio Forensic Inspection — 6 End-to-End Pipelines
Strictly read-only sweep of `server/supabase/migrations`, `server/gateway`, `client/web/platform`, `client/mobile`.

Paths below are relative to the project root. `gateway/` = `server/gateway/internal`, `mig/` = `server/supabase/migrations`.

---

## Pipeline 1 — Multi-seller split orders, unified order ledger, rider tips, super-admin financials

### 1.1 Multi-seller split orders
**Storage.** A checkout cart spanning N sellers is one `checkout.orders` row (mig/0001_mvp_schemas.sql:159–171: `order_id`, `order_number`, `user_id`, `address_id`, `placed_at`, `status` (enum `order_status` line 29), `status_date`, `fulfillment` (enum `fulfillment_mode` line 30), `total_paisa`, `vendor_store_ids text[]` line 169) plus **one `checkout.order_splits` row per (order, store)** (mig/0221_order_splits_and_payment_mode.sql:19–39): `split_id`, `order_id`, `store_id`, `seller_id`, `subtotal_paisa`, `product_tax_paisa`, `platform_fee_paisa`, `platform_gst_paisa`, `seller_payout_paisa`, `pickup_otp` (4-digit, line 29–30), `status`, `unique (order_id, store_id)` line 34.

Order lines carry `split_id` (0221:44–47), each seller leg gets its own GST invoice (`tax.tax_invoices.split_id`, 0221:50–53), each leg gets its own delivery job (`delivery.delivery_orders.split_id`, 0221:56–59). Payment ledger `checkout.payments` (mig/0012_payments_pickup.sql:24–35). COD is split into `payment_mode` ∈ {`UPI`,`COD_CASH`,`COD_UPI`} + `collected_mode` ∈ {`CASH`,`UPI_QR`} + `collected_amount_paisa` on both `checkout.orders` (0221:65–71) and `delivery.delivery_orders` (0221:73–84).

**Creation.** gateway/checkout/service.go `CreateOrder` groups priced lines per store (lines 720–731), computes each split's tax/fee/payout with `taxmath.Compute` on that store's lines alone (delivery fee excluded — lines 718–746), mints a per-store `PickupOTP` (line 743), and persists order + lines + invoice + payment + **splits** in one transaction (`repo.WithTx` → `InsertOrderTx`, service.go:805–836).

**Pickup legs / 3 separate seller pickups.** Yes, cleanly tracked: each seller leg gets one delivery job. gateway/delivery/repo.go `CreateOrder` (606–639) resolves `split_id` and the customer tip for `(order_id, store_id)` (631–639) and inserts the job with `split_id, tip_paisa` (663–677). Each job's stops = its store's PICKUP + the shared DROP.
**Gap:** automatic dispatch refuses multi-store orders — gateway/checkout/handler.go `autoDispatch` (1690–1734) bails when `len(dc.StoreIDs) != 1` (line 1699). A 3-seller order therefore reaches riders only through the manual-allocation board (gateway/delivery/admin_handler.go `adminOrders`/`allocate`, authz map gateway/internal/platform/authz/authz.go:88–92); the auto-dispatch offer engine never covers it.

### 1.2 Unified order ledger & filters
- `GET /admin/orders` (SUPER_ADMIN): gateway/checkout/handler.go:225–227 → `adminOrders` (1226–1250) → repo `AllOrders` (repo.go:834–836). Filters read in `parseAdminOrderFilter` (handler.go:1310–1323): **status, sellerId, storeId, stateCode, districtCode, q, from, to, limit**. `AdminOrderFilter` (repo.go:184–194) has **no zone and no payment-mode filter**; `AdminOrderRow` (repo.go:199–221) exposes `districtName/stateCode/districtCode/sellerId/sellerName/sector/storeId/itemsCount/amountPaisa/status/placedAt/fulfillment` — **no payment_mode, no tip, no jilla/zone, no splits**.
- `GET /admin/district/orders` (DISTRICT_ADMIN): handler.go:233 → `districtAdminOrders` (1255–1292), district/state SQL-enforced from claims, vertical projection applied (1279–1287).
- Seller: `GET /seller/orders` (handler.go:210 → `sellerOrders` 1139–1187). Repo groups the caller's own lines **and splits** per store (repo.go:760–799: `mySplits` from `checkout.order_splits`).
- Customer: `GET /orders` (handler.go:181 → `getOrders` 267–288) returns full `Order` incl. `LineItems` + `Splits`; detail `GET /orders/{id}` (186, 290–309) adds the invoice projection.
- **Payment breakdown (GPay/UPI, COD Cash, COD GPay) as a *filter* on the order board does not exist.** It exists as aggregations: analytics `Financials` (gateway/analytics/finance.go:92–97 filters on `payment_mode`) and User 360 (gateway/internal/users/users.go:131–133). Rider-collected `collected_mode` is recorded by the rider and indexed for the pocket/COD split (0221:81–84; gateway/delivery/repo.go drop update 1180–1200 region).

### 1.3 Rider tips — exists end-to-end
- Checkout input: `PlaceOrderRequest.Tip` whole rupees (gateway/checkout/service.go:135–137), capped `maxTipPaisa` ₹1,000 (28–30), stored `checkout.orders.tip_paisa` (705–712; mig/0223:234–241, 0225:41, 0227:6–11). Tip is outside the invoice/rewards (repo.go:137–138).
- Customer UI: client/mobile/src/features/cart/payment/PaymentOptionsScreen.tsx:188–208 — chips ₹0/10/20/30, "Goes 100% to the rider."
- Rider job: `delivery.delivery_orders.tip_paisa` (mig/0204:19–20, 0227:6–11), copied onto the job at creation (gateway/delivery/repo.go:628–639, 663–677), shown on the offer sheet (`chipTip` client/mobile/src/delivery/IncomingOfferHost.tsx:314–316), Feed/Pocket/OrderDetails screens (client/mobile/src/delivery/screens/FeedScreen.tsx, PocketScreen.tsx, OrderDetailsScreen.tsx).
- Payout: `TipsCollected` lifetime sum (gateway/delivery/payout_repo.go:315–324) surfaced in `GET /delivery/payouts/me`-style payload (`TipsPaisa`, gateway/delivery/payout_handler.go:60–87); explicitly not part of the payout ledger total.
- Super Admin: `Financials.TipPaisa` (gateway/analytics/finance.go:25, 90) and 360 order rows `tipPaisa` (gateway/internal/users/users.go:101). The `/admin/orders` board row does **not** show tip.

### 1.4 Super Admin financial dashboard (/admin/super)
Endpoint `GET /admin/analytics/financials` (gateway/analytics/handler.go:36, 115–122) → `Repo.Financials` (gateway/analytics/finance.go:76–118). SQL (83–99) over `checkout.orders`:
- `totalSalesPaisa` = Σ `total_charged_paisa`
- `platformRevenuePaisa` = Σ `platform_fee_paisa + platform_gst_paisa`
- `sellerPayoutPaisa` = Σ `taxable_value − product_tax − platform_fee − platform_gst`
- `gstPaisa` = Σ `product_tax + platform_gst`
- `deliveryPayoutPaisa` = Σ `delivery_fee_paisa`
- `discountPaisa` = Σ `greatest(total + delivery_fee − charged, 0)` (line 89, header 73–75)
- `tipPaisa` (90), order count, and **Online / COD_Cash / COD_UPI** paisa + counts via `filter (where payment_mode = …)` (92–97)
- `rainSurgePaisa` = Σ `delivery.delivery_payouts.surge_paisa` joined through `delivery_orders`/orders (108–116, optional-read guarded).
All four geo tiers filter: `GeoFilter{State, Jilla, District, Zone, SellerID}` walks `directory.stores` + `admins.district_master` (finance.go:33–71, "State → Jilla → District → Zone" header lines 1–4).
Portal: app/admin/super/page.client.tsx consumes `useFinancials` + `useVelocity` (82–91), renders KPI cards and a Cash/COD-UPI split bar (`SplitBar` 44–72), State/District/Zone selects (76–108). All ten asked metrics are tracked; the only soft spot is that `rainSurge` silently reads 0 when the payouts ledger errors (114–116).

---

## Pipeline 2 — Session revocation, admin hierarchy, district payouts, vertical toggles

### 2.1 Password change session invalidation
- `PUT /auth/portal/password` (gateway/internal/portal/handler.go:77 → `changePassword` 1143–1195). No `token_version` column exists anywhere in the repo (repo-wide search: zero hits). Mechanism instead:
  1. re-verifies current password (1170), hashes + seals a recoverable display copy (0181) (1174–1184);
  2. `repo.RevokeUserSessions(user_id)` — revokes **every refresh family** in `admins.portal_sessions`, i.e. all browsers/devices (line 1189, comment 1188);
  3. denylists the *presenting* access token's `jti` in Valkey (1190–1192).
- Sessions: `admins.portal_sessions` rows are SHA-256 refresh hashes with family revocation on replay (mig/0032:41–53), GCP-style idle 30 d / absolute 180 d caps + reuse grace (mig/0038:27–57), `ua_hash` fingerprint (0038:31).
- **Precision:** other devices' *access* tokens (15-min TTL) are not individually denylisted — they die the moment each device tries to refresh, so worst-case exposure on another browser is the remaining access-token lifetime. Deactivation/reset/delete also revoke sessions (handler.go:835, 889; soft-delete 0038-comment) and the DB guard blocks demoting/deleting the last active super admin (mig/0179:144–162; handler.go:813–824, 962–978).

### 2.2 Admin hierarchy (roles, sub_role, geo scope, custom permissions)
**Schema.** `admins.portal_users` (mig/0032:17–36) + roles evolution: 0032 SUPER_ADMIN → 0033 SELLER/STATE_ADMIN → 0048 DISTRICT_ADMIN → 0179 adds `SUPER_SUB_ADMIN`, `SUPER_ZONAL_ADMIN`, `DISTRICT_SUB_ADMIN` + grant columns (`capabilities`, `scope_districts`, `parent_user_id`, `delegation_flags`, `grant_version`, `grant_expires_at`, `grant_limits`, `granted_by/at` — 0179:23–34) → 0210 removes `STATE_ADMIN` (role list 0210:46–53) → 0222 adds `JILLA_ADMIN`, `ZONAL_ADMIN` + `scope_jillas`, `scope_zones` (0222:18–35) and district-master `jilla_code/zone_code/mart_enabled/food_enabled/pharma_enabled` (0222:82–94).
- `sub_role` is **not** an admin field: it is the seller sub-user claim `STAFF`/`VIEWER` (gateway/internal/platform/auth/auth.go:93–95, 749–759, viewer read-only middleware 323–341). The "assistant" tiers are the `*_SUB_ADMIN` roles.
- Scope invariants: 0222:39–60; parent role check 0222:63–68; last-super guard 0179:146–162; audit actor vocabulary 0222:71–77.
- Grant machinery: `admins.grant_history` (0179:83–95) and maker–checker `admins.approval_requests` (0179:99–121).

**Who can create/control whom** — gateway/internal/hierarchy/repo.go:
- `SUPER_SUB_ADMIN` / `SUPER_ZONAL_ADMIN`: only a super role holding `hierarchy.subAdmins.manage` / `hierarchy.zonalAdmins.manage` + `hierarchy.zonalDistricts.assign` (Create rules 527–550); a zonal admin must name ≥1 valid district.
- `DISTRICT_SUB_ADMIN`: only a `DISTRICT_ADMIN` holding `hierarchy.districtTeam.allow` **and** the `canManageSubAdmins` delegation flag, always inside its own district (551–563), capabilities a subset of its own (`normalizeCapabilities` 600–627, `DelegableSubset` in authorizeUpdate 657–668), quota `maxSubAdmins` (default 10, 276–296).
- Updates/deletes: authorizeUpdate (630–730) / authorizeDelete (732–750) — nobody edits their own grant; the owner account is never editable through the hierarchy; only SUPER_ADMIN may change delegation policy (642–651).
- Capability vocabulary + route→capability map: gateway/internal/platform/authz/authz.go. Covers seller approval (`sellers.review` line 193–195), seller deactivation/deletion (`sellers.delete` 200–201, `sellers.manage` 196–199 incl. `PATCH /sellers/{id}/platform-fee` 198), item verification (`catalog.manage`/`categories.manage` 74–79), payouts (`payouts.read|markPaid` 97–99), rider verification (`riders.manage` 208, `riders.blacklist` 82), seller store offers (`promo.manage` 173–175), item override (`items.override` 158), district payouts (`districtAdmins.*` 156–157).

**Gap — Jilla/Zonal tiers are not wired:** `RoleJillaAdmin`, `RoleJillaSubAdmin`, `RoleZonalAdmin`, `RoleZonalSubAdmin` constants exist (auth.go:47–55) and the DB allows them (0222), but:
- the hierarchy create API rejects them ("role must be SUPER_SUB_ADMIN, SUPER_ZONAL_ADMIN or DISTRICT_SUB_ADMIN", repo.go:565);
- `isDelegatedRole` (auth.go:344–350), `AdminScope` (431–447) and `AllowedDistricts` (452–471) all omit them, so such a login would be refused everywhere by `RequireRole`.
No writer anywhere sets those roles. The 4-tier "Super Admin / Super Sub-Admin / Super Zone Admin / Jilla / District / District Sub-Admin / Zonal" model is only fully realised for the 0179 roles; the 0222 additions are dormant schema.

### 2.3 District payout accounts
- Table `admins.district_payout_accounts` (mig/0222:156–181): `beneficiary_name`, `bank_name`, `account_number` (9–18 digits), `ifsc_code` regex, `upi_id`, `status ∈ {PENDING, VERIFIED, REJECTED}`, `submitted_by`, `reviewed_by/at`; **unique live account per district** (`where status='VERIFIED'`, 174–176). RLS enabled — bank PII never readable by direct Supabase clients (183–184).
- Gateway: gateway/internal/districts/payouts.go (`SubmitPayoutAccount` always PENDING 47–72; list for the Super Admin queue 74+; review). Routes mapped in authz.go:156–157 (`GET /admin/district-payout-accounts`, `PATCH /admin/district-payout-accounts/{id}`).
- Portal: app/admin/super/district-payouts/ (page.client.tsx) with `reviewPayoutAccount()` (client/web/platform/src/lib/api/index.ts:5075–5079).

### 2.4 District vertical toggles (MART/FOOD/PHARMA) + customer gating
- District-level switches: `admins.district_master.mart_enabled/food_enabled/pharma_enabled` (0222:82–87), backfilled from the per-admin ticks (0222:106–151). Per-admin ticks: `admins.district_admins.mart_access/food_access/pharma_access` (mig/0130:10–13), written by `POST /district-admins`.
- Availability rule (single definition): gateway/internal/districts/verticals.go `districtAvailableExpr` (38–48) = district-master flag **AND** `bool_or` over active district admins (a district with no active admins is all-on). Toggled via `PATCH /admin/districts/{code}/toggle` (authz.go:54); visit counters `admins.district_vertical_views` (mig/0178:18–26; verticals.go:83–128) reset when a vertical goes live again (104–117).
- Customer app: client/mobile/src/services/serviceability.ts reads `GET /geo/districts` district master (incl. `verticals`, lines 8–27, 268) and matches by folded district name / nearest active centroid (112–175, 203–222, 60 s cache 37–60). Gate hook: client/mobile/src/hooks/useVerticalGate.ts:24 — `blocked = status === 'serviceable' && verticals[vertical] === false`; while blocked it POSTs `/geo/district-verticals/view` (26–29). Screen: client/mobile/src/components/shared/VerticalUnavailablePage.tsx:71 — "We will be sooner in your location".

---

## Pipeline 3 — User 360, streaks, coins, search keywords, referrals

### 3.1 User list & 360 (/admin/super/users)
- List sorted newest-joined: `checkout.users` ordered `created_at desc` via index `users_created_idx` (mig/0180:6–7). Portal: app/admin/super/users/page.client.tsx (63–69 `useCustomers`, search + state/district filters, pagination).
- **All requested metrics exist** on `GET /admin/users/{id}/360` (gateway/internal/users/users.go:32–37):
  - Summary: joinedAt, totalOrders, paidOrders, cancelled count, totalPaid (structs 40–50; SQL 126–136, cancelled = status ∈ Cancelled/REJECTED/RETURNED).
  - Payment split UPI / COD-Cash / COD-GPay (52–57; SQL 131–133 on `payment_mode`).
  - Vertical mix Mart/Food/Pharma(+OTHER) — counted on **order lines** joined to `catalog.products` (59–65; SQL 139–150; note it counts lines, not distinct orders).
  - Loyalty: coin balance (`rewards.balances.coins`), current `streak`, `streakTarget = 7` (→ "X / 7"), 6th-day achieved (`STREAK` ledger rows with `streak_day = 6`), 7th-day achieved (`streak_day >= 7`), 6th- and 7th-day **discount-usage** counts (`REDEEM` ledger rows after the milestone grant) (67–78; SQL 151–169; zeroed card when no rewards row 166–168).
  - Search keywords per vertical from `analytics.user_search_logs` (mig/0223:21–33; SQL users.go:216–251, top 10 per vertical). Written by the search context's `querylog.go` (gateway/internal/search/querylog.go).
  - Used-discount-offers list: distinct coupon codes from `promo.coupon_redemptions` (177–194).
  - Unified order ledger: last 50 orders with `payment_mode`, `total_charged_paisa`, `coupon_code`, `tip_paisa` (93–102; SQL 196–212).
- Only thing missing relative to the ask: a *platform-wide* (cross-user) keyword-frequency board on the users page — keywords are per-customer only.

### 3.2 Referral system (50 Faazio Coins after first completed order)
- Schema: `rewards.referrals` (mig/0223:41–58) — `referee_user_id` unique, `reward_coins` default 50, `status ∈ {PENDING, REWARDED, CANCELLED}`, `qualifying_order_id`, `rewarded_at`; own never-rotating code on `rewards.balances.referral_code` (0223:62–65), `REFERRAL` ledger type (0223:39).
- Gateway: gateway/internal/rewards/referral.go — mint code `FAZ-XXXXXXXX` (40–57), apply once / never self (`ApplyReferral` 61–103), history (106–124), Super Admin page `ReferralsPage` (127–151) + route `GET /admin/referrals` (gateway/internal/rewards/handler.go:50).
- **Reward triggers only after the referee's first *Delivered* order**: `CreditReferralOnDelivery` runs on the delivery DROP transaction (referral.go:153–158) wired at composition root — gateway/internal/server/router.go:167 `delivery.New(d.Pool).WithDeliveredHook(rewards.CreditReferralOnDelivery)`. `payoutReferralTx` (177–227) flips PENDING→REWARDED only when the delivered order is the referee's first `Delivered` (SQL 178–187, first-order guard `count(*) = 1`), then credits `rewards.balances` + a `REFERRAL` ledger row. Idempotent on replay. A parallel DB function `rewards.reward_referral` exists with the same guard (0223:69–107).
- Customer app: client/mobile/src/features/rewards/ReferralScreen.tsx; flows documented in docs/user-interaction-workflow/customer/profile/referral.md:22–29 (client never triggers the payout).
- Super Admin view: app/admin/super/referrals/ page.

---

## Pipeline 4 — Onboarding parity, seller search, devices, coupons & store offers

### 4.1 Sell-with-us parity & drafts
- Customer app `SellerRegistrationScreen` (client/mobile/src/features/seller-onboarding/SellerRegistrationScreen.tsx, 2812 lines): documented 2 steps — "Step 1 Business account: owner, one shop, category, shop photo, shop pin → Next / Step 2 Owner PAN, the category licence, payout bank and passbook" (384–385). **Category + sub-category selection exists in the app** (server-owned taxonomy fetch per app brand 515–541; root category options 874–883; sub-category leaves 884–925; multi-leaf 0211 / Food restaurant-types 0229 mirrored at 241–291, 339–353).
- Admin district seller page: app/admin/district/sellers/[id]/page.client.tsx (922 lines).
- Server drafts: `sellers.drafts` (mig/0164, details 0184) written by gateway/internal/sellers/draft.go — `DraftDetails` stores every typed field incl. `BusinessAddress` (line 60), `ShopPhoneSameAsOwner` (63), sub-category ids+labels (85–86), restaurant-type ids+labels (90–91), diet (92), attachment *status* only (42–48); images never leave the device (20–27).
- Admin drafts page: app/admin/super/sell-with-us-drafts/ with DraftFormView.tsx rendering sections 01–04 (business / PAN+licence / payout / rate card) with an answered meter (14–38) and sub-category / restaurant-type / diet pills (45–62). **Omitted user-typed fields:** `businessAddress` (stored, never rendered — compare draft.go:60 vs DraftFormView sections) and the `shopPhoneSameAsOwner` "same as owner number" flag (draft.go:63; mobile `sameAsOwnerPhone` client/mobile/src/features/seller-onboarding/sellerDraft.ts:37, 99). `ownerPhoneCountry` is rendered (DraftFormView:204–207). Board routes: `GET /seller-drafts`, `DELETE /seller-drafts/{userId}` (authz.go:182; draft.go:341–377; dismiss excludes submitted applicants repo.go:497–518).

### 4.2 Seller search & logged-in devices
- Search by phone + email: `GET /sellers?q=` (gateway/internal/sellers/handler.go:370–376) → repo query (repo.go:677–694): owner name ILIKE, **contact_email ILIKE**, district/state, store name, and **phone matched on trailing 10 digits** for both the owner phone and every shop phone (0233, lines 680–692) — so "+91 98765 43210", "98765…" all match. Paged keyset (663–721).
- Devices: `admins.portal_sessions.device_label` (mig/0183:6–7), plus `ua_hash`, `ip_hash`, `last_seen_at`, `absolute_expires_at` (mig/0038:27–36) and active-device index (0183:9–12). Endpoints `GET /admin/sellers/{id}/devices` (count + list) and `DELETE /admin/sellers/{id}/devices/{sessionId}` remote sign-out (gateway/internal/portal/handler.go:80–81, 92–93; gateway/internal/portal/device.go:35–99 — DTO 15–31: `sessionId, device, email, role, subRole, signedInAt, lastSeenAt, expiresAt, total`). Sellers can view/end their own via `/sellers/{id}/devices`.
- **Not tracked:** raw user_agent, raw IP, device model/manufacturer — by design the UA is reduced to a coarse label ("Chrome · Windows", "Faazio seller app · Android", device.go:103–180) and IP to a sha256 prefix (0032:48).

### 4.3 Individual coupons & seller store offers
- Coupon caps: `promo.coupons.max_total_uses / per_user_limit / current_uses / store_id / created_by_role` (mig/0223:190–211 + 0225:7–21) and the redemption ledger `promo.coupon_redemptions` with `unique (coupon_id, order_id)` (0223:216–229). **Caps are enforced in the checkout transaction** (gateway/internal/checkout/repo.go:2032–2044): `current_uses < max_total_uses` and the caller's redemption count `< per_user_limit`, else `ErrInvalidCoupon`.
- Super Admin routes: `GET/POST /promo/coupons`, `PUT /promo/coupons/{id}/toggle` (gateway/internal/promo/handler.go:63–65; authz.go:165–168). Page app/admin/super/coupons/.
- Seller-created store offers: gateway/internal/promo/storeoffers.go — seller creates/edits/deletes offers scoped to one of their own stores (`created_by_role='SELLER'`, `scope='STORE'`, `StoreOwned` guard 99–108; routes handler.go:50–53); **Super Admin monitors and edits on `GET/PUT/DELETE /admin/seller-store-offers`** (handler.go:67–69; storeoffers.go:64–198, 297–304; authz.go:173–175). Portal surfaces: app/seller/offers/ and an admin store-offers board.

---

## Pipeline 5 — Product analytics, regional penetration, combos, overrides

### 5.1 Product sales & time/geo filters
- Endpoint `GET /admin/products/{id}/stats?period=day|week|month|year` (gateway/analytics/handler.go:38, 135–147) → `Repo.ProductStats` (finance.go:215–263): sold count + revenue for 1/7/30/365-day buckets **and `ByOffer`** — qty sold grouped by `o.coupon_code` ("offerName, count", 244–253) — under the full `GeoFilter` State→Jilla→District→Zone→Seller scope (43–71). Capability-mapped `analytics.read` (authz.go:178–180).
- **Gap:** the `/admin/super/products` board (app/admin/super/products/page.client.tsx) filters only by review tab, sector, store and free-text query (50–63, 519–577) — it has **no Jilla/District/Zone/State filter and no period/offer-wise sold-count UI**; the drill-down exists server-side but is not wired into this page.

### 5.2 Regional vertical & category penetration ("Mart odutha, Food odutha, enna category oduthu")
- Endpoint `GET /admin/analytics/velocity` (handler.go:37, 125–132) → `Repo.Velocity` (finance.go:135–198): per-vertical (`p.app`) distinct order counts + GMV, then top **5 categories per vertical** (170–197), all inside the same four-tier geo scope. Consumed by the /admin/super dashboard (page.client.tsx:87–91). So active volume by State→District→Zone broken down by Mart/Food/Pharma and top categories **exists**; it is on the super dashboard, not a separate "regional penetration" page.

### 5.3 Seller combos & Super Admin item overrides
- **Combos — schema only, zero code.** `catalog.seller_combos` (mig/0223:171–188, restated 0224:23–40) with `item_ids text[]`, `combo_price_paisa`, `views_count`, `orders_count` (conversion inputs) and `active`. Repo-wide search finds the table **only in those two migrations** — no gateway handler, no portal page, no mobile screen, and nothing ever increments `views_count`/`orders_count`. Sellers cannot create combos today and combo success/conversion cannot be read.
- Super Admin item override: `PATCH /admin/items/product/{id}/override` body `{disabled, reason}` (gateway/internal/catalog/handler.go:122–125, 1644–1676) sets `catalog.products.admin_locked_disabled` + `admin_lock_reason` (mig/0223:112–125, 0224:8–21). A seller can never re-enable a locked listing through the seller surfaces (0223 header 109–111).
- **Gap:** the same lock columns exist on `directory.menus` (0223:117–120) but **no admin route sets them** — the override route is products-only, so Food dishes have the schema for admin locking without an API.

---

## Pipeline 6 — Item transliteration & Food timing-only availability

### 6.1 Multi-language transliteration on seller add-item
- Endpoint `GET /transliterate?lang=ta|kn|hi|ml|all` (gateway/internal/translit/handler.go:30–43; `lang=all` fills all four in one round-trip, 63–75).
- Tamil: dictionary (Aksharantar via the voice package) + deterministic syllable rules with grantha letters and loan-gemination (gateway/internal/translit/translit.go:1–11, 52–102, 245–300; verbatim rules for digits/units/non-Latin 217–240).
- Kannada routes to `voice.SpellKannada` so the write path and the spoken-word index never disagree; Hindi/Malayalam share a rule engine (gateway/internal/translit/scripts.go:1–13, 41–87, 199–267; per-language dictionary spellings 183–196; `TransliterateAll` 111–118).
- Seller portal: every translated name field auto-fills while the operator types and stays editable with per-language dirty-tracking and "Reset to auto" (client/web/platform/src/components/sellers/AutoTransliterateFields.tsx:48–134); used by app/seller/products/new, app/seller/products/[id]/edit and app/seller/menus page clients. The seller mobile app is a WebView of the same portal (client/mobile/src/features/seller-partner/screens/SellerWebViewScreen.tsx), so it inherits identical behaviour.
- Server-side write paths auto-spell **Tamil only** when `name_ta` is blank (gateway/internal/catalog/repo.go:1735, 2047; gateway/internal/directory/repo.go:2051) and build `phonetic_aliases` (catalog/repo.go:1827, 2065; directory/repo.go:2096). **Gap:** a blank Kannada/Hindi/Malayalam field on a seller write is *not* spelled server-side — only Tamil is (portal blanks remain "not translated yet", falling back to English on read; DB shape `name_kn/name_hi/name_ml` + `translations` jsonb + sync trigger, mig/0214:1–22, 60–100; five-language `preferred_language`, 0214:388–409). Admin category/attribute editors do spell any language server-side (gateway/internal/categories/attributes.go:96, repo.go:706).

### 6.2 Item edits, store timing, and strict timing-only Food availability
- Listed-item edits: `PUT/DELETE /seller/products/{id}`, trash + restore, group delete (gateway/internal/catalog/handler.go:97–107, 100–105); Food dishes edited in app/seller/menus/page.client.tsx (with translation fields 652–660). Moderation statuses (`requested` items) flow through the pending-review queues (app/admin/super/products tabs 52–63; app/admin/district/products/queue).
- Store hours: `directory.stores.open_time/close_time` (mig/0155), manual close (0199), `paused_until / open_override_until / rush_prep_buffer_mins` (0213; asserted in gateway/cmd/dbcheck/main.go:51–52). Server rule `storehours.IsOpen` (checkout service.go:530); customer mirror incl. `isOpen` server verdict, pause notes and rush copy (client/mobile/src/utils/storeHours.ts:127–178).
- Dish/product slots: `availability_slots` IST windows, `[]` = inherit store (mig/0195:11–20 + evaluator 33–84); editor on the menus page (page.client.tsx:39, 1605–1613 with the store window shown) and the product edit page. Checkout re-checks per-line windows in the placement transaction (service.go:537–547 + `AssertStoresOpenTx` 806–815) with the "which line reopens when" 409 (239–265).
- **Timing-only availability:** `timing_only_mode` on `catalog.products` and `directory.menus` (0223:115, 120; 0224:8–16, 42–45). SQL evaluator `is_item_available_ist_timed` (0223:131–166; final semantics 0226:11–52 — an empty/malformed slot list **inherits the store rule**, reversing 0223's "never available" wording; the function has no DB callers — the Go engine is authoritative). Go rule `storehours.IsItemAvailableTimed` (gateway/internal/platform/storehours/storehours.go:186–199, tests 260–290: item window is the whole rule; a paused shop still closes it). Feeds honour it: catalog/repo.go:54/803–808/1025–1032 and directory/repo.go:327/465–470/2326–2332; the 0226 timing-only flags zip with checkout's slots via `TimingOnlyModes` (directory/repo.go:2398–2432).
  - **Gap 1:** checkout placement still uses the plain rule — `CreateOrder` calls `storehours.IsItemAvailable` (service.go:538–546) and `ItemSlots` returns slots only (checkout/repo.go:1737–1751), never consulting `timing_only_mode`, even though `directory.IsItemOrderable` (directory/repo.go:2452–2459) exists precisely for that. Net effect: a timing-only dish is orderable inside its slots but *also* gated by the store's open hours at checkout — stricter than the documented "store hours stop mattering" rule (storehours.go:187–190).
  - **Gap 2:** the seller portal exposes the timing-only toggle on the **product edit** page only (app/seller/products/[id]/edit/page.client.tsx, 5 `timingOnly` matches); the **Food menus editor has none**, so a merchant cannot switch it on for a dish from the UI even though the schema/feeds support it.

---

## Cross-cutting gap register
| # | Finding | Evidence |
|---|---|---|
| G1 | Multi-seller orders never auto-dispatch (single-store guard) | gateway/checkout/handler.go:1699 |
| G2 | `/admin/orders` lacks zone + payment-mode filters; rows lack payment_mode/tip/splits | checkout/handler.go:1310–1323; repo.go:184–221 |
| G3 | JILLA_ADMIN / ZONAL_ADMIN roles dormant (no create path, no scope wiring) | auth.go:47–55, 344–350, 431–471; hierarchy/repo.go:565 |
| G4 | Other devices' 15-min access tokens survive a password change until next refresh | portal/handler.go:1189–1192 |
| G5 | 360 vertical mix counts order *lines*, not distinct orders | users.go:139–150 |
| G6 | Draft board hides `businessAddress` + `shopPhoneSameAsOwner` | sellers/draft.go:60,63 vs DraftFormView.tsx |
| G7 | Device records store hashed UA/IP + coarse label only (no raw UA/IP/model) | 0038:27–36; 0183:6–7; device.go:103–180 |
| G8 | `catalog.seller_combos` has no API/UI; counters never increment | only 0223/0224 mention it |
| G9 | No admin route to lock a Food *dish* (menus lock columns unused) | 0223:117–120 vs authz.go:158 |
| G10 | `/admin/super/products` page lacks geo/period/offer drill-down UI | page.client.tsx:50–63, 519–577 |
| G11 | Checkout placement ignores `timing_only_mode` (uses plain `IsItemAvailable`) | checkout/service.go:537–547; directory/repo.go:2452–2459 unused |
| G12 | Seller portal timing-only toggle missing on the Food menus editor | menus/page.client.tsx vs products/[id]/edit |
| G13 | Seller writes auto-spell Tamil only; kn/hi/ml blanks not server-spelled | catalog/repo.go:1735; directory/repo.go:2051 |
| G14 | 0223 vs 0226 conflict on empty-slot semantics (0226 wins; SQL evaluator has no callers) | 0223:149–151 vs 0226:32–37 |
