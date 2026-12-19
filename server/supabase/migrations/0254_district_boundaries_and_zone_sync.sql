-- 0254 — District boundaries + zone status sync for the India H3 seed.
--
-- Why: the one-time seed-india-h3-zones command tiles each admins.district_master
-- polygon into delivery.zone_h3_cells, and the admin console/riders must only ever resolve
-- a LIVE or SOFT_LAUNCH zone. 0250 already reconciled is_active, but every environment
-- runs the same idempotent reconcile again here so a stray DRAFT / PAUSED / ARCHIVED row
-- with is_active = true can never leak into dispatch.
--
-- Additive and idempotent. Gateway (service_role) only; no client grants.

-- Keep the normalized district boundary geometry on the legal district row so the tiling can
-- be re-run server-side without re-uploading the GeoJSON. Nullable: existing districts keep
-- no boundary until the seed imports one.
alter table admins.district_master
  add column if not exists boundary_geojson jsonb;

comment on column admins.district_master.boundary_geojson is
  'District boundary as GeoJSON Polygon/MultiPolygon (WGS84), written by seed-india-h3-zones; delivery.zone_h3_cells stays the authoritative zone partition.';

-- Reconcile delivery.zones.is_active with the lifecycle status one more time:
-- LIVE and SOFT_LAUNCH are active; DRAFT, PAUSED and ARCHIVED are not.
update delivery.zones
   set is_active = false
 where status in ('DRAFT', 'PAUSED', 'ARCHIVED')
   and is_active = true;

update delivery.zones
   set is_active = true
 where status in ('LIVE', 'SOFT_LAUNCH')
   and is_active = false;

-- Live-zone lookups filter on status; this partial index keeps them cheap.
create index if not exists zones_live_status_idx
  on delivery.zones (status)
  where status in ('LIVE', 'SOFT_LAUNCH');
