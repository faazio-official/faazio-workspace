-- 0222_geo_hierarchy_and_district_payouts.sql
-- Why: the admin hierarchy stopped at Super -> District. Revenue head office needs a Jilla level
-- (a group of districts) and a Zone level (a city zone inside one district), and a district must be
-- able to switch off a whole vertical (Mart / Food / Pharma) itself — today a vertical is only gated
-- by the district admins' own ticks (0130), so a district with zero district admins can never switch
-- Pharma off. This migration adds both levels, the district-owned vertical flags, and the bank/UPI
-- payout account a district submits and the Super Admin verifies.
--
-- Additive only (never rewrites 0001–0221). Idempotent. Never auto-run on Render.
--
-- Authorities: docs/architecture/db-schema.md §12.1 (admins) + §12 (districts/stores),
-- docs/architecture/admin-hierarchy.md, docs/architecture/monolith-breakdown.md §1 (admins row),
-- docs/user-interaction-workflow/seller/web-portal/super-admin-district-admins.md.

-- ================================================================ 4-tier role vocabulary
-- JILLA_ADMIN covers a set of districts (scope_jillas); ZONAL_ADMIN covers named zones inside
-- one district (scope_zones). Every existing row keeps satisfying the constraint unchanged.
alter table admins.portal_users drop constraint if exists portal_users_role_check;
alter table admins.portal_users
  add constraint portal_users_role_check
  check (role in (
    'SUPER_ADMIN', 'SUPER_SUB_ADMIN', 'SUPER_ZONAL_ADMIN', 'JILLA_ADMIN', 'ZONAL_ADMIN',
    'DISTRICT_ADMIN', 'DISTRICT_SUB_ADMIN',
    'SELLER'
  ));

-- Jilla and zone scope live beside the existing district scope, so one grant layer reads them all.
alter table admins.portal_users
  add column if not exists scope_jillas text[] not null default '{}',
  add column if not exists scope_zones  text[] not null default '{}';

create index if not exists portal_users_scope_jillas_idx
  on admins.portal_users using gin (scope_jillas);
create index if not exists portal_users_scope_zones_idx
  on admins.portal_users using gin (scope_zones);

-- Scope invariant per role: 0210's clauses are kept verbatim (a district admin still always names
-- a district, so no state-wide login can come back) and the two new levels are added, so no legacy
-- row ever becomes invalid.
alter table admins.portal_users drop constraint if exists portal_users_scope_check;
alter table admins.portal_users
  add constraint portal_users_scope_check check (
    (role in ('SUPER_ADMIN', 'SUPER_SUB_ADMIN')
      and seller_id is null and state_code is null and district_code is null
      and (scope_districts is null or cardinality(scope_districts) = 0)) or
    (role = 'SUPER_ZONAL_ADMIN'
      and seller_id is null and state_code is null and district_code is null
      and (cardinality(scope_districts) > 0 or cardinality(scope_jillas) > 0)) or
    (role = 'JILLA_ADMIN'
      and seller_id is null and state_code is null and district_code is null
      and cardinality(scope_jillas) > 0) or
    (role = 'ZONAL_ADMIN'
      and seller_id is null and district_code is not null
      and cardinality(scope_zones) > 0) or
    (role = 'SELLER' and seller_id is not null and state_code is null and district_code is null) or
    (role = 'DISTRICT_ADMIN'
      and seller_id is null and (district_code is not null or not active)) or
    (role = 'DISTRICT_SUB_ADMIN'
      and seller_id is null and district_code is not null)
  );

-- A zonal admin and a district sub admin both hang off a parent; the reverse is never true.
alter table admins.portal_users drop constraint if exists portal_users_parent_role_check;
alter table admins.portal_users
  add constraint portal_users_parent_role_check check (
    parent_user_id is null
    or role in ('SUPER_SUB_ADMIN', 'SUPER_ZONAL_ADMIN', 'DISTRICT_SUB_ADMIN', 'ZONAL_ADMIN')
  );

