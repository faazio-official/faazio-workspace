-- 0228_seller_approved_at.sql
-- Why: an approval is the one seller transition with no record of its own. `sellers.sellers.status`
-- says ACTIVE, and `validated_at`/`validated_by` (0100) record the compliance verdict — but nothing
-- says WHEN the application was approved or WHICH admin approved it. Without that pair the admin
-- seller page cannot show an approval at all, and a "pre-approval vs post-approval" layout has no
-- timestamp to render next to the status.
--
-- Additive only (never rewrites 0001–0223). Idempotent. Never auto-run on Render.
--
-- Authorities: docs/architecture/db-schema.md §12.1 (sellers.sellers),
-- SELLER_WORKFLOWS.md (onboarding → approval), docs/architecture/sell-with-us-web-vs-app.md.
--
-- No backfill on purpose: an application approved before this migration has no recorded approval
-- moment, so both columns stay NULL and read as "not recorded". Stamping `now()` on every already
-- ACTIVE row would invent a timestamp the audit never witnessed.

alter table sellers.sellers
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by text;

comment on column sellers.sellers.approved_at is
  'When the application first reached ACTIVE (POST /sellers/{id}/verify-kyc, or PATCH /sellers/{id}/status → ACTIVE). NULL = never approved, or approved before 0228.';
comment on column sellers.sellers.approved_by is
  'admins.portal_users.user_id of the admin whose action approved the application. Kept through a later suspension — the approval happened, even if the account then stopped selling.';
