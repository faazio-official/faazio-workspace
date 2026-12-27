package tax

import (
	"context"
	"math"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/pricing"
)

// SimulationBase loads the current server-authoritative snapshot for a simulation baseline.
// Missing optional tables simply leave their fields empty, so the endpoint stays usable on a
// database that has not yet applied the latest additive migration.
func (r *Repo) SimulationBase(ctx context.Context, in pricing.SimulateInput, at time.Time) pricing.SimulateInput {
	vertical := strings.ToUpper(strings.TrimSpace(in.Vertical))
	if vertical == "" {
		vertical = "FOOD"
		in.Vertical = vertical
	}
	if card, err := r.OrderPricing(ctx); err == nil {
		if in.LegacyRainSurgePaisa == 0 {
			in.LegacyRainSurgePaisa = card.RainSurgePaisa
		}
		baseDistance := card.BaseDistanceKm
		if in.LegacyBaseDistanceKm > 0 {
			baseDistance = in.LegacyBaseDistanceKm
		}
		baseFee := card.BaseFeePaisa
		if in.LegacyBaseFeePaisa > 0 {
			baseFee = in.LegacyBaseFeePaisa
		}
		perExtra := card.PerExtraKmPaisa
		if in.LegacyPerExtraKmPaisa > 0 {
			perExtra = in.LegacyPerExtraKmPaisa
		}
		if in.DeliveryFeePaisa == 0 && strings.ToUpper(in.FulfilmentMode) != "PICKUP" {
			if in.DistanceKm > baseDistance {
				extra := in.DistanceKm - baseDistance
				in.DeliveryFeePaisa = baseFee + int64(math.Round(extra*float64(perExtra)))
			} else {
				in.DeliveryFeePaisa = baseFee
			}
		}
		if in.LegacyMenuMarkupPct == 0 {
			in.LegacyMenuMarkupPct = card.MenuMarkupPct
		}
		if in.LegacyChargePct == 0 {
			if strings.ToUpper(in.FulfilmentMode) == "PICKUP" {
				in.LegacyChargePct = card.PickupChargePct
			} else {
				in.LegacyChargePct = card.DeliveryChargePct
			}
		}
		if in.LegacyFestivalDiscountPct == 0 {
			in.LegacyFestivalDiscountPct = card.FestivalDiscountPct
		}
	}
	if s, err := r.Settings(ctx); err == nil {
		in.LegacyDeliveryGSTBps = 1800
		in.LegacyPlatformGSTBps = s.PlatformGSTPct * 100
		in.LegacyTCSBps = int(math.Round(s.TCSPct * 100))
		in.LegacyTDSBps = int(math.Round(s.TDSPct * 100))
		in.LegacyNoPanTDSBps = 500
	} else {
		in.LegacyGoodsGSTBps = 500
		in.LegacyDeliveryGSTBps = 1800
		in.LegacyPlatformGSTBps = 1800
		in.LegacyTCSBps = 100
		in.LegacyTDSBps = 10
		in.LegacyNoPanTDSBps = 500
	}
	if rules, err := r.ActivePublishedRules(ctx, at); err == nil && len(rules) > 0 {
		in.TaxRules = rules
	}
	// Weather override (DB authority), then festival and active contract assignment.
	if w, ok := r.activeWeatherOverride(ctx, vertical, at); ok {
		in.Weather = &w
	}
	if f, ok := r.activeFestivalEnvelope(ctx, vertical, at); ok {
		in.Festival = &f
	}
	if in.SellerID != "" {
		if c, ok := r.activeContract(ctx, in.SellerID, at); ok {
			in.Contract = &c
		}
	}
	return in
}

func (r *Repo) activeWeatherOverride(ctx context.Context, vertical string, at time.Time) (pricing.WeatherInput, bool) {
	if r == nil || r.pool == nil {
		return pricing.WeatherInput{}, false
	}
	var w pricing.WeatherInput
	var expires *time.Time
	var v *string
	err := r.pool.QueryRow(ctx, `
		select id, mode, rain_fee_paisa, rider_share_bps, eta_pad_minutes,
		       expires_at, reason, vertical
		  from ops.weather_overrides
		 where reverted_at is null
		   and (expires_at is null or expires_at > $1)
		   and (vertical is null or upper(vertical) in ($2, 'ALL'))
		 order by created_at desc limit 1`, at, vertical).
		Scan(&w.ID, &w.Mode, &w.RainFeePaisa, &w.RiderShareBps, &w.EtaPadMinutes, &expires, &w.Reason, &v)
	if err != nil {
		return pricing.WeatherInput{}, false
	}
	w.Source = "DB_OVERRIDE"
	if expires != nil {
		w.ExpiresAt = expires.UTC().Format(time.RFC3339)
	}
	return w, true
}

func (r *Repo) activeFestivalEnvelope(ctx context.Context, vertical string, at time.Time) (pricing.FestivalInput, bool) {
	if r == nil || r.pool == nil {
		return pricing.FestivalInput{}, false
	}
	var f pricing.FestivalInput
	var override *int64
	var auto *time.Time
	err := r.pool.QueryRow(ctx, `
		select id, name, active, surge_paisa, platform_fee_override_paisa,
		       auto_revert_at, verticals
		  from ops.festival_calendar
		 where active
		   and start_date <= $1::date
		   and end_date >= $1::date
		   and (auto_revert_at is null or auto_revert_at > $2)
		   and (verticals is null or cardinality(verticals) = 0 or $3 = any(verticals))
		 order by start_date desc limit 1`, at.In(time.FixedZone("IST", 19800)).Format("2006-01-02"), at, vertical).
		Scan(&f.ID, &f.Name, &f.Active, &f.SurgePaisa, &override, &auto)
	if err != nil {
		return pricing.FestivalInput{}, false
	}
	f.PlatformFeeOverridePaisa = override
	if auto != nil {
		f.AutoRevertAt = auto.UTC().Format(time.RFC3339)
	}
	return f, true
}

func (r *Repo) activeContract(ctx context.Context, sellerID string, at time.Time) (pricing.ContractInput, bool) {
	if r == nil || r.pool == nil {
		return pricing.ContractInput{}, false
	}
	var c pricing.ContractInput
	var expires *time.Time
	err := r.pool.QueryRow(ctx, `
		select a.id, a.tier_id, t.commission_bps,
		       coalesce(a.custom_commission_bps, t.commission_bps),
		       t.zero_comm_below_paisa, t.closing_fee_fixed_paisa,
		       t.pg_fee_bps, t.exclusivity_discount_bps, a.expires_at
		  from sellers.contract_assignments a
		  join sellers.contract_tiers t on t.tier_code = a.tier_id
		 where a.seller_id = $1
		   and a.effective_from <= $2
		   and (a.expires_at is null or a.expires_at > $2)
		 order by a.effective_from desc limit 1`, sellerID, at).
		Scan(&c.AssignmentID, &c.TierID, &c.CommissionBps, &c.CommissionBps,
			&c.ZeroCommBelowPaisa, &c.ClosingFeeFixedPaisa, &c.PGFeeBps,
			&c.ExclusivityDiscountBps, &expires)
	if err != nil {
		return pricing.ContractInput{}, false
	}
	if expires != nil {
		c.ExpiresAt = expires.UTC().Format(time.RFC3339)
	}
	return c, true
}
