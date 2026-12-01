-- Faazio MVP — seller self-serve ads engine: prepaid wallet, CPC-only billing, dedup ledgers.
-- Authority: docs/architecture/db-schema.md §12.17 (ads), monolith-breakdown.md §1 (ads ownership),
-- caching-cloudflare-valkey.md §5 (live rail cache).
--
-- Why: `ads.sponsored_slots` (0015) counts impressions/clicks with no money and no per-day dedupe.
-- This migration adds the billing engine behind the three seller-buyable rails (HOME_TOP,
-- SPONSORED_SHOWCASE, SECTOR_RAIL):
--   * ads.wallets + ads.wallet_ledger — one prepaid rupee wallet per seller (paisa internally);
--   * ads.rate_card — editable per-placement/sector CPC + minimum top-up (Super Admin);
--   * ads.ad_orders + ads.ad_order_items — the campaign (budget cap) and its served products. The
--     item's `slot_id` keeps the existing mobile/attribution contract;
--   * ads.ad_views / ads.ad_clicks — deduplicated daily ledgers (1 view per subject/slot/IST-day,
--     1 billable click per subject/order/product/IST-day).
--
-- Views are free (analytics only); money moves only on a unique valid click. Additive and
-- idempotent — safe to re-run. Old `ads.sponsored_slots` rows stay for audit; LIVE demo rails are
-- copied into the new engine so QA keeps a populated feed.

begin;

-- ================================================================ enums
do $$ begin
  create type ad_order_status as enum ('ACTIVE', 'PAUSED', 'EXHAUSTED', 'ENDED');
exception when duplicate_object then null; end $$;

do $$ begin
  create type ad_wallet_entry_kind as enum ('TOPUP', 'CLICK', 'REFUND', 'ADJUSTMENT');
exception when duplicate_object then null; end $$;

-- ================================================================ prepaid wallet
create table if not exists ads.wallets (
  seller_id             text primary key references sellers.sellers (seller_id) on delete cascade,
  balance_paisa         int8 not null default 0 check (balance_paisa >= 0),
  lifetime_topup_paisa  int8 not null default 0 check (lifetime_topup_paisa >= 0),
  updated_at            timestamptz not null default now()
);

create table if not exists ads.wallet_ledger (
  entry_id            text primary key,
  seller_id           text not null references sellers.sellers (seller_id) on delete cascade,
  kind                ad_wallet_entry_kind not null,
  amount_paisa        int8 not null,                    -- signed: + top-up, - click debit
  balance_after_paisa int8 not null check (balance_after_paisa >= 0),
  order_id            text,
  click_id            text,
  note                text not null default '' check (char_length(note) <= 200),
  created_at          timestamptz not null default now()
);
create index if not exists wallet_ledger_seller_idx on ads.wallet_ledger (seller_id, created_at desc);

-- ================================================================ rate card (Super Admin)
-- sector null = the fallback rate for that placement. MART defaults to ₹2/click; FOOD & PHARMA ₹4.
create table if not exists ads.rate_card (
  rate_id         text primary key,
  placement       ad_placement not null,
  sector          app_brand,                              -- null = "any sector" default
  cpc_paisa       int4 not null check (cpc_paisa > 0),
  min_topup_paisa int8 not null default 20000 check (min_topup_paisa > 0),
  is_active       boolean not null default true,
  updated_at      timestamptz not null default now()
);
create unique index if not exists rate_card_sector_idx
  on ads.rate_card (placement, sector) where sector is not null;
create unique index if not exists rate_card_default_idx
  on ads.rate_card (placement) where sector is null;

