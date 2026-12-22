package delivery

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// payoutQuerier is satisfied by both *pgxpool.Pool and pgx.Tx, so the payout helpers can run inside
// the route-completion transaction or on the pool.
type payoutQuerier interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// PayoutSettings reads the singleton rider rate card.
func (r *Repo) PayoutSettings(ctx context.Context) (PayoutSettings, error) {
	if err := r.ready(); err != nil {
		return PayoutSettings{}, err
	}
	return readPayoutSettings(ctx, r.pool)
}

func readPayoutSettings(ctx context.Context, q payoutQuerier) (PayoutSettings, error) {
	var s PayoutSettings
	err := q.QueryRow(ctx, `
		select base_rate_paisa, base_distance_km::float8, per_extra_km_paisa,
		       night_surge_paisa, weather_surge_paisa, festival_surge_paisa,
		       slot_capacity, slot_hourly_min_paisa, slot_hourly_max_paisa, slot_peak_hours,
		       lunch_break_hour, override_penalty_paisa, max_cod_cash_paisa
		  from delivery.payout_settings where id = 1`).
		Scan(&s.BaseRatePaisa, &s.BaseDistanceKm, &s.PerExtraKmPaisa,
			&s.NightSurgePaisa, &s.WeatherSurgePaisa, &s.FestivalSurgePaisa,
			&s.SlotCapacity, &s.SlotHourlyMinPaisa, &s.SlotHourlyMaxPaisa, &s.SlotPeakHours,
			&s.LunchBreakHour, &s.OverridePenaltyPaisa, &s.MaxCodCashPaisa)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return DefaultPayoutSettings(), nil
		}
		return PayoutSettings{}, err
	}
	return s, nil
}

// UpsertPayout persists a calculation. A paid payout is immutable (the existing row is returned).
func (r *Repo) UpsertPayout(ctx context.Context, p RiderPayout) (RiderPayout, error) {
	if err := r.ready(); err != nil {
		return RiderPayout{}, err
	}
	return upsertPayout(ctx, r.pool, p)
}

func upsertPayout(ctx context.Context, q payoutQuerier, p RiderPayout) (RiderPayout, error) {
	if p.PayoutID == "" {
		p.PayoutID = "dp-" + payoutID()
	}
	var (
		paidAt *time.Time
		out    RiderPayout
	)
	// Auditable breakdown of the calculation used for this order's display projection.
	basis, err := json.Marshal(map[string]any{
		"distanceKm":         p.DistanceKm,
		"baseRatePaisa":      p.BaseRatePaisa,
		"extraKmChargePaisa": p.ExtraKmChargePaisa,
		"surgePaisa":         p.SurgePaisa,
		"surgeReason":        p.SurgeReason,
	})
	if err != nil {
		return RiderPayout{}, err
	}
	err = q.QueryRow(ctx, `
		insert into delivery.delivery_payouts
		  (payout_id, rider_id, order_id, distance_km, base_rate_paisa, extra_km_charge_paisa,
		   surge_paisa, surge_reason, total_paisa, status, payout_mode,
		   manual_distance_km, manual_fare_paisa, calculated_fare_paisa, fare_override_reason)
		values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'PENDING',$10::delivery_payout_mode,
		        $11,$12,$13,nullif($14,''))
		on conflict (order_id) do update
		  set distance_km = excluded.distance_km,
		      base_rate_paisa = excluded.base_rate_paisa,
		      extra_km_charge_paisa = excluded.extra_km_charge_paisa,
		      surge_paisa = excluded.surge_paisa,
		      surge_reason = excluded.surge_reason,
		      total_paisa = excluded.total_paisa,
		      payout_mode = excluded.payout_mode,
		      manual_distance_km = excluded.manual_distance_km,
		      manual_fare_paisa = excluded.manual_fare_paisa,
		      calculated_fare_paisa = excluded.calculated_fare_paisa,
		      fare_override_reason = excluded.fare_override_reason,
		      updated_at = now()
		  where delivery_payouts.status = 'PENDING'
		returning payout_id, order_id, rider_id, distance_km::float8, base_rate_paisa,
		          extra_km_charge_paisa, surge_paisa, surge_reason, total_paisa, status::text,
		          paid_at, payout_mode::text, manual_distance_km::float8, manual_fare_paisa,
		          calculated_fare_paisa, coalesce(fare_override_reason,'')`,
		p.PayoutID, p.RiderID, p.OrderID, p.DistanceKm, p.BaseRatePaisa, p.ExtraKmChargePaisa,
		p.SurgePaisa, p.SurgeReason, p.TotalPaisa, payoutModeOrDefault(p.PayoutMode),
		p.ManualDistanceKm, p.ManualFarePaisa, p.CalculatedFarePaisa, p.FareOverrideReason).
		Scan(&out.PayoutID, &out.OrderID, &out.RiderID, &out.DistanceKm, &out.BaseRatePaisa,
			&out.ExtraKmChargePaisa, &out.SurgePaisa, &out.SurgeReason, &out.TotalPaisa,
			&out.Status, &paidAt, &out.PayoutMode, &out.ManualDistanceKm, &out.ManualFarePaisa,
			&out.CalculatedFarePaisa, &out.FareOverrideReason)
	if errors.Is(err, pgx.ErrNoRows) {
		existing, ok, ferr := payoutByOrder(ctx, q, p.OrderID)
		if ferr != nil {
			return RiderPayout{}, ferr
		}
		if !ok {
			return RiderPayout{}, err
		}
		return existing, nil
	}
	if err != nil {
		return RiderPayout{}, err
	}
	out.PaidAt = isoTime(paidAt)
	// Display projection on the delivery order (never the source of truth), plus the auditable basis.
	_, _ = q.Exec(ctx, `
		update delivery.delivery_orders
		   set payout_amount_paisa=$2, payout_basis=$3
		 where order_id=$1`, p.OrderID, out.TotalPaisa, basis)
	return out, nil
}

