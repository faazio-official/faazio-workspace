-- Faazio — customer order pricing card (superadmin-owned, one editable row).
-- Authority: docs/architecture/db-schema.md §tax, docs/architecture/monolith-breakdown.md §1.
--
-- The owner's rate card, stated once and editable here instead of in code:
--   Restaurant menu price 200 + 3% markup  →  Faazio menu price 206
--   Delivery order   : 7% "GST & other charges"  (206 → 14.42), + delivery fee (₹25 for 0–2 km)
--   Self pickup order: 3% "GST & other charges"  (206 → 6.18), no delivery fee
--   Delivery 2+ km   : ₹8.50 per extra km (tax.delivery_fee_settings, shared with the live fee)
--
-- This table holds the percentage knobs. The distance card stays in tax.delivery_fee_settings so
-- the live customer quote and this preview can never disagree about the fee.

create table if not exists tax.order_pricing_settings (
  id                   smallint     primary key default 1 check (id = 1),
  menu_markup_pct      numeric(5,2) not null default 3.00
                         check (menu_markup_pct >= 0 and menu_markup_pct <= 100),
  delivery_charge_pct  numeric(5,2) not null default 7.00
                         check (delivery_charge_pct >= 0 and delivery_charge_pct <= 100),
  pickup_charge_pct    numeric(5,2) not null default 3.00
                         check (pickup_charge_pct >= 0 and pickup_charge_pct <= 100),
  rain_surge_paisa     int8         not null default 0 check (rain_surge_paisa >= 0),
  festival_discount_pct numeric(5,2) not null default 0.00
                         check (festival_discount_pct >= 0 and festival_discount_pct <= 100),
  updated_by           text         not null default '',
  updated_at           timestamptz  not null default now()
);

insert into tax.order_pricing_settings (id) values (1) on conflict (id) do nothing;

-- The owner's delivery card: ₹25 for the first 2 km, ₹8.50 for every km after that. Only rewritten
-- while the row still carries the factory defaults (3 km / ₹35 / ₹7), so a real edited card survives.
update tax.delivery_fee_settings
   set base_distance_km = 2.00,
       base_fee_paisa = 2500,
       per_extra_km_paisa = 850,
       updated_by = 'migration:0154',
       updated_at = now()
 where id = 1
   and base_distance_km = 3.00
   and base_fee_paisa = 3500
   and per_extra_km_paisa = 700;

comment on table tax.order_pricing_settings is
  'Singleton customer bill card: menu markup %, GST & other charges % by fulfilment mode, rain surge and festival discount. Read by the superadmin pricing page and the bill preview; written only by SUPER_ADMIN.';

-- ================================================================ RLS + grants (Supabase only)
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'auth')
     or not exists (select 1 from pg_roles where rolname = 'authenticated') then
    raise notice 'auth schema or Supabase roles absent — skipping 0154 RLS (non-Supabase environment)';
    return;
  end if;

  -- No client grants: the gateway (service_role, bypasses RLS) is the only reader/writer. The
  -- customer app reads the card through GET /tax/order-pricing, never from Postgres directly.
  alter table tax.order_pricing_settings enable row level security;
end;
$$;
