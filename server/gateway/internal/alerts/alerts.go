// Super Admin stale-order alerting. One durable row per open (order, kind) in admins.order_alerts,
// written by a 30 s scanner and surfaced to the portal bell and the notifications console.
//
// Kinds and thresholds:
//
//	STALE_SELLER_ACCEPT  NEW for > 3 min — the store has not accepted.
//	STALE_NO_RIDER       ACCEPTED/PACKED for > 5 min with no live delivery job.
//	STALE_PICKUP         an assigned pickup stop stayed PENDING for > 10 min.
//	RIDER_UNREACHABLE    an active rider's heartbeat went stale for > 5 min.
//
// STALE_AUTO_DISPATCH (0255) is the one kind this scanner does not derive: the checkout pack
// path writes it when the order-ready auto-dispatch itself fails (a Routes outage, a database
// error), and resolves it once the order has a delivery job — see checkout/handler.go
// (autoDispatchFailed / resolveAutoDispatchAlert). Scan never touches it, so it can never be
// resolved by a rule that does not know about the failure.
//
// A row auto-resolves the moment its condition stops holding, so the portal only ever sees live
// problems. Acking suppresses the ring but keeps the row visible until it resolves.
package alerts

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Thresholds are vars so tests can compress them without waiting minutes.
var (
	SellerAcceptAfter = 3 * time.Minute
	NoRiderAfter      = 5 * time.Minute
	PickupAfter       = 10 * time.Minute
	RiderStaleAfter   = 5 * time.Minute
)

// KindStaleAutoDispatch is the alert checkout raises when auto-dispatch returns an error. It is
// written directly (not by the time-based scanner) and resolved on the next successful dispatch.
const KindStaleAutoDispatch = "STALE_AUTO_DISPATCH"

// Alert is one admins.order_alerts row.
type Alert struct {
	AlertID         string `json:"alertId"`
	CustomerOrderID string `json:"customerOrderId"`
	Kind            string `json:"kind"`
	District        string `json:"district,omitempty"`
	Detail          string `json:"detail,omitempty"`
	FirstSeen       string `json:"firstSeen"`
	LastSeen        string `json:"lastSeen"`
	AckedAt         string `json:"ackedAt,omitempty"`
	AckedBy         string `json:"ackedBy,omitempty"`
}

// Repo reads and writes the alert ledger.
type Repo struct{ pool *pgxpool.Pool }

// New builds the alert repo; a nil pool yields an inert repo (alerts disabled, never fabricated).
func New(pool *pgxpool.Pool) *Repo { return &Repo{pool: pool} }

// Ready reports whether the ledger is reachable.
func (r *Repo) Ready() error {
	if r.pool == nil {
		return fmt.Errorf("alerts: database not configured")
	}
	return nil
}

// districtExpr derives the dispatch district the same way the allocation board does: store → seller.
const districtExpr = `coalesce((select sl.district_code
	from directory.stores st
	left join sellers.sellers sl on sl.seller_id = st.seller_id
	where st.id = any(o.vendor_store_ids) limit 1), '')`

// scanRule pairs the "is this stale?" select with the "insert/refresh one alert" statement.
// Both read the same predicate chain, so a resolved alert can never be left open.
type scanRule struct {
	kind     string
	after    time.Duration
	staleSQL string
}