// completePayoutTx materialises the PENDING payout row for a completed delivery inside the
// route-completion transaction, using the same calculation as the read-time path. It is idempotent:
// upsertPayout never overwrites a PAID/PARTIAL row.
func completePayoutTx(ctx context.Context, tx pgx.Tx, orderID string) error {
	var (
		o        Order
		assigned time.Time
	)
	err := tx.QueryRow(ctx, `
		select order_id, rider_id, customer_order_id, total_distance_meters,
		       payout_mode::text, manual_distance_km::float8, manual_fare_paisa,
		       calculated_fare_paisa, coalesce(fare_override_reason,''),
		       coalesce(assigned_at, created_at)
		  from delivery.delivery_orders where order_id=$1`, orderID).
		Scan(&o.OrderID, &o.RiderID, &o.CustomerOrderID, &o.TotalDistanceMeters,
			&o.PayoutMode, &o.ManualDistanceKm, &o.ManualFarePaisa, &o.CalculatedFarePaisa,
			&o.FareOverrideReason, &assigned)
	if err != nil {
		return err
	}
	o.AssignedAt = assigned.UTC().Format(time.RFC3339)
	settings, err := readPayoutSettings(ctx, tx)
	if err != nil {
		return err
	}
	storedMeters, storedSurge, storedReason, hasBasis, err := readStoredDeliveryBasis(ctx, tx, o.CustomerOrderID)
	if err != nil {
		return err
	}
	_, err = upsertPayout(ctx, tx, CalculatePayoutDetails(o, settings, storedMeters, storedSurge, storedReason, hasBasis, false, false))
	return err
}

// CompletedOrdersMissingPayout returns completed (no failed drop) order ids for a rider that have no
// payout row yet. The earnings list uses it to lazily self-heal jobs completed before payout rows
// were materialised at route completion.
func (r *Repo) CompletedOrdersMissingPayout(ctx context.Context, riderID string, limit int) ([]string, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	rows, err := r.pool.Query(ctx, `
		select d.order_id
		  from delivery.delivery_orders d
		  left join delivery.delivery_payouts p on p.order_id = d.order_id
		 where d.rider_id=$1 and d.status='ROUTE_COMPLETE' and p.order_id is null
		   and not exists (
		     select 1 from delivery.delivery_stops s
		      where s.delivery_order_id=d.order_id and s.stop_type='DROP' and s.status='FAILED')
		 order by coalesce(d.completed_at, d.created_at) desc
		 limit $2`, riderID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var orderID string
		if err := rows.Scan(&orderID); err != nil {
			return nil, err
		}
		out = append(out, orderID)
	}
	return out, rows.Err()
}

// StoredDeliveryBasis returns the customer-paid distance + surge total/reason recorded on the
// originating checkout order. ok=false for a legacy order with no stored basis. Cross-context read
// by order id (the delivery job's customer_order_id), never a sibling repo import. Distance is
// returned in integer metres (the same unit as delivery_orders.total_distance_meters).
func (r *Repo) StoredDeliveryBasis(ctx context.Context, customerOrderID string) (distanceMeters int64, paisa int64, reason string, ok bool, err error) {
	if err := r.ready(); err != nil {
		return 0, 0, "", false, err
	}
	return readStoredDeliveryBasis(ctx, r.pool, customerOrderID)
}

