-- 0184 — Full "Sell with us" draft snapshot, so the superadmin console shows the applicant's own
-- form (every question they answered and every attachment they captured) instead of four identity
-- columns (docs/architecture/db-schema.md §sellers_drafts).
--
-- The app mirrors the whole form as one JSON object on each autosave; the console renders it in the
-- same section layout the applicant sees, up to the minute it was last typed.
--
-- Privacy: text the applicant typed only. Draft image/PDF bytes are never uploaded — a captured
-- attachment is mirrored as a status ("captured" / "missing"). Rows are cleared on submit and are
-- readable only by the superadmin console.
alter table sellers.drafts
  add column if not exists details jsonb not null default '{}'::jsonb;

comment on column sellers.drafts.details is
  'Sell with us form as typed (identity, shop, category, licence, payout) plus attachment status. Never image bytes.';
