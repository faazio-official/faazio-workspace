-- 0224_item_admin_lock_timing_schedules_seller_combos.sql
-- Why: the Super Admin must be able to disable a listing in a way a seller cannot undo, a dish or
-- product can be sold strictly inside a time window ("10:00 – 17:00") regardless of the store's own
-- hours, and a seller can bundle items into their own combo with price and conversion stats.
--
-- Additive only. Idempotent. Never auto-run on Render.

alter table catalog.products
  add column if not exists admin_locked_disabled boolean not null default false,
  add column if not exists admin_lock_reason    text    not null default '',
  add column if not exists timing_only_mode     boolean not null default false;

alter table directory.menus
  add column if not exists admin_locked_disabled boolean not null default false,
  add column if not exists admin_lock_reason    text    not null default '',
  add column if not exists timing_only_mode     boolean not null default false;

create index if not exists products_admin_locked_idx
  on catalog.products (seller_id) where admin_locked_disabled;
create index if not exists menus_admin_locked_idx
  on directory.menus (venue_id) where admin_locked_disabled;

create table if not exists catalog.seller_combos (
  combo_id          text primary key,
  seller_id         text not null,
  store_id          text not null,
  name              text not null,
  translations      jsonb not null default '{}'::jsonb,
  item_ids          text[] not null,
  combo_price_paisa int8 not null check (combo_price_paisa >= 0),
  views_count       int8 not null default 0 check (views_count >= 0),
  orders_count      int8 not null default 0 check (orders_count >= 0),
  active            boolean not null default true,
  created_at        timestamptz not null default now()
);

create index if not exists seller_combos_seller_idx
  on catalog.seller_combos (seller_id, active);
create index if not exists seller_combos_store_idx
  on catalog.seller_combos (store_id, active);

comment on column catalog.products.timing_only_mode is
  'When true the item sells strictly inside its availability_slots window regardless of the store hours (0224).';
comment on column directory.menus.timing_only_mode is
  'When true the dish sells strictly inside its availability_slots window regardless of the store hours (0224).';
