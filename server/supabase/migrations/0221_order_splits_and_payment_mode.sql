-- 0221_order_splits_and_payment_mode.sql
-- Why: one customer cart can span N sellers (5 items across 3 sellers). Until now the order was
-- granted to vendor_store_ids[1] only, so every other seller lost their sub-order, their own pickup
-- OTP and their own tax invoice, and a COD order could not say whether the rider collected cash or a
-- GPay/UPI QR scan. This migration adds the per-seller sub-order (checkout.order_splits), links the
-- order line / tax invoice / dispatch job to it, and splits COD collection into two real states.
--
-- Additive only (never rewrites 0001–0220). Idempotent. Never auto-run on Render.
--
-- Authorities: docs/architecture/db-schema.md §7 (checkout) + §12 (delivery) + §12.6 (tax),
-- docs/architecture/monolith-breakdown.md §1 (checkout / tax / delivery rows),
-- docs/user-interaction-workflow/seller/web-portal/orders/split-orders.md.

-- ================================================================ per-seller sub-orders
-- One row per (order, store). Each leg carries its own product subtotal, GST, platform fee, GST on
-- that fee and the money the seller is actually paid, so a seller ledger never re-derives a share of
-- an order it does not own. `pickup_otp` is the leg's own 4-digit handover code (the rider shows it
-- at that store's pickup; the full order keeps its own customer OTP).
create table if not exists checkout.order_splits (
  split_id           text primary key,
  order_id           text not null references checkout.orders (order_id) on delete cascade,
  store_id           text not null references directory.stores (id),
  seller_id          text not null references sellers.sellers (seller_id),
  subtotal_paisa     int8 not null default 0 check (subtotal_paisa >= 0),
  product_tax_paisa  int8 not null default 0 check (product_tax_paisa >= 0),
  platform_fee_paisa int8 not null default 0 check (platform_fee_paisa >= 0),
  platform_gst_paisa int8 not null default 0 check (platform_gst_paisa >= 0),
  seller_payout_paisa int8 not null default 0,
  pickup_otp         text not null default ''
                     check (pickup_otp = '' or pickup_otp ~ '^[0-9]{4}$'),
  status             text not null default 'PLACED',
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (order_id, store_id)
);

create index if not exists order_splits_order_idx  on checkout.order_splits (order_id);
create index if not exists order_splits_seller_idx on checkout.order_splits (seller_id, created_at desc);
create index if not exists order_splits_store_idx  on checkout.order_splits (store_id, created_at desc);

-- ================================================================ link each leg's documents
-- A line belongs to exactly one seller leg, so the seller order board and the payout board both
-- filter on split_id instead of re-grouping by store_id.
alter table checkout.order_items
  add column if not exists split_id text references checkout.order_splits (split_id) on delete set null;
create index if not exists order_items_split_idx
  on checkout.order_items (split_id) where split_id is not null;

-- One GST invoice per seller leg (a seller is invoiced for their own lines only).
alter table tax.tax_invoices
  add column if not exists split_id text references checkout.order_splits (split_id) on delete set null;
create index if not exists tax_invoices_split_idx
  on tax.tax_invoices (split_id) where split_id is not null;

-- One dispatch job per seller leg: the rider makes N pickups and one customer drop.
alter table delivery.delivery_orders
  add column if not exists split_id text references checkout.order_splits (split_id) on delete set null;
create index if not exists delivery_orders_split_idx
  on delivery.delivery_orders (split_id) where split_id is not null;

-- ================================================================ COD cash vs COD GPay/UPI
-- payment_mode is how the customer agreed to pay: an online UPI payment up front, cash at the door,
-- or a GPay/UPI QR scan at the door. collected_mode records what the rider actually took, so the
-- rider pocket separates physical cash from UPI collections and the platform books them differently.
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

-- The rider pocket and the Super Admin COD split read paid COD orders by collection mode.
create index if not exists delivery_orders_collected_idx
  on delivery.delivery_orders (collected_mode, updated_at desc)
  where collected_mode is not null;
create index if not exists orders_payment_mode_idx
  on checkout.orders (payment_mode, placed_at desc);

-- ---------------------------------------------------------------- existing rows stay valid
-- A pre-0221 order was dispatched to one store and paid by UPI unless a COD payment row exists;
-- the backfill only narrows what the old rows already said, it never invents a collection.
update checkout.orders o
   set payment_mode = 'COD_CASH'
 where o.payment_mode = 'UPI'
   and exists (select 1 from checkout.payments p
                where p.order_id = o.order_id and p.method = 'COD');

update delivery.delivery_orders d
   set payment_mode = 'COD_CASH'
  from checkout.orders o
 where o.order_id = d.customer_order_id
   and d.payment_mode = 'UPI'
   and o.payment_mode = 'COD_CASH';

-- ---------------------------------------------------------------- updated_at
do $$
begin
  execute 'drop trigger if exists touch_updated_at on checkout.order_splits';
  execute $t$create trigger touch_updated_at before update on checkout.order_splits
            for each row execute function checkout.touch_updated_at()$t$;
exception when undefined_function then null;
end;
$$;
