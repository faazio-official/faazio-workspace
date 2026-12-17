-- 0246 delivery zones H3 partitioning — schema smoke check.
-- Run inside BEGIN ... ROLLBACK so the database is left untouched.
-- Asserts the cell-ownership primary key, boundary history, unserved demand and stamped work columns.

begin;

do $$
declare
  missing text;
begin
  select string_agg(c.col, ', ') into missing
  from (values
    ('zone_id'), ('status'), ('resolution'), ('boundary_version'),
    ('vertical_food_live'), ('vertical_mart_live'), ('vertical_pharma_live'),
    ('zone_cash_head_id'), ('pricing_override_json'), ('manual_surge_amount_paisa'),
    ('manual_surge_expires_at'), ('spillover_enabled'), ('spillover_wait_seconds'),
    ('neighbor_zone_ids'), ('soft_launch_phones'), ('centroid_lat'), ('centroid_lng'),
    ('area_sq_km'), ('updated_at')
  ) as c(col)
  where not exists (
    select 1 from information_schema.columns
     where table_schema = 'delivery' and table_name = 'zones' and column_name = c.col
  );
  if missing is not null then
    raise exception 'missing delivery.zones columns: %', missing;
  end if;

  select string_agg(t.tbl, ', ') into missing
  from (values ('zone_h3_cells'), ('zone_boundary_history'), ('unserved_h3_demand')) as t(tbl)
  where not exists (
    select 1 from information_schema.tables
     where table_schema = 'delivery' and table_name = t.tbl
  );
  if missing is not null then
    raise exception 'missing delivery zone tables: %', missing;
  end if;

  select string_agg(i.idx, ', ') into missing
  from (values
    ('zones_zone_id_uniq'), ('zone_h3_cells_zone_idx'), ('zone_h3_cells_resolution_idx'),
    ('zone_boundary_history_zone_idx'), ('unserved_h3_demand_last_seen_idx'),
    ('delivery_orders_zone_idx'), ('delivery_boys_zone_idx'), ('rider_slot_bookings_zone_idx')
  ) as i(idx)
  where not exists (
    select 1 from pg_indexes where schemaname = 'delivery' and indexname = i.idx
  );
  if missing is not null then
    raise exception 'missing delivery zone indexes: %', missing;
  end if;

  -- One H3 cell belongs to exactly one Zone.
  if not exists (
    select 1 from pg_indexes
     where schemaname = 'delivery' and indexname = 'zone_h3_cells_pkey'
  ) then
    raise exception 'zone_h3_cells must keep its h3_cell primary key';
  end if;

  -- Work rows carry the zone stamped at dispatch.
  select string_agg(t.tbl || '.' || c.col, ', ') into missing
  from (values ('delivery_orders'), ('delivery_boys'), ('rider_slot_bookings')) as t(tbl)
  cross join (values ('zone_id'), ('zone_boundary_version')) as c(col)
  where not exists (
    select 1 from information_schema.columns
     where table_schema = 'delivery' and table_name = t.tbl and column_name = c.col
  );
  if missing is not null then
    raise exception 'missing work-row zone stamp columns: %', missing;
  end if;

  if not exists (select 1 from pg_constraint where conname = 'zones_status_ck') then
    raise exception 'zones_status_ck constraint is missing';
  end if;
  if exists (
    select 1 from delivery.zones where zone_id is null or zone_id = ''
  ) then
    raise exception 'zones.zone_id must be backfilled for every existing zone';
  end if;
end $$;

-- Challenge the primary key: a second zone cannot claim an existing cell.
do $$
declare
  existing_cell text;
  first_zone text;
  second_zone text;
begin
  select h3_cell, zone_id into existing_cell, first_zone
    from delivery.zone_h3_cells limit 1;
  if existing_cell is null then
    return;
  end if;
  select zone_id into second_zone
    from delivery.zones where zone_id <> first_zone limit 1;
  if second_zone is null then
    return;
  end if;
  begin
    insert into delivery.zone_h3_cells (h3_cell, zone_id, resolution)
    values (existing_cell, second_zone, 7);
    raise exception 'duplicate H3 cell was accepted by another zone';
  exception when unique_violation then
    null;
  end;
end $$;

rollback;
