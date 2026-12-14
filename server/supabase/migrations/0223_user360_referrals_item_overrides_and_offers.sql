-- 0223_user360_referrals_item_overrides_and_offers.sql
-- Why: four gaps behind one migration — (a) the Super Admin's User 360 page has no search log
-- to show "what this customer hunts for", (b) a referral had no ledger of its own so 50 Faazio
-- Coins could be credited twice, (c) a Super Admin could not lock a listing a seller kept
-- re-enabling, and a timed dish could not be scheduled without inheriting the store's whole day,
-- and (d) a seller could not run a capped coupon, a combo, or a store-specific customer offer.
--
-- Additive only (never rewrites 0001–0222). Idempotent. Never auto-run on Render.
--
-- Authorities: docs/architecture/db-schema.md §11 (analytics) + §12.3 (rewards) + §7 (catalog,
-- promo, checkout), docs/architecture/monolith-breakdown.md §1 (analytics / rewards / catalog /
-- promo / checkout rows), docs/user-interaction-workflow/seller/web-portal/user-360.md.

create schema if not exists analytics;

-- ================================================================ (a) User 360 search keywords
-- One row per typed search, normalised (lowercased, trimmed, collapsed whitespace) by the gateway.
-- `vertical` is what the customer was looking in, so the 360 page shows three separate columns.
create table if not exists analytics.user_search_logs (
  id            bigserial primary key,
  user_id       text not null,
  vertical      text not null check (vertical in ('ALL', 'MART', 'FOOD', 'PHARMA')),
  query_norm    text not null check (char_length(query_norm) between 1 and 120),
  district_code text not null default '',
  created_at    timestamptz not null default now()
);

create index if not exists user_search_logs_user_idx
  on analytics.user_search_logs (user_id, vertical, query_norm);
create index if not exists user_search_logs_created_idx
  on analytics.user_search_logs (created_at desc);

-- ================================================================ (b) referral ledger
-- One referral per referee (referee_user_id is unique): a second signup with the same code from
-- the same friend can never mint a second reward. The 50 coins land only when the referee's FIRST
-- order reaches DELIVERED, which is what `qualifying_order_id` records.
alter type reward_entry_type add value if not exists 'REFERRAL';

create table if not exists rewards.referrals (
  referral_id         text primary key,
  referrer_user_id    text not null references checkout.users (user_id) on delete cascade,
  referee_user_id     text not null unique references checkout.users (user_id) on delete cascade,
  referral_code       text not null check (char_length(referral_code) between 4 and 32),
  reward_coins        int4 not null default 50 check (reward_coins > 0),
  status              text not null default 'PENDING'
                      check (status in ('PENDING', 'REWARDED', 'CANCELLED')),
  qualifying_order_id text,
  rewarded_at         timestamptz,
  created_at          timestamptz not null default now(),
  check (referrer_user_id <> referee_user_id)
);

create index if not exists referrals_referrer_idx
  on rewards.referrals (referrer_user_id, created_at desc);
create index if not exists referrals_pending_idx
  on rewards.referrals (status, created_at desc) where status = 'PENDING';

-- A customer's own shareable code. It is minted once and never rotated, so a shared link still
-- resolves after a reinstall; the claim is guarded by its uniqueness.
alter table rewards.balances
  add column if not exists referral_code text;
create unique index if not exists rewards_balances_referral_code_uniq
  on rewards.balances (referral_code) where referral_code is not null;

-- Credit the referrer exactly once, on the referee's first DELIVERED order. The guard is the
-- `status = 'PENDING'` row lock, so two concurrent DELIVERED transitions cannot both pay.
create or replace function rewards.reward_referral(p_referee text, p_order text)
returns boolean language plpgsql as $$
declare
  v_referral  rewards.referrals;
  v_ledger_id text;