func readStoredDeliveryBasis(ctx context.Context, q payoutQuerier, customerOrderID string) (distanceMeters int64, paisa int64, reason string, ok bool, err error) {
	if customerOrderID == "" {
		return 0, 0, "", false, nil
	}
	var km float64
	// delivery_billing_basis (not the columns' defaults) is the sentinel for a post-0054 order:
	// legacy rows gain the columns with zero defaults, so only the JSON snapshot distinguishes them.
	err = q.QueryRow(ctx, `
		select coalesce(delivery_distance_km,0)::float8,
		       coalesce(delivery_surge_paisa,0), coalesce(delivery_surge_reason,''),
		       delivery_billing_basis is not null
		  from checkout.orders where order_id = $1`, customerOrderID).
		Scan(&km, &paisa, &reason, &ok)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, 0, "", false, nil
	}
	if err != nil {
		return 0, 0, "", false, err
	}
	if !ok {
		return 0, 0, "", false, nil
	}
	return int64(math.Round(km * 1000)), paisa, reason, true, nil
}

// PayoutByOrder returns the stored payout for one delivery job.
func (r *Repo) PayoutByOrder(ctx context.Context, orderID string) (RiderPayout, bool, error) {
	if err := r.ready(); err != nil {
		return RiderPayout{}, false, err
	}
	return payoutByOrder(ctx, r.pool, orderID)
}

func payoutByOrder(ctx context.Context, q payoutQuerier, orderID string) (RiderPayout, bool, error) {
	var (
		p         RiderPayout
		paidAt    *time.Time
		createdAt *time.Time
	)
	err := q.QueryRow(ctx, `
		select payout_id, order_id, rider_id, distance_km::float8, base_rate_paisa,
		       extra_km_charge_paisa, surge_paisa, surge_reason, total_paisa, status::text, paid_at, created_at,
		       payout_mode::text, manual_distance_km::float8, manual_fare_paisa,
		       calculated_fare_paisa, coalesce(fare_override_reason,''),
		       coalesce(paid_amount_paisa,0), coalesce(paid_by,''),
		       case when status='PAID' then 0 else greatest(0, total_paisa - paid_amount_paisa) end
		  from delivery.delivery_payouts where order_id=$1`, orderID).
		Scan(&p.PayoutID, &p.OrderID, &p.RiderID, &p.DistanceKm, &p.BaseRatePaisa,
			&p.ExtraKmChargePaisa, &p.SurgePaisa, &p.SurgeReason, &p.TotalPaisa, &p.Status, &paidAt, &createdAt,
			&p.PayoutMode, &p.ManualDistanceKm, &p.ManualFarePaisa, &p.CalculatedFarePaisa,
			&p.FareOverrideReason, &p.PaidAmountPaisa, &p.PaidBy, &p.BalancePaisa)
	if errors.Is(err, pgx.ErrNoRows) {
		return RiderPayout{}, false, nil
	}
	if err != nil {
		return RiderPayout{}, false, err
	}
	p.PaidAt = isoTime(paidAt)
	p.CreatedAt = isoTime(createdAt)
	return p, true, nil
}

