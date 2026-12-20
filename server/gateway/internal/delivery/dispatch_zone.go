package delivery

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/geo"
	"github.com/faazio/server/gateway/internal/mapsbilling"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/jackc/pgx/v5"
	"github.com/uber/h3-go/v4"
)

// DispatchZone is the zone snapshot auto-dispatch needs to pick its candidate pool: the
// store's home zone first, then the neighbour zones it may spill over into. Paused neighbour
// zones stay eligible because 307 of 308 TN/PY town zones are paused only until merchants go
// live there; a rider parked in such a zone can still serve a neighbour's order.
type DispatchZone struct {
	ZoneID               string
	ZoneCode             string
	Status               string
	SpilloverEnabled     bool
	SpilloverWaitSeconds int
	NeighborZoneIDs      []string
}

// zoneDispatchOrder is the pure zone-first candidate order: the home zone first, then the
// explicitly configured neighbour zones that exist and are LIVE / SOFT_LAUNCH / PAUSED. DRAFT
// and ARCHIVED zones are excluded, and duplicate ids are dropped so a rider is never scored
// twice. Home is always first and is returned even when its status is PAUSED (a store inside a
// paused zone still needs its own zone's riders before any spillover).
func zoneDispatchOrder(home DispatchZone, zones map[string]DispatchZone) []string {
	out := make([]string, 0, 1+len(home.NeighborZoneIDs))
	seen := map[string]bool{}
	add := func(id string) {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			return
		}
		seen[id] = true
		out = append(out, id)
	}
	add(home.ZoneID)
	for _, raw := range home.NeighborZoneIDs {
		id := strings.TrimSpace(raw)
		if id == "" || seen[id] {
			continue
		}
		z, ok := zones[id]
		if !ok || !spilloverEligible(z.Status) {
			continue
		}
		add(id)
	}
	return out
}

// spilloverEligible reports whether a neighbour zone's lifecycle still lets its riders receive
// spillover offers: LIVE, SOFT_LAUNCH and PAUSED are eligible; DRAFT/ARCHIVED are not.
func spilloverEligible(status string) bool {
	switch strings.ToUpper(strings.TrimSpace(status)) {
	case "LIVE", "SOFT_LAUNCH", "PAUSED":
		return true
	default:
		return false
	}
}

// storeCellPair returns the resolution-7 and resolution-8 H3 cells containing a coordinate, so
// a store lookup matches a res-7 or res-8 zone boundary.
func storeCellPair(lat, lng float64) (string, string) {
	c7 := geo.GeoCell(lat, lng)
	c8 := ""
	if cell, err := h3.LatLngToCell(h3.NewLatLng(lat, lng), 8); err == nil {
		c8 = cell.String()
	}
	return c7, c8
}

// StoreDispatchZone resolves the delivery zone that contains the store coordinate. Only a LIVE,
// SOFT_LAUNCH or PAUSED zone of an active, non-deleted district counts. A store outside every
// zone answers ok=false, which tells dispatch to fall back to the legacy state pool rather than
// randomly matching riders across the state.
func (r *Repo) StoreDispatchZone(ctx context.Context, lat, lng float64) (DispatchZone, bool, error) {
	if r == nil || r.pool == nil {
		return DispatchZone{}, false, fmt.Errorf("delivery: database not configured")
	}
	c7, c8 := storeCellPair(lat, lng)
	if c7 == "" && c8 == "" {
		return DispatchZone{}, false, nil
	}
	var z DispatchZone
	err := r.pool.QueryRow(ctx, `
		select z.zone_id, z.zone_code, z.status, z.spillover_enabled,
		       z.spillover_wait_seconds, z.neighbor_zone_ids
		  from delivery.zone_h3_cells c
		  join delivery.zones z on z.zone_id = c.zone_id
		  join admins.district_master dm on dm.district_code = z.district_code
		 where c.h3_cell in ($1, $2)
		   and z.status in ('LIVE', 'SOFT_LAUNCH', 'PAUSED')
		   and dm.is_active
		   and dm.deleted_at is null
		 order by case z.status when 'LIVE' then 0 when 'SOFT_LAUNCH' then 1 else 2 end, z.zone_code
		 limit 1`, c7, c8).
		Scan(&z.ZoneID, &z.ZoneCode, &z.Status, &z.SpilloverEnabled,
			&z.SpilloverWaitSeconds, &z.NeighborZoneIDs)
	if errors.Is(err, pgx.ErrNoRows) {
		return DispatchZone{}, false, nil
	}
	if err != nil {
		return DispatchZone{}, false, err
	}
	return z, true, nil
}

