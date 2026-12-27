-- Wave 3 — ordering, pharma compliance, tax invoices, stock reservations and notification parity.
--
-- Additive and re-runnable. Builds on 0264 (highest before this Wave):
--   GAP-03  mid-order item OOS toggle + immutable audit
--   GAP-08  drug schedule, pharmacist metadata, configurable Rx payment mode, multi-batch lots
--   GAP-09/10 per-split tax invoices + PDF rendering state
--   GAP-14  unit stock counts, limits, reservations and min order value config
--
-- No refund logic is introduced: captured PAID rows stay as recorded.

-- ================================================================ GAP-03 item OOS
alter table checkout.order_items add column if not exists is_oos boolean not null default false;
alter table checkout.order_items add column if not exists oos_at timestamptz;

create table if not exists checkout.order_item_oos_audit (
  audit_id                  text primary key,
  order_id                  text not null,
  split_id                  text,
  line_id                   text not null,
  product_id                text,
  seller_id                 text,
  actor_id                  text not null default '',
  qty                       int8 not null,
  unit_price_paisa          int8 not null,
  removed_paisa             int8 not null,
  previous_split_subtotal   int8 not null default 0,
  new_split_subtotal        int8 not null default 0,
  previous_order_total      int8 not null default 0,
  new_order_total           int8 not null default 0,
  created_at                timestamptz not null default now()
);
create index if not exists order_item_oos_audit_order_idx on checkout.order_item_oos_audit (order_id, created_at desc);

-- Audit rows are append-only: no update or delete path is allowed.
create or replace function checkout.forbid_oos_audit_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'checkout.order_item_oos_audit is immutable';
end;
$$;
drop trigger if exists order_item_oos_audit_immutable on checkout.order_item_oos_audit;
create trigger order_item_oos_audit_immutable
  before update or delete on checkout.order_item_oos_audit
  for each row execute function checkout.forbid_oos_audit_mutation();

-- ================================================================ GAP-08 pharma compliance
alter table catalog.products add column if not exists drug_schedule text not null default 'OTC';
do $$ begin
  alter table catalog.products
    add constraint products_drug_schedule_check check (drug_schedule in ('OTC', 'H', 'H1', 'X'));
exception when duplicate_object then null; end $$;

alter table directory.stores add column if not exists pharmacist_name text not null default '';
alter table directory.stores add column if not exists pharmacist_reg_no text not null default '';

-- Configurable Rx payment policy: platform default, optional zone override (null = inherit).
alter table tax.platform_settings add column if not exists pharma_rx_payment_mode text not null default 'ONLINE_ONLY';
do $$ begin
  alter table tax.platform_settings
    add constraint platform_settings_rx_payment_mode_check
    check (pharma_rx_payment_mode in ('ONLINE_ONLY', 'COD_ALLOWED'));
exception when duplicate_object then null; end $$;

alter table delivery.zones add column if not exists pharma_rx_payment_mode text;
do $$ begin
  alter table delivery.zones
    add constraint zones_rx_payment_mode_check
    check (pharma_rx_payment_mode is null or pharma_rx_payment_mode in ('ONLINE_ONLY', 'COD_ALLOWED'));
exception when duplicate_object then null; end $$;

