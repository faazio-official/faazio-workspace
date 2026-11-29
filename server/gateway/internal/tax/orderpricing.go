package tax

import (
	"context"
	"fmt"

	"github.com/faazio/server/gateway/internal/pricing"
	"github.com/jackc/pgx/v5"
)

// OrderPricing is the customer bill card a superadmin edits on one page: the markup over the
// restaurant's menu price, the "GST & other charges" share for each fulfilment mode, the rain surge
// and the festival discount (tax.order_pricing_settings) plus the shared delivery distance card
// (tax.delivery_fee_settings) the live customer quote also reads.
type OrderPricing struct {
	MenuMarkupPct       float64 `json:"menuMarkupPct"`
	DeliveryChargePct   float64 `json:"deliveryChargePct"`
	PickupChargePct     float64 `json:"pickupChargePct"`
	RainSurgePaisa      int64   `json:"rainSurgePaisa"`
	FestivalDiscountPct float64 `json:"festivalDiscountPct"`
	BaseDistanceKm      float64 `json:"baseDistanceKm"`
	BaseFeePaisa        int64   `json:"baseFeePaisa"`
	PerExtraKmPaisa     int64   `json:"perExtraKmPaisa"`
	UpdatedAt           string  `json:"updatedAt,omitempty"`
	UpdatedBy           string  `json:"updatedBy,omitempty"`
}

// DefaultOrderPricing is the owner's stated card, used when the row is absent (fresh database, or the
// gateway running before the migration): ₹200 menu + 3% → ₹206, 7% charges on delivery, 3% on
// pickup, ₹25 for the first 2 km and ₹8.50 per extra km.
func DefaultOrderPricing() OrderPricing {
	return OrderPricing{
		MenuMarkupPct:       3,
		DeliveryChargePct:   7,
		PickupChargePct:     3,
		RainSurgePaisa:      0,
		FestivalDiscountPct: 0,
		BaseDistanceKm:      2,
		BaseFeePaisa:        2500,
		PerExtraKmPaisa:     850,
	}
}

// Valid reports whether every knob is inside its accepted range. The percentages are whole-percent
// shares and no amount is negative.
func (p OrderPricing) Valid() bool {
	pcts := []float64{p.MenuMarkupPct, p.DeliveryChargePct, p.PickupChargePct, p.FestivalDiscountPct}
	for _, pct := range pcts {
		if pct < 0 || pct > 100 {
			return false
		}
	}
	if p.RainSurgePaisa < 0 || p.BaseFeePaisa < 0 || p.PerExtraKmPaisa < 0 {
		return false
	}
	return p.BaseDistanceKm >= 0 && p.BaseDistanceKm <= 100
}

// Rates converts the stored card into the pure calculator's input.
func (p OrderPricing) Rates() pricing.BillRates {
	return pricing.BillRates{
		MenuMarkupPct:       p.MenuMarkupPct,
		DeliveryChargePct:   p.DeliveryChargePct,
		PickupChargePct:     p.PickupChargePct,
		RainSurgePaisa:      p.RainSurgePaisa,
		FestivalDiscountPct: p.FestivalDiscountPct,
		BaseDistanceKm:      p.BaseDistanceKm,
		BaseFeePaisa:        p.BaseFeePaisa,
		PerExtraKmPaisa:     p.PerExtraKmPaisa,
	}
}

const orderPricingSelect = `
	select p.menu_markup_pct::float8, p.delivery_charge_pct::float8, p.pickup_charge_pct::float8,
	       p.rain_surge_paisa, p.festival_discount_pct::float8,
	       f.base_distance_km::float8, f.base_fee_paisa, f.per_extra_km_paisa,
	       coalesce(to_char(p.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''),
	       p.updated_by
	  from tax.order_pricing_settings p
	  join tax.delivery_fee_settings f on f.id = p.id
	 where p.id = 1`

func scanOrderPricing(row pgx.Row) (OrderPricing, error) {
	var p OrderPricing
	err := row.Scan(&p.MenuMarkupPct, &p.DeliveryChargePct, &p.PickupChargePct, &p.RainSurgePaisa,
		&p.FestivalDiscountPct, &p.BaseDistanceKm, &p.BaseFeePaisa, &p.PerExtraKmPaisa,
		&p.UpdatedAt, &p.UpdatedBy)
	return p, err
}

// OrderPricing reads the editable customer bill card. A missing row yields the owner's defaults so
// the portal can always show (and then save) a complete card.
func (r *Repo) OrderPricing(ctx context.Context) (OrderPricing, error) {
	if r.pool == nil {
		return DefaultOrderPricing(), nil
	}
	p, err := scanOrderPricing(r.pool.QueryRow(ctx, orderPricingSelect))
	if err != nil {
		if err == pgx.ErrNoRows {
			return DefaultOrderPricing(), nil
		}
		return OrderPricing{}, err
	}
	return p, nil
}

// UpdateOrderPricing writes the card and the delivery distance card in one transaction: the page
// saves every number at once, and the live customer quote must see the same fee as the preview.
func (r *Repo) UpdateOrderPricing(ctx context.Context, p OrderPricing, actorID string) (OrderPricing, error) {
	if r.pool == nil {
		return OrderPricing{}, fmt.Errorf("tax: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return OrderPricing{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `
		insert into tax.order_pricing_settings
		  (id, menu_markup_pct, delivery_charge_pct, pickup_charge_pct, rain_surge_paisa,
		   festival_discount_pct, updated_by, updated_at)
		values (1, $1, $2, $3, $4, $5, $6, now())
		on conflict (id) do update
		  set menu_markup_pct = excluded.menu_markup_pct,
		      delivery_charge_pct = excluded.delivery_charge_pct,
		      pickup_charge_pct = excluded.pickup_charge_pct,
		      rain_surge_paisa = excluded.rain_surge_paisa,
		      festival_discount_pct = excluded.festival_discount_pct,
		      updated_by = excluded.updated_by,
		      updated_at = now()`,
		p.MenuMarkupPct, p.DeliveryChargePct, p.PickupChargePct, p.RainSurgePaisa,
		p.FestivalDiscountPct, actorID); err != nil {
		return OrderPricing{}, err
	}
	if _, err := tx.Exec(ctx, `
		insert into tax.delivery_fee_settings
		  (id, base_distance_km, base_fee_paisa, per_extra_km_paisa, updated_by, updated_at)
		values (1, $1, $2, $3, $4, now())
		on conflict (id) do update
		  set base_distance_km = excluded.base_distance_km,
		      base_fee_paisa = excluded.base_fee_paisa,
		      per_extra_km_paisa = excluded.per_extra_km_paisa,
		      updated_by = excluded.updated_by,
		      updated_at = now()`,
		p.BaseDistanceKm, p.BaseFeePaisa, p.PerExtraKmPaisa, actorID); err != nil {
		return OrderPricing{}, err
	}
	saved, err := scanOrderPricing(tx.QueryRow(ctx, orderPricingSelect))
	if err != nil {
		return OrderPricing{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return OrderPricing{}, err
	}
	return saved, nil
}
