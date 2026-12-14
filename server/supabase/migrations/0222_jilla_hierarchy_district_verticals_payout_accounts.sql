-- 0222_jilla_hierarchy_district_verticals_payout_accounts.sql
-- Why: the 0179 hierarchy stopped at Super → District. Operations need a Jilla (cluster) tier between
-- the Super Admin and the district, and a Zonal tier under the district. Vertical availability lived
-- only on admins.district_admins access flags, so a district with zero district-admin rows could never
-- be switched off for Pharma (or Mart/Food) from /admin/super/district-admins. And a district had no
-- way to submit the bank/UPI account its collections settle to.
--
-- Additive only. Idempotent. Never auto-run on Render.

-- 1. Role vocabulary: JILLA_ADMIN (cluster) + ZONAL_ADMIN (district zone) join the hierarchy.
alter table admins.portal_users drop constraint if exists portal_users_role_check;
alter table admins.portal_users
  add constraint portal_users_role_check
  check (role in (
    'SUPER_ADMIN', 'SUPER_SUB_ADMIN',
    'JILLA_ADMIN', 'JILLA_SUB_ADMIN',
    'SUPER_ZONAL_ADMIN',
    'DISTRICT_ADMIN', 'DISTRICT_SUB_ADMIN',
    'ZONAL_ADMIN', 'ZONAL_SUB_ADMIN',
    'STATE_ADMIN', 'SELLER'
  ));

-- 2. Grant scopes. A jilla admin names the jillas it covers (or district codes for legacy clusters);
-- a zonal admin names the zones it covers. Deny-by-default like 0179: empty = nothing in scope.
alter table admins.portal_users
  add column if not exists scope_jillas text[] not null default '{}',
  add column if not exists scope_zones text[] not null default '{}';

create index if not exists portal_users_scope_jillas_idx
  on admins.portal_users using gin (scope_jillas);
create index if not exists portal_users_scope_zones_idx
  on admins.portal_users using gin (scope_zones);

-- 3. Scope invariant. Every 0179 role keeps its exact rule; the new tiers are added around it. A
-- JILLA_ADMIN is district-less (its districts come from jilla_code) and a ZONAL_ADMIN hangs off a
-- district.
alter table admins.portal_users drop constraint if exists portal_users_scope_check;
alter table admins.portal_users
  add constraint portal_users_scope_check check (
    (role in ('SUPER_ADMIN', 'SUPER_SUB_ADMIN')
      and seller_id is null and state_code is null and district_code is null
      and (scope_districts is null or cardinality(scope_districts) = 0)) or
    (role = 'SUPER_ZONAL_ADMIN'
      and seller_id is null and state_code is null and district_code is null
      and cardinality(scope_districts) > 0) or
    (role = 'JILLA_ADMIN'
      and seller_id is null and district_code is null) or
    (role = 'SELLER' and seller_id is not null and state_code is null and district_code is null) or
    (role in ('DISTRICT_ADMIN', 'JILLA_SUB_ADMIN')
      and seller_id is null and (district_code is not null or state_code is not null)) or
    (role in ('DISTRICT_SUB_ADMIN', 'ZONAL_ADMIN', 'ZONAL_SUB_ADMIN')
      and seller_id is null and district_code is not null) or
    (role = 'STATE_ADMIN' and seller_id is null and (district_code is not null or state_code is not null))
  );

alter table admins.portal_users drop constraint if exists portal_users_parent_role_check;
alter table admins.portal_users
  add constraint portal_users_parent_role_check check (
    parent_user_id is null
    or role in ('SUPER_SUB_ADMIN', 'SUPER_ZONAL_ADMIN', 'JILLA_ADMIN', 'JILLA_SUB_ADMIN',
                'DISTRICT_SUB_ADMIN', 'ZONAL_ADMIN', 'ZONAL_SUB_ADMIN')
  );

alter table admins.audit_logs drop constraint if exists audit_logs_actor_role_check;
alter table admins.audit_logs
  add constraint audit_logs_actor_role_check
  check (actor_role in (
    'SELLER', 'STATE_ADMIN', 'DISTRICT_ADMIN', 'DISTRICT_SUB_ADMIN',
    'SUPER_ADMIN', 'SUPER_SUB_ADMIN', 'SUPER_ZONAL_ADMIN',
    'JILLA_ADMIN', 'JILLA_SUB_ADMIN', 'ZONAL_ADMIN', 'ZONAL_SUB_ADMIN'
  ));

-- 4. Jilla/zone codes on the district master and the store.
alter table admins.district_master
  add column if not exists jilla_code text,
  add column if not exists zone_code  text;

create index if not exists district_master_jilla_idx
  on admins.district_master (jilla_code) where jilla_code is not null;

-- 5. District vertical availability moves onto the district itself. It is the switch the Super
-- Admin flips in /admin/super/district-admins, and it gates the district even with zero district
-- admins. The legacy admins.district_admins access flags stay (a district admin's own roster view)
-- and the gateway treats a vertical as live only when both agree.
alter table admins.district_master
  add column if not exists mart_enabled   boolean not null default true,
  add column if not exists food_enabled   boolean not null default true,
  add column if not exists pharma_enabled boolean not null default true;

-- Seed the new flags from the 0130 roster so a district already switched off for a vertical does not
-- silently come back on: any active roster row that denies the vertical denies it on the district.
update admins.district_master d
   set mart_enabled   = coalesce((select bool_and(a.mart_access)   from admins.district_admins a
                                   where a.district_code = d.district_code and a.active), true),
       food_enabled   = coalesce((select bool_and(a.food_access)   from admins.district_admins a
                                   where a.district_code = d.district_code and a.active), true),
       pharma_enabled = coalesce((select bool_and(a.pharma_access) from admins.district_admins a
                                   where a.district_code = d.district_code and a.active), true);

-- 6. District payout accounts: the bank/UPI account a district submits and the Super Admin verifies
-- and allocates.
create table if not exists admins.district_payout_accounts (
  account_id        text primary key,
  district_code     text not null,
  submitted_by      text not null references admins.portal_users (user_id) on delete cascade,
  beneficiary_name  text not null,
  bank_name         text not null,
  account_number    text not null,
  ifsc_code         text not null,
  upi_id            text not null default '',
  status            text not null default 'PENDING'
                    check (status in ('PENDING', 'VERIFIED', 'REJECTED')),
  reviewed_by       text references admins.portal_users (user_id) on delete set null,
  reviewed_at       timestamptz,
  created_at        timestamptz not null default now()
);

create index if not exists district_payout_accounts_district_idx
  on admins.district_payout_accounts (district_code, status, created_at desc);
create index if not exists district_payout_accounts_status_idx
  on admins.district_payout_accounts (status, created_at desc);

comment on column admins.district_master.pharma_enabled is
  'District-level Pharma switch (0222). The gateway reads it together with the district-admin roster flags; off shows "We will be sooner in your location".';
