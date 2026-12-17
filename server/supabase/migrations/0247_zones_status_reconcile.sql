-- 0247 — Reconcile delivery.zones.status with real H3 cells.
--
-- 0246's backfill stamped every active-district zone `LIVE`
-- (`update delivery.zones set status = case when is_active then 'LIVE' else 'DRAFT' end`,
-- 0246:37-40) although no delivery.zone_h3_cells row was ever seeded: the 0245 seed copied
-- admins.district_master.h3_cells, which 0238 left as `'{}'`. That left 38 Tamil Nadu
-- district-named shells (`TNC Chengalpattu`, `TCH Chennai`, …) reporting LIVE with 0 cells,
-- a state the gateway's Go-Live guard (`zones_admin.go` "add at least one H3 cell") can
-- never produce.
--
-- This migration makes the status honest: a zone that owns no H3 cell is DRAFT, never LIVE.
-- PAUSED and ARCHIVED keep their operator intent untouched. admins.district_master is not
-- touched at all — it stays the parent legal/admin District table.
--
-- Additive and idempotent: a second run updates 0 rows. Gateway (service_role) only.

do $$
declare
  reconciled int;
begin
  update delivery.zones z
     set status = 'DRAFT',
         updated_at = now()
   where z.status in ('LIVE', 'SOFT_LAUNCH')
     and not exists (
       select 1
         from delivery.zone_h3_cells c
        where c.zone_id = z.zone_id
     );
  get diagnostics reconciled = row_count;
  raise notice '0247: % zero-cell zone(s) returned to DRAFT', reconciled;
end;
$$;
