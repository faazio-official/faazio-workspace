-- 0267_pricing_control_plane.sql
-- Why: consolidate tax, weather/surge, festival, seller-contract and store-offer controls on one
-- server-authoritative pricing pipeline while keeping every legacy table and endpoint working.
--
-- Additive and re-runnable. Never drops or rewrites existing data.

-- ================================================================ tax rule ledger
create table if not exists tax.tax_rule_versions (
  id              text primary key,
  version         int not null default 1 check (version > 0),
  status          text not null default 'DRAFT'
                    check (status in ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  effective_from  timestamptz not null default now(),
  effective_to    timestamptz,
  vertical        text not null
                    check (vertical in ('ALL', 'FOOD', 'MART', 'GROCERY', 'PHARMA')),
  charge_type     text not null
                    check (charge_type in ('GOODS', 'RESTAURANT_FOOD', 'DELIVERY_FEE',
                                           'PLATFORM_FEE', 'COMMISSION', 'PG_FEE')),
  tax_regime      text not null
                    check (tax_regime in ('SEC_9_5_DEEMED_SUPPLIER', 'MARKETPLACE_TCS')),
  rate_bps        int not null check (rate_bps between 0 and 10000),
  no_pan_rate_bps int not null default 0 check (no_pan_rate_bps between 0 and 10000),
  hsn_or_sac      text not null default '',
  display_mode    text not null default 'INCLUSIVE'
                    check (display_mode in ('INCLUSIVE', 'EXCLUSIVE')),
  legal_ref       text not null default '',
  ca_confirmed    bool not null default false,
  reason          text not null default '',
  created_by      text not null default '',
  published_by    text,
  published_at    timestamptz,
  created_at      timestamptz not null default now(),
  check (effective_to is null or effective_to > effective_from)
);

create unique index if not exists tax_rule_versions_tuple_idx
  on tax.tax_rule_versions (vertical, charge_type, tax_regime, version);
create index if not exists tax_rule_versions_active_idx
  on tax.tax_rule_versions (vertical, charge_type, tax_regime, status, effective_from);

-- A published version's financial and legal fields are immutable. Operators may archive it, which
-- only changes status and keeps the historical snapshot intact.
create or replace function tax.tax_rule_versions_immutable() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'PUBLISHED' then
      raise exception 'tax.tax_rule_versions is immutable once PUBLISHED';
    end if;
    return old;
  end if;
  if old.status = 'PUBLISHED' then
    if new.version is distinct from old.version
       or new.effective_from is distinct from old.effective_from
       or new.effective_to is distinct from old.effective_to
       or new.vertical is distinct from old.vertical
       or new.charge_type is distinct from old.charge_type
       or new.tax_regime is distinct from old.tax_regime
       or new.rate_bps is distinct from old.rate_bps
       or new.no_pan_rate_bps is distinct from old.no_pan_rate_bps
       or new.hsn_or_sac is distinct from old.hsn_or_sac
       or new.display_mode is distinct from old.display_mode
       or new.legal_ref is distinct from old.legal_ref
       or new.ca_confirmed is distinct from old.ca_confirmed
       or new.reason is distinct from old.reason
       or new.published_by is distinct from old.published_by
       or new.published_at is distinct from old.published_at then
      raise exception 'tax.tax_rule_versions financial and legal fields are immutable once PUBLISHED';
    end if;
    if new.status not in ('PUBLISHED', 'ARCHIVED') then
      raise exception 'a PUBLISHED tax rule version can only be archived';
    end if;
  end if;
  return new;
end;
$$;

do $$ begin
  create trigger tax_rule_versions_immutable
    before update or delete on tax.tax_rule_versions
    for each row execute function tax.tax_rule_versions_immutable();
exception when duplicate_object then null; end $$;

-- Published windows for one tuple may not overlap.
create or replace function tax.tax_rule_versions_no_overlap() returns trigger
language plpgsql as $$
begin
  if new.status = 'PUBLISHED' then
    if exists (
      select 1 from tax.tax_rule_versions v
       where v.id <> new.id
         and v.vertical = new.vertical
         and v.charge_type = new.charge_type
         and v.tax_regime = new.tax_regime
         and v.status = 'PUBLISHED'
         and tstzrange(v.effective_from, coalesce(v.effective_to, 'infinity'::timestamptz), '[)')
             && tstzrange(new.effective_from, coalesce(new.effective_to, 'infinity'::timestamptz), '[)')
    ) then
      raise exception 'published tax rule windows overlap for %/%/%', new.vertical, new.charge_type, new.tax_regime;
    end if;
  end if;
  return new;
end;
$$;

do $$ begin
  create trigger tax_rule_versions_no_overlap
    before insert or update on tax.tax_rule_versions
    for each row execute function tax.tax_rule_versions_no_overlap();
exception when duplicate_object then null; end $$;

-- Draft starter presets only. They are deliberately not ca_confirmed; publishing is a legal action.
insert into tax.tax_rule_versions
  (id, version, status, effective_from, vertical, charge_type, tax_regime, rate_bps,
   no_pan_rate_bps, hsn_or_sac, display_mode, legal_ref, ca_confirmed, reason, created_by)
values
  ('taxrule-tds-393-2026', 1, 'DRAFT', '2026-04-01T00:00:00+05:30', 'ALL', 'COMMISSION',
   'MARKETPLACE_TCS', 10, 500, '', 'INCLUSIVE',
   'IT Act 2025 Sec 393(1) Sl 8(v); no-PAN Sec 397(2); Form 140 / Form 131 / Form 168',
   false, 'Income-tax TDS draft preset (0.1%; 5% without PAN); pending CA confirmation', 'migration:0267'),
  ('taxrule-tcs-52-mkt', 1, 'DRAFT', '2026-04-01T00:00:00+05:30', 'ALL', 'GOODS',
   'MARKETPLACE_TCS', 50, 0, '', 'EXCLUSIVE',
   'CGST Sec 52; GSTR-8', false, 'Marketplace GST TCS draft preset (0.5%); pending CA confirmation', 'migration:0267'),
  ('taxrule-food-9-5', 1, 'DRAFT', '2026-04-01T00:00:00+05:30', 'FOOD', 'RESTAURANT_FOOD',
   'SEC_9_5_DEEMED_SUPPLIER', 500, 0, '996331', 'INCLUSIVE',
   'CGST Sec 9(5); no ITC / no TCS on restaurant service', false,
   'Restaurant food deemed-supplier draft preset (5%); pending CA confirmation', 'migration:0267'),
  ('taxrule-delivery-17-2025', 1, 'DRAFT', '2026-04-01T00:00:00+05:30', 'FOOD', 'DELIVERY_FEE',
   'SEC_9_5_DEEMED_SUPPLIER', 1800, 0, '996812', 'INCLUSIVE',
   'Notif 17/2025-CT(R)', false, 'Local delivery GST draft preset (18%); pending CA confirmation', 'migration:0267'),
  ('taxrule-commission-18', 1, 'DRAFT', '2026-04-01T00:00:00+05:30', 'ALL', 'COMMISSION',
   'SEC_9_5_DEEMED_SUPPLIER', 1800, 0, '997212', 'EXCLUSIVE',
   'Notif 17/2025-CT(R)', false, 'Platform commission/fees GST draft preset (18%); pending CA confirmation', 'migration:0267'),
  ('taxrule-pg-fee-18', 1, 'DRAFT', '2026-04-01T00:00:00+05:30', 'ALL', 'PG_FEE',
   'SEC_9_5_DEEMED_SUPPLIER', 1800, 0, '997212', 'EXCLUSIVE',
   'Notif 17/2025-CT(R)', false, 'Payment gateway fee GST draft preset (18%); pending CA confirmation', 'migration:0267')
on conflict (id) do nothing;

-- ================================================================ weather overrides (DB authority)
create table if not exists ops.weather_overrides (
  id                        text primary key,
  district_code             text not null,
  h3_cell                   text,
  vertical                  text,
  mode                      text not null
                              check (mode in ('SAFETY_PAUSE', 'MANUAL_OVERRIDE', 'AUTO_RULE', 'OFF')),
  rain_fee_paisa            int8 not null default 0 check (rain_fee_paisa >= 0),
  rider_share_bps           int not null default 0 check (rider_share_bps between 0 and 10000),
  eta_pad_minutes           int not null default 0 check (eta_pad_minutes >= 0),
  min_rain_intensity_mm_per_min numeric(8,3),
  expires_at                timestamptz,
  reason                    text not null,
  actor_id                  text not null,
  created_at                timestamptz not null default now(),
  reverted_at               timestamptz,
  check (mode not in ('SAFETY_PAUSE', 'MANUAL_OVERRIDE') or expires_at is not null)
);
create index if not exists weather_overrides_active_idx
  on ops.weather_overrides (district_code, h3_cell, expires_at)
  where reverted_at is null;

-- ================================================================ festival calendar extensions
alter table ops.festival_calendar
  add column if not exists district_code text,
  add column if not exists verticals text[],
  add column if not exists phase text
    check (phase is null or phase in ('PRE_HEAT', 'EARLY_ACCESS', 'PEAK', 'COOLDOWN')),
  add column if not exists auto_revert_at timestamptz,
  add column if not exists sdui_campaign_id text,
  add column if not exists platform_fee_override_paisa int8
    check (platform_fee_override_paisa is null or platform_fee_override_paisa >= 0),
  add column if not exists nomination_opens_at timestamptz,
  add column if not exists nomination_closes_at timestamptz,
  add column if not exists status text not null default 'ACTIVE',
  add column if not exists updated_at timestamptz not null default now();

do $$ begin
  alter table ops.festival_calendar
    add constraint festival_calendar_auto_revert_check
    check (auto_revert_at is null or auto_revert_at > start_date::timestamptz);
exception when duplicate_object then null; end $$;

create index if not exists festival_calendar_auto_revert_idx
  on ops.festival_calendar (active, auto_revert_at);

-- ================================================================ seller contract tiers + assignments
alter table sellers.contract_tiers
  add column if not exists vertical text not null default 'ALL',
  add column if not exists commission_bps int,
  add column if not exists zero_comm_below_paisa int8 not null default 0
    check (zero_comm_below_paisa >= 0),
  add column if not exists closing_fee_fixed_paisa int8 not null default 0
    check (closing_fee_fixed_paisa >= 0),
  add column if not exists pg_fee_bps int not null default 0
    check (pg_fee_bps between 0 and 10000),
  add column if not exists exclusivity_discount_bps int not null default 0
    check (exclusivity_discount_bps between 0 and 10000),
  add column if not exists payout_cycle_days int,
  add column if not exists is_active bool not null default true,
  add column if not exists notes text not null default '';

update sellers.contract_tiers
   set commission_bps = commission_pct * 100
 where commission_bps is null;

update sellers.contract_tiers
   set payout_cycle_days = settlement_days
 where payout_cycle_days is null;

alter table sellers.contract_tiers
  alter column commission_bps set not null;

do $$ begin
  alter table sellers.contract_tiers
    add constraint contract_tiers_commission_bps_check
    check (commission_bps between 0 and 10000);
exception when duplicate_object then null; end $$;

create table if not exists sellers.contract_assignments (
  id                        text primary key,
  seller_id                 text not null references sellers.sellers (seller_id) on delete cascade,
  tier_id                   text not null references sellers.contract_tiers (tier_code) on delete restrict,
  custom_commission_bps     int check (custom_commission_bps between 0 and 10000),
  custom_closing_fee_paisa  int8 check (custom_closing_fee_paisa >= 0),
  custom_payout_cycle_days  int check (custom_payout_cycle_days between 0 and 30),
  effective_from            timestamptz not null default now(),
  expires_at                timestamptz,
  reason                    text not null,
  actor_id                  text not null,
  created_at                timestamptz not null default now(),
  check (expires_at is null or expires_at > effective_from)
);
create index if not exists contract_assignments_seller_idx
  on sellers.contract_assignments (seller_id, effective_from desc);
create index if not exists contract_assignments_active_idx
  on sellers.contract_assignments (seller_id, expires_at);

-- ================================================================ store-offer attribution & stacking
alter table promo.coupons
  add column if not exists festival_id text,
  add column if not exists seller_share_bps int,
  add column if not exists platform_share_bps int,
  add column if not exists stacking_policy text not null default 'EXCLUSIVE'
    check (stacking_policy in ('EXCLUSIVE', 'STACK_WITH_FREE_DELIVERY', 'STACK_WITH_PLATFORM_COUPON')),
  add column if not exists budget_cap_paisa int8 check (budget_cap_paisa is null or budget_cap_paisa >= 0),
  add column if not exists spent_paisa int8 not null default 0 check (spent_paisa >= 0),
  add column if not exists mrp_baseline_snapshot jsonb,
  add column if not exists approval_status text not null default 'ACTIVE',
  add column if not exists actor_id text not null default '';

update promo.coupons
   set seller_share_bps = case when created_by_role = 'SELLER' then 10000 else 0 end,
       platform_share_bps = case when created_by_role = 'SELLER' then 0 else 10000 end
 where seller_share_bps is null or platform_share_bps is null;

alter table promo.coupons
  alter column seller_share_bps set not null,
  alter column platform_share_bps set not null;

do $$ begin
  alter table promo.coupons
    add constraint coupons_funding_split_check
    check (seller_share_bps >= 0 and platform_share_bps >= 0
           and seller_share_bps + platform_share_bps = 10000);
exception when duplicate_object then null; end $$;

create index if not exists coupons_funding_idx
  on promo.coupons (approval_status, active, festival_id);

create table if not exists promo.offer_policy (
  id                          int primary key default 1 check (id = 1),
  max_discount_pct            numeric(5,2) not null default 30,
  max_combined_discount_pct   numeric(5,2) not null default 40,
  updated_by                  text not null default '',
  updated_at                  timestamptz not null default now()
);
insert into promo.offer_policy (id) values (1) on conflict (id) do nothing;

create table if not exists promo.coupon_audit (
  id          bigserial primary key,
  coupon_id   text not null references promo.coupons (coupon_id) on delete cascade,
  action      text not null,
  actor_id    text not null default '',
  reason      text not null default '',
  before      jsonb,
  after       jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists coupon_audit_coupon_idx
  on promo.coupon_audit (coupon_id, created_at desc);

-- ================================================================ order pricing snapshot
alter table checkout.orders
  add column if not exists tax_rule_version_ids jsonb,
  add column if not exists weather_override_id text,
  add column if not exists weather_source text,
  add column if not exists festival_id text,
  add column if not exists contract_assignment_id text,
  add column if not exists offer_id text,
  add column if not exists discount_seller_paisa int8 not null default 0
    check (discount_seller_paisa >= 0),
  add column if not exists discount_platform_paisa int8 not null default 0
    check (discount_platform_paisa >= 0),
  add column if not exists rider_weather_bonus_paisa int8 not null default 0
    check (rider_weather_bonus_paisa >= 0),
  add column if not exists tax_display_mode text;

-- ================================================================ RLS (Supabase only)
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'auth')
     or not exists (select 1 from pg_roles where rolname = 'authenticated') then
    raise notice 'auth schema or Supabase roles absent — skipping 0267 RLS (non-Supabase environment)';
    return;
  end if;

  alter table tax.tax_rule_versions enable row level security;
  alter table ops.weather_overrides enable row level security;
  alter table sellers.contract_assignments enable row level security;
  alter table promo.coupon_audit enable row level security;

  execute 'drop policy if exists authenticated_read on sellers.contract_tiers';
  execute $p$create policy authenticated_read on sellers.contract_tiers for select to authenticated
    using (is_active)$p$;
  execute 'drop policy if exists authenticated_read on tax.tax_rule_versions';
  execute $p$create policy authenticated_read on tax.tax_rule_versions for select to authenticated
    using (status = 'PUBLISHED')$p$;
end;
$$;
