-- Faazio — product option (variant group) integrity.
-- Authority: docs/architecture/db-schema.md §catalog, monolith-breakdown.md §1.
--
-- An option is its own catalog.products row (own id, price, MRP, in_stock, inventory.stock row), and
-- every option of one product shares `variant_group_id`. Two gaps are closed here:
--
--   1. `variant_group_id` was only assigned when a submission carried 2+ options, so a single-option
--      listing had NULL and adding a second pack later was a special case. Every live row now carries
--      a group id — its own id for a single SKU — so grouping is uniform for reads, approval cascade
--      and the seller stock console.
--   2. Nothing stopped two options in one group sharing a pack label ('500 g' twice), which renders as
--      duplicate pack chips in the "Choose an option" sheet and as indistinguishable order lines.
--      A partial unique index on (variant_group_id, lower(trim(variant_label))) rejects that, while
--      still allowing many unlabelled rows and many soft-deleted rows.

update catalog.products
   set variant_group_id = id
 where variant_group_id is null
   and deleted_at is null;

-- Fail loudly with an actionable message instead of a bare index error when live data already holds
-- two options with the same pack label in one group: the seller must rename one pack, and silently
-- renaming it here would change a customer-visible label.
do $$
declare
  dup record;
begin
  select p.variant_group_id, lower(btrim(p.variant_label)) as label, count(*) as n
    into dup
    from catalog.products p
   where p.variant_group_id is not null
     and p.variant_label is not null
     and btrim(p.variant_label) <> ''
     and p.deleted_at is null
   group by 1, 2
  having count(*) > 1
   limit 1;

  if found then
    raise exception
      'duplicate option label % in variant group % (% rows): rename the pack before applying 0196',
      dup.label, dup.variant_group_id, dup.n;
  end if;
end $$;

create unique index if not exists products_variant_group_label_uidx
    on catalog.products (variant_group_id, lower(btrim(variant_label)))
 where variant_group_id is not null
   and variant_label is not null
   and btrim(variant_label) <> ''
   and deleted_at is null;

comment on index catalog.products_variant_group_label_uidx is
  'One option per pack label per product group (0196) — sibling rows in a variant_group_id may not repeat a label.';