// PayoutsByRider lists a rider's recent payouts (earnings screen).
func (r *Repo) PayoutsByRider(ctx context.Context, riderID string, limit int) ([]RiderPayout, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	rows, err := r.pool.Query(ctx, `
		select payout_id, order_id, rider_id, distance_km::float8, base_rate_paisa,
		       extra_km_charge_paisa, surge_paisa, surge_reason, total_paisa, status::text, paid_at, created_at,
		       payout_mode::text, manual_distance_km::float8, manual_fare_paisa,
		       calculated_fare_paisa, coalesce(fare_override_reason,''),
		       coalesce(paid_amount_paisa,0), coalesce(paid_by,''),
		       case when status='PAID' then 0 else greatest(0, total_paisa - paid_amount_paisa) end
		  from delivery.delivery_payouts where rider_id=$1
		 order by created_at desc limit $2`, riderID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RiderPayout{}
	for rows.Next() {
		var (
			p         RiderPayout
			paidAt    *time.Time
			createdAt *time.Time
		)
		if err := rows.Scan(&p.PayoutID, &p.OrderID, &p.RiderID, &p.DistanceKm, &p.BaseRatePaisa,
			&p.ExtraKmChargePaisa, &p.SurgePaisa, &p.SurgeReason, &p.TotalPaisa, &p.Status, &paidAt, &createdAt,
			&p.PayoutMode, &p.ManualDistanceKm, &p.ManualFarePaisa, &p.CalculatedFarePaisa,
			&p.FareOverrideReason, &p.PaidAmountPaisa, &p.PaidBy, &p.BalancePaisa); err != nil {
			return nil, err
		}
		p.PaidAt = isoTime(paidAt)
		p.CreatedAt = isoTime(createdAt)
		out = append(out, p)
	}
	return out, rows.Err()
}

// TipsCollected is the lifetime customer tip total on this rider's orders. It is not part of the
// payout ledger total (the payout engine pays distance + surge); the pocket screen shows tips as its
// own line so a tip is never hidden inside delivery fees.
func (r *Repo) TipsCollected(ctx context.Context, riderID string) (int64, error) {
	if err := r.ready(); err != nil {
		return 0, err
	}
	var total int64
	err := r.pool.QueryRow(ctx,
		`select coalesce(sum(tip_paisa), 0) from delivery.delivery_orders where rider_id=$1`,
		riderID).Scan(&total)
	return total, err
}

// AdminTipRow is one tipped delivery on the Super Admin rider-tips ledger.
type AdminTipRow struct {
	OrderID         string `json:"orderId"`
	CustomerOrderID string `json:"customerOrderId"`
	RiderID         string `json:"riderId"`
	RiderName       string `json:"riderName,omitempty"`
	RiderPhone      string `json:"riderPhone,omitempty"`
	DistrictCode    string `json:"districtCode,omitempty"`
	TipPaisa        int64  `json:"tipPaisa"`
	Status          string `json:"status,omitempty"`
	CompletedAt     string `json:"completedAt,omitempty"`
}

// AdminTips lists the tipped deliveries within a district (or every district for a super admin),
// newest first, and the per-rider totals derived from the same rows.
func (r *Repo) AdminTips(ctx context.Context, district, state string, from, to *time.Time, limit int) ([]AdminTipRow, int64, int64, error) {
	if err := r.ready(); err != nil {
		return nil, 0, 0, err
	}
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	rows, err := r.pool.Query(ctx, `
		select o.order_id, o.customer_order_id, o.rider_id, coalesce(rb.full_name, ''),
		       coalesce(rb.phone, ''), coalesce(o.district_code, ''), o.tip_paisa,
		       coalesce(o.status::text, ''), o.completed_at
		  from delivery.delivery_orders o
		  left join delivery.delivery_boys rb on rb.rider_id = o.rider_id
		 where o.tip_paisa > 0
		   and ($1 = '' or coalesce(o.district_code, '') = $1)
		   and ($4::timestamptz is null or o.completed_at >= $4)
		   and ($5::timestamptz is null or o.completed_at <= $5)
		   and (o.status = 'ROUTE_COMPLETE' or o.completed_at is not null)
		   and ($2 = '' or o.district_code = $2)
		 order by o.completed_at desc nulls last
		 limit $3`, district, state, limit, from, to)
	if err != nil {
		return nil, 0, 0, err
	}
	defer rows.Close()
	out := []AdminTipRow{}
	var total, count int64
	for rows.Next() {
		var t AdminTipRow
		var completed *time.Time
		if err := rows.Scan(&t.OrderID, &t.CustomerOrderID, &t.RiderID, &t.RiderName,
			&t.RiderPhone, &t.DistrictCode, &t.TipPaisa, &t.Status, &completed); err != nil {
			return nil, 0, 0, err
		}
		if completed != nil {
			t.CompletedAt = completed.UTC().Format(time.RFC3339)
		}
		total += t.TipPaisa
		count++
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, 0, err
	}
	return out, total, count, nil
}


// the rows in a limited list page). A legacy PAID row with no recorded paid_amount counts as settled.
func (r *Repo) PayoutSummary(ctx context.Context, riderID string) (pendingPaisa, paidPaisa, codCollectedPaisa int64, err error) {
	if err := r.ready(); err != nil {
		return 0, 0, 0, err
	}
	err = r.pool.QueryRow(ctx, `
		select coalesce(sum(case when status='PAID' then 0
		                         else greatest(0, total_paisa - paid_amount_paisa) end), 0),
		       coalesce(sum(case when status='PAID' then total_paisa
		                         else least(total_paisa, paid_amount_paisa) end), 0)
		  from delivery.delivery_payouts
		 where rider_id=$1 and status <> 'VOIDED' and voided_at is null`, riderID).
		Scan(&pendingPaisa, &paidPaisa)
	if err != nil {
		return 0, 0, 0, err
	}
	// Cash-in-hand: only actual physical cash (collected_mode='CASH' → COD_CASH) at the recorded
	// collected_amount_paisa, grouped per customer order so a multi-store split is never counted twice.
	// Wave 1 COD_REVERSAL adjustments, approved deposits, and COD already netted by a PAID payout
	// batch are all subtracted so the rider only sees cash they actually still owe the hub.
	err = r.pool.QueryRow(ctx, `
		with cash as (
			select d.customer_order_id, sum(d.collected_amount_paisa)::bigint as collected
			  from delivery.delivery_orders d
			 where d.rider_id=$1 and d.payment_received and d.collected_mode='CASH'
			 group by d.customer_order_id
		), rev as (
			select d.customer_order_id, sum(abs(a.amount_paisa))::bigint as reversed
			  from delivery.delivery_orders d
			  join checkout.payment_adjustments a
			    on a.order_id = d.customer_order_id and a.kind = 'COD_REVERSAL'
			 where d.rider_id=$1
			 group by d.customer_order_id
		), gross as (
			select coalesce(sum(greatest(0, c.collected - coalesce(r.reversed, 0))), 0)::bigint as v
			  from cash c left join rev r on r.customer_order_id = c.customer_order_id
		), deposits as (
			select coalesce(sum(amount_paisa), 0)::bigint as v
			  from delivery.cod_deposits where rider_id=$1 and status='APPROVED'
		), netted as (
			select coalesce(sum(held_cod_deducted_paisa), 0)::bigint as v
			  from delivery.payout_batches where rider_id=$1 and status='PAID'
		)
		select greatest(0, g.v - d.v - n.v) from gross g, deposits d, netted n`, riderID).
		Scan(&codCollectedPaisa)
	return pendingPaisa, paidPaisa, codCollectedPaisa, err
}

// UpdatePayoutSettings writes the singleton rider rate card.
func (r *Repo) UpdatePayoutSettings(ctx context.Context, s PayoutSettings, actorID string) error {
	if err := r.ready(); err != nil {
		return err
	}
	s = s.withSlotDefaults()
	_, err := r.pool.Exec(ctx, `
		insert into delivery.payout_settings
		  (id, base_rate_paisa, base_distance_km, per_extra_km_paisa,
		   night_surge_paisa, weather_surge_paisa, festival_surge_paisa,
		   slot_capacity, slot_hourly_min_paisa, slot_hourly_max_paisa, slot_peak_hours,
		   lunch_break_hour, override_penalty_paisa, max_cod_cash_paisa, updated_by)
		values (1,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$14,$13)
		on conflict (id) do update
		  set base_rate_paisa = excluded.base_rate_paisa,
		      base_distance_km = excluded.base_distance_km,
		      per_extra_km_paisa = excluded.per_extra_km_paisa,
		      night_surge_paisa = excluded.night_surge_paisa,
		      weather_surge_paisa = excluded.weather_surge_paisa,
		      festival_surge_paisa = excluded.festival_surge_paisa,
		      slot_capacity = excluded.slot_capacity,
		      slot_hourly_min_paisa = excluded.slot_hourly_min_paisa,
		      slot_hourly_max_paisa = excluded.slot_hourly_max_paisa,
		      slot_peak_hours = excluded.slot_peak_hours,
		      lunch_break_hour = excluded.lunch_break_hour,
		      override_penalty_paisa = excluded.override_penalty_paisa,
		      max_cod_cash_paisa = excluded.max_cod_cash_paisa,
		      updated_by = excluded.updated_by,
		      updated_at = now()`,
		s.BaseRatePaisa, s.BaseDistanceKm, s.PerExtraKmPaisa,
		s.NightSurgePaisa, s.WeatherSurgePaisa, s.FestivalSurgePaisa,
		s.SlotCapacity, s.SlotHourlyMinPaisa, s.SlotHourlyMaxPaisa, s.SlotPeakHours,
		s.LunchBreakHour, s.OverridePenaltyPaisa, actorID, s.MaxCodCashPaisa)
	return err
}

func payoutID() string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func isoTime(t *time.Time) string {
	if t == nil {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

// CheckoutPaymentMethod returns the latest non-COINS checkout payment method + status for a
// customer order (cross-context read by order id, never a sibling repo import). Empty when the
// order has no payment row. COD orders drive the delivery payment gate (0077).
func (r *Repo) CheckoutPaymentMethod(ctx context.Context, customerOrderID string) (method, status string, err error) {
	if err := r.ready(); err != nil {
		return "", "", err
	}
	if customerOrderID == "" {
		return "", "", nil
	}
	err = r.pool.QueryRow(ctx, `
		select coalesce((select p.method from checkout.payments p
		                  where p.order_id=$1 and p.method <> 'COINS'
		                  order by p.created_at desc limit 1), ''),
		       coalesce((select p.status from checkout.payments p
		                  where p.order_id=$1 and p.method <> 'COINS'
		                  order by p.created_at desc limit 1), '')`,
		customerOrderID).Scan(&method, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", nil
	}
	return method, status, err
}

// MarkPaymentReceived records the rider's "Payment received" for a COD DROP stop (cash or the
// delivery UPI QR). Only the accepted rider may mark it; repeating it is idempotent. Once set, the
// DROP stop may transition to DELIVERED (enforced in UpdateStop).
// MarkPaymentReceived records the rider's "Payment received" for a COD DROP stop. mode is CASH for
// cash in hand or UPI_QR for the doorstep GPay/UPI QR; the customer order's payment_mode becomes
// COD_CASH / COD_UPI so the console can tell physical cash from UPI collections. An empty mode keeps
// the legacy behaviour (collection recorded, payment_mode untouched) for prepaid orders.
func (r *Repo) MarkPaymentReceived(ctx context.Context, riderID, stopID, orderID, mode string, amountPaisa int64) (Order, error) {
	if err := r.ready(); err != nil {
		return Order{}, err
	}
	collectedMode := ""
	switch strings.ToUpper(strings.TrimSpace(mode)) {
	case "CASH":
		collectedMode = "CASH"
	case "UPI_QR", "UPI":
		collectedMode = "UPI_QR"
	case "":
		collectedMode = ""
	default:
		return Order{}, fmt.Errorf("%w: collected mode must be CASH or UPI_QR", ErrConflict)
	}
	if amountPaisa < 0 {
		return Order{}, fmt.Errorf("%w: collected amount cannot be negative", ErrConflict)
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Order{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var (
		rowOrderID string
		isDrop     bool
	)
	err = tx.QueryRow(ctx, `
		select s.delivery_order_id, s.stop_type = 'DROP'
		  from delivery.delivery_stops s
		  join delivery.delivery_orders o on o.order_id = s.delivery_order_id
		 where s.stop_id=$1 and o.rider_id=$2 and o.status='ACCEPTED'
		   and ($3 = '' or s.delivery_order_id=$3)`, stopID, riderID, orderID).
		Scan(&rowOrderID, &isDrop)
	if errors.Is(err, pgx.ErrNoRows) {
		return Order{}, ErrNotFound
	}
	if err != nil {
		return Order{}, err
	}
	if !isDrop {
		return Order{}, fmt.Errorf("%w: payment is collected at the DROP stop", ErrConflict)
	}
	tag, err := tx.Exec(ctx, `
		update delivery.delivery_orders
		   set payment_received=true, payment_received_at=coalesce(payment_received_at, now()),
		       collected_mode=coalesce(nullif($2, ''), collected_mode),
		       collected_amount_paisa=case when $3 > 0 then $3 else collected_amount_paisa end,
		       updated_at=now()
		 where order_id=$1`, rowOrderID, collectedMode, amountPaisa)
	if err != nil {
		return Order{}, err
	}
	if tag.RowsAffected() == 0 {
		return Order{}, ErrNotFound
	}
	// Keep the customer order's payment_mode truthful for COD: the console's GPay / COD-cash /
	// COD-GPay split reads checkout.orders, not the delivery row.
	if collectedMode != "" {
		if _, err := tx.Exec(ctx, `
			update checkout.orders o
			   set payment_mode = case when $2 = 'CASH' then 'COD_CASH' else 'COD_UPI' end,
			       updated_at = now()
			  from delivery.delivery_orders d
			 where d.order_id = $1 and o.order_id = d.customer_order_id
			   and o.payment_mode::text in ('COD_CASH', 'COD_UPI')`, rowOrderID, collectedMode); err != nil {
			return Order{}, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Order{}, err
	}
	return r.orderByID(ctx, riderID, rowOrderID)
}