func scanRules() []scanRule {
	return []scanRule{
		{kind: "STALE_SELLER_ACCEPT", after: SellerAcceptAfter, staleSQL: `
			select o.order_id, ` + districtExpr + `, 'store has not accepted the order'
			  from checkout.orders o
			 where o.status = 'NEW'
			   and coalesce(o.status_date, o.placed_at) <= now() - $1::interval`},
		{kind: "STALE_NO_RIDER", after: NoRiderAfter, staleSQL: `
			select o.order_id, ` + districtExpr + `, 'accepted order has no rider'
			  from checkout.orders o
			 where o.status in ('ACCEPTED', 'PACKED')
			   and coalesce(o.accepted_at, o.status_date, o.placed_at) <= now() - $1::interval
			   and not exists (
			     select 1 from delivery.delivery_orders d
			      where d.customer_order_id = o.order_id
			        and d.status in ('ASSIGNED', 'ACCEPTED', 'ROUTE_COMPLETE'))`},
		{kind: "STALE_PICKUP", after: PickupAfter, staleSQL: `
			select d.customer_order_id, coalesce(sl.district_code, ''), 'pickup stop has remained pending too long'
			  from delivery.delivery_stops s
			  join delivery.delivery_orders d on d.order_id = s.delivery_order_id
			  join directory.stores st on st.id = d.store_id
			  left join sellers.sellers sl on sl.seller_id = st.seller_id
			 where s.stop_type = 'PICKUP'
			   and s.status = 'PENDING'
			   and d.status = 'ACCEPTED'
			   and coalesce(s.arrived_at, d.accepted_at, d.assigned_at) <= now() - $1::interval`},
		{kind: "RIDER_UNREACHABLE", after: RiderStaleAfter, staleSQL: `
			select d.customer_order_id, coalesce(sl.district_code, ''), 'assigned rider has gone offline'
			  from delivery.delivery_orders d
			  join delivery.rider_heartbeats hb on hb.rider_id = d.rider_id
			  join directory.stores st on st.id = d.store_id
			  left join sellers.sellers sl on sl.seller_id = st.seller_id
			 where d.status = 'ACCEPTED'
			   and hb.last_seen <= now() - $1::interval`},
	}
}

