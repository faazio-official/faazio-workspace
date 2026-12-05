-- 0192 — Mart shops: hard binding to one active Mart root category + per-shop approval.
--
-- Why: a Mart seller may list products only under the root category its shop registered for
-- ("Sell with us" — 0069 keeps the root in directory.stores.seller_category_id, 0182 the leaf in
-- seller_subcategory_id). The gateway enforces that on every product write; this migration makes the
-- binding impossible to corrupt at the DB level, and gives each shop its own review verdict so an
-- already-approved seller can register a second Mart category as a NEW shop that waits for Super
-- Admin without touching the shop that is already live.
--
-- Additive + re-runnable: the column/backfill block is guarded, the trigger is re-created.

-- ---------------------------------------------------------------- per-shop approval verdict
do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'directory' and table_name = 'stores'
       and column_name = 'approval_status'
  ) then
    alter table directory.stores
      add column approval_status seller_status not null default 'PENDING_REVIEW';

    -- Existing shops inherit their account's verdict. A shop added later by an ACTIVE seller is a
    -- new row and keeps the PENDING_REVIEW default, so the first shop stays live untouched.
    update directory.stores st
       set approval_status = 'ACTIVE'
      from sellers.sellers se
     where se.seller_id = st.seller_id
       and se.status = 'ACTIVE';
  end if;
end $$;

create index if not exists stores_seller_category_idx on directory.stores (seller_category_id);
create index if not exists stores_approval_status_idx on directory.stores (approval_status);

-- One ACCOUNT may now own several shops — one per Mart category — so 0149's one-vendor-per-account
-- unique index has to go, otherwise the second "Sell with us" shop cannot be inserted at all.
drop index if exists directory.stores_one_per_seller_uniq;

comment on view sellers.seller_vendor_counts is
  'Vendor count per seller account. 0..n since 0192: an account owns one vendor per Mart category it registered.';

comment on column directory.stores.approval_status is
  'Per-shop review verdict (0192): a shop added by an already-ACTIVE seller waits here for Super Admin; is_live stays the customer-facing publish flag.';

-- ---------------------------------------------------------------- MART category guard
-- A MART shop's seller_category_id must be an ACTIVE Mart root (parent_id IS NULL) and its
-- seller_subcategory_id, when present, must be a child of that root. Enforced in the database so no
-- write path (gateway, portal, admin SQL) can leave a shop bound to the wrong taxonomy row.
create or replace function directory.stores_mart_category_guard() returns trigger
language plpgsql as $$
declare
  root_id text;
begin
  if new.app <> 'MART'::app_brand or new.seller_category_id is null then
    return new;
  end if;

  select c.id into root_id
    from taxonomy.categories c
   where c.id = new.seller_category_id
     and c.app::text = 'MART'
     and c.parent_id is null
     and c.is_active;

  if root_id is null then
    raise exception 'seller_category_id % is not an active MART root category',
      new.seller_category_id using errcode = 'check_violation';
  end if;

  if new.seller_subcategory_id is not null and not exists (
    select 1 from taxonomy.categories c
     where c.id = new.seller_subcategory_id
       and c.parent_id = new.seller_category_id
  ) then
    raise exception 'seller_subcategory_id % is not a child of %',
      new.seller_subcategory_id, new.seller_category_id using errcode = 'check_violation';
  end if;

  return new;
end $$;

drop trigger if exists stores_mart_category_guard on directory.stores;
create trigger stores_mart_category_guard
  before insert or update of app, seller_category_id, seller_subcategory_id on directory.stores
  for each row execute function directory.stores_mart_category_guard();
