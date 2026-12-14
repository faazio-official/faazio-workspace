-- 0225_coupon_caps_seller_store_offers_order_tip.sql
-- Why: a coupon had no usage ceiling, sellers had no way to run a customer offer on their own store,
-- and order analytics had to join the payment ledger to learn the coupon and the tip of an order.
--
-- Additive only. Idempotent. Never auto-run on Render.

alter table promo.coupons
  add column if not exists max_total_uses  int4,
  add column if not exists per_user_limit  int4 not null default 1,
  add column if not exists current_uses    int4 not null default 0,
  add column if not exists store_id        text references directory.stores (id) on delete cascade,
  add column if not exists created_by_role text not null default 'SUPER_ADMIN';

alter table promo.coupons
  drop constraint if exists coupons_usage_caps_check;
alter table promo.coupons
  add constraint coupons_usage_caps_check check (
    (max_total_uses is null or max_total_uses > 0)
    and per_user_limit > 0
    and current_uses >= 0
  );

create index if not exists coupons_store_idx
  on promo.coupons (store_id, active) where store_id is not null;

create table if not exists promo.coupon_redemptions (
  id             bigserial primary key,
  coupon_id      text not null references promo.coupons (coupon_id) on delete cascade,
  user_id        text not null,
  order_id       text not null,
  discount_paisa int8 not null check (discount_paisa >= 0),
  redeemed_at    timestamptz not null default now(),
  unique (coupon_id, order_id)
);

create index if not exists coupon_redemptions_user_idx
  on promo.coupon_redemptions (coupon_id, user_id);

alter table checkout.orders
  add column if not exists coupon_code text not null default '',
  add column if not exists tip_paisa    int8 not null default 0 check (tip_paisa >= 0);

comment on column promo.coupons.store_id is
  'Store-scoped customer offer created by a seller (0225). Null = platform coupon.';