begin
  select * into v_referral
    from rewards.referrals
   where referee_user_id = p_referee and status = 'PENDING'
     for update;
  if not found then
    return false;
  end if;

  -- Only the referee's first order qualifies: a later order must not resurrect a lapsed referral.
  if exists (select 1 from checkout.orders o
              where o.user_id = p_referee
                and o.order_id <> p_order
                and o.placed_at < (select placed_at from checkout.orders where order_id = p_order)) then
    update rewards.referrals set status = 'CANCELLED' where referral_id = v_referral.referral_id;
    return false;
  end if;

  v_ledger_id := 'rw-ref-' || v_referral.referral_id;
  insert into rewards.ledger (id, user_id, type, coins, rupees, order_id)
  values (v_ledger_id, v_referral.referrer_user_id, 'REFERRAL', v_referral.reward_coins, 0, p_order)
  on conflict (id) do nothing;

  insert into rewards.balances (user_id, coins)
  values (v_referral.referrer_user_id, v_referral.reward_coins)
  on conflict (user_id) do update
     set coins = rewards.balances.coins + excluded.coins,
         updated_at = now();

  update rewards.referrals
     set status = 'REWARDED', rewarded_at = now(), qualifying_order_id = p_order
   where referral_id = v_referral.referral_id;
  return true;
end $$;

-- ================================================================ (c) admin lock + timing-only
-- A Super Admin disables a listing; the seller can then never re-enable it through the seller
-- app or the portal. `admin_lock_reason` is what the seller reads on the locked card.
alter table catalog.products
  add column if not exists admin_locked_disabled boolean not null default false,
  add column if not exists admin_lock_reason    text not null default '',
  add column if not exists timing_only_mode     boolean not null default false;

alter table directory.menus
  add column if not exists admin_locked_disabled boolean not null default false,
  add column if not exists admin_lock_reason    text not null default '',
  add column if not exists timing_only_mode     boolean not null default false;

create index if not exists products_admin_locked_idx
  on catalog.products (admin_locked_disabled) where admin_locked_disabled;
create index if not exists menus_admin_locked_idx
  on directory.menus (admin_locked_disabled) where admin_locked_disabled;

-- Timing-only items join the one evaluator as an extra defaulted argument, never a second overload
-- (`cmd/dbcheck` asserts `public.is_item_available_ist` is a single function, and every 3-, 4-, 5-,
-- 6- and 7-argument caller keeps resolving to it unchanged). When `timing_only` is true the item's
-- own slot list alone decides availability, and an item in that mode with no slots is never
-- available; a paused store still closes it, and a running hours override still opens it.
drop function if exists public.is_item_available_ist(text, text, jsonb, timestamptz, boolean, timestamptz, timestamptz);

create or replace function public.is_item_available_ist(
  store_open text,
  store_close text,
  slots jsonb,
  ts timestamptz default now(),
  manual_closed boolean default false,
  paused_until timestamptz default null,
  open_override_until timestamptz default null,
  timing_only boolean default false
) returns boolean
language plpgsql stable as $$
declare
  now_m       int;
  open_m      int;
  close_m     int;
  store_ok    boolean;
  override_on boolean;
  slot_ok     boolean := false;
  slot        jsonb;
  start_m     int;
  end_m       int;
begin
  -- A manual pause outranks everything until it expires; an indefinite pause never expires.
  if coalesce(manual_closed, false)
     and (paused_until is null or paused_until > ts) then
    return false;
  end if;

  now_m := public.ist_clock_minutes(to_char(ts at time zone 'Asia/Kolkata', 'HH24:MI'));
  if now_m is null then
    return true;
  end if;

  -- A timing-only item is sold in its own windows alone: the store's day never opens it.
  if not coalesce(timing_only, false) then
    -- A running temporary hours override opens the shop outside its window (MART, FOOD, PHARMA).
    override_on := open_override_until is not null and open_override_until > ts;

    open_m  := public.ist_clock_minutes(store_open);
    close_m := public.ist_clock_minutes(store_close);
    if open_m is null or close_m is null or open_m = close_m then
      store_ok := true;
    elsif open_m < close_m then
      store_ok := now_m >= open_m and now_m < close_m;
    else
      store_ok := now_m >= open_m or now_m < close_m;
    end if;
    if not store_ok and not override_on then
      return false;
    end if;
  end if;

  if slots is null or jsonb_typeof(slots) <> 'array' or jsonb_array_length(slots) = 0 then
    -- No windows: the store's own hours already decided, and a timing-only item is never open.
    return not coalesce(timing_only, false);
  end if;

  for slot in select value from jsonb_array_elements(slots) loop
    start_m := public.ist_clock_minutes(slot->>'start');
    end_m   := public.ist_clock_minutes(slot->>'end');
    continue when start_m is null or end_m is null or start_m = end_m;
    if start_m < end_m then
      slot_ok := slot_ok or (now_m >= start_m and now_m < end_m);
    else
      slot_ok := slot_ok or (now_m >= start_m or now_m < end_m);
    end if;
  end loop;

  return slot_ok;