-- ================================================================ campaigns (orders) + served items
create table if not exists ads.ad_orders (
  order_id    text primary key,
  seller_id   text not null references sellers.sellers (seller_id) on delete cascade,
  budget_paisa int8 not null check (budget_paisa > 0),
  spent_paisa int8 not null default 0 check (spent_paisa >= 0),
  status      ad_order_status not null default 'ACTIVE',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists ad_orders_seller_idx on ads.ad_orders (seller_id, created_at desc);
create index if not exists ad_orders_active_idx on ads.ad_orders (status) where status = 'ACTIVE';

-- One served product on one placement. `slot_id` is the id the app reports back for impressions,
-- clicks and checkout attribution (same field as the legacy `ads.sponsored_slots.slot_id`).
create table if not exists ads.ad_order_items (
  slot_id           text primary key,
  order_id          text not null references ads.ad_orders (order_id) on delete cascade,
  seller_id         text not null references sellers.sellers (seller_id) on delete cascade,
  product_id        text not null check (char_length(product_id) between 1 and 64),
  placement         ad_placement not null,
  state_code        char(2),
  store_id          text,
  cpc_paisa         int4 not null check (cpc_paisa > 0),  -- rate locked at launch
  views             int4 not null default 0 check (views >= 0),
  clicks            int4 not null default 0 check (clicks >= 0),
  orders_attributed int8 not null default 0 check (orders_attributed >= 0),
  revenue_paisa     int8 not null default 0 check (revenue_paisa >= 0),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (order_id, product_id, placement)
);
create index if not exists ad_order_items_serve_idx
  on ads.ad_order_items (placement, order_id);

-- ================================================================ deduplicated daily ledgers
-- A subject key is either 'u:<app-user-id>' or 'd:<device-id>' so guest and signed-in events dedupe
-- independently; `POST /ads/events/claim` reconciles the device keys onto the user for the IST day.
create table if not exists ads.ad_views (
  view_id     bigserial primary key,
  subject_key text not null check (char_length(subject_key) between 3 and 96),
  slot_id     text not null references ads.ad_order_items (slot_id) on delete cascade,
  placement   ad_placement not null,
  ist_date    date not null,
  created_at  timestamptz not null default now(),
  unique (subject_key, slot_id, ist_date)
);
create index if not exists ad_views_slot_date_idx on ads.ad_views (slot_id, ist_date);

create table if not exists ads.ad_clicks (
  click_id    text primary key,
  subject_key text not null check (char_length(subject_key) between 3 and 96),
  slot_id     text not null references ads.ad_order_items (slot_id) on delete cascade,
  order_id    text not null references ads.ad_orders (order_id) on delete cascade,
  product_id  text not null check (char_length(product_id) between 1 and 64),
  ist_date    date not null,
  cost_paisa  int4 not null default 0 check (cost_paisa >= 0),
  billed      boolean not null default false,
  created_at  timestamptz not null default now(),
  unique (subject_key, order_id, product_id, ist_date)
);
create index if not exists ad_clicks_order_date_idx on ads.ad_clicks (order_id, ist_date);

-- ================================================================ updated_at triggers
do $$
declare
  target text;
begin
  foreach target in array array[
    'ads.wallets', 'ads.rate_card', 'ads.ad_orders', 'ads.ad_order_items'
  ] loop
    execute format('drop trigger if exists touch_updated_at on %s', target);
    execute format(
      'create trigger touch_updated_at before update on %s
         for each row execute function util.touch_updated_at()', target);
  end loop;
end;
$$;

-- ================================================================ seed rate card
-- Three buyable rails × three sectors. `min_topup_paisa` is ₹200 unless the Super Admin edits it.
insert into ads.rate_card (rate_id, placement, sector, cpc_paisa, min_topup_paisa) values
  ('rc-home-mart',   'HOME_TOP',           'MART',   200, 20000),
  ('rc-home-food',   'HOME_TOP',           'FOOD',   400, 20000),
  ('rc-home-pharma', 'HOME_TOP',           'PHARMA', 400, 20000),
  ('rc-show-mart',   'SPONSORED_SHOWCASE', 'MART',   200, 20000),
  ('rc-show-food',   'SPONSORED_SHOWCASE', 'FOOD',   400, 20000),
  ('rc-show-pharma', 'SPONSORED_SHOWCASE', 'PHARMA', 400, 20000),
  ('rc-sector-mart', 'SECTOR_RAIL',        'MART',   200, 20000),
  ('rc-sector-food', 'SECTOR_RAIL',        'FOOD',   400, 20000),
  ('rc-sector-pharma','SECTOR_RAIL',       'PHARMA', 400, 20000)
on conflict (rate_id) do nothing;

-- ================================================================ migrate the LIVE demo rails
-- Wallets exist for every seller that currently has a LIVE rail; the documented QA seller gets a
-- seeded ₹1,000 credit so the rails render and a click visibly debits the wallet end-to-end.
insert into ads.wallets (seller_id, balance_paisa, lifetime_topup_paisa)
select seller_id, 0, 0
  from (select distinct seller_id from ads.sponsored_slots where status = 'LIVE') s
 where exists (select 1 from sellers.sellers x where x.seller_id = s.seller_id)
on conflict (seller_id) do nothing;

insert into ads.wallets (seller_id, balance_paisa, lifetime_topup_paisa)
select 'sel-tiruchi-01', 100000, 100000
 where exists (select 1 from sellers.sellers where seller_id = 'sel-tiruchi-01')
on conflict (seller_id) do update
  set balance_paisa = greatest(ads.wallets.balance_paisa, 100000),
      lifetime_topup_paisa = greatest(ads.wallets.lifetime_topup_paisa, 100000);

insert into ads.wallet_ledger (entry_id, seller_id, kind, amount_paisa, balance_after_paisa, note)
select 'ad-wlt-demo-seed', 'sel-tiruchi-01', 'TOPUP'::ad_wallet_entry_kind, 100000, 100000,
       'QA seed credit (migration 0160)'
 where exists (select 1 from ads.wallets where seller_id = 'sel-tiruchi-01')
on conflict (entry_id) do nothing;

-- One legacy campaign per seller, capped at ₹1,000. Items are copied with their original slot_id so
-- the app's last-click attribution keeps working unchanged.
insert into ads.ad_orders (order_id, seller_id, budget_paisa, spent_paisa, status)
select 'ad-ord-legacy-' || seller_id, seller_id, 100000, 0, 'ACTIVE'::ad_order_status
  from (select distinct seller_id from ads.sponsored_slots where status = 'LIVE') s
 where exists (select 1 from sellers.sellers x where x.seller_id = s.seller_id)
on conflict (order_id) do nothing;

insert into ads.ad_order_items
  (slot_id, order_id, seller_id, product_id, placement, state_code, store_id, cpc_paisa)
select ss.slot_id, 'ad-ord-legacy-' || ss.seller_id, ss.seller_id, ss.product_id, ss.placement,
       ss.state_code, p.store_id,
       coalesce(
         (select rc.cpc_paisa from ads.rate_card rc
           where rc.placement = ss.placement and rc.sector = p.app and rc.is_active
           limit 1),
         200)
  from ads.sponsored_slots ss
  join catalog.products p on p.id = ss.product_id
 where ss.status = 'LIVE'
on conflict (slot_id) do nothing;

-- ================================================================ RLS + grants (Supabase only)
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'auth')
     or not exists (select 1 from pg_roles where rolname = 'authenticated') then
    raise notice 'auth schema or Supabase roles absent — skipping 0160 RLS + grants (non-Supabase environment)';
    return;
  end if;

  grant usage on schema ads to anon, authenticated;

  alter table ads.wallets        enable row level security;
  alter table ads.wallet_ledger  enable row level security;
  alter table ads.rate_card      enable row level security;
  alter table ads.ad_orders      enable row level security;
  alter table ads.ad_order_items enable row level security;
  alter table ads.ad_views       enable row level security;
  alter table ads.ad_clicks      enable row level security;

  execute 'drop policy if exists seller_read on ads.wallets';
  execute $p$create policy seller_read on ads.wallets for select to authenticated
    using (seller_id = sellers.current_seller_id() or sellers.is_super()
           or exists (select 1 from sellers.sellers s where s.seller_id = wallets.seller_id
                       and sellers.is_state_admin_for(s.state_code)))$p$;

  execute 'drop policy if exists seller_read on ads.wallet_ledger';
  execute $p$create policy seller_read on ads.wallet_ledger for select to authenticated
    using (seller_id = sellers.current_seller_id() or sellers.is_super()
           or exists (select 1 from sellers.sellers s where s.seller_id = wallet_ledger.seller_id
                       and sellers.is_state_admin_for(s.state_code)))$p$;

  execute 'drop policy if exists admin_read on ads.rate_card';
  execute $p$create policy admin_read on ads.rate_card for select to authenticated
    using (coalesce(auth.jwt() ->> 'app_role','') in ('SELLER','DISTRICT_ADMIN','SUPER_ADMIN'))$p$;

  execute 'drop policy if exists seller_read on ads.ad_orders';
  execute $p$create policy seller_read on ads.ad_orders for select to authenticated
    using (seller_id = sellers.current_seller_id() or sellers.is_super()
           or exists (select 1 from sellers.sellers s where s.seller_id = ad_orders.seller_id
                       and sellers.is_state_admin_for(s.state_code)))$p$;

  execute 'drop policy if exists seller_read on ads.ad_order_items';
  execute $p$create policy seller_read on ads.ad_order_items for select to authenticated
    using (seller_id = sellers.current_seller_id() or sellers.is_super()
           or exists (select 1 from sellers.sellers s where s.seller_id = ad_order_items.seller_id
                       and sellers.is_state_admin_for(s.state_code)))$p$;

  execute 'drop policy if exists seller_read on ads.ad_views';
  execute $p$create policy seller_read on ads.ad_views for select to authenticated
    using (exists (select 1 from ads.ad_order_items i
                    where i.slot_id = ad_views.slot_id
                      and (i.seller_id = sellers.current_seller_id() or sellers.is_super())))$p$;

  execute 'drop policy if exists seller_read on ads.ad_clicks';
  execute $p$create policy seller_read on ads.ad_clicks for select to authenticated
    using (exists (select 1 from ads.ad_order_items i
                    where i.slot_id = ad_clicks.slot_id
                      and (i.seller_id = sellers.current_seller_id() or sellers.is_super())))$p$;
end;
$$;

commit;
