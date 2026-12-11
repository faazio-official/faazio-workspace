-- 0208 — inline, scheduled, sales-deducted ads (no prepaid wallet top-ups).
--
-- Authority: docs/architecture/ads-system-audit.md (the trace this replaces),
-- docs/architecture/db-schema.md §12.17 (ads), docs/architecture/monolith-breakdown.md §1.
--
-- Why: `ads.wallets` + `ads.wallet_ledger` (0160) made the seller pre-fund a wallet by hand, which
-- no payment rail ever charged (`ads.Topup` is a self-declared ledger credit), so ad spend was never
-- money. The seller already has a sales balance the platform owes them (`payments.payouts` on delivered
-- `checkout.orders`); a billed click now becomes a deduction from that balance instead.
--
-- What this adds:
--   * `SCHEDULED` on `ads.ad_order_status`, plus `starts_at`/`ends_at`/`title` on the campaign, so a
--     seller can buy a campaign now and have it start later, and stop on a date.
--   * `item_type` (`PRODUCT` | `DISH`) + `sub_category_id` on the served item, so a Food seller can
--     promote a `directory.menus` dish next to a Mart/Pharma `catalog.products` row.
--   * `ads.sales_deductions` — one row per billed click, keyed to the seller's cycle
--     (`YYYY-MM`, Asia/Kolkata). `internal/payouts` subtracts it from the seller's net payable, so the
--     deduction is visible in the same ledger the seller is paid from.
--
-- Retired by this change (kept in place for history, read by nothing): `ads.wallets`,
-- `ads.wallet_ledger`, `ads.sponsored_slots`, `ads.campaigns`. `ads.placements` and `ads.rate_card`
-- stay (the rate card is the Super Admin's CPC price list).
--
-- Additive + re-runnable. No `begin/commit`: the migrator runs each statement in its own implicit
-- transaction, so the new enum value is committed before any later statement could use it.

-- ---------------------------------------------------------------- campaign scheduling
alter type ad_order_status add value if not exists 'SCHEDULED' before 'ACTIVE';

alter table ads.ad_orders
  add column if not exists title     text not null default '',
  add column if not exists starts_at timestamptz not null default now(),
  add column if not exists ends_at   timestamptz;

comment on column ads.ad_orders.starts_at is
  'IST start of serving; a SCHEDULED campaign flips to ACTIVE once now() reaches it.';
comment on column ads.ad_orders.ends_at is
  'IST end of serving; NULL = keep serving until the budget is exhausted.';

alter table ads.ad_orders drop constraint if exists ad_orders_window_chk;
alter table ads.ad_orders add constraint ad_orders_window_chk
  check (ends_at is null or ends_at > starts_at);

-- ---------------------------------------------------------------- products AND dishes
-- `product_id` holds a `catalog.products.id` for a PRODUCT item and a `directory.menus.dish_id` for
-- a DISH item. The two id spaces overlap, so `item_type` is what decides how the serve read joins.
alter table ads.ad_order_items
  add column if not exists item_type text not null default 'PRODUCT'
    check (item_type in ('PRODUCT', 'DISH')),
  add column if not exists sub_category_id text;

comment on column ads.ad_order_items.item_type is
  'PRODUCT = catalog.products row (item_id = product id); DISH = directory.menus row (item_id = dish id).';
comment on column ads.ad_order_items.sub_category_id is
  'taxonomy.categories leaf of the promoted item, so an inline rail can match its own category.';

create index if not exists ad_order_items_item_idx
  on ads.ad_order_items (item_type, product_id);
create index if not exists ad_order_items_sub_idx
  on ads.ad_order_items (sub_category_id)
  where sub_category_id is not null;

-- ---------------------------------------------------------------- sales-deducted billing
-- One row per billed click. `order_id` is the ads campaign (no FK: a purged campaign must not block
-- the row), `click_id` is unique so a retried click can never be charged twice, and `cycle` is the
-- seller's IST payout cycle so `internal/payouts` can subtract it per month.
create table if not exists ads.sales_deductions (
  deduction_id text primary key,
  seller_id    text references sellers.sellers (seller_id) on delete set null,
  order_id     text not null,
  click_id     text not null unique,
  amount_paisa bigint not null check (amount_paisa > 0),
  cycle        text not null,
  created_at   timestamptz not null default now()
);
create index if not exists sales_deductions_seller_cycle_idx
  on ads.sales_deductions (seller_id, cycle);
create index if not exists sales_deductions_seller_created_idx
  on ads.sales_deductions (seller_id, created_at desc);

comment on table ads.sales_deductions is
  'One row per billed ad click; internal/payouts subtracts the cycle sum from the seller net payable.';

-- ---------------------------------------------------------------- RLS + grants (Supabase only)
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'auth')
     or not exists (select 1 from pg_roles where rolname = 'authenticated') then
    raise notice 'auth schema or Supabase roles absent — skipping 0208 RLS + grants (non-Supabase environment)';
    return;
  end if;

  grant usage on schema ads to anon, authenticated;
  alter table ads.sales_deductions enable row level security;

  execute 'drop policy if exists seller_read on ads.sales_deductions';
  execute $p$create policy seller_read on ads.sales_deductions for select to authenticated
    using (seller_id = sellers.current_seller_id() or sellers.is_super())$p$;
end;
$$;
