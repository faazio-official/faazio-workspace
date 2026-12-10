-- 0206_drop_dining_venues.sql — `directory.stores` is the single restaurant source.
--
-- Authority: docs/architecture/db-schema.md (§7 directory), DINING_VENUES_FORENSIC_TRACE.md.
--
-- Why: `directory.dining_venues` was a second restaurant identity table that only the seed and a
-- store mirror ever wrote, while every Food restaurant a seller manages is a `directory.stores` row
-- (`app = 'FOOD'`, 0201 governance). Two rows for one restaurant meant two id spaces, two verdicts
-- to keep in step and two customer surfaces (`GET /venues` vs `GET /stores?app=FOOD`). The table,
-- its listing surface and the mirror are gone: a restaurant is a FOOD store, read through the same
-- store list/detail and its menu through `directory.menus.venue_id = directory.stores.id`.

begin;

-- A menu row whose `venue_id` is not a store id is unreachable once the guest table is gone:
-- `directory.menus.venue_id` is deliberately not FK'd (0013), so nothing cascades. Delete them
-- before the drop, which cleans up the legacy `tr-*`/`dn-*` demo dining rooms and `venue-food-lab`.
delete from directory.menus m
 where not exists (select 1 from directory.stores s where s.id = m.venue_id);

drop table if exists directory.dining_venues cascade;

-- `directory.vendors` (0001) was the `directory.stores` ∪ `directory.dining_venues` identity view;
-- CASCADE took it with the table, so rebuild it over the one remaining vendor source.
create or replace view directory.vendors as
  select id, app, name from directory.stores;

commit;
