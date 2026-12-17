-- 0240: Food dish review queue + the admin-lock read guard.
--
-- A Food dish (directory.menus) has the same moderation lifecycle as a catalog listing, but it had
-- no queue-ordering column: `catalog.products.submitted_at` (0190) ordered the Mart/Pharma review
-- queue, while a dish only carried `created_at`. This adds the column, backfills the rows already
-- waiting for a decision, and indexes the queue the way 0190 indexed products.
--
-- It also closes the `admin_locked_disabled` leak: a Super Admin "lock" (0223/0224) stopped seller
-- writes only, so a locked-but-ACTIVE listing still surfaced in customer search. The
-- `catalog.products_search` view is the one unfiltered read surface left (the gateway queries
-- `catalog.products.search_vec` with its own status/store filters), so it gets the same status,
-- soft-delete and lock predicate every customer read applies.

alter table directory.menus
  add column if not exists submitted_at timestamptz;

-- A dish sitting in PENDING_REVIEW has no submission instant yet, and directory.menus carries no
-- created_at / updated_at to borrow one from (0013 only ever had the editorial columns), so the
-- backfill uses now(): the queue is ordered, never empty for the rows already waiting.
update directory.menus
   set submitted_at = now()
 where status = 'PENDING_REVIEW'
   and submitted_at is null;

comment on column directory.menus.submitted_at is
  'When the dish entered PENDING_REVIEW; orders the Super Admin dish queue (stamped on submit).';

-- The queue read is `status = ? order by submitted_at desc`, so the composite serves both the tab
-- counts and the ordering without a sort.
create index if not exists menus_review_queue_idx
  on directory.menus (status, submitted_at desc);

-- The view is the whole catalogue row, so it must never expose a listing a customer cannot buy:
-- not one still in review, not a deleted row, and not one a Super Admin has locked.
create or replace view catalog.products_search as
  select
    p.id, p.app, p.category, p.name, p.name_ta, p.name_kn, p.name_hi, p.name_ml, p.search_tokens,
    p.price_paisa, p.rating, p.reviews_count,
    p.emoji, p.image_url, p.desc_text, p.desc_text_ta, p.badge, p.shop, p.unit,
    p.attributes, p.store_id, p.is_prescription, p.is_veg,
    p.updated_at, p.search_vec
  from catalog.products p
 where p.status = 'ACTIVE'
   and p.deleted_at is null
   and not p.admin_locked_disabled;
