-- 0209 — seller portal-login provisioning state (no seller stranded without a login).
--
-- Authority: docs/architecture/db-schema.md § sellers.sellers,
-- docs/architecture/monolith-breakdown.md §1,
-- docs/user-interaction-workflow/seller/web-portal/credential-handover.md.
--
-- Why: approving a seller auto-provisions their portal login (internal/portal
-- SellerLoginProvisioner). The provisioner deliberately never fails the approval: a contact email that
-- is missing/invalid or already owned by another portal login returns `Skipped` with a reason, and the
-- status change commits anyway. Nothing recorded that verdict, so a landing-page (`source = 'web'`) or
-- customer-app (`source = 'app'`) applicant could sit `ACTIVE` with no `admins.portal_users` row and no
-- trace anywhere: /admin/super/credentials only lists credentials that exist, so the seller had nothing
-- to sign in with and the operator had no queue entry telling them to issue one.
--
-- What this adds:
--   * `login_state` — the provisioning verdict for the account:
--       PENDING_APPROVAL  never attempted (still in review, or written before this migration)
--       PROVISIONED       a live admins.portal_users login exists for this seller
--       SKIPPED           the provisioner refused (see login_block_reason); a retry can succeed
--       FAILED            a storage/hash failure; a retry can succeed
--   * `login_block_reason` — the exact provisioner verdict, e.g. 'contact email already has a portal
--     login', so the credentials board can show it verbatim next to a one-click Provision Login action.
--
-- Additive + re-runnable. No begin/commit: the migrator runs each statement in its own implicit
-- transaction.

alter table sellers.sellers
  add column if not exists login_state text not null default 'PENDING_APPROVAL'
    check (login_state in ('PENDING_APPROVAL', 'PROVISIONED', 'SKIPPED', 'FAILED')),
  add column if not exists login_block_reason text not null default '';

comment on column sellers.sellers.login_state is
  'Portal-login provisioning verdict: PENDING_APPROVAL | PROVISIONED | SKIPPED | FAILED (0209).';
comment on column sellers.sellers.login_block_reason is
  'Why the provisioner skipped/failed (e.g. contact email already has a portal login); empty when provisioned.';

-- Backfill: every account that already has a live login is PROVISIONED, so the board and the retry
-- action start from the truth rather than from the default.
update sellers.sellers s
   set login_state = 'PROVISIONED',
       login_block_reason = ''
 where s.login_state <> 'PROVISIONED'
   and exists (
     select 1 from admins.portal_users u
      where u.seller_id = s.seller_id and u.deleted_at is null
   );

-- Backfill: an ACTIVE account with no live login can never be provisioned again by an approval (it is
-- already approved), so it is exactly the stranded case this migration exists for. The reason is the
-- honest one — nothing was recorded when it was activated.
update sellers.sellers s
   set login_state = 'SKIPPED',
       login_block_reason = 'No login provisioned on activation'
 where s.status = 'ACTIVE'
   and s.login_state = 'PENDING_APPROVAL'
   and not exists (
     select 1 from admins.portal_users u
      where u.seller_id = s.seller_id and u.deleted_at is null
   );

-- The credentials board reads the un-provisioned set by status, so the lookup stays a partial scan of
-- the accounts that can still be waiting (a PENDING_REVIEW / ACTIVE row with no login).
create index if not exists sellers_login_state_idx
  on sellers.sellers (status, login_state)
  where login_state in ('PENDING_APPROVAL', 'SKIPPED', 'FAILED');
