-- Faazio — approved_at: when a listing last became shopper-visible (status = 'ACTIVE').
--
-- Authority: docs/architecture/db-schema.md §5.1, docs/architecture/monolith-breakdown.md §1,
--            docs/user-interaction-workflow/seller/web-portal/product-review.md
-- Why: Home rails (Main / Mart / Food) and category drill-ins surface the newest approved rows
-- automatically, ordered by approval time. created_at is the draft's birth and updated_at moves on
-- every unrelated edit, so neither can express "approved just now" — a resubmission after
-- CHANGES_REQUESTED must jump back to the top of the rail.
--
-- Additive and idempotent: the columns are nullable, so a deploy that has not run this file yet
-- reads approvedAt as zero and simply orders those rows last; no write path requires it.

alter table catalog.products  add column if not exists approved_at timestamptz;
alter table directory.menus   add column if not exists approved_at timestamptz;

comment on column catalog.products.approved_at is
  'When the listing last transitioned to ACTIVE (seller publish / admin approval). Set by the gateway on every transition into ACTIVE; never client-supplied. Drives newest-first Home rails and drill-ins.';
comment on column directory.menus.approved_at is
  'When the dish last transitioned to ACTIVE (seller publish / admin restore). Set by the gateway on every transition into ACTIVE; never client-supplied. Drives the Food newest-first rails.';

-- Backfill. catalog.products carries its own timestamps; directory.menus has none, so a dish
-- inherits the approval time of its catalog row (menus.dish_id -> catalog.products.id) — that row
-- is the dish's content of record. Anything still unresolved falls back to now().
update catalog.products
   set approved_at = coalesce(updated_at, created_at)
 where approved_at is null
   and status = 'ACTIVE'
   and deleted_at is null;

update directory.menus m
   set approved_at = coalesce(
         (select coalesce(p.updated_at, p.created_at) from catalog.products p where p.id = m.dish_id),
         now())
 where m.approved_at is null
   and m.status = 'ACTIVE';

-- Home/drill-in reads: ACTIVE rows of one app, newest approval first.
create index if not exists products_approved_idx
    on catalog.products (app, approved_at desc, created_at desc)
 where deleted_at is null and status = 'ACTIVE';

-- Food rails read ACTIVE dishes, newest approval first (the venue join filters liveness/district).
create index if not exists menus_approved_idx
    on directory.menus (approved_at desc)
 where status = 'ACTIVE';
