-- 0210_remove_state_admin.sql
-- Why: the portal has exactly one scoped admin — DISTRICT_ADMIN, bound to one district. The
-- STATE_ADMIN spelling and the state-wide admin login (a DISTRICT_ADMIN row with no district) are
-- removed here: they were the last places the retired concept could still be written, read or
-- granted. `state_code` stays everywhere as geography (a district's parent state, a seller's store
-- state); only the state-wide *admin identity* goes.
--
-- Authority: docs/architecture/db-schema.md §12.19, monolith-breakdown.md §1 (admins row),
-- docs/RUNBOOKS/PORTAL_AUTH.md, docs/architecture/admin-hierarchy.md.
--
-- A state-wide admin login is deactivated here rather than given a district: guessing one would hand
-- somebody a scope nobody chose. The roster guard still fails loudly, because a roster row is a person
-- an operator has to place — never something this migration should switch off silently.

-- 1. A state-wide admin login cannot survive: it is deactivated and its sessions are revoked, so it
--    stops being an admin of anything without inventing a district for it. The gateway already
--    refuses to act on a login with no district claim, so this only makes the database say the same.
--    The row keeps its history (and its NULL district) — it simply can never sign in again.
update admins.portal_users
   set active = false, updated_at = now()
 where role in ('DISTRICT_ADMIN', 'STATE_ADMIN') and district_code is null;

update admins.portal_sessions set revoked_at = now()
 where revoked_at is null
   and user_id in (
     select user_id from admins.portal_users
      where role = 'DISTRICT_ADMIN' and district_code is null
   );

-- Pre-flight for the roster: a district_admin row with no district cannot be carried over. That is
-- operator data (a person, not a login), so the migration stops rather than deactivating someone.
do $$
declare n integer;
begin
  select count(*) into n from admins.district_admins where district_code is null;
  if n > 0 then
    raise exception 'remove-state-admin: % district_admin roster row(s) have no district — assign a district first', n;
  end if;
end $$;

-- 2. Historical values keep their meaning: a state admin was a district admin.
update admins.portal_users set role = 'DISTRICT_ADMIN' where role = 'STATE_ADMIN';
update admins.audit_logs set actor_role = 'DISTRICT_ADMIN' where actor_role = 'STATE_ADMIN';

-- 2. Role vocabulary: STATE_ADMIN is no longer a role (list from 0179 minus the retired spelling).
alter table admins.portal_users drop constraint if exists portal_users_role_check;
alter table admins.portal_users
  add constraint portal_users_role_check
  check (role in (
    'SUPER_ADMIN', 'SUPER_SUB_ADMIN', 'SUPER_ZONAL_ADMIN',
    'DISTRICT_ADMIN', 'DISTRICT_SUB_ADMIN',
    'SELLER'
  ));

-- 3. Scope invariant: a district admin always names a district; state_code is derived geography.
alter table admins.portal_users drop constraint if exists portal_users_scope_check;
alter table admins.portal_users
  add constraint portal_users_scope_check check (
    (role in ('SUPER_ADMIN', 'SUPER_SUB_ADMIN')
      and seller_id is null and state_code is null and district_code is null
      and (scope_districts is null or cardinality(scope_districts) = 0)) or
    (role = 'SUPER_ZONAL_ADMIN'
      and seller_id is null and state_code is null and district_code is null
      and cardinality(scope_districts) > 0) or
    (role = 'SELLER' and seller_id is not null and state_code is null and district_code is null) or
    (role = 'DISTRICT_ADMIN'
      and seller_id is null and (district_code is not null or not active)) or
    (role = 'DISTRICT_SUB_ADMIN'
      and seller_id is null and district_code is not null)
  );

-- 4. Audit vocabulary: a state admin is no longer an actor role.
alter table admins.audit_logs drop constraint if exists audit_logs_actor_role_check;
alter table admins.audit_logs
  add constraint audit_logs_actor_role_check
  check (actor_role in (
    'SELLER', 'DISTRICT_ADMIN', 'DISTRICT_SUB_ADMIN',
    'SUPER_ADMIN', 'SUPER_SUB_ADMIN', 'SUPER_ZONAL_ADMIN'
  ));

-- 5. RLS predicates. 0015/0017/0027/0039/0042/0049/0050/0102/0104/0147/0160 model a state-wide
--    admin through sellers.is_state_admin_for(state) / delivery.is_state_admin_for(state) and through
--    `app_role in ('STATE_ADMIN', ...)`. The gateway is the only runtime and authenticates portal
--    cookies itself (never a Supabase JWT), so these policies gate nothing — they are dropped rather
--    than rewritten, which leaves RLS enabled and therefore deny-by-default for any other role.
--    Dropping is catalog-driven so every policy that references the retired predicate or spelling is
--    found, including ones created by migrations this file does not name.
do $$
declare policyname_to_drop record;
begin
  for policyname_to_drop in
    select schemaname, tablename, policyname
      from pg_policies
     where coalesce(qual, '') like '%is_state_admin_for%'
        or coalesce(with_check, '') like '%is_state_admin_for%'
        or coalesce(qual, '') like '%STATE_ADMIN%'
        or coalesce(with_check, '') like '%STATE_ADMIN%'
  loop
    execute format(
      'drop policy if exists %I on %I.%I',
      policyname_to_drop.policyname, policyname_to_drop.schemaname, policyname_to_drop.tablename
    );
  end loop;
end $$;

drop function if exists sellers.is_state_admin_for(char(2));
drop function if exists delivery.is_state_admin_for(text);
