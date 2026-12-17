-- 0245 — Delivery zones: one district -> many zones lookup with real H3 resolution-7 cells.
--
-- Why: rider registration asked the applicant to type a 2-letter "State code" and a free-text
-- "Hub zone" ("e.g. Madhapur"), so the gateway stored whatever text arrived and dispatch could not
-- verify it. admins.district_master is one row PER DISTRICT (0046, widened India-wide by 0127,
-- centroids 0133, H3 cells + GIN 0238) and stays the district authority; a zone is its child, so a
-- district can carry many delivery zones without re-parenting a district row.
--
-- The gateway resolves a live GPS fix to a zone at ₹0: H3 resolution-7 cell -> delivery.zones
-- (`$1 = any(h3_cells)`, GIN-indexed) -> state/district/zone codes. No geocoding API call.
--
-- Additive only (never rewrites 0001–0244). Idempotent: safe to re-run.
--
-- SECURITY: no client grants. The gateway (service_role) is the only reader/writer (mirrors 0238).

create schema if not exists delivery;

create table if not exists delivery.zones (
  zone_code     text        primary key check (zone_code <> ''),
  zone_name     text        not null check (char_length(zone_name) between 1 and 80),
  -- Cascade: a zone is owned by its district, so a hard district delete (0134's purge or the
  -- district write API) takes its child zones with it instead of being blocked by a RESTRICT FK.
  district_code text        not null references admins.district_master (district_code) on delete cascade,
  state_code    char(2)     not null,
  h3_cells      text[]      not null default '{}',
  is_active     boolean     not null default true,
  created_at    timestamptz not null default now()
);

-- Exact membership test: `where $1 = any(h3_cells)` is instant over the GIN index.
create index if not exists zones_h3_cells_idx
  on delivery.zones using gin (h3_cells);

-- District scope (district -> many zones) and the active-zone listing per state.
create index if not exists zones_district_idx
  on delivery.zones (district_code, is_active);
create index if not exists zones_state_active_idx
  on delivery.zones (state_code, is_active);

comment on table delivery.zones is
  'Delivery zones (district -> many zones). The gateway resolves a live GPS fix here by H3 resolution-7 cell; never free text, never a geocoding API.';
comment on column delivery.zones.zone_code is
  'Stable zone code stored on delivery.delivery_boys.hub_zone. Seeded equal to district_code for one-zone districts.';
comment on column delivery.zones.h3_cells is
  'H3 resolution-7 cell ids covering this zone (rider map border + 1-ring membership buffer).';

-- ---------------------------------------------------------------- seed: one zone per active district
-- A zone is seeded for every live district (zone_code = district_code, so a rider whose hub_zone
-- already carries a district code keeps resolving). A re-run never clears cells an operator added
-- and never re-enables a zone an operator switched off.
insert into delivery.zones (zone_code, zone_name, district_code, state_code, h3_cells, is_active)
select dm.district_code,
       dm.district_name,
       dm.district_code,
       dm.state_code,
       dm.h3_cells,
       true
  from admins.district_master dm
 where dm.is_active
   and dm.deleted_at is null
on conflict (zone_code) do update
  set h3_cells = case
        when cardinality(delivery.zones.h3_cells) = 0 then excluded.h3_cells
        else delivery.zones.h3_cells
      end;

-- ---------------------------------------------------------------- RLS (Supabase only)
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'auth')
     or not exists (select 1 from pg_roles where rolname = 'authenticated') then
    raise notice 'auth schema or Supabase roles absent — skipping 0245 RLS (non-Supabase environment)';
    return;
  end if;

  -- No client grants: delivery.zones is read/written by the gateway (service_role) only.
  alter table delivery.zones enable row level security;
end;
$$;
