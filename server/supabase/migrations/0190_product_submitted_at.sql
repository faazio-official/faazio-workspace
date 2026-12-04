-- Faazio — track when a listing entered the seller review queue (submitted_at).
--
-- Authority: docs/architecture/db-schema.md §5.1, docs/user-interaction-workflow/seller/web-portal/product-review.md
-- Why: the Super Admin review queue sorts requested products by submission time, and a resubmission
-- after an admin CHANGES_REQUESTED decision must be visible as a fresh submission on the exact same
-- row. created_at cannot express that (it is the draft's birth), and updated_at moves on every
-- unrelated edit, so the queue had no trustworthy ordering column.
--
-- Additive and idempotent: the column is nullable, so a legacy deploy that has not run this file yet
-- simply reads an empty submittedAt; no write path depends on a non-null value.

alter table catalog.products add column if not exists submitted_at timestamptz;

comment on column catalog.products.submitted_at is
  'When the listing last entered PENDING_REVIEW (create or seller resubmission). Set by the gateway on create and on every transition into PENDING_REVIEW; never client-supplied.';

-- Backfill: a listing sitting in the queue today was submitted no later than its creation.
update catalog.products
   set submitted_at = created_at
 where submitted_at is null
   and status = 'PENDING_REVIEW';

-- The review queue reads live rows of one status ordered by submission time.
create index if not exists products_review_queue_idx
    on catalog.products (status, submitted_at desc)
 where deleted_at is null;
