-- 0178_district_vertical_unavailable_views.sql
-- Why: a district admin's vertical access (0130 mart_access/food_access/pharma_access) now decides
-- whether that vertical (Mart/Food/Pharma) is live for the district: when no active district admin
-- in the district keeps a vertical ticked, the customer app shows
-- "<Mart|Food|Pharma> from Faazio is not active in your area" on that sub-app's home page.
--
-- The super admin needs to see the real demand behind a switched-off vertical before turning it back
-- on, so every visit to that unavailable page is counted here, per district and vertical. The count
-- is cleared the moment the vertical becomes available again, so a later switch-off starts at zero.
--
-- One row per (district, vertical, viewer) while the count is live: `views` is how many times that
-- viewer loaded the unavailable page, `distinct viewers` is the row count. viewer_hash is a sha256 of
-- the account id computed by the gateway — the raw user id is never stored here.
--
-- Authority: docs/architecture/db-schema.md §12.20, docs/architecture/monolith-breakdown.md §1 (admins
-- row), docs/user-interaction-workflow/seller/web-portal/district-admin-roster.md.

create table if not exists admins.district_vertical_views (
  district_code  text        not null references admins.district_master (district_code) on delete cascade,
  vertical       text        not null check (vertical in ('mart', 'food', 'pharma')),
  viewer_hash    text        not null,
  views          integer     not null default 1 check (views > 0),
  first_viewed_at timestamptz not null default now(),
  last_viewed_at  timestamptz not null default now(),
  primary key (district_code, vertical, viewer_hash)
);

-- The portal reads grouped counts per district; the reset predicate uses the same prefix.
create index if not exists district_vertical_views_district_idx
  on admins.district_vertical_views (district_code, vertical);

-- Counts are operational data, readable only through the gateway's SUPER_ADMIN read.
alter table admins.district_vertical_views enable row level security;