-- Audit vocabulary: the new roles may appear as audit actors.
alter table admins.audit_logs drop constraint if exists audit_logs_actor_role_check;
alter table admins.audit_logs
  add constraint audit_logs_actor_role_check
  check (actor_role in (
    'SELLER', 'DISTRICT_ADMIN', 'DISTRICT_SUB_ADMIN',
    'SUPER_ADMIN', 'SUPER_SUB_ADMIN', 'SUPER_ZONAL_ADMIN', 'JILLA_ADMIN', 'ZONAL_ADMIN'
  ));

-- ================================================================ district master: jilla + zone + verticals
-- The vertical switches move onto the district entity itself, so switching Pharma off in
-- /admin/super/district-admins gates that district immediately even with 0 district admins.
alter table admins.district_master
  add column if not exists jilla_code     text,
  add column if not exists zone_code      text,
  add column if not exists mart_enabled   boolean not null default true,
  add column if not exists food_enabled   boolean not null default true,
  add column if not exists pharma_enabled boolean not null default true;

create index if not exists district_master_jilla_idx
  on admins.district_master (jilla_code, district_name)
  where is_active;
create index if not exists district_master_zone_idx
  on admins.district_master (zone_code)
  where zone_code is not null;

-- A store carries the same jilla/zone placement so the 4-tier scope filters (State -> Jilla ->
-- District -> Zone) never need a join back through the district master for a listing.
alter table directory.stores
  add column if not exists jilla_code text,
  add column if not exists zone_code  text;

create index if not exists stores_jilla_idx
  on directory.stores (jilla_code)
  where jilla_code is not null;

-- ---------------------------------------------------------------- backfill from the live ticks
-- A district starts switched off where the rule already calls its vertical off — at least one active
-- district admin holds it and none ticks it (0130's flags, exactly the expression
-- districts.districtAvailableExpr reads) — so moving the switch onto the district never silently
-- re-enables a vertical head office had disabled.
update admins.district_master dm
   set pharma_enabled = false
 where dm.pharma_enabled
   and not coalesce((select bool_or(da.pharma_access) from admins.district_admins da
                      where da.district_code = dm.district_code and da.active), true);

update admins.district_master dm
   set mart_enabled = false
 where dm.mart_enabled
   and not coalesce((select bool_or(da.mart_access) from admins.district_admins da
                      where da.district_code = dm.district_code and da.active), true);

update admins.district_master dm
   set food_enabled = false
 where dm.food_enabled
   and not coalesce((select bool_or(da.food_access) from admins.district_admins da
                      where da.district_code = dm.district_code and da.active), true);

-- ================================================================ district payout accounts
-- A district submits the bank/UPI account its settlements land in; Super Admin verifies it. Only the
-- reviewed row is ever paid — PENDING and REJECTED never are.
create table if not exists admins.district_payout_accounts (
  account_id       text primary key,
  district_code    text not null references admins.district_master (district_code) on delete cascade,
  submitted_by     text not null references admins.portal_users (user_id),
  beneficiary_name text not null check (char_length(beneficiary_name) between 1 and 120),
  bank_name        text not null check (char_length(bank_name) between 1 and 120),
  account_number   text not null check (account_number ~ '^[0-9]{9,18}$'),
  ifsc_code        text not null check (ifsc_code ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  upi_id           text not null default '',
  status           text not null default 'PENDING'
                   check (status in ('PENDING', 'VERIFIED', 'REJECTED')),
  reviewed_by      text,
  reviewed_at      timestamptz,
  created_at       timestamptz not null default now()
);

-- One live account per district: a resubmission supersedes the pending/rejected row instead of
-- accumulating duplicates the payout run could pick up twice.
create unique index if not exists district_payout_accounts_live_uniq
  on admins.district_payout_accounts (district_code)
  where status = 'VERIFIED';
create index if not exists district_payout_accounts_queue_idx
  on admins.district_payout_accounts (status, created_at desc)
  where status = 'PENDING';
create index if not exists district_payout_accounts_submitter_idx
  on admins.district_payout_accounts (submitted_by, created_at desc);

-- The account number is bank PII: the gateway stores it, direct Supabase clients never read it.
alter table admins.district_payout_accounts enable row level security;
