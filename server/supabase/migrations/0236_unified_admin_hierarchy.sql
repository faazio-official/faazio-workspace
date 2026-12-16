-- 0236_unified_admin_hierarchy.sql
-- Why: 0222 added JILLA_ADMIN and ZONAL_ADMIN to portal_users_role_check but omitted the two
-- sub-admin tiers (JILLA_SUB_ADMIN, ZONAL_SUB_ADMIN) from both the role check and the parent-role
-- check, and never carried the vertical-access columns a delegated admin is granted. This migration
-- unifies every admin tier into one vocabulary and one scope invariant, and moves vertical access
-- onto admins.portal_users itself so a delegated role can be narrowed per vertical.
--
-- Additive only (never rewrites 0001–0233). Idempotent. Never auto-run on Render.
--
-- Authorities: docs/architecture/admin-hierarchy.md, docs/architecture/db-schema.md §12.1.

-- ================================================================ 1. full role vocabulary
-- Every admin tier in one list: super family, jilla family, district family, zonal family, seller.
alter table admins.portal_users drop constraint if exists portal_users_role_check;
alter table admins.portal_users
  add constraint portal_users_role_check
  check (role in (
    'SUPER_ADMIN', 'SUPER_SUB_ADMIN', 'SUPER_ZONAL_ADMIN',
    'JILLA_ADMIN', 'JILLA_SUB_ADMIN',
    'DISTRICT_ADMIN', 'DISTRICT_SUB_ADMIN',
    'ZONAL_ADMIN', 'ZONAL_SUB_ADMIN',
    'SELLER'
  ));

-- ================================================================ 2. parent-role invariant
-- Any delegated role may hang off a parent; the owner (SUPER_ADMIN) and SELLER never do.
alter table admins.portal_users drop constraint if exists portal_users_parent_role_check;
alter table admins.portal_users
  add constraint portal_users_parent_role_check
  check (
    parent_user_id is null
    or role in (
      'SUPER_SUB_ADMIN', 'SUPER_ZONAL_ADMIN',
      'JILLA_ADMIN', 'JILLA_SUB_ADMIN',
      'DISTRICT_ADMIN', 'DISTRICT_SUB_ADMIN',
      'ZONAL_ADMIN', 'ZONAL_SUB_ADMIN'
    )
  );

-- ================================================================ 3. scope invariant per tier
-- SUPER family: global, no district/jilla/zone binding.
-- JILLA family: at least one jilla.
-- DISTRICT family: a district (or a legacy state-scoped row).
-- ZONAL family: one district + at least one zone.
-- SUPER_ZONAL_ADMIN: an explicit district OR jilla set.
-- SELLER: its seller_id, nothing else.
alter table admins.portal_users drop constraint if exists portal_users_scope_check;
alter table admins.portal_users
  add constraint portal_users_scope_check check (
    (role in ('SUPER_ADMIN', 'SUPER_SUB_ADMIN')
      and seller_id is null and district_code is null
      and (scope_districts is null or cardinality(scope_districts) = 0)) or
    (role in ('JILLA_ADMIN', 'JILLA_SUB_ADMIN')
      and seller_id is null and cardinality(scope_jillas) > 0) or
    (role in ('DISTRICT_ADMIN', 'DISTRICT_SUB_ADMIN')
      and seller_id is null and (district_code is not null or state_code is not null)) or
    (role in ('ZONAL_ADMIN', 'ZONAL_SUB_ADMIN')
      and seller_id is null and district_code is not null and cardinality(scope_zones) > 0) or
    (role = 'SUPER_ZONAL_ADMIN'
      and seller_id is null and state_code is null and district_code is null
      and (cardinality(scope_districts) > 0 or cardinality(scope_jillas) > 0)) or
    (role = 'SELLER' and seller_id is not null and state_code is null and district_code is null)
  );

-- ================================================================ 4. vertical access + phone
-- Vertical access moves onto the login row so a delegated role (not only DISTRICT_ADMIN) can be
-- narrowed per vertical. Defaults true so every existing login keeps full access.
alter table admins.portal_users
  add column if not exists mart_access   boolean not null default true,
  add column if not exists food_access   boolean not null default true,
  add column if not exists pharma_access boolean not null default true,
  add column if not exists phone         text;

-- Backfill the per-login vertical flags from the legacy district_admins roster where the district
-- matches. Only rows still on the default (all true) are touched, so an explicit grant survives.
do $backfill$
begin
  if to_regclass('admins.district_admins') is not null then
    execute $sql$
      update admins.portal_users pu
         set mart_access   = da.mart_access,
             food_access   = da.food_access,
             pharma_access = da.pharma_access
        from admins.district_admins da
       where pu.role = 'DISTRICT_ADMIN'
         and pu.deleted_at is null
         and da.district_code = pu.district_code
         and pu.mart_access and pu.food_access and pu.pharma_access;
    $sql$;
  end if;
end $backfill$;

-- ================================================================ 5. audit actor vocabulary
alter table admins.audit_logs drop constraint if exists audit_logs_actor_role_check;
alter table admins.audit_logs
  add constraint audit_logs_actor_role_check
  check (actor_role in (
    'SELLER',
    'SUPER_ADMIN', 'SUPER_SUB_ADMIN', 'SUPER_ZONAL_ADMIN',
    'JILLA_ADMIN', 'JILLA_SUB_ADMIN',
    'DISTRICT_ADMIN', 'DISTRICT_SUB_ADMIN',
    'ZONAL_ADMIN', 'ZONAL_SUB_ADMIN'
  ));

-- ================================================================ 6. geo lookup indexes
create index if not exists district_master_jilla_code_idx
  on admins.district_master (jilla_code)
  where jilla_code is not null;
create index if not exists district_master_zone_code_idx
  on admins.district_master (zone_code)
  where zone_code is not null;
