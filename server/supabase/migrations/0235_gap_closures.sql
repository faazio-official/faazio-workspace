-- 0235_gap_closures.sql
-- Why: close the cross-cutting gaps left by the 6-pipeline forensic audit:
--   * a password change must invalidate every already-issued access token (not only refresh rows);
--   * the seller combos conversion counters must exist on every database (0223/0224 drafts);
--   * admin order filtering needs jilla/zone lookups on directory.stores.
--
-- Additive only (never rewrites 0001–0234). Idempotent. Never auto-run on Render.

-- ================================================================ 1. global session revocation
-- tokens_valid_after is the wall-clock instant before which every portal access token for this
-- login is dead. A password change writes now(); Middleware rejects any portal token whose iat is
-- older, so a browser that still holds a 15-minute access token is logged out immediately.
alter table admins.portal_users
  add column if not exists tokens_valid_after timestamptz not null default now();

comment on column admins.portal_users.tokens_valid_after is
  'Every portal access token with iat before this instant is rejected (0235).';

-- ================================================================ 2. combos conversion columns
-- A seller combo keeps its view and order counters beside the row; conversionPct is derived in
-- SQL from these two columns, never stored as a float.
alter table catalog.seller_combos
  add column if not exists views_count  int8 not null default 0 check (views_count >= 0),
  add column if not exists orders_count int8 not null default 0 check (orders_count >= 0);

create index if not exists seller_combos_conversion_idx
  on catalog.seller_combos (orders_count desc, views_count desc);

-- ================================================================ 3. order filter indexes
create index if not exists orders_payment_mode_idx
  on checkout.orders (payment_mode, placed_at desc);

create index if not exists stores_zone_idx
  on directory.stores (zone_code)
  where zone_code is not null;

-- ================================================================ 4. food dish admin lock reason
-- The dish-level lock columns already exist (0224); keep a stable reason column for an admin
-- override surfaced to the seller app.
alter table directory.menus
  add column if not exists admin_lock_reason text not null default '';