// Scan upserts every currently-stale order and resolves rows whose condition has cleared.
// It is idempotent: the unique partial index keeps one open row per (order, kind).
func (r *Repo) Scan(ctx context.Context) (touched, resolved int, err error) {
	if err := r.Ready(); err != nil {
		return 0, 0, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return 0, 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	for _, rule := range scanRules() {
		ct, err := tx.Exec(ctx, `
			insert into admins.order_alerts (alert_id, customer_order_id, kind, district, detail)
			select gen_random_uuid()::text, s.order_id, $2, s.district, s.detail
			  from (`+rule.staleSQL+`) as s(order_id, district, detail)
			on conflict (customer_order_id, kind) where resolved_at is null
			do update set last_seen = now(), district = excluded.district, detail = excluded.detail`,
			rule.after, rule.kind)
		if err != nil {
			return touched, resolved, fmt.Errorf("alerts: scan %s: %w", rule.kind, err)
		}
		touched += int(ct.RowsAffected())

		// Resolve alerts of this kind whose order is no longer in the stale set.
		ct, err = tx.Exec(ctx, `
			update admins.order_alerts a
			   set resolved_at = now()
			 where a.resolved_at is null
			   and a.kind = $2
			   and not exists (
			     select 1 from (`+rule.staleSQL+`) as s(order_id, district, detail)
			      where s.order_id = a.customer_order_id)`, rule.after, rule.kind)
		if err != nil {
			return touched, resolved, fmt.Errorf("alerts: resolve %s: %w", rule.kind, err)
		}
		resolved += int(ct.RowsAffected())
	}

	if err := tx.Commit(ctx); err != nil {
		return touched, resolved, err
	}
	return touched, resolved, nil
}

// Active returns open alerts, newest first. An empty district returns every district (super admin).
func (r *Repo) Active(ctx context.Context, district string, limit int) ([]Alert, error) {
	if err := r.Ready(); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	rows, err := r.pool.Query(ctx, `
		select alert_id, customer_order_id, kind, district, detail,
		       to_char(first_seen, 'YYYY-MM-DD"T"HH24:MI:SSOF'),
		       to_char(last_seen, 'YYYY-MM-DD"T"HH24:MI:SSOF'),
		       coalesce(to_char(acked_at, 'YYYY-MM-DD"T"HH24:MI:SSOF'), ''),
		       coalesce(acked_by, '')
		  from admins.order_alerts
		 where resolved_at is null and ($1 = '' or district = $1)
		 order by first_seen desc limit $2`, district, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Alert{}
	for rows.Next() {
		var a Alert
		if err := rows.Scan(&a.AlertID, &a.CustomerOrderID, &a.Kind, &a.District, &a.Detail,
			&a.FirstSeen, &a.LastSeen, &a.AckedAt, &a.AckedBy); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// Ack marks an alert acknowledged by one admin. Idempotent; false when the alert is unknown.
func (r *Repo) Ack(ctx context.Context, alertID, adminID string) (bool, error) {
	if err := r.Ready(); err != nil {
		return false, err
	}
	ct, err := r.pool.Exec(ctx, `
		update admins.order_alerts
		   set acked_at = coalesce(acked_at, now()), acked_by = coalesce(acked_by, $2)
		 where alert_id = $1 and resolved_at is null`, alertID, adminID)
	if err != nil {
		return false, err
	}
	return ct.RowsAffected() > 0, nil
}

// Upsert writes or refreshes one open alert directly. Unlike the scanner it is called from a
// request path (checkout auto-dispatch), so the kind is explicit and the caller owns the detail.
// Idempotent: the unique partial index keeps one open row per (order, kind).
func (r *Repo) Upsert(ctx context.Context, customerOrderID, kind, district, detail string) error {
	if err := r.Ready(); err != nil {
		return err
	}
	_, err := r.pool.Exec(ctx, `
		insert into admins.order_alerts (alert_id, customer_order_id, kind, district, detail)
		values (gen_random_uuid()::text, $1, $2, $3, $4)
		on conflict (customer_order_id, kind) where resolved_at is null
		do update set last_seen = now(), district = excluded.district, detail = excluded.detail`,
		customerOrderID, kind, district, detail)
	if err != nil {
		return fmt.Errorf("alerts: upsert %s: %w", kind, err)
	}
	return nil
}

// Resolve closes every open alert of one kind for an order. Idempotent; a missing row is a no-op.
func (r *Repo) Resolve(ctx context.Context, customerOrderID, kind string) error {
	if err := r.Ready(); err != nil {
		return err
	}
	_, err := r.pool.Exec(ctx, `
		update admins.order_alerts
		   set resolved_at = now()
		 where customer_order_id = $1 and kind = $2 and resolved_at is null`,
		customerOrderID, kind)
	if err != nil {
		return fmt.Errorf("alerts: resolve %s: %w", kind, err)
	}
	return nil
}

// AlertTitle is the human label for one alert kind.
func AlertTitle(kind string) string {
	switch kind {
	case "STALE_SELLER_ACCEPT":
		return "Store has not accepted an order"
	case "STALE_NO_RIDER":
		return "Accepted order has no rider"
	case "STALE_PICKUP":
		return "Rider waiting too long at store"
	case "RIDER_UNREACHABLE":
		return "Assigned rider went offline"
	case KindStaleAutoDispatch:
		return "Auto-dispatch failed for a packed order"
	}
	return "Order needs attention"
}

// Worker runs the scan on a fixed cadence.
type Worker struct {
	repo   *Repo
	every  time.Duration
	logger *slog.Logger
}

// NewWorker builds the scanner. every <= 0 defaults to 30 s.
func NewWorker(repo *Repo, every time.Duration, logger *slog.Logger) *Worker {
	if every <= 0 {
		every = 30 * time.Second
	}
	if logger == nil {
		logger = slog.Default()
	}
	return &Worker{repo: repo, every: every, logger: logger}
}

// Enabled reports whether a database is wired.
func (w *Worker) Enabled() bool { return w != nil && w.repo != nil && w.repo.pool != nil }

// Run scans until ctx is cancelled.
func (w *Worker) Run(ctx context.Context) {
	if !w.Enabled() {
		return
	}
	ticker := time.NewTicker(w.every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := w.ScanOnce(ctx); err != nil {
				w.logger.Warn("order-alerts scan failed", "err", err)
			}
		}
	}
}

// ScanOnce runs one scan pass — tests and the manual admin trigger use it.
func (w *Worker) ScanOnce(ctx context.Context) error {
	touched, resolved, err := w.repo.Scan(ctx)
	if err != nil {
		return err
	}
	if touched > 0 || resolved > 0 {
		w.logger.Info("order-alerts scan", "touched", touched, "resolved", resolved)
	}
	return nil
}
