-- mart-v3-out-of-scope.sql — read-only report for migration 0166.
--
-- Listings and stores the final mart taxonomy (mart_image_taxonomy_v3.xlsx) does not cover, so the
-- owner can retire them or extend the sheet. Run from a dev terminal with any SQL client pointed at
-- DATABASE_URL; nothing here writes.

-- 1. live MART listings with no v3 leaf, by current display label
select p.category as label, count(*) as listings
  from catalog.products p
 where p.app = 'MART' and p.deleted_at is null and p.taxonomy_category_id is null
 group by 1
 order by 2 desc, 1;

-- 2. the same listings, store by store (store_id is null for catalogue-level rows)
select s.name as store, p.category as label, count(*) as listings
  from catalog.products p
  left join directory.stores s on s.id = p.store_id
 where p.app = 'MART' and p.deleted_at is null and p.taxonomy_category_id is null
 group by 1, 2
 order by 1 nulls first, 3 desc;

-- 3. v3 leaves that currently hold no live listing (blank drill-in until a seller lists in them)
select t.id, t.name
  from taxonomy.categories t
 where t.app = 'MART' and t.deleted_at is null and t.parent_id is not null
   and not exists (
         select 1 from catalog.products p
          where p.taxonomy_category_id = t.id and p.deleted_at is null)
 order by t.name;

-- 4. MART stores still pointing at a retired category (should be 0 after 0166)
select s.id, s.name, s.seller_category_id
  from directory.stores s
 where s.app = 'MART'
   and s.seller_category_id is not null
   and s.seller_category_id not like 'cat\_v3\_%';