-- Multi-batch / lot stock. Expired lots are hidden on reads; checkout decrements FEFO.
create table if not exists inventory.product_batches (
  batch_id        text primary key,
  product_id      text not null references catalog.products (id) on delete cascade,
  batch_no        text not null default '',
  expiry_date     date not null,
  qty_available   int8 not null default 0 check (qty_available >= 0),
  mrp_paisa       int8 not null default 0 check (mrp_paisa >= 0),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists product_batches_lot_uniq
  on inventory.product_batches (product_id, batch_no, expiry_date);
create index if not exists product_batches_fefo_idx
  on inventory.product_batches (product_id, expiry_date)
  where qty_available > 0;

-- inventory.stock carries no legacy batch metadata (no batch_no / expiry_date columns there),
-- so there is nothing to backfill: lots start empty and sellers enter batches via the API.

-- ================================================================ GAP-09/10 tax invoices
alter table tax.tax_invoices drop constraint if exists tax_invoices_order_id_key;
alter table tax.tax_invoices add column if not exists pdf_status text not null default 'PENDING';
alter table tax.tax_invoices add column if not exists pdf_error text not null default '';
alter table tax.tax_invoices add column if not exists pdf_attempts int not null default 0;
alter table tax.tax_invoices add column if not exists seller_legal_name text not null default '';
alter table tax.tax_invoices add column if not exists seller_fssai text not null default '';
alter table tax.tax_invoices add column if not exists seller_drug_license text not null default '';
alter table tax.tax_invoices add column if not exists hsn_breakdown jsonb not null default '[]'::jsonb;

do $$ begin
  alter table tax.tax_invoices
    add constraint tax_invoices_pdf_status_check
    check (pdf_status in ('PENDING', 'READY', 'FAILED'));
exception when duplicate_object then null; end $$;

create unique index if not exists tax_invoices_split_uniq
  on tax.tax_invoices (split_id) where split_id is not null;
create unique index if not exists tax_invoices_order_no_split_uniq
  on tax.tax_invoices (order_id) where split_id is null;

-- ================================================================ GAP-14 stock counts & limits
alter table inventory.stock add column if not exists stock_qty int8;
alter table inventory.stock add column if not exists min_qty int8;
alter table inventory.stock add column if not exists max_qty int8;
alter table inventory.stock add column if not exists low_stock_threshold int8 not null default 10;
do $$ begin
  alter table inventory.stock
    add constraint stock_qty_nonneg check (stock_qty is null or stock_qty >= 0);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table inventory.stock
    add constraint stock_minmax_nonneg check ((min_qty is null or min_qty >= 1) and (max_qty is null or max_qty >= 1));
exception when duplicate_object then null; end $$;

-- 0187 dropped the legacy TTL-only inventory.stock_reservations table; recreate it for the
-- order-scoped reservation lifecycle (decrement at placement, release on cancel/expiry).
create table if not exists inventory.stock_reservations (
  reservation_id    uuid primary key default gen_random_uuid(),
  user_id           text not null,
  product_id        text not null,
  qty               int8 not null check (qty > 0),
  expires_at        timestamptz not null,
  created_at        timestamptz not null default now(),
  order_id          text,
  status            text not null default 'RESERVED',
  batch_allocations jsonb not null default '[]'::jsonb,
  committed_at      timestamptz,
  released_at       timestamptz
);
do $$ begin
  alter table inventory.stock_reservations
    add constraint stock_reservations_status_check check (status in ('RESERVED','COMMITTED','RELEASED'));
exception when duplicate_object then null; end $$;
create index if not exists stock_reservations_expiry_idx
  on inventory.stock_reservations (expires_at) where status = 'RESERVED';
create index if not exists stock_reservations_order_idx
  on inventory.stock_reservations (order_id) where order_id is not null;

-- GAP-08 HSN on products.
alter table catalog.products add column if not exists hsn_code text not null default '';

-- Pharmacist metadata stamped on Rx quotes and orders for Pharma compliance.
alter table if exists pharma.prescriptions add column if not exists pharmacist_name text not null default '';
alter table if exists pharma.prescriptions add column if not exists pharmacist_reg_no text not null default '';
alter table checkout.orders add column if not exists pharmacist_name text not null default '';
alter table checkout.orders add column if not exists pharmacist_reg_no text not null default '';

alter table tax.platform_settings add column if not exists min_order_value_paisa int8 not null default 0;
do $$ begin
  alter table tax.platform_settings
    add constraint platform_settings_min_order_nonneg check (min_order_value_paisa >= 0);
exception when duplicate_object then null; end $$;
alter table delivery.zones add column if not exists min_order_value_paisa int8;
do $$ begin
  alter table delivery.zones
    add constraint zones_min_order_nonneg check (min_order_value_paisa is null or min_order_value_paisa >= 0);
exception when duplicate_object then null; end $$;

-- Pharmacist metadata on the immutable invoice (GAP-08/09): pharma splits carry the dispensing
-- pharmacist's name and registration number.
alter table tax.tax_invoices add column if not exists pharmacist_name text not null default '';
alter table tax.tax_invoices add column if not exists pharmacist_reg_no text not null default '';

alter table checkout.orders add column if not exists drug_schedule_flagged boolean not null default false;
