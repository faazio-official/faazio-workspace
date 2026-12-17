-- 0246 — Delivery zones H3 partitioning: separate legal Districts from operational Zones.
--
-- 0245 created one row per district as a starting point. This migration makes the operational
-- Zone a first-class H3 partition while leaving admins.district_master as the legal/admin box:
--   * zone_h3_cells guarantees one H3 cell belongs to one Zone at a time (primary key).
--   * boundary history keeps every paint/split/merge version restorable.
--   * unserved_h3_demand records outside-polygon demand for the missed-demand layer.
--   * orders, riders and shift bookings stamp the zone they were dispatched under, so a later
--     boundary edit never aborts an in-flight trip or a booked slot.
--
-- Additive and idempotent. Never rewrites 0001–0245. Gateway (service_role) only; no client grants.

alter table delivery.zones
  add column if not exists zone_id text,
  add column if not exists status text not null default 'DRAFT',
  add column if not exists resolution smallint not null default 7,
  add column if not exists boundary_version int not null default 1,
  add column if not exists vertical_food_live boolean not null default true,
  add column if not exists vertical_mart_live boolean not null default true,
  add column if not exists vertical_pharma_live boolean not null default true,
  add column if not exists zone_cash_head_id text,
  add column if not exists zone_cash_head_name text,
  add column if not exists zone_cash_head_phone text,
  add column if not exists zone_cash_head_upi text,
  add column if not exists pricing_override_json jsonb,
  add column if not exists manual_surge_amount_paisa int not null default 0,
  add column if not exists manual_surge_expires_at timestamptz,
  add column if not exists spillover_enabled boolean not null default false,
  add column if not exists spillover_wait_seconds int not null default 90,
  add column if not exists neighbor_zone_ids text[] not null default '{}',
  add column if not exists soft_launch_phones text[] not null default '{}',
  add column if not exists centroid_lat double precision,
  add column if not exists centroid_lng double precision,
  add column if not exists area_sq_km double precision,
  add column if not exists updated_at timestamptz not null default now();

update delivery.zones
   set zone_id = coalesce(nullif(zone_id, ''), zone_code),
       status = case when is_active then 'LIVE' else 'DRAFT' end
 where zone_id is null or zone_id = '';

create unique index if not exists zones_zone_id_uniq on delivery.zones (zone_id);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'zones_status_ck') then
    alter table delivery.zones
      add constraint zones_status_ck
      check (status in ('DRAFT', 'SOFT_LAUNCH', 'LIVE', 'PAUSED', 'ARCHIVED'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'zones_resolution_ck') then
    alter table delivery.zones
      add constraint zones_resolution_ck check (resolution in (7, 8));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'zones_spillover_wait_ck') then
    alter table delivery.zones
      add constraint zones_spillover_wait_ck check (spillover_wait_seconds between 0 and 900);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'zones_manual_surge_ck') then
    alter table delivery.zones
      add constraint zones_manual_surge_ck check (manual_surge_amount_paisa >= 0);
  end if;
end $$;

-- One H3 cell belongs to exactly one Zone. A concurrent paint that would assign the same cell
-- to another Zone fails the primary key instead of creating overlapping polygons.
create table if not exists delivery.zone_h3_cells (
  h3_cell       text primary key check (h3_cell <> ''),
  zone_id       text not null references delivery.zones (zone_id) on delete cascade,
  resolution    smallint not null default 7 check (resolution in (7, 8)),
  assigned_by   text,
  assigned_at   timestamptz not null default now()
);

create index if not exists zone_h3_cells_zone_idx on delivery.zone_h3_cells (zone_id);
create index if not exists zone_h3_cells_resolution_idx on delivery.zone_h3_cells (resolution);

-- Seed the cell table from the 0245 array without stealing a cell another zone already owns.
insert into delivery.zone_h3_cells (h3_cell, zone_id, resolution, assigned_by)
select cell, z.zone_id, z.resolution, '0246_backfill'
  from delivery.zones z
 cross join lateral unnest(z.h3_cells) as cell
 where cell <> ''
on conflict (h3_cell) do nothing;

create table if not exists delivery.zone_boundary_history (
  history_id       text primary key,
  zone_id           text not null references delivery.zones (zone_id) on delete cascade,
  boundary_version  int not null,
  h3_cells          text[] not null default '{}',
  changed_by        text,
  reason            text not null default '',
  created_at        timestamptz not null default now(),
  unique (zone_id, boundary_version)
);

create index if not exists zone_boundary_history_zone_idx
  on delivery.zone_boundary_history (zone_id, boundary_version desc);

-- Baseline history row for every existing zone (boundary_version 1).
insert into delivery.zone_boundary_history
  (history_id, zone_id, boundary_version, h3_cells, changed_by, reason)
select 'zbh_' || z.zone_id || '_' || z.boundary_version,
       z.zone_id,
       z.boundary_version,
       z.h3_cells,
       '0246_backfill',
       'Initial boundary from 0245'
  from delivery.zones z
on conflict (zone_id, boundary_version) do nothing;

-- Outside-polygon demand: a live fix in no Zone increments a deduped counter in Valkey and is
-- flushed here so operations can see where the next Zone is needed.
create table if not exists delivery.unserved_h3_demand (
  h3_cell       text primary key check (h3_cell <> ''),
  hit_count      int not null default 0 check (hit_count >= 0),
  last_seen_at   timestamptz not null default now()
);

create index if not exists unserved_h3_demand_last_seen_idx
  on delivery.unserved_h3_demand (last_seen_at desc);

-- Stamp active work with the Zone it was dispatched under. A later boundary edit never
-- mutates these rows, so an in-flight order or booked shift keeps its original Zone.
alter table delivery.delivery_orders
  add column if not exists zone_id text,
  add column if not exists zone_boundary_version int;
alter table delivery.delivery_boys
  add column if not exists zone_id text,
  add column if not exists zone_boundary_version int;
alter table delivery.rider_slot_bookings
  add column if not exists zone_id text,
  add column if not exists zone_boundary_version int;

create index if not exists delivery_orders_zone_idx
  on delivery.delivery_orders (zone_id) where zone_id is not null;
create index if not exists delivery_boys_zone_idx
  on delivery.delivery_boys (zone_id) where zone_id is not null;
create index if not exists rider_slot_bookings_zone_idx
  on delivery.rider_slot_bookings (zone_id) where zone_id is not null;

-- Backfill existing rows from their district's seeded zone when the zone_code matches.
update delivery.delivery_orders d
   set zone_id = z.zone_id, zone_boundary_version = z.boundary_version
  from delivery.zones z
 where d.zone_id is null
   and z.zone_code = d.zone_code;

update delivery.delivery_boys b
   set zone_id = z.zone_id, zone_boundary_version = z.boundary_version
  from delivery.zones z
 where b.zone_id is null
   and (z.zone_code = b.hub_zone or z.zone_code = b.district_code);

-- RLS: gateway-only, mirrors 0245.
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'auth')
     or not exists (select 1 from pg_roles where rolname = 'authenticated') then
    raise notice 'auth schema or Supabase roles absent — skipping 0246 RLS (non-Supabase environment)';
    return;
  end if;

  alter table delivery.zone_h3_cells enable row level security;
  alter table delivery.zone_boundary_history enable row level security;
  alter table delivery.unserved_h3_demand enable row level security;
end;
$$;
