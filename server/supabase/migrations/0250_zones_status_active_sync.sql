-- 0250 — Reconcile delivery.zones.is_active with delivery.zones.status.
--
-- Why: 0247 flipped every zero-cell zone to status = 'DRAFT', but is_active stayed true, and
-- SetZoneStatus kept PAUSED zones is_active = true. Every delivery read (ZoneByCell,
-- NearestZoneCandidates, ZoneCells, ZoneActive) still gated on is_active, so a DRAFT shell and
-- a PAUSED zone kept resolving riders.
--
-- is_active is now strictly derived from the lifecycle status: LIVE and SOFT_LAUNCH are active,
-- DRAFT, PAUSED and ARCHIVED are not. delivery.zones.h3_cells is kept for backward
-- compatibility (0245/0246 still dual-write it); delivery.zone_h3_cells stays the single source
-- of truth for a zone boundary.
--
-- Additive and idempotent: a second run updates 0 rows. Gateway (service_role) only.

update delivery.zones
   set is_active = false
 where status in ('DRAFT', 'PAUSED', 'ARCHIVED')
   and is_active = true;

update delivery.zones
   set is_active = true
 where status in ('LIVE', 'SOFT_LAUNCH')
   and is_active = false;
