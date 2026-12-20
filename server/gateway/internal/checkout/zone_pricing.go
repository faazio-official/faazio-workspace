package checkout

import (
	"context"
	"encoding/json"

	"github.com/faazio/server/gateway/internal/geo"
	"github.com/faazio/server/gateway/internal/platform/cache"
)

// ZonePricingOverride is the optional operator-set fee override stored in
// delivery.zones.pricing_override_json (0246). Every field is optional: an unset field keeps the
// district/global rate card value, so a partial override never zeroes the rest of the card.
type ZonePricingOverride struct {
	BaseDistanceKm  *float64 `json:"baseDistanceKm"`
	BaseFeePaisa    *int64   `json:"baseFeePaisa"`
	PerExtraKmPaisa *int64   `json:"perExtraKmPaisa"`
}

// Bounds for the override JSON — an out-of-range value is ignored and the base card is used, so
// a bad admin edit can never produce a negative fee or a 500 km base distance.
const (
	zoneOverrideMinBaseKm = 0.1
	zoneOverrideMaxBaseKm = 50.0
	zoneOverrideMaxFee    = int64(100000) // ₹1000
	zoneOverrideMaxPerKm  = int64(50000)  // ₹500 / km
)

// applyZonePricingOverride merges a zone's override JSON over the district/global settings.
// Returns (settings, true) when at least one valid field was applied. Empty/null JSON, malformed
// JSON or any out-of-bounds field falls back cleanly to the base card (never an error).
func applyZonePricingOverride(base DeliveryFeeSettings, raw []byte, status string) (DeliveryFeeSettings, bool) {
	if len(raw) == 0 || (status != "" && status != "LIVE" && status != "SOFT_LAUNCH") {
		return base, false
	}
	var o ZonePricingOverride
	if err := json.Unmarshal(raw, &o); err != nil {
		return base, false
	}
	out := base
	applied := false
	if o.BaseDistanceKm != nil {
		if *o.BaseDistanceKm < zoneOverrideMinBaseKm || *o.BaseDistanceKm > zoneOverrideMaxBaseKm {
			return base, false
		}
		out.BaseDistanceKm = *o.BaseDistanceKm
		applied = true
	}
	if o.BaseFeePaisa != nil {
		if *o.BaseFeePaisa < 0 || *o.BaseFeePaisa > zoneOverrideMaxFee {
			return base, false
		}
		out.BaseFeePaisa = *o.BaseFeePaisa
		applied = true
	}
	if o.PerExtraKmPaisa != nil {
		if *o.PerExtraKmPaisa < 0 || *o.PerExtraKmPaisa > zoneOverrideMaxPerKm {
			return base, false
		}
		out.PerExtraKmPaisa = *o.PerExtraKmPaisa
		applied = true
	}
	return out, applied
}

// ZonePricingCache is the Valkey projection of one zone's override: the raw JSON plus the zone's
// lifecycle status, so a PAUSED/DRAFT zone falls back to defaults without another DB read.
type ZonePricingCache struct {
	Found    bool            `json:"found"`
	Status   string          `json:"status,omitempty"`
	Override json.RawMessage `json:"override,omitempty"`
}

// StoreZonePricing reads the delivery zone that owns the store's H3 cell: its raw
// pricing_override_json and status. No zone with that cell answers found=false.
func (r *Repo) StoreZonePricing(ctx context.Context, cell string) (raw []byte, status string, found bool, err error) {
	if r == nil || r.pool == nil || cell == "" {
		return nil, "", false, nil
	}
	var override []byte
	err = r.pool.QueryRow(ctx, `
		select z.status, z.pricing_override_json
		  from delivery.zone_h3_cells c
		  join delivery.zones z on z.zone_id = c.zone_id
		 where c.h3_cell = $1
		 order by case z.status when 'LIVE' then 0 when 'SOFT_LAUNCH' then 1 else 2 end, z.zone_code
		 limit 1`, cell).Scan(&status, &override)
	if err != nil {
		// Missing table/zone reads as "no override"; pricing must never fail on an optional lever.
		return nil, "", false, nil
	}
	return override, status, true, nil
}

// zonePricingForSettings resolves the store pin's H3 cell and merges the owning zone's
// pricing_override_json over the district/global rate card. A missing pin or zone keeps base.
func (s *Service) zonePricingForSettings(ctx context.Context, base DeliveryFeeSettings, coords map[string]StoreCoordinate, storeID string) DeliveryFeeSettings {
	c, ok := coords[storeID]
	if !ok {
		return base
	}
	cell := geo.GeoCell(c.Latitude, c.Longitude)
	return s.zonePricingFor(ctx, base, cell)
}

// zonePricingFor resolves the store cell's zone override (Valkey first, DB on a miss) and
// merges it over the base rate card. A nil cache or any read failure falls back to base.
func (s *Service) zonePricingFor(ctx context.Context, base DeliveryFeeSettings, cell string) DeliveryFeeSettings {
	if cell == "" {
		return base
	}
	var cached ZonePricingCache
	if s.cache != nil && s.cache.GetJSON(ctx, cache.DeliveryZonePricing(cell), &cached) {
		if !cached.Found {
			return base
		}
		if merged, ok := applyZonePricingOverride(base, cached.Override, cached.Status); ok {
			return merged
		}
		return base
	}
	raw, status, found, err := s.repo.StoreZonePricing(ctx, cell)
	if err != nil {
		return base
	}
	if s.cache != nil {
		entry := ZonePricingCache{Found: found, Status: status}
		if len(raw) > 0 {
			entry.Override = json.RawMessage(raw)
		}
		s.cache.SetJSON(ctx, cache.DeliveryZonePricing(cell), entry, cache.TTLDeliveryZone)
	}
	if !found {
		return base
	}
	if merged, ok := applyZonePricingOverride(base, raw, status); ok {
		return merged
	}
	return base
}
