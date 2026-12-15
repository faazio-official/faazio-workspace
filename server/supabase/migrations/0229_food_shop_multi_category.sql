-- 0229 — A Food shop sells under several restaurant types (root categories).
--
-- Why: "Sell with us" bound every shop to exactly ONE root category, and a FOOD shop picked its
-- restaurant type there — then a leaf under it (0211). A real kitchen is several restaurants at once
-- (a bakery that is also a cafe, a biryani house that also grills), so a Food shop now picks several
-- ROOTS and stops picking leaves: the sub-category picker is a Mart/Pharma idea and stays theirs.
-- Mart and Pharma keep exactly the binding they had.
--
-- seller_category_id stays the authority for every existing read (the catalog scoping, the Food feed,
-- the admin summary, the seller console's `sellerCategoryId`) and is kept in sync with the FIRST
-- element of the new array inside the guard trigger, so no downstream query changes behaviour and the
-- customer feed still drills in under the first pick only. The array is additive: a shop written
-- before this migration keeps exactly the one root it had.
--
-- Additive + re-runnable: the column is guarded, the backfill only fills empty arrays, and the guard
-- function/trigger are re-created (0211's version is replaced in place).

-- ---------------------------------------------------------------- multi category storage
do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'directory' and table_name = 'stores'
       and column_name = 'seller_category_ids'
  ) then
    alter table directory.stores
      add column seller_category_ids text[] not null default '{}'::text[];
  end if;
end $$;

-- A shop that already picked its one root keeps it, so nothing that reads the old column loses data.
update directory.stores
   set seller_category_ids = array[seller_category_id]
 where seller_category_id is not null
   and seller_category_id <> ''
   and cardinality(seller_category_ids) = 0;

create index if not exists stores_category_ids_idx
  on directory.stores using gin (seller_category_ids);

comment on column directory.stores.seller_category_ids is
  'Every restaurant type (taxonomy root) a FOOD shop registered under (0229). seller_category_id mirrors the first element so the Food feed and older reads keep working; a Mart/Pharma shop keeps an empty array and its single binding.';

-- ---------------------------------------------------------------- category guard (replaces 0211)
-- The four invariants the columns have to keep, in one trigger so none can disagree:
--   * a single-field write leads: when seller_category_id actually moves (the super admin's store
--     review, the platform's "Add shop"), the root it names becomes the first pick and the set
--     follows — so the one field an older surface writes is never silently overridden;
--   * seller_category_id mirrors the first element of seller_category_ids (0229) and
--     seller_subcategory_id mirrors the first element of seller_subcategory_ids (0211);
--   * a MART shop's seller_category_id is an ACTIVE Mart root and every leaf under it is a child of
--     that root (0192/0211) — the catalog binding must never point at a leaf or another vertical;
--   * a FOOD shop's whole seller_category_ids set is ACTIVE FOOD roots, and the leaf columns are
--     cleared for it (0229): a leaf is a Mart/Pharma pick, and a Food client from an older build may
--     still send one.
-- A Mart/Pharma shop never carries restaurant types, so its array is emptied here rather than left
-- to disagree with the one root it sells under.
create or replace function directory.stores_mart_category_guard() returns trigger
language plpgsql as $$
declare
  root_id text;
  leaf    text;
  pick    text;
  named   text;
begin
  named := new.seller_category_id;

  -- 0229: a single-field write leads. A surface that names one root (and sends no set) moves the
  -- first pick with it; every other write leaves the set in charge, so a client that sends only the
  -- set can never be dragged back to the stored single value.
  if tg_op = 'UPDATE'
     and named is distinct from old.seller_category_id
     and named is not null
     and new.seller_category_ids is not null
     and cardinality(new.seller_category_ids) > 0 then
    new.seller_category_ids = array_prepend(
      named, array_remove(new.seller_category_ids, named));
  end if;

  if new.seller_category_ids is not null
     and cardinality(new.seller_category_ids) > 0 then
    new.seller_category_id = new.seller_category_ids[1];
  end if;

  if new.seller_subcategory_ids is not null
     and cardinality(new.seller_subcategory_ids) > 0 then
    new.seller_subcategory_id = new.seller_subcategory_ids[1];
  end if;

  -- 0229: only a FOOD shop sells under several restaurant types; every other vertical keeps one
  -- root and no array, so a Mart/Pharma row can never carry a Food binding.
  if new.app <> 'FOOD'::app_brand then
    new.seller_category_ids = '{}'::text[];
  else
    if new.seller_category_ids is not null then
      foreach pick in array new.seller_category_ids loop
        if coalesce(pick, '') = '' then
          raise exception 'seller_category_ids must not contain an empty id'
            using errcode = 'check_violation';
        end if;
        if not exists (
          select 1 from taxonomy.categories c
           where c.id = pick
             and c.app::text = 'FOOD'
             and c.parent_id is null
             and c.is_active
        ) then
          raise exception 'seller_category_ids element % is not an active FOOD root category',
            pick using errcode = 'check_violation';
        end if;
      end loop;
    end if;
    -- The leaf picker is a Mart/Pharma idea: a Food shop stores none of it, whichever client
    -- (the app, the landing page or an older build) sent it.
    new.seller_subcategory_ids = '{}'::text[];
    new.seller_subcategory_id = null;
  end if;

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

  if new.seller_subcategory_ids is not null then
    foreach leaf in array new.seller_subcategory_ids loop
      if coalesce(leaf, '') = '' then
        raise exception 'seller_subcategory_ids must not contain an empty id'
          using errcode = 'check_violation';
      end if;
      if not exists (
        select 1 from taxonomy.categories c
         where c.id = leaf
           and c.parent_id = new.seller_category_id
      ) then
        raise exception 'seller_subcategory_ids element % is not a child of %',
          leaf, new.seller_category_id using errcode = 'check_violation';
      end if;
    end loop;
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
  before insert or update of app, seller_category_id, seller_category_ids,
    seller_subcategory_id, seller_subcategory_ids
  on directory.stores
  for each row execute function directory.stores_mart_category_guard();
