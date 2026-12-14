-- 0221_order_splits_and_cod_mode.sql
-- Why: a cart that spans N stores was one checkout.orders row with one invoice, so a seller saw the
-- whole cart, the payout board guessed per-line fees from vendor_store_ids[1], and a COD drop had no
-- way to say whether the rider took cash or a GPay/UPI QR payment at the door.
--
-- checkout.order_splits is the sub-order: one row per (order, store) carrying that store's own tax /
-- platform-fee / payout totals, its own pickup OTP, and its own status. Items, the per-store tax
-- invoice and the delivery job (a pickup per split) point at it with split_id.
--
-- Additive only (never rewrites 0001–0220). Idempotent. Never auto-run on Render.

create table if not exists checkout.order_splits (
  split_id            text primary key,
  order_id            text not null references checkout.orders (order_id) on delete cascade,
  store_id            text not null references directory.stores (id),
  seller_id           text not null references sellers.sellers (seller_id),
  subtotal_paisa      int8 not null default 0,
  product_tax_paisa   int8 not null default 0,
  platform_fee_paisa  int8 not null default 0,
  platform_gst_paisa  int8 not null default 0,
  seller_payout_paisa int8 not null default 0,
  pickup_otp          text not null default '',
  status              text not null default 'PLACED',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (order_id, store_id)
);

create index if not exists order_splits_order_idx on checkout.order_splits (order_id);
create index if not exists order_splits_seller_idx on checkout.order_splits (seller_id);
create index if not exists order_splits_store_idx on checkout.order_splits (store_id);

do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'util' and p.proname = 'touch_updated_at') then
    execute 'drop trigger if exists touch_updated_at on checkout.order_splits';
    execute 'create trigger touch_updated_at before update on checkout.order_splits
             for each row execute function util.touch_updated_at()';
  end if;
end;
$$;

alter table checkout.order_items
  add column if not exists split_id text references checkout.order_splits (split_id);
create index if not exists order_items_split_idx
  on checkout.order_items (split_id) where split_id is not null;

alter table tax.tax_invoices
  add column if not exists split_id text references checkout.order_splits (split_id);
create index if not exists tax_invoices_split_idx
  on tax.tax_invoices (split_id) where split_id is not null;

alter table delivery.delivery_orders
  add column if not exists split_id text references checkout.order_splits (split_id);

-- Doorstep money. payment_mode is what the customer chose; collected_mode is what the rider
-- actually took at the door (COD only). A COD order settles to COD_CASH or COD_UPI once collected,
-- so physical cash-in-hand and GPay/UPI QR settles are reported separately.
alter table checkout.orders
  add column if not exists payment_mode text not null default 'UPI'
    check (payment_mode in ('UPI', 'COD_CASH', 'COD_UPI')),
  add column if not exists collected_mode text
    check (collected_mode in ('CASH', 'UPI_QR')),
  add column if not exists collected_amount_paisa int8 not null default 0
    check (collected_amount_paisa >= 0);

alter table delivery.delivery_orders
  add column if not exists payment_mode text not null default 'UPI'
    check (payment_mode in ('UPI', 'COD_CASH', 'COD_UPI')),
  add column if not exists collected_mode text
    check (collected_mode in ('CASH', 'UPI_QR')),
  add column if not exists collected_amount_paisa int8 not null default 0
    check (collected_amount_paisa >= 0);

create index if not exists orders_payment_mode_idx
  on checkout.orders (payment_mode, placed_at desc);

-- Backfill: a historical order's payment_mode follows its latest non-COINS payment method, so the
-- payment split reports a COD order as COD and everything else as UPI.
update checkout.orders o
   set payment_mode = case
         when p.method = 'COD' then 'COD_CASH'
         when p.method = 'UPI' then 'UPI'
         else 'UPI'
       end
  from (select distinct on (order_id) order_id, method
          from checkout.payments
         where method <> 'COINS'
         order by order_id, created_at desc) p
 where p.order_id = o.order_id
   and o.payment_mode = 'UPI'
   and p.method = 'COD';

comment on table checkout.order_splits is
  'Per-store sub-order of a multi-seller checkout. One row per (order_id, store_id); carries its own pickup OTP, status and money split.';
