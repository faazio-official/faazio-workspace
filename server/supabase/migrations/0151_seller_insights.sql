-- Faazio — seller insights: product-view telemetry + the seller's payout cycle.
-- Authority: docs/architecture/db-schema.md §catalog/§sellers, docs/architecture/monolith-breakdown.md §1.
--
-- Two additive changes:
--   1. catalog.product_views records one row per product visit from the customer app. A signed-in
--      customer's repeat views of the same product on the same IST day collapse to one row, so the
--      count is "distinct daily visitors" rather than refreshes. Rows are deliberately not FK-bound
--      to catalog.products: purging a product must not erase its historical traffic.
--   2. sellers.sellers.payout_cycle stores the seller's chosen payout cadence (WEEKLY | MONTHLY).
--      It is a setting the seller edits in the portal; superadmins read it on the seller ledger.

alter table sellers.sellers
  add column if not exists payout_cycle text not null default 'WEEKLY';

alter table sellers.sellers drop constraint if exists sellers_payout_cycle_check;
alter table sellers.sellers
  add constraint sellers_payout_cycle_check check (payout_cycle in ('WEEKLY', 'MONTHLY'));

create table if not exists catalog.product_views (
  id          bigint generated always as identity primary key,
  product_id  text not null,
  store_id    text not null,
  seller_id   text,
  customer_id text,
  viewed_on   date not null default ((now() at time zone 'Asia/Kolkata')::date),
  viewed_at   timestamptz not null default now()
);

create index if not exists product_views_store_day_idx on catalog.product_views (store_id, viewed_on);
create index if not exists product_views_product_day_idx on catalog.product_views (product_id, viewed_on);
create index if not exists product_views_seller_day_idx on catalog.product_views (seller_id, viewed_on);
create index if not exists product_views_day_idx on catalog.product_views (viewed_on);

-- One counted visit per signed-in customer per product per IST day. Guest rows (customer_id null)
-- are never deduped and never conflict.
create unique index if not exists product_views_viewer_day_uidx
  on catalog.product_views (product_id, customer_id, viewed_on)
  where customer_id is not null;

comment on table catalog.product_views is
  'Customer-app product visits (one row per visitor per product per IST day). Source for seller and superadmin view-vs-order reporting.';
comment on column sellers.sellers.payout_cycle is
  'Seller-chosen payout cadence: WEEKLY | MONTHLY. Read by the superadmin seller ledger.';