end $$;

comment on function public.is_item_available_ist(text, text, jsonb, timestamptz, boolean, timestamptz, timestamptz, boolean) is
  'The one selling-window rule: pause, then hours override, then the store window (skipped for a timing-only item), then the item slots.';

-- ================================================================ (c) seller combos
-- A priced bundle of the seller's own items. `item_ids` is a text[] of catalog.products ids for
-- a Mart/Pharma combo and directory.menus dish ids for a Food combo (the seller's `app` decides).
create table if not exists catalog.seller_combos (
  combo_id          text primary key,
  seller_id         text not null references sellers.sellers (seller_id) on delete cascade,
  store_id          text not null references directory.stores (id) on delete cascade,
  name              text not null check (char_length(name) between 1 and 120),
  translations      jsonb not null default '{}'::jsonb,
  item_ids          text[] not null check (cardinality(item_ids) >= 2),
  combo_price_paisa  int8 not null check (combo_price_paisa > 0),
  views_count       int8 not null default 0 check (views_count >= 0),
  orders_count      int8 not null default 0 check (orders_count >= 0),
  active            boolean not null default true,
  created_at        timestamptz not null default now()
);

create index if not exists seller_combos_store_idx
  on catalog.seller_combos (store_id, created_at desc) where active;
create index if not exists seller_combos_seller_idx
  on catalog.seller_combos (seller_id, created_at desc);

-- ================================================================ (d) coupon caps + store offers
-- A coupon is either platform-wide (store_id null, created by SUPER_ADMIN) or scoped to one store
-- (a seller-created customer offer). `current_uses` is the denormalised counter the checkout
-- compares against `max_total_uses` inside the same transaction that writes the redemption row.
alter table promo.coupons
  add column if not exists max_total_uses  int4,
  add column if not exists per_user_limit int4 not null default 1,
  add column if not exists current_uses   int4 not null default 0,
  add column if not exists store_id       text references directory.stores (id) on delete cascade,
  add column if not exists created_by_role text not null default 'SUPER_ADMIN';

alter table promo.coupons drop constraint if exists coupons_created_by_role_check;
alter table promo.coupons
  add constraint coupons_created_by_role_check
  check (created_by_role in ('SUPER_ADMIN', 'SELLER'));
alter table promo.coupons drop constraint if exists coupons_limits_check;
alter table promo.coupons
  add constraint coupons_limits_check
  check ((max_total_uses is null or max_total_uses > 0)
         and per_user_limit > 0
         and current_uses >= 0
         and (max_total_uses is null or current_uses <= max_total_uses));

create index if not exists coupons_store_idx
  on promo.coupons (store_id, created_at desc) where store_id is not null;

-- The redemption ledger: the cap is enforced against these rows, never against a client counter.
-- `unique (coupon_id, order_id)` makes a replay of the same order a no-op instead of a second use.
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

-- ================================================================ (d) order-level coupon + tip
-- The applied coupon code and the customer's tip live on the order, so order-level analytics and
-- the rider's 100%-pass-through tip never need a recomputation from another table.
alter table checkout.orders
  add column if not exists coupon_code text not null default '',
  add column if not exists tip_paisa    int8 not null default 0 check (tip_paisa >= 0);

create index if not exists orders_coupon_idx
  on checkout.orders (coupon_code) where coupon_code <> '';
create index if not exists orders_tip_idx
  on checkout.orders (tip_paisa) where tip_paisa > 0;
