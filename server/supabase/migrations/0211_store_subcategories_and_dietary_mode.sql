-- 0211 — Shops pick several sub-categories, and a Food shop states its diet.
--
-- Why: "Sell with us" made a shop choose exactly one leaf under its root category (0182's
-- seller_subcategory_id, guarded by 0192). Real merchants sell across several leaves of the same root
-- (a Mart shop that stocks groceries AND dairy, a restaurant that is both a bakery and a cafe), so the
-- picker now offers several — or "All" — and the shop stores the whole set.
--
-- seller_subcategory_id stays the authority for every existing read (catalog scoping, SDUI rails, the
-- seller console's `sellerSubCategoryId`) and is kept in sync with the first element of the new array,
-- so no downstream query changes behaviour. The array is additive: a shop written before this
-- migration keeps exactly the one leaf it had.
--
-- dietary_mode is a Food-only statement (VEG / NON_VEG / BOTH) the customer app badges a restaurant
-- with and filters on. Every other vertical keeps the BOTH default, which is what a missing answer
-- means; the column is NOT NULL so no reader has to guess.
--
-- Additive + re-runnable: both columns are guarded, the backfill only fills empty arrays, and the
-- guard function/trigger are re-created (0192's version is replaced in place).

-- ---------------------------------------------------------------- multi sub-category storage
do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'directory' and table_name = 'stores'
       and column_name = 'seller_subcategory_ids'
  ) then
    alter table directory.stores
      add column seller_subcategory_ids text[] not null default '{}'::text[];
  end if;
end $$;

-- A shop that already picked its one leaf keeps it, so nothing that reads the old column loses data.
update directory.stores
   set seller_subcategory_ids = array[seller_subcategory_id]
 where seller_subcategory_id is not null
   and seller_subcategory_id <> ''
   and cardinality(seller_subcategory_ids) = 0;

create index if not exists stores_subcategory_ids_idx
  on directory.stores using gin (seller_subcategory_ids);

comment on column directory.stores.seller_subcategory_ids is
  'Every taxonomy leaf the shop registered under (0211), all children of seller_category_id. seller_subcategory_id mirrors the first element so older reads keep working.';

-- ---------------------------------------------------------------- FOOD dietary mode
do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'directory' and table_name = 'stores'
       and column_name = 'dietary_mode'
  ) then
    alter table directory.stores
      add column dietary_mode text not null default 'BOTH'
        check (dietary_mode in ('VEG', 'NON_VEG', 'BOTH'));
  end if;
end $$;

comment on column directory.stores.dietary_mode is
  'Food shop diet (0211): VEG (pure veg), NON_VEG, or BOTH. The customer app badges and filters restaurants by it; other verticals stay BOTH.';

-- A shop that was already flagged pure-vegetarian (is_veg) keeps its badge after this backfill.
update directory.stores
   set dietary_mode = 'VEG'
 where app = 'FOOD' and is_veg and dietary_mode = 'BOTH';

-- ---------------------------------------------------------------- MART category guard (replaces 0192)
-- A MART shop's seller_category_id must still be an ACTIVE Mart root, and now every leaf in
-- seller_subcategory_ids must be a child of that root. seller_subcategory_id is derived from the
-- array inside the same trigger, so the single column can never disagree with the set.
create or replace function directory.stores_mart_category_guard() returns trigger
language plpgsql as $$
declare
  root_id text;
  leaf    text;
begin
  if new.seller_subcategory_ids is not null
     and cardinality(new.seller_subcategory_ids) > 0 then
    new.seller_subcategory_id = new.seller_subcategory_ids[1];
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
  before insert or update of app, seller_category_id, seller_subcategory_id, seller_subcategory_ids
  on directory.stores
  for each row execute function directory.stores_mart_category_guard();
