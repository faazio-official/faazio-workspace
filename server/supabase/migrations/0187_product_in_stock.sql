-- Faazio — Section 4 removal + inventory counts → one boolean `in_stock`.
-- Authority: docs/architecture/db-schema.md §inventory, docs/architecture/monolith-breakdown.md §1.
--
-- Sellers now mark a listing In stock / Out of stock instead of typing a count. The availability
-- authority is `catalog.products.in_stock` (per SKU row; variants are their own product rows) and
-- `directory.menus.in_stock` for venue dishes. `inventory.stock` keeps price/ETA/lot/rx; its numeric
-- count and the quantity-reservation machinery are removed.

-- 1. The boolean, defaulting to In stock.
alter table catalog.products add column if not exists in_stock boolean not null default true;
alter table directory.menus  add column if not exists in_stock boolean not null default true;

-- 2. Backfill from the available source before any remaining count column goes away.
do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'inventory' and table_name = 'stock' and column_name = 'in_stock_qty'
  ) then
    execute $sql$
      update catalog.products p
         set in_stock = coalesce((select s.in_stock_qty > 0 from inventory.stock s where s.product_id = p.id), true)
       where exists (select 1 from inventory.stock s where s.product_id = p.id)
    $sql$;
  else
    update catalog.products p
       set in_stock = s.available
      from inventory.stock s
     where s.product_id = p.id;
  end if;
end;
$$;

-- 3. Drop numeric stock counts.
alter table inventory.stock drop column if exists in_stock_qty;
alter table catalog.products drop column if exists stock_qty;
alter table catalog.products drop column if exists opening_stock;
alter table catalog.products drop column if exists available_qty;
alter table directory.menus  drop column if exists stock_qty;
alter table directory.menus  drop column if exists available_qty;

-- Quantity reservations existed only to restore counts on expiry; there is nothing left to restore.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('faazio-release-expired-reservations')
      where exists (select 1 from cron.job where jobname = 'faazio-release-expired-reservations');
  end if;
end;
$$;
drop function if exists inventory.release_expired_reservations();
drop table if exists inventory.stock_reservations;

-- 4. Section 4 (Legal Metrology & stock) columns must never block a create. They are authored into
-- `attributes`/text columns on some environments; drop any NOT NULL/default-required constraint that
-- a legacy deploy may carry so removing the form section can never fail a write.
do $$
declare
  col text;
begin
  foreach col in array array[
    'country_of_origin', 'manufacturer_name', 'manufacturer_address',
    'packer_name', 'packer_address', 'shelf_life_days', 'storage_instructions',
    'highlights', 'ingredients', 'salt_composition'
  ] loop
    if exists (
      select 1 from information_schema.columns
       where table_schema = 'catalog' and table_name = 'products' and column_name = col
    ) then
      execute format('alter table catalog.products alter column %I drop not null', col);
    end if;
    if exists (
      select 1 from information_schema.columns
       where table_schema = 'directory' and table_name = 'menus' and column_name = col
    ) then
      execute format('alter table directory.menus alter column %I drop not null', col);
    end if;
  end loop;
end;
$$;