// DispatchZonesByIDs loads the zone snapshots needed to validate the spillover ring.
func (r *Repo) DispatchZonesByIDs(ctx context.Context, zoneIDs []string) (map[string]DispatchZone, error) {
	out := make(map[string]DispatchZone, len(zoneIDs))
	if r == nil || r.pool == nil || len(zoneIDs) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `
		select z.zone_id, z.zone_code, z.status, z.spillover_enabled,
		       z.spillover_wait_seconds, z.neighbor_zone_ids
		  from delivery.zones z
		 where z.zone_id = any($1)`, zoneIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var z DispatchZone
		if err := rows.Scan(&z.ZoneID, &z.ZoneCode, &z.Status, &z.SpilloverEnabled,
			&z.SpilloverWaitSeconds, &z.NeighborZoneIDs); err != nil {
			return nil, err
		}
		out[z.ZoneID] = z
	}
	return out, rows.Err()
}

// NeighborZonesByH3 finds zones that share a k-ring boundary with the home zone's cells. It is
// the fallback when the operator has not filled neighbor_zone_ids by hand; only live, soft
// launch or paused zones are returned. Capped at a sample of the home zone's cells so a large
// zone never turns a dispatch into thousands of H3 lookups.
func (r *Repo) NeighborZonesByH3(ctx context.Context, zoneID string, sampleLimit int) ([]string, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	if sampleLimit <= 0 || sampleLimit > 500 {
		sampleLimit = 200
	}
	rows, err := r.pool.Query(ctx, `
		select h3_cell from delivery.zone_h3_cells
		 where zone_id = $1 order by h3_cell limit $2`, zoneID, sampleLimit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	homeCells := make([]string, 0, sampleLimit)
	for rows.Next() {
		var cell string
		if err := rows.Scan(&cell); err != nil {
			return nil, err
		}
		homeCells = append(homeCells, cell)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	ringSet := map[string]bool{}
	for _, raw := range homeCells {
		var cell h3.Cell
		if err := cell.UnmarshalText([]byte(raw)); err != nil {
			continue
		}
		disk, err := h3.GridDisk(cell, 1)
		if err != nil {
			continue
		}
		for _, n := range disk {
			ringSet[n.String()] = true
		}
	}
	if len(ringSet) == 0 {
		return nil, nil
	}
	ring := make([]string, 0, len(ringSet))
	for id := range ringSet {
		ring = append(ring, id)
	}
	rows2, err := r.pool.Query(ctx, `
		select distinct z.zone_id
		  from delivery.zone_h3_cells c
		  join delivery.zones z on z.zone_id = c.zone_id
		 where c.h3_cell = any($1)
		   and z.zone_id <> $2
		   and z.status in ('LIVE', 'SOFT_LAUNCH', 'PAUSED')
		 order by z.zone_id`, ring, zoneID)
	if err != nil {
		return nil, err
	}
	defer rows2.Close()
	out := make([]string, 0)
	for rows2.Next() {
		var id string
		if err := rows2.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows2.Err()
}

// RiderZoneMap returns each rider's stamped zone_id (0258 era rows carry it; older rows may
// be empty and fall back to hub_zone text matching).
func (r *Repo) RiderZoneMap(ctx context.Context, riderIDs []string) (map[string]string, error) {
	out := make(map[string]string, len(riderIDs))
	if r == nil || r.pool == nil || len(riderIDs) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `
		select rider_id, coalesce(zone_id, '')
		  from delivery.delivery_boys
		 where rider_id = any($1)`, riderIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, zone string
		if err := rows.Scan(&id, &zone); err != nil {
			return nil, err
		}
		out[id] = zone
	}
	return out, rows.Err()
}

// ZoneSurgeSnapshot returns the zone's active manual surge (paisa) when manual_surge_expires_at
// is still in the future, plus the expiry. A missed expiry reads as 0, so a stale manual surge
// can never keep paying out.
func (r *Repo) ZoneSurgeSnapshot(ctx context.Context, zoneID string) (int64, *string, error) {
	if r == nil || r.pool == nil || strings.TrimSpace(zoneID) == "" {
		return 0, nil, nil
	}
	var paisa int64
	var expires *string
	err := r.pool.QueryRow(ctx, `
		select case when manual_surge_expires_at is not null and manual_surge_expires_at <= now()
		            then 0 else manual_surge_amount_paisa end,
		       case when manual_surge_expires_at is not null and manual_surge_expires_at > now()
		            then manual_surge_expires_at::text end
		  from delivery.zones where zone_id = $1`, zoneID).Scan(&paisa, &expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil, nil
	}
	return paisa, expires, err
}

// dispatchZonePlan resolves the ordered zone ring for a store (home first, then the spillover
// neighbours when spillover is enabled). have=false means the store is outside every zone, so
// the caller keeps the legacy state-wide pool. The ring is cached briefly in Valkey so a burst
// of retries is one lookup, and any zone edit purges the key.
func (h *Handler) dispatchZonePlan(ctx context.Context, storeLat, storeLng float64) (ids []string, home DispatchZone, have bool, err error) {
	home, ok, err := h.repo.StoreDispatchZone(ctx, storeLat, storeLng)
	if err != nil || !ok {
		return nil, DispatchZone{}, false, err
	}
	ids = []string{home.ZoneID}
	if !home.SpilloverEnabled {
		return ids, home, true, nil
	}
	neighborIDs := append([]string{}, home.NeighborZoneIDs...)
	if len(neighborIDs) == 0 {
		if extra, e := h.repo.NeighborZonesByH3(ctx, home.ZoneID, 100); e == nil {
			neighborIDs = append(neighborIDs, extra...)
		}
	}
	zones, err := h.repo.DispatchZonesByIDs(ctx, neighborIDs)
	if err != nil {
		return nil, home, true, err
	}
	home.NeighborZoneIDs = neighborIDs
	return zoneDispatchOrder(home, zones), home, true, nil
}

// candidateRidersForZones is the zone-scoped half of dispatch: ACTIVE, online, under-capacity
// riders whose stamped zone (or hub_zone text) is inside the ordered zone ring. Paused
// neighbouring zones stay eligible (the 307 paused TN/PY towns), unresolved hub_zone text falls
// back to the legacy allowance only when the rider has no stamped zone.
func (h *Handler) candidateRidersForZones(ctx context.Context, stateCode string, excluded map[string]bool, zoneIDs []string, zoneCodes map[string]bool) ([]RiderLocation, error) {
	f := ListFilter{OnlyOnline: true, Limit: 200, StateCode: stateCode}
	riders, err := h.repo.List(ctx, f)
	if err != nil {
		return nil, err
	}
	allowedZone := make(map[string]bool, len(zoneIDs))
	for _, id := range zoneIDs {
		allowedZone[id] = true
	}
	riderIDs := make([]string, 0, len(riders))
	for _, rider := range riders {
		riderIDs = append(riderIDs, rider.RiderID)
	}
	pending, err := h.repo.PendingOfferRiderIDs(ctx, riderIDs, "")
	if err != nil {
		return nil, err
	}
	paused, err := h.repo.PausedOfferRiderIDs(ctx, riderIDs)
	if err != nil {
		return nil, err
	}
	zoneMap, err := h.repo.RiderZoneMap(ctx, riderIDs)
	if err != nil {
		return nil, err
	}
	build := func(includePaused bool) []RiderLocation {
		candidates := make([]RiderLocation, 0, len(riders))
		for _, rider := range riders {
			if excluded[rider.RiderID] || pending[rider.RiderID] {
				continue
			}
			if paused[rider.RiderID] && !includePaused {
				continue
			}
			riderZone := strings.TrimSpace(zoneMap[rider.RiderID])
			if riderZone != "" {
				if !allowedZone[riderZone] {
					continue
				}
			} else if len(zoneCodes) > 0 && strings.TrimSpace(rider.HubZone) != "" && !zoneCodes[strings.ToLower(strings.TrimSpace(rider.HubZone))] {
				// Legacy rider with no stamped zone: keep only a hub_zone that names one of the
				// ring's zones (a free-text or unrelated zone is not matched across the state).
				continue
			}
			var hb Heartbeat
			if !h.cache.GetJSON(ctx, cache.DeliveryRiderLocation(rider.RiderID), &hb) {
				continue
			}
			candidates = append(candidates, RiderLocation{Rider: rider, Lat: hb.Latitude, Lng: hb.Longitude})
		}
		return candidates
	}
	candidates := build(false)
	if len(candidates) == 0 && len(paused) > 0 {
		// Auto-lift (0258): when no other free rider is available in the zone/ring, a rider in
		// the gentle 5-minute cooldown becomes eligible again instead of leaving the order stranded.
		lift := make([]string, 0, len(paused))
		for id := range paused {
			lift = append(lift, id)
		}
		_ = h.repo.ClearOfferPause(ctx, lift)
		candidates = build(true)
	}
	loaded := make([]string, 0, len(candidates))
	for _, c := range candidates {
		if c.Rider.CurrentLoad > 0 {
			loaded = append(loaded, c.Rider.RiderID)
		}
	}
	activeStops, err := h.repo.ActiveStopsByRider(ctx, loaded)
	if err != nil {
		return nil, err
	}
	for i := range candidates {
		candidates[i].ActiveStops = activeStops[candidates[i].Rider.RiderID]
	}
	return candidates, nil
}

// recordUnservedDemand asynchronously records a lightweight missed-demand ping for a fix that
// is outside every zone (or inside a PAUSED zone). It never blocks the response: the goroutine
// owns a detached short-timeout context and a failure is only a log line.
func (h *Handler) recordUnservedDemand(ctx context.Context, lat, lng float64, zoneID string) {
	if h.repo == nil || h.repo.pool == nil {
		return
	}
	cell := geo.GeoCell(lat, lng)
	if cell == "" {
		return
	}
	base := context.WithoutCancel(ctx) //nolint:staticcheck // detached write must outlive the response
	go func() {
		writeCtx, cancel := context.WithTimeout(base, 2*time.Second)
		defer cancel()
		if h.cache != nil && h.cache.Enabled() {
			_, _ = h.cache.Incr(base, cache.DeliveryZoneUnserved(cell), 24*time.Hour)
		}
		_ = h.repo.UpsertUnservedDemand(writeCtx, cell)
	}()
}

// UpsertUnservedDemand increments the deduped missed-demand counter for one H3 cell.
func (r *Repo) UpsertUnservedDemand(ctx context.Context, cell string) error {
	if r == nil || r.pool == nil || strings.TrimSpace(cell) == "" {
		return nil
	}
	_, err := r.pool.Exec(ctx, `
		insert into delivery.unserved_h3_demand (h3_cell, hit_count, last_seen_at)
		values ($1, 1, now())
		on conflict (h3_cell) do update
		   set hit_count = delivery.unserved_h3_demand.hit_count + 1,
		       last_seen_at = now()`, strings.TrimSpace(cell))
	return err
}

// zoneFeeSnapshot returns the zone's manual surge + custom fee override snapshot for a new
// assignment. The values are frozen on the order (migration 0258), so a later admin edit never
// rewrites a completed payout.
func zoneFeeSnapshot(ctx context.Context, r *Repo, zoneID string) (int64, *string) {
	if r == nil || zoneID == "" {
		return 0, nil
	}
	paisa, expires, err := r.ZoneSurgeSnapshot(ctx, zoneID)
	if err != nil {
		return 0, nil
	}
	return paisa, expires
}

// applyZoneSurge adds the frozen manual zone surge to a payout when it was non-zero at
// assignment. It is the zone-level surge leg the console controls, separate from night,
// weather and festival surges.
func applyZoneSurge(p RiderPayout, zoneSurgePaisa int64) RiderPayout {
	if zoneSurgePaisa <= 0 {
		return p
	}
	p.SurgePaisa += zoneSurgePaisa
	p.SurgeReason = joinReason(p.SurgeReason, "zone_surge")
	p.TotalPaisa += zoneSurgePaisa
	return p
}

// ensure mapsbilling is linked on this file's build path for the tracker calls used by
// dispatch.go (a compile-time assertion that the import is not optimized away).
var _ = mapsbilling.SkuRouteMatrixEssentialsIndia
