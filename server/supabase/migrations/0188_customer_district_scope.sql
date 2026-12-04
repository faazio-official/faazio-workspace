-- Faazio — customer district scope: browse and checkout only see the shopper's district.
-- Authority: docs/architecture/db-schema.md §directory, docs/architecture/caching-cloudflare-valkey.md §4.
--
-- A seller already belongs to one district (0047). Discovery reads (catalog search/browse/nearby,
-- store + venue lists) and checkout must be scoped to the *shopper's* district, otherwise a Chennai
-- shopper sees (and can order from) a Delhi store. Stores and dining venues get a denormalised
-- `district_code` (copied from their seller) so the hot read paths filter on one indexed column
-- instead of joining sellers on every row; checkout.addresses keeps the shopper's district so an
-- order can be validated without re-resolving a location.

alter table directory.stores
  add column if not exists district_code text
    references admins.district_master (district_code) on delete restrict;

alter table directory.dining_venues
  add column if not exists district_code text
    references admins.district_master (district_code) on delete restrict;

-- Backfill from the owning seller. Venues share the store id space (0001 `directory.vendors`), so the
-- same join fills them.
update directory.stores s
   set district_code = se.district_code
  from sellers.sellers se
 where se.seller_id = s.seller_id
   and s.district_code is null
   and se.district_code is not null;

update directory.dining_venues v
   set district_code = s.district_code
  from directory.stores s
 where s.id = v.id
   and v.district_code is null
   and s.district_code is not null;

create index if not exists stores_district_idx
  on directory.stores (district_code)
  where district_code is not null;

create index if not exists dining_venues_district_idx
  on directory.dining_venues (district_code)
  where district_code is not null;

-- The shopper's district on a saved address: defaulted from their profile district when the address
-- is created without one, so checkout can reject an out-of-district cart with `unserviceable_district`.
alter table checkout.addresses
  add column if not exists district_code text
    references admins.district_master (district_code) on delete restrict;

update checkout.addresses a
   set district_code = (select u.district_code from checkout.users u
                         where u.user_id = a.user_id and u.district_code is not null)
 where a.district_code is null;
