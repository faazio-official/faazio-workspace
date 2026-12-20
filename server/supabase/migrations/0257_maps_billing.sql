-- 0257 — Google Maps Platform India SKU usage + cost tracking.
--
-- Why: every Google Maps Platform call (Routes matrix, Routes directions, Navigation SDK,
-- Geocoding, Places, Dynamic Maps) is billed per India SKU with a monthly free cap that
-- Google resets on the 1st at midnight US Pacific Time (America/Los_Angeles), not IST.
-- The console needs to see spend before the invoice arrives, guard against a runaway retry
-- loop and reconcile against the Google Cloud invoice.
--
--   * maps_billing_settings — one editable row (currency rate, GST, alert budget, optional cap).
--   * maps_sku_pricing      — the official India SKU price list, editable where Google does not
--                             publish a stable SKU id (geocoding, autocomplete) plus the
--                             zero-cost buckets for cache hits and external deep-links.
--   * maps_usage_monthly_agg — rolled-up counters keyed by (billing_month, sku_key,
--                             app_surface, zone_id, outcome). Never carries PII.
--   * maps_usage_events      — append-only audit log of each billable/failed call. Rows older
--                             than 90 days are pruned by the gateway's retention sweep.
--
-- Additive and idempotent. Gateway (service_role) only; no client grants.

create schema if not exists ops;

create table if not exists ops.maps_billing_settings (
  id                      smallint primary key default 1 check (id = 1),
  usd_to_inr_rate         numeric(12, 4) not null default 92.39 check (usd_to_inr_rate > 0),
  gst_percent             numeric(6, 2)  not null default 18.00 check (gst_percent between 0 and 100),
  monthly_budget_alert_inr numeric(14, 2) not null default 0 check (monthly_budget_alert_inr >= 0),
  hard_cap_enabled        boolean not null default false,
  hard_cap_inr            numeric(14, 2) not null default 0 check (hard_cap_inr >= 0),
  updated_by              text,
  updated_at              timestamptz not null default now()
);

insert into ops.maps_billing_settings (id) values (1)
on conflict (id) do nothing;

create table if not exists ops.maps_sku_pricing (
  sku_key               text primary key check (sku_key <> ''),
  display_name          text not null,
  google_sku_id         text,
  category              text not null check (category in ('essentials', 'pro', 'enterprise', 'zero_cost')),
  billable_unit         text not null check (billable_unit in ('request', 'element', 'destination', 'map_load', 'event')),
  free_cap              bigint not null default 0 check (free_cap >= 0),
  tier1_limit           bigint not null default 5000000 check (tier1_limit >= 0),
  tier1_usd_per_1k      numeric(12, 4) not null default 0 check (tier1_usd_per_1k >= 0),
  tier2_usd_per_1k      numeric(12, 4) not null default 0 check (tier2_usd_per_1k >= 0),
  sort_order            int not null default 0,
  updated_at            timestamptz not null default now()
);

comment on table ops.maps_sku_pricing is
  'Google Maps Platform India SKU price list (Dec 2026). Google resets free caps on the 1st at midnight America/Los_Angeles.';

insert into ops.maps_sku_pricing
  (sku_key, display_name, google_sku_id, category, billable_unit, free_cap, tier1_limit,
   tier1_usd_per_1k, tier2_usd_per_1k, sort_order)
