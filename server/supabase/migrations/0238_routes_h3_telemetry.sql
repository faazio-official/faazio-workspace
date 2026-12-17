-- 0238 — Google Routes Essentials + Uber H3 routing telemetry and checkout quote snapshot.
-- Why: checkout had no durable trail for Google Routes quota use vs the 70,000-call India
-- Essentials free tier, no count of H3 fallbacks, and no road-distance / provider snapshot on
-- the order (checkout.orders stored only the Haversine delivery_distance_km). A rider zone also
-- had no stored H3 cell set to draw a real border from (district_master only had jilla/zone text).
--
-- Additive only (never rewrites 0001–0237). Idempotent: safe to re-run.
-- Billing lock: every call is travelMode DRIVE + routingPreference TRAFFIC_UNAWARE +
-- requestedReferenceRoutes SHORTER_DISTANCE (India Essentials SKU, 70,000 free/month).

create schema if not exists ops;

-- One row per IST day + billing month for the durable Routes call trail (mirrors 0054's
-- ops.weather_api_usage). The live monthly cap counter is in Valkey (cache.RoutesCalls).
create table if not exists ops.routes_api_usage (
  usage_date    date not null,
  billing_month text not null,
  google_calls  int8 not null default 0 check (google_calls >= 0),
  h3_fallbacks  int8 not null default 0 check (h3_fallbacks >= 0),
  cache_hits    int8 not null default 0 check (cache_hits >= 0),
  updated_at    timestamptz not null default now(),
  primary key (usage_date, billing_month)
);

create index if not exists routes_api_usage_month_idx
  on ops.routes_api_usage (billing_month, usage_date);

-- ================================================================ checkout order quote snapshot
-- quoted_distance_km is the quote-locked checkout road distance (the same km fed into
-- pricing.ComputeDeliveryPrice), route_provider names which engine produced it, and quote_hash
-- binds the pinned store coordinates + rounded drop fix.
alter table checkout.orders
  add column if not exists quoted_distance_km numeric(7,2)
    check (quoted_distance_km is null or quoted_distance_km >= 0),
  add column if not exists route_provider text not null default 'h3_fallback',
  add column if not exists quote_hash text not null default '';

comment on column checkout.orders.quoted_distance_km is
  'Quote-locked checkout road distance in km (Google Routes or the H3 road estimate); feed into the existing delivery_fee_settings rate card.';
comment on column checkout.orders.route_provider is
  'Routing engine behind quoted_distance_km: google | h3_fallback.';
comment on column checkout.orders.quote_hash is
  'Hash binding the store id, pinned store coordinates and rounded customer drop fix for the checkout quote.';

-- ================================================================ district master H3 zone cells
-- Real H3 resolution-7 cell ids covering an assigned delivery zone; the rider map draws the
-- CellsToMultiPolygon outline and uses a 1-ring GridDisk hysteresis buffer.
alter table admins.district_master
  add column if not exists h3_cells text[] not null default '{}';

create index if not exists district_master_h3_cells_idx
  on admins.district_master using gin (h3_cells);

comment on column admins.district_master.h3_cells is
  'H3 resolution-7 cell ids covering this district zone (rider zone border + 1-ring membership buffer).';

-- ================================================================ RLS (Supabase only)
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'auth')
     or not exists (select 1 from pg_roles where rolname = 'authenticated') then
    raise notice 'auth schema or Supabase roles absent — skipping 0238 RLS (non-Supabase environment)';
    return;
  end if;

  -- No client grants: ops.routes_api_usage is read/written by the gateway (service_role) only.
  alter table ops.routes_api_usage enable row level security;
end;
$$;
