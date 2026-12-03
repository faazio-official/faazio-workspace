-- 0179_admin_hierarchy.sql
-- Why: the portal had three hard-coded roles (SUPER_ADMIN, DISTRICT_ADMIN, SELLER/STATE_ADMIN) with
-- static nav and role-only server authorization. This migration adds the delegated hierarchy
-- (super sub admins, super zonal admins, district sub admins) plus a capability grant layer, grant
-- history and maker–checker approval requests. Expand-only: no table is retired, no column dropped,
-- every new column has a default so existing logins keep working unchanged.
--
-- Authorities: docs/architecture/admin-hierarchy.md,
-- docs/user-interaction-workflow/seller/web-portal/super-admin-sub-admins.md.

-- 1. One identity table, wider role vocabulary.
alter table admins.portal_users drop constraint if exists portal_users_role_check;
alter table admins.portal_users
  add constraint portal_users_role_check
  check (role in (
    'SUPER_ADMIN', 'SUPER_SUB_ADMIN', 'SUPER_ZONAL_ADMIN',
    'DISTRICT_ADMIN', 'DISTRICT_SUB_ADMIN',
    'STATE_ADMIN', 'SELLER'
  ));

-- 2. Grant columns. capabilities/scope_districts are deny-by-default (empty = baseline only, see
--    internal/platform/auth/capabilities.go); a zonal admin must name at least one district.
alter table admins.portal_users
  add column if not exists capabilities text[] not null default '{}',
  add column if not exists scope_districts text[] not null default '{}',
  add column if not exists parent_user_id text
    references admins.portal_users (user_id) on delete set null,
  add column if not exists delegation_flags jsonb not null default '{}',
  add column if not exists grant_version integer not null default 1
    check (grant_version > 0),
  add column if not exists grant_expires_at timestamptz,
  add column if not exists grant_limits jsonb not null default '{}',
  add column if not exists granted_by text,
  add column if not exists granted_at timestamptz;

create index if not exists portal_users_capabilities_idx
  on admins.portal_users using gin (capabilities);
create index if not exists portal_users_scope_districts_idx
  on admins.portal_users using gin (scope_districts);
create index if not exists portal_users_parent_idx
  on admins.portal_users (parent_user_id)
  where parent_user_id is not null;

-- 3. Scope invariant per role. Every clause is additive over 0048: existing SUPER_ADMIN,
--    STATE_ADMIN, DISTRICT_ADMIN and SELLER rows satisfy it unchanged. A legacy DISTRICT_ADMIN
--    (0048 renamed STATE_ADMIN but kept state-level scope, district_code null) must stay valid, so
--    it may carry either a district or a state; the new DISTRICT_SUB_ADMIN always needs a district.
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
      and seller_id is null and (district_code is not null or state_code is not null)) or
    (role = 'DISTRICT_SUB_ADMIN'
      and seller_id is null and district_code is not null) or
    (role = 'STATE_ADMIN' and seller_id is null and (district_code is not null or state_code is not null))
  );

-- A district sub admin always hangs off a district admin; the reverse is never true.
alter table admins.portal_users drop constraint if exists portal_users_parent_role_check;
alter table admins.portal_users
  add constraint portal_users_parent_role_check check (
    parent_user_id is null
    or role in ('SUPER_SUB_ADMIN', 'SUPER_ZONAL_ADMIN', 'DISTRICT_SUB_ADMIN')
  );

-- 4. Audit vocabulary: the new roles may appear as audit actors.
alter table admins.audit_logs drop constraint if exists audit_logs_actor_role_check;
alter table admins.audit_logs
  add constraint audit_logs_actor_role_check
  check (actor_role in (
    'SELLER', 'STATE_ADMIN', 'DISTRICT_ADMIN', 'DISTRICT_SUB_ADMIN',
    'SUPER_ADMIN', 'SUPER_SUB_ADMIN', 'SUPER_ZONAL_ADMIN'
  ));

-- 5. Grant history: every capability/scope/delegation change, before → after, is appended here.
create table if not exists admins.grant_history (
  id              bigserial primary key,
  subject_user_id text not null references admins.portal_users (user_id) on delete cascade,
  actor_user_id   text not null,
  actor_role      text not null,
  change_kind     text not null check (change_kind in ('create', 'capabilities', 'scope', 'delegation', 'limits', 'expiry', 'status')),
  before_state    jsonb not null default '{}',
  after_state     jsonb not null default '{}',
  created_at      timestamptz not null default now()
);

create index if not exists grant_history_subject_idx
  on admins.grant_history (subject_user_id, created_at desc);

-- 6. Maker–checker. A destructive action with dual control on does not execute: it parks a row here
--    and returns 202. A second admin holding the same capability (never the requester) decides.
create table if not exists admins.approval_requests (
  approval_id    text primary key,
  capability     text not null,
  action         text not null,
  payload        jsonb not null default '{}',
  requester_id   text not null,
  requester_role text not null,
  district_code  text,
  status         text not null default 'pending'
                 check (status in ('pending', 'approved', 'executed', 'rejected', 'expired')),
  decider_id     text,
  decided_at     timestamptz,
  decision_note  text,
  executed_at    timestamptz,
  error_message  text,
  created_at     timestamptz not null default now()
);

create index if not exists approval_requests_pending_idx
  on admins.approval_requests (status, created_at desc)
  where status = 'pending';
create index if not exists approval_requests_requester_idx
  on admins.approval_requests (requester_id, created_at desc);

-- 7. Backfill the role baseline so a live admin is never capability-less (Go's baseline table is
--    the single definition; this mirrors its defaults for existing rows only).
update admins.portal_users set capabilities = array[
  'orders.read', 'orders.manage', 'delivery.read', 'delivery.dispatch',
  'riders.read', 'riders.manage', 'sellers.read', 'sellers.review',
  'catalog.read', 'catalog.manage', 'pricing.read', 'pricing.manage',
  'promo.read', 'promo.manage', 'tax.read', 'tax.manage', 'geo.read',
  'sdui.read', 'sdui.manage', 'content.read', 'content.manage',
  'reports.read', 'audit.read', 'support.read', 'support.manage',
  'portalUsers.read', 'portalUsers.manage'
] where role = 'SUPER_ADMIN' and cardinality(capabilities) = 0;

update admins.portal_users set capabilities = array[
  'orders.read', 'delivery.read', 'riders.read', 'sellers.read', 'sellers.review',
  'catalog.read', 'tax.read', 'geo.read', 'reports.read', 'support.read', 'support.manage'
] where role = 'DISTRICT_ADMIN' and cardinality(capabilities) = 0;

update admins.portal_users set capabilities = array[
  'orders.read', 'delivery.read', 'riders.read', 'sellers.read', 'reports.read'
] where role = 'STATE_ADMIN' and cardinality(capabilities) = 0;

-- 8. Owner-only protections stay owner-only. The last active SUPER_ADMIN can never be paused,
--    deleted or demoted: this trigger is the DB-side backstop for the Go handler guard.
create or replace function admins.portal_users_last_super_guard() returns trigger
language plpgsql as $$
begin
  if old.role = 'SUPER_ADMIN' and old.deleted_at is null
     and (new.role <> 'SUPER_ADMIN' or new.deleted_at is not null or new.active is false) then
    if (select count(*) from admins.portal_users
         where role = 'SUPER_ADMIN' and deleted_at is null and active) <= 1 then
      raise exception 'last active super admin cannot be demoted, paused or deleted'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists portal_users_last_super_guard on admins.portal_users;
create trigger portal_users_last_super_guard
  before update on admins.portal_users
  for each row execute function admins.portal_users_last_super_guard();
