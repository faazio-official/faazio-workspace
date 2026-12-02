-- 0167_category_rail_image.sql — superadmin-owned tile art + grid layout for the sub-app category rail.
--
-- The Mart home draws its categories as a stacked 3-row image rail under the hero banner (previously
-- a horizontal chip strip in the pinned header). Each tile carries a cropped 1:1 WebP authored in the
-- portal with the same cropper the banner hero uses, and the grid's shape (rows, tile size, how many
-- tiles show) is a per-app setting the superadmin edits next to the images.
--
-- Authority: docs/architecture/db-schema.md §12.30 (taxonomy); docs/UI_DESIGN_SYSTEM.md §5 (tokens);
-- docs/user-interaction-workflow/seller/web-portal/ (category editor) and
-- docs/user-interaction-workflow/customer/ (mart home rail).
--
-- A row with no rail image keeps an empty `rail_image_url` and the app draws the existing category
-- icon (the Food category treatment), so this ships before any artwork exists.
--
-- Phased plan (each step is safe to stop at; the migration is additive and backward compatible):
--   1. DB — apply this file. Only adds a defaulted column and a new table, so the running gateway and
--      the deployed mobile build keep working untouched (old builds simply never read the column).
--   2. Server — `railImageUrl` in the category read/write payloads, plus `GET /categories/rail-layout`
--      and `PUT /admin/categories/rail-layout` (server clamps rows 1-6, tile size sm/md/lg, max items
--      1-60, so a bad portal request can never break the grid). Nothing reads the new column yet.
--   3. Portal — the rail layout card on Categories and the rail-image field in the category
--      create/edit sheet (banner cropper, locked 1:1 512x512 WebP). Superadmin can now shape the grid
--      and upload art; no app change is needed for either.
--   4. Mobile — `CategoryImageRail` replaces the header chip strip on Mart home. It reads the curated
--      rail + the layout, draws tile art, else the category icon, else a neutral glyph, and renders
--      nothing when the read fails (no fixture grid).
--   5. Art — upload tile art per category. Until then every tile shows the icon fallback, which is why
--      step 4 may ship first: the rail is honest with zero artwork rows.
--
-- Idempotent: re-running adds nothing (IF NOT EXISTS guards, and the seed row is ON CONFLICT DO NOTHING).
-- Verify after applying:
--   select app, rows, tile_size, max_items, show_labels from taxonomy.rail_layouts;   -- MART | 3 | md | 24 | true
--   select count(*) from taxonomy.categories where rail_image_url <> '';             -- art uploaded so far

begin;

alter table taxonomy.categories
  add column if not exists rail_image_url text not null default '';

comment on column taxonomy.categories.rail_image_url is
  'Square (1:1, 512x512 WebP) tile art for the sub-app category rail; empty = draw icon_url instead.';

create table if not exists taxonomy.rail_layouts (
  app          app_brand primary key,
  rows         smallint not null default 3 check (rows between 1 and 6),
  tile_size    text     not null default 'md' check (tile_size in ('sm', 'md', 'lg')),
  max_items    smallint not null default 24 check (max_items between 1 and 60),
  show_labels  boolean  not null default true,
  updated_by   text     not null default '',
  updated_at   timestamptz not null default now()
);

comment on table taxonomy.rail_layouts is
  'Per-app category rail shape (0167). The app clamps its grid to these values; the portal edits them.';

insert into taxonomy.rail_layouts (app, rows, tile_size, max_items, show_labels, updated_by)
values ('MART', 3, 'md', 24, true, 'migration:0167')
on conflict (app) do nothing;

commit;

-- Rollback:
--   drop table taxonomy.rail_layouts;
--   alter table taxonomy.categories drop column rail_image_url;