values
  ('nav_request_india', 'Navigation SDK (India)', '9C23-024B-56A1', 'enterprise', 'destination',
   7000, 5000000, 8.00, 2.00, 10),
  ('compute_routes_essentials_india', 'Routes: Compute Routes (Essentials, India)', '890F-D2B6-C2EA',
   'essentials', 'request', 70000, 5000000, 1.50, 0.38, 20),
  ('compute_route_matrix_essentials_india', 'Routes: Compute Route Matrix (Essentials, India)',
   'AE55-A4D2-4177', 'essentials', 'element', 70000, 5000000, 1.50, 0.38, 30),
  ('compute_routes_pro_india', 'Routes: Compute Routes (Pro, India)', '3CC6-0DC6-1C5F',
   'pro', 'request', 35000, 5000000, 3.00, 0.75, 40),
  ('compute_route_matrix_pro_india', 'Routes: Compute Route Matrix (Pro, India)', 'CA04-7918-ACFC',
   'pro', 'element', 35000, 5000000, 3.00, 0.75, 50),
  ('compute_routes_enterprise_india', 'Routes: Compute Routes (Enterprise, India)', 'BFBE-DDB5-317C',
   'enterprise', 'request', 7000, 5000000, 4.50, 1.14, 60),
  ('compute_route_matrix_enterprise_india', 'Routes: Compute Route Matrix (Enterprise, India)',
   '046F-7FE8-E2EF', 'enterprise', 'element', 7000, 5000000, 4.50, 1.14, 70),
  ('dynamic_maps_india', 'Dynamic Maps (India)', 'AA0F-63D7-9D0E', 'essentials', 'map_load',
   70000, 5000000, 2.10, 0.53, 80),
  ('geocoding_india', 'Geocoding (India)', null, 'essentials', 'request',
   70000, 5000000, 1.50, 0.38, 90),
  ('autocomplete_requests_india', 'Places Autocomplete (India)', null, 'essentials', 'request',
   70000, 5000000, 0.85, 0.21, 100),
  ('external_deeplink_nav', 'External Google Maps app deep-link', null, 'zero_cost', 'event',
   0, 0, 0, 0, 110),
  ('valkey_route_cache_hit', 'Valkey route cache hit (avoided API call)', null, 'zero_cost', 'event',
   0, 0, 0, 0, 120),
  ('haversine_fallback', 'Haversine fallback (no API call)', null, 'zero_cost', 'event',
   0, 0, 0, 0, 130)
on conflict (sku_key) do nothing;

create table if not exists ops.maps_usage_monthly_agg (
  billing_month            text not null check (billing_month ~ '^[0-9]{4}-[0-9]{2}$'),
  sku_key                   text not null references ops.maps_sku_pricing (sku_key),
  app_surface               text not null default 'gateway'
    check (app_surface in ('customer_app', 'rider_app', 'seller_web', 'superadmin_web', 'gateway')),
  zone_id                   text not null default '',
  outcome                   text not null
    check (outcome in ('billed', 'failed_unbilled', 'cache_hit', 'external_deeplink', 'fallback')),
  events_count              bigint not null default 0 check (events_count >= 0),
  destinations_or_elements  bigint not null default 0 check (destinations_or_elements >= 0),
  updated_at                timestamptz not null default now(),
  primary key (billing_month, sku_key, app_surface, zone_id, outcome)
);

create index if not exists maps_usage_monthly_agg_month_idx
  on ops.maps_usage_monthly_agg (billing_month, sku_key);

-- Dedicated named index matching the reconciliation query (billing_month, sku_key, outcome).
create index if not exists maps_usage_monthly_agg_recon_idx
  on ops.maps_usage_monthly_agg (billing_month, sku_key, outcome);

create table if not exists ops.maps_usage_events (
  id                       bigserial primary key,
  billing_month            text not null check (billing_month ~ '^[0-9]{4}-[0-9]{2}$'),
  sku_key                  text not null references ops.maps_sku_pricing (sku_key),
  event_type               text not null check (event_type <> ''),
  app_surface              text not null
    check (app_surface in ('customer_app', 'rider_app', 'seller_web', 'superadmin_web', 'gateway')),
  order_id                 text,
  rider_id                 text,
  zone_id                  text,
  billable_units           bigint not null default 1 check (billable_units >= 0),
  outcome                  text not null
    check (outcome in ('billed', 'failed_unbilled', 'cache_hit', 'external_deeplink', 'fallback')),
  http_status_or_route_status text,
  is_two_wheeler_enterprise boolean not null default false,
  latency_ms               int,
  created_at               timestamptz not null default now()
);

create index if not exists maps_usage_events_month_sku_outcome_idx
  on ops.maps_usage_events (billing_month, sku_key, outcome);

create index if not exists maps_usage_events_created_idx
  on ops.maps_usage_events (created_at);

comment on table ops.maps_usage_events is
  'Append-only Google Maps Platform call audit log. Rows older than 90 days are pruned by the gateway retention sweep (mapsbilling.PruneEvents).';

-- RLS: gateway-only, mirrors 0245.
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'auth')
     or not exists (select 1 from pg_roles where rolname = 'authenticated') then
    raise notice 'auth schema or Supabase roles absent — skipping 0257 RLS (non-Supabase environment)';
    return;
  end if;

  alter table ops.maps_billing_settings enable row level security;
  alter table ops.maps_sku_pricing enable row level security;
  alter table ops.maps_usage_monthly_agg enable row level security;
  alter table ops.maps_usage_events enable row level security;
end;
$$;
