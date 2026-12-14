# Implementation Facts — feat/platform-commerce-rbac-and-analytics

Verified facts only (file:line). Append after every batch of reads. Newest at the bottom.

## Migrations (new, additive; highest existing was 0220)
- `0221_order_splits_and_cod_mode.sql` — checkout.order_splits, split_id on order_items/tax_invoices/delivery_orders, payment_mode/collected_mode/collected_amount_paisa on checkout.orders + delivery.delivery_orders, backfill.
- `0222_jilla_hierarchy_district_verticals_payout_accounts.sql` — roles + JILLA_ADMIN/ZONAL_ADMIN (+JILLA_SUB_ADMIN/ZONAL_SUB_ADMIN), scope_jillas/scope_zones, district_master.jilla_code/zone_code/mart|food|pharma_enabled (seeded from 0130 roster), admins.district_payout_accounts.
- `0223_user_search_logs_and_referrals.sql` — analytics.user_search_logs, rewards.referrals, rewards.balances.referral_code (+unique), enum reward_entry_type += REFERRAL.
- `0224_item_admin_lock_timing_schedules_seller_combos.sql` — admin_locked_disabled/admin_lock_reason/timing_only_mode on catalog.products + directory.menus; catalog.seller_combos.
- `0225_coupon_caps_seller_store_offers_order_tip.sql` — promo.coupons caps/store_id/created_by_role, promo.coupon_redemptions, checkout.orders coupon_code/tip_paisa.

## Schema facts read
- checkout.orders DDL: 0001_mvp_schemas.sql:159; checkout.users :130; order_items :175.
- promo.coupons DDL: 0015_partner_control.sql:145 (code unique, scope campaign_scope, state_code, sector, value_percent, max_discount_paisa, valid_till, active).
- rewards.balances/ledger: 0008_rewards.sql:11/:21; enum reward_entry_type :9.
- delivery.delivery_orders DDL: 0042_delivery.sql:137; tip_paisa added 0204:19.
- avail slots `availability_slots` jsonb on products+menus: 0195:12,15.
- admins.district_master: 0046:12; updated_at + touch trigger 0114. util.touch_updated_at exists (0014:15, `create or replace`).
- admin roles 0179: portal_users_role_check/scope_check/parent check/audit actor check.

## Gateway facts
- router.go mounts all contexts; `writeInvalidation` table at router.go ~390.
- checkout.Service.CreateOrder: service.go:303; InsertOrderTx: repo.go:1889 (inserts order, items, invoices `on conflict (order_id) do nothing`, payments[0], idempotency).
- checkout Order struct repo.go:81; OrderLineItem repo.go:63; taxmath.Invoice service.go:154.
- delivery MarkPaymentReceived: payout_repo.go:426 (signature `(ctx, riderID, stopID, orderID)`), handler.go:1759.
- districts/verticals.go uses admins.district_admins flags (districtAvailableExpr).
- capabilities.json roles: SUPER_ADMIN ["*"], SUPER_SUB_ADMIN, SUPER_ZONAL_ADMIN, DISTRICT_ADMIN...
- search handler Register: handler.go:~100 `r.Get("/search", h.search)`.

## Next
- [ ] repos: portal, hierarchy, admins, district master
