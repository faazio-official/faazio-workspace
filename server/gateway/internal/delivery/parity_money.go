package delivery

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// ---------------------------------------------------------------- earnings reporting

type earningsBucketDef struct {
	Key       string
	Label     string
	StartDate string
	EndDate   string
	Dates     []string
}

type earningsWindow struct {
	Period     string
	Anchor     string
	FromDate   string
	ToDate     string
	Label      string
	PrevAnchor string
	NextAnchor string
	Buckets    []earningsBucketDef
}

// earningsPeriodRange computes the IST calendar window and chart buckets for the requested period.
// Day = the anchor date; Week = Mon..Sun containing the anchor; Month = calendar month grouped in
// the 1-6 / 7-13 / 14-20 / 21-27 / 28-31 buckets. There is no 90-day clamp: any past anchor works.
func earningsPeriodRange(period, anchor string, now time.Time, loc *time.Location) (earningsWindow, error) {
	period = strings.ToLower(strings.TrimSpace(period))
	if period == "" {
		period = "day"
	}
	if period != "day" && period != "week" && period != "month" {
		return earningsWindow{}, fmt.Errorf("%w: period must be day, week or month", ErrInvalidSlot)
	}
	anchor = strings.TrimSpace(anchor)
	var day time.Time
	var err error
	if anchor == "" {
		n := now.In(loc)
		day = time.Date(n.Year(), n.Month(), n.Day(), 0, 0, 0, 0, loc)
	} else {
		day, err = time.ParseInLocation("2006-01-02", anchor, loc)
		if err != nil {
			return earningsWindow{}, fmt.Errorf("%w: anchor must be YYYY-MM-DD", ErrInvalidSlot)
		}
	}
	w := earningsWindow{Period: period, Anchor: day.Format("2006-01-02")}
	switch period {
	case "day":
		w.FromDate = day.Format("2006-01-02")
		w.ToDate = w.FromDate
		w.Label = day.Format("2 Jan 2006")
		w.PrevAnchor = day.AddDate(0, 0, -1).Format("2006-01-02")
		w.NextAnchor = day.AddDate(0, 0, 1).Format("2006-01-02")
		w.Buckets = []earningsBucketDef{{
			Key: w.FromDate, Label: day.Format("2 Jan"), StartDate: w.FromDate, EndDate: w.FromDate,
			Dates: []string{w.FromDate},
		}}
	case "week":
		offset := (int(day.Weekday()) + 6) % 7 // Monday = 0
		monday := day.AddDate(0, 0, -offset)
		w.FromDate = monday.Format("2006-01-02")
		w.ToDate = monday.AddDate(0, 0, 6).Format("2006-01-02")
		w.Label = monday.Format("2 Jan") + " – " + monday.AddDate(0, 0, 6).Format("2 Jan 2006")
		w.PrevAnchor = day.AddDate(0, 0, -7).Format("2006-01-02")
		w.NextAnchor = day.AddDate(0, 0, 7).Format("2006-01-02")
		for i := 0; i < 7; i++ {
			d := monday.AddDate(0, 0, i)
			ds := d.Format("2006-01-02")
			w.Buckets = append(w.Buckets, earningsBucketDef{
				Key: ds, Label: d.Format("Mon 2"), StartDate: ds, EndDate: ds, Dates: []string{ds},
			})
		}
	case "month":
		first := time.Date(day.Year(), day.Month(), 1, 0, 0, 0, 0, loc)
		last := first.AddDate(0, 1, -1)
		w.FromDate = first.Format("2006-01-02")
		w.ToDate = last.Format("2006-01-02")
		w.Label = first.Format("January 2006")
		w.PrevAnchor = first.AddDate(0, -1, 0).Format("2006-01-02")
		w.NextAnchor = first.AddDate(0, 1, 0).Format("2006-01-02")
		ranges := [][2]int{{1, 6}, {7, 13}, {14, 20}, {21, 27}, {28, 31}}
		lastDay := last.Day()
		for _, r := range ranges {
			if r[0] > lastDay {
				break
			}
			end := r[1]
			if end > lastDay {
				end = lastDay
			}
			start := time.Date(first.Year(), first.Month(), r[0], 0, 0, 0, 0, loc)
			endT := time.Date(first.Year(), first.Month(), end, 0, 0, 0, 0, loc)
			var dates []string
			for d := start; !d.After(endT); d = d.AddDate(0, 0, 1) {
				dates = append(dates, d.Format("2006-01-02"))
			}
			label := strconv.Itoa(r[0])
			if end != r[0] {
				label = strconv.Itoa(r[0]) + "-" + strconv.Itoa(end)
			}
			w.Buckets = append(w.Buckets, earningsBucketDef{
				Key: label, Label: label, StartDate: start.Format("2006-01-02"), EndDate: endT.Format("2006-01-02"),
				Dates: dates,
			})
		}
	}
	return w, nil
}

type dailyEarnings struct {
	OrderPaisa     int64
	IncentivePaisa int64
	OtherPaisa     int64
	DeductionPaisa int64
	Orders         int
	LoginSeconds   int64
}

type earningsBucket struct {
	Key        string `json:"key"`
	Label      string `json:"label"`
	StartDate  string `json:"startDate"`
	EndDate    string `json:"endDate"`
	TotalPaisa int64  `json:"totalPaisa"`
}

type earningsKPIs struct {
	EarningsPerHourPaisa int64   `json:"earningsPerHourPaisa"`
	Orders               int     `json:"orders"`
	LoginHours           float64 `json:"loginHours"`
}

type earningsResponse struct {
	Period             string           `json:"period"`
	Anchor             string           `json:"anchor"`
	FromDate           string           `json:"fromDate"`
	ToDate             string           `json:"toDate"`
	Label              string           `json:"label"`
	PrevAnchor         string           `json:"prevAnchor"`
	NextAnchor         string           `json:"nextAnchor"`
	OrderEarningPaisa  int64            `json:"orderEarningPaisa"`
	IncentivePaisa     int64            `json:"incentivePaisa"`
	OtherEarningsPaisa int64            `json:"otherEarningsPaisa"`
	DeductionsPaisa    int64            `json:"deductionsPaisa"`
	TotalNetPaisa      int64            `json:"totalNetPaisa"`
	Buckets            []earningsBucket `json:"buckets"`
	KPIs               earningsKPIs     `json:"kpis"`
}

// buildEarnings aggregates per-IST-day amounts into the period total and chart buckets. The
// reconciliation invariant always holds: order + incentive + other - deductions == totalNetPaisa.
func buildEarnings(w earningsWindow, daily map[string]dailyEarnings) earningsResponse {
	resp := earningsResponse{
		Period: w.Period, Anchor: w.Anchor, FromDate: w.FromDate, ToDate: w.ToDate,
		Label: w.Label, PrevAnchor: w.PrevAnchor, NextAnchor: w.NextAnchor,
		Buckets: make([]earningsBucket, 0, len(w.Buckets)),
	}
	var totalLogin int64
	for _, d := range daily {
		resp.OrderEarningPaisa += d.OrderPaisa
		resp.IncentivePaisa += d.IncentivePaisa
		resp.OtherEarningsPaisa += d.OtherPaisa
		resp.DeductionsPaisa += d.DeductionPaisa
		resp.KPIs.Orders += d.Orders
		totalLogin += d.LoginSeconds
	}
	resp.TotalNetPaisa = resp.OrderEarningPaisa + resp.IncentivePaisa + resp.OtherEarningsPaisa - resp.DeductionsPaisa
	resp.KPIs.LoginHours = math.Round(float64(totalLogin)/36) / 100 // seconds -> hours, 2dp
	if totalLogin > 0 {
		resp.KPIs.EarningsPerHourPaisa = int64(math.Round(float64(resp.TotalNetPaisa) / (float64(totalLogin) / 3600)))
	}
	for _, b := range w.Buckets {
		var total int64
		for _, ds := range b.Dates {
			if d, ok := daily[ds]; ok {
				total += d.OrderPaisa + d.IncentivePaisa + d.OtherPaisa - d.DeductionPaisa
			}
		}
		resp.Buckets = append(resp.Buckets, earningsBucket{
			Key: b.Key, Label: b.Label, StartDate: b.StartDate, EndDate: b.EndDate, TotalPaisa: total,
		})
	}
	return resp
}

func (r *Repo) dailyEarnings(ctx context.Context, riderID, fromDate, toDate string) (map[string]dailyEarnings, error) {
	out := map[string]dailyEarnings{}
	if err := r.ready(); err != nil {
		return nil, err
	}
	get := func(date string) *dailyEarnings {
		d, ok := out[date]
		if !ok {
			d = dailyEarnings{}
			out[date] = d
		}
		return &d
	}
	_ = get
	rows, err := r.pool.Query(ctx, `
		select ((created_at at time zone 'Asia/Kolkata')::date)::text, coalesce(sum(total_paisa), 0)
		  from delivery.delivery_payouts
		 where rider_id = $1 and voided_at is null
		   and created_at >= $2::date::timestamp at time zone 'Asia/Kolkata'
		   and created_at <  ($3::date + 1)::timestamp at time zone 'Asia/Kolkata'
		 group by 1`, riderID, fromDate, toDate)
	if err != nil && !isUndefinedTable(err) && !isUndefinedColumn(err) {
		return nil, err
	}
	if err == nil {
		for rows.Next() {
			var date string
			var sum int64
			if err := rows.Scan(&date, &sum); err != nil {
				rows.Close()
				return nil, err
			}
			d := out[date]
			d.OrderPaisa += sum
			out[date] = d
		}
		rows.Close()
	}

	rows, err = r.pool.Query(ctx, `
		select ((created_at at time zone 'Asia/Kolkata')::date)::text, coalesce(sum(amount_paisa), 0)
		  from delivery.rider_incentives
		 where rider_id = $1 and status <> 'CANCELLED'
		   and created_at >= $2::date::timestamp at time zone 'Asia/Kolkata'
		   and created_at <  ($3::date + 1)::timestamp at time zone 'Asia/Kolkata'
		 group by 1`, riderID, fromDate, toDate)
	if err != nil && !isUndefinedTable(err) && !isUndefinedColumn(err) {
		return nil, err
	}
	if err == nil {
		for rows.Next() {
			var date string
			var sum int64
			if err := rows.Scan(&date, &sum); err != nil {
				rows.Close()
				return nil, err
			}
			d := out[date]
			d.IncentivePaisa += sum
			out[date] = d
		}
		rows.Close()
	}

	rows, err = r.pool.Query(ctx, `
		select ((coalesce(completed_at, created_at) at time zone 'Asia/Kolkata')::date)::text,
		       coalesce(sum(tip_paisa), 0)
		  from delivery.delivery_orders
		 where rider_id = $1 and status = 'ROUTE_COMPLETE' and tip_paisa > 0
		   and coalesce(completed_at, created_at) >= $2::date::timestamp at time zone 'Asia/Kolkata'
		   and coalesce(completed_at, created_at) <  ($3::date + 1)::timestamp at time zone 'Asia/Kolkata'
		 group by 1`, riderID, fromDate, toDate)
	if err != nil && !isUndefinedTable(err) && !isUndefinedColumn(err) {
		return nil, err
	}
	if err == nil {
		for rows.Next() {
			var date string
			var sum int64
			if err := rows.Scan(&date, &sum); err != nil {
				rows.Close()
				return nil, err
			}
			d := out[date]
			d.OtherPaisa += sum
			out[date] = d
		}
		rows.Close()
	}

	rows, err = r.pool.Query(ctx, `
		select ((created_at at time zone 'Asia/Kolkata')::date)::text, coalesce(sum(paisa), 0)
		  from delivery.rider_penalties
		 where rider_id = $1 and status = 'OPEN'
		   and created_at >= $2::date::timestamp at time zone 'Asia/Kolkata'
		   and created_at <  ($3::date + 1)::timestamp at time zone 'Asia/Kolkata'
		 group by 1`, riderID, fromDate, toDate)
	if err != nil && !isUndefinedTable(err) && !isUndefinedColumn(err) {
		return nil, err
	}
	if err == nil {
		for rows.Next() {
			var date string
			var sum int64
			if err := rows.Scan(&date, &sum); err != nil {
				rows.Close()
				return nil, err
			}
			d := out[date]
			d.DeductionPaisa += sum
			out[date] = d
		}
		rows.Close()
	}

	rows, err = r.pool.Query(ctx, `
		select ((completed_at at time zone 'Asia/Kolkata')::date)::text, count(*)
		  from delivery.delivery_orders
		 where rider_id = $1 and status = 'ROUTE_COMPLETE'
		   and completed_at >= $2::date::timestamp at time zone 'Asia/Kolkata'
		   and completed_at <  ($3::date + 1)::timestamp at time zone 'Asia/Kolkata'
		 group by 1`, riderID, fromDate, toDate)
	if err != nil && !isUndefinedTable(err) && !isUndefinedColumn(err) {
		return nil, err
	}
	if err == nil {
		for rows.Next() {
			var date string
			var n int
			if err := rows.Scan(&date, &n); err != nil {
				rows.Close()
				return nil, err
			}
			d := out[date]
			d.Orders += n
			out[date] = d
		}
		rows.Close()
	}

	rows, err = r.pool.Query(ctx, `
		select shift_date::text, coalesce(sum(online_seconds), 0)
		  from delivery.rider_shift_days
		 where rider_id = $1 and shift_date between $2::date and $3::date
		 group by 1`, riderID, fromDate, toDate)
	if err != nil && !isUndefinedTable(err) && !isUndefinedColumn(err) {
		return nil, err
	}
	if err == nil {
		for rows.Next() {
			var date string
			var secs int64
			if err := rows.Scan(&date, &secs); err != nil {
				rows.Close()
				return nil, err
			}
			d := out[date]
			d.LoginSeconds += secs
			out[date] = d
		}
		rows.Close()
	}
	return out, nil
}

func (h *Handler) riderEarnings(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	period := r.URL.Query().Get("period")
	anchor := r.URL.Query().Get("anchor")
	window, err := earningsPeriodRange(period, anchor, time.Now(), ist)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_period", "period must be day, week or month and anchor YYYY-MM-DD")
		return
	}
	daily, err := h.repo.dailyEarnings(r.Context(), rider.RiderID, window.FromDate, window.ToDate)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, buildEarnings(window, daily))
}

// ---------------------------------------------------------------- pocket ledger

func (r *Repo) pocketEarned(ctx context.Context, q querier, riderID string) (int64, error) {
	var total int64
	var payouts, incentives, tips, penalties int64
	if err := q.QueryRow(ctx, `
		select coalesce(sum(total_paisa), 0) from delivery.delivery_payouts
		 where rider_id = $1 and voided_at is null`, riderID).Scan(&payouts); err != nil && !isUndefinedColumn(err) {
		return 0, err
	}
	if err := q.QueryRow(ctx, `
		select coalesce(sum(amount_paisa), 0) from delivery.rider_incentives
		 where rider_id = $1 and status <> 'CANCELLED'`, riderID).Scan(&incentives); err != nil && !isUndefinedTable(err) {
		return 0, err
	}
	if err := q.QueryRow(ctx, `
		select coalesce(sum(tip_paisa), 0) from delivery.delivery_orders
		 where rider_id = $1 and status = 'ROUTE_COMPLETE' and tip_paisa > 0`, riderID).Scan(&tips); err != nil && !isUndefinedColumn(err) {
		return 0, err
	}
	if err := q.QueryRow(ctx, `
		select coalesce(sum(paisa), 0) from delivery.rider_penalties
		 where rider_id = $1 and status = 'OPEN'`, riderID).Scan(&penalties); err != nil && !isUndefinedTable(err) {
		return 0, err
	}
	total = payouts + incentives + tips - penalties
	return total, nil
}

func (r *Repo) pocketWithdrawn(ctx context.Context, q querier, riderID string) (int64, error) {
	var withdrawn int64
	err := q.QueryRow(ctx, `
		select coalesce(sum(amount_paisa), 0) from delivery.pocket_withdrawals
		 where rider_id = $1 and status in ('REQUESTED', 'PROCESSING', 'PAID')`, riderID).Scan(&withdrawn)
	if isUndefinedTable(err) {
		return 0, nil
	}
	return withdrawn, err
}

func (r *Repo) withdrawSettings(ctx context.Context, q querier) (enabled bool, minPaisa int64) {
	err := q.QueryRow(ctx, `select withdraw_enabled, withdraw_min_paisa from delivery.payout_settings where id = 1`).
		Scan(&enabled, &minPaisa)
	if err != nil {
		return false, 10000
	}
	return enabled, minPaisa
}

func withdrawEligibility(benefitEnabled, settingsEnabled bool, balancePaisa, minPaisa int64, riderStatus string) (eligible bool, reason string) {
	if !benefitEnabled || !settingsEnabled {
		return false, "withdrawals_not_enabled"
	}
	if riderStatus != StatusActive {
		return false, "rider_is_not_active"
	}
	if balancePaisa < minPaisa {
		return false, "below_minimum"
	}
	return true, ""
}

type latestPayoutBatch struct {
	BatchID     string `json:"batchId"`
	Status      string `json:"status"`
	NetPaisa    int64  `json:"netPaisa"`
	PeriodStart string `json:"periodStart"`
	PeriodEnd   string `json:"periodEnd"`
}

func (r *Repo) pocketSummary(ctx context.Context, rider Rider, now time.Time) (map[string]any, error) {
	balanceEarned, err := r.pocketEarned(ctx, r.pool, rider.RiderID)
	if err != nil {
		return nil, err
	}
	withdrawn, err := r.pocketWithdrawn(ctx, r.pool, rider.RiderID)
	if err != nil {
		return nil, err
	}
	balance := balanceEarned - withdrawn
	if balance < 0 {
		balance = 0
	}
	held, pending, limit, err := r.RiderCodExposure(ctx, rider.RiderID)
	if err != nil {
		held, pending, limit = 0, 0, 0
	}
	availableCash := limit - held - pending
	if availableCash < 0 {
		availableCash = 0
	}
	tips, _ := r.TipsCollected(ctx, rider.RiderID)
	settingsEnabled, minPaisa := r.withdrawSettings(ctx, r.pool)
	benefitOn := false
	var on bool
	if err := r.pool.QueryRow(ctx, `
		select is_enabled from delivery.partner_benefits where benefit_key = 'withdrawals'`).Scan(&on); err == nil {
		benefitOn = on
	}
	eligible, reason := withdrawEligibility(benefitOn, settingsEnabled, balance, minPaisa, rider.Status)

	var latest *latestPayoutBatch
	var b latestPayoutBatch
	var ps, pe time.Time
	err = r.pool.QueryRow(ctx, `
		select batch_id, status, net_payable_paisa, period_start, period_end
		  from delivery.payout_batches where rider_id = $1 and status = 'PAID'
		 order by period_end desc, paid_at desc nulls last limit 1`, rider.RiderID).Scan(&b.BatchID, &b.Status, &b.NetPaisa, &ps, &pe)
	if err == nil {
		b.PeriodStart = ps.Format("2006-01-02")
		b.PeriodEnd = pe.Format("2006-01-02")
		latest = &b
	} else if !errors.Is(err, pgx.ErrNoRows) && !isUndefinedTable(err) {
		return nil, err
	}

	// Current IST cycle: Monday..Sunday.
	n := istNow(now)
	offset := (int(n.Weekday()) + 6) % 7
	monday := time.Date(n.Year(), n.Month(), n.Day(), 0, 0, 0, 0, ist).AddDate(0, 0, -offset)
	sunday := monday.AddDate(0, 0, 6)
	return map[string]any{
		"balancePaisa":            balance,
		"availableCashLimitPaisa": availableCash,
		"customerTipsPaisa":       tips,
		"pendingWithdrawalsPaisa": withdrawn,
		"withdraw": map[string]any{
			"enabled":  eligible,
			"minPaisa": minPaisa,
			"reason":   reason,
		},
		"deposit": map[string]any{
			"methods": []string{"UPI", "CASH_HEAD"},
		},
		"latestPayout": latest,
		"cycle": map[string]any{
			"from": monday.Format("2006-01-02"),
			"to":   sunday.Format("2006-01-02"),
		},
	}, nil
}

func (h *Handler) riderPocket(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	summary, err := h.repo.pocketSummary(r.Context(), rider, time.Now())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, summary)
}

type withdrawRequest struct {
	AmountPaisa    int64  `json:"amountPaisa"`
	IdempotencyKey string `json:"idempotencyKey"`
}

// riderWithdraw handles POST /delivery/pocket/withdraw. Eligibility (config flag + threshold +
// active rider) and the balance are re-checked inside a transaction with the rider row locked so
// concurrent requests cannot over-withdraw. A repeated idempotencyKey returns the same row.
func (h *Handler) riderWithdraw(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	var req withdrawRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid withdrawal payload")
		return
	}
	req.IdempotencyKey = strings.TrimSpace(req.IdempotencyKey)
	if req.AmountPaisa <= 0 {
		httpx.Fail(w, http.StatusBadRequest, "invalid_amount", "amount must be positive")
		return
	}
	if req.IdempotencyKey == "" {
		httpx.Fail(w, http.StatusBadRequest, "idempotency_key_required", "idempotencyKey is required")
		return
	}
	if len(req.IdempotencyKey) > 128 {
		httpx.Fail(w, http.StatusBadRequest, "invalid_idempotency_key", "idempotencyKey is too long")
		return
	}

	tx, err := h.repo.pool.Begin(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	defer tx.Rollback(r.Context())

	if _, err := tx.Exec(r.Context(), `select 1 from delivery.delivery_boys where rider_id = $1 for update`, rider.RiderID); err != nil {
		h.writeErr(w, err)
		return
	}
	// Re-read rider status under lock.
	var status string
	if err := tx.QueryRow(r.Context(), `select status::text from delivery.delivery_boys where rider_id = $1`, rider.RiderID).Scan(&status); err != nil {
		h.writeErr(w, err)
		return
	}
	var existingID, existingStatus string
	var existingAmount int64
	err = tx.QueryRow(r.Context(), `
		select withdrawal_id, amount_paisa, status from delivery.pocket_withdrawals
		 where rider_id = $1 and idempotency_key = $2 and status in ('REQUESTED', 'PROCESSING', 'PAID')`,
		rider.RiderID, req.IdempotencyKey).Scan(&existingID, &existingAmount, &existingStatus)
	if err == nil {
		httpx.JSON(w, http.StatusOK, map[string]any{
			"withdrawalId": existingID, "amountPaisa": existingAmount, "status": existingStatus, "replayed": true,
		})
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		h.writeErr(w, err)
		return
	}

	var benefitOn bool
	_ = tx.QueryRow(r.Context(), `select is_enabled from delivery.partner_benefits where benefit_key = 'withdrawals'`).Scan(&benefitOn)
	settingsEnabled, minPaisa := h.repo.withdrawSettings(r.Context(), tx)
	earned, err := h.repo.pocketEarned(r.Context(), tx, rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	withdrawn, err := h.repo.pocketWithdrawn(r.Context(), tx, rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	balance := earned - withdrawn
	if balance < 0 {
		balance = 0
	}
	eligible, reason := withdrawEligibility(benefitOn, settingsEnabled, balance, minPaisa, status)
	if !eligible {
		httpx.Fail(w, http.StatusForbidden, reason, "withdrawal is not available right now")
		return
	}
	if req.AmountPaisa > balance {
		httpx.Fail(w, http.StatusBadRequest, "insufficient_balance", "amount exceeds pocket balance")
		return
	}
	withdrawalID := "wd-" + shortID()
	if _, err := tx.Exec(r.Context(), `
		insert into delivery.pocket_withdrawals (withdrawal_id, rider_id, amount_paisa, status, idempotency_key)
		values ($1, $2, $3, 'REQUESTED', $4)`,
		withdrawalID, rider.RiderID, req.AmountPaisa, req.IdempotencyKey); err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			httpx.Fail(w, http.StatusConflict, "duplicate_withdrawal", "a withdrawal with this key is already in progress")
			return
		}
		h.writeErr(w, err)
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{
		"withdrawalId": withdrawalID, "amountPaisa": req.AmountPaisa, "status": "REQUESTED", "replayed": false,
	})
}

// ---------------------------------------------------------------- statements & history

type statementEntry struct {
	ID          string `json:"id"`
	Type        string `json:"type"`
	Label       string `json:"label"`
	AmountPaisa int64  `json:"amountPaisa"` // signed: credits positive, debits negative
	At          string `json:"at"`
	Status      string `json:"status,omitempty"`
}

func (h *Handler) pocketStatement(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	limit := queryLimit(r, 50)
	out := []statementEntry{}
	rows, err := h.repo.pool.Query(r.Context(), `
		select payout_id, total_paisa, created_at, status::text from delivery.delivery_payouts
		 where rider_id = $1 and voided_at is null order by created_at desc limit $2`, rider.RiderID, limit)
	if err != nil && !isUndefinedTable(err) {
		h.writeErr(w, err)
		return
	}
	if err == nil {
		for rows.Next() {
			var id, status string
			var amt int64
			var at time.Time
			if err := rows.Scan(&id, &amt, &at, &status); err != nil {
				rows.Close()
				h.writeErr(w, err)
				return
			}
			out = append(out, statementEntry{ID: id, Type: "ORDER_EARNING", Label: "Order earning", AmountPaisa: amt, At: at.UTC().Format(time.RFC3339), Status: status})
		}
		rows.Close()
	}
	rows, err = h.repo.pool.Query(r.Context(), `
		select incentive_id, amount_paisa, created_at, status from delivery.rider_incentives
		 where rider_id = $1 and status <> 'CANCELLED' order by created_at desc limit $2`, rider.RiderID, limit)
	if err == nil {
		for rows.Next() {
			var id, status string
			var amt int64
			var at time.Time
			if err := rows.Scan(&id, &amt, &at, &status); err != nil {
				rows.Close()
				h.writeErr(w, err)
				return
			}
			out = append(out, statementEntry{ID: id, Type: "INCENTIVE", Label: "Incentive", AmountPaisa: amt, At: at.UTC().Format(time.RFC3339), Status: status})
		}
		rows.Close()
	}
	rows, err = h.repo.pool.Query(r.Context(), `
		select withdrawal_id, amount_paisa, created_at, status from delivery.pocket_withdrawals
		 where rider_id = $1 order by created_at desc limit $2`, rider.RiderID, limit)
	if err == nil {
		for rows.Next() {
			var id, status string
			var amt int64
			var at time.Time
			if err := rows.Scan(&id, &amt, &at, &status); err != nil {
				rows.Close()
				h.writeErr(w, err)
				return
			}
			out = append(out, statementEntry{ID: id, Type: "WITHDRAWAL", Label: "Withdrawal", AmountPaisa: -amt, At: at.UTC().Format(time.RFC3339), Status: status})
		}
		rows.Close()
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"entries": out, "limit": limit})
}

func (h *Handler) deductionStatement(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	limit := queryLimit(r, 50)
	type deductionRow struct {
		ID        string `json:"id"`
		Reason    string `json:"reason"`
		OrderID   string `json:"orderId,omitempty"`
		Paisa     int64  `json:"paisa"`
		Status    string `json:"status"`
		CreatedAt string `json:"createdAt"`
	}
	out := []deductionRow{}
	rows, err := h.repo.pool.Query(r.Context(), `
		select penalty_id, reason, coalesce(order_id, ''), paisa, status, created_at
		  from delivery.rider_penalties where rider_id = $1 order by created_at desc limit $2`, rider.RiderID, limit)
	if err != nil {
		if isUndefinedTable(err) {
			httpx.JSON(w, http.StatusOK, map[string]any{"entries": out})
			return
		}
		h.writeErr(w, err)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var d deductionRow
		var at time.Time
		if err := rows.Scan(&d.ID, &d.Reason, &d.OrderID, &d.Paisa, &d.Status, &at); err != nil {
			h.writeErr(w, err)
			return
		}
		d.CreatedAt = at.UTC().Format(time.RFC3339)
		out = append(out, d)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"entries": out})
}

func (h *Handler) tipsStatement(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	limit := queryLimit(r, 50)
	type tipRow struct {
		OrderID   string `json:"orderId"`
		Paisa     int64  `json:"paisa"`
		Delivered string `json:"deliveredAt,omitempty"`
	}
	out := []tipRow{}
	rows, err := h.repo.pool.Query(r.Context(), `
		select order_id, tip_paisa, coalesce(completed_at, created_at)
		  from delivery.delivery_orders
		 where rider_id = $1 and status = 'ROUTE_COMPLETE' and tip_paisa > 0
		 order by coalesce(completed_at, created_at) desc limit $2`, rider.RiderID, limit)
	if err != nil && !isUndefinedColumn(err) {
		h.writeErr(w, err)
		return
	}
	if err == nil {
		for rows.Next() {
			var t tipRow
			var at time.Time
			if err := rows.Scan(&t.OrderID, &t.Paisa, &at); err != nil {
				rows.Close()
				h.writeErr(w, err)
				return
			}
			t.Delivered = at.UTC().Format(time.RFC3339)
			out = append(out, t)
		}
		rows.Close()
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"entries": out})
}

func (h *Handler) gigsHistory(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	limit := queryLimit(r, 50)
	type gigRow struct {
		BookingID       string `json:"bookingId"`
		Date            string `json:"date"`
		Hour            int    `json:"hour"`
		ZoneID          string `json:"zoneId"`
		Status          string `json:"status"`
		Tier            string `json:"tier"`
		NoMinLoginHours bool   `json:"noMinLoginHours"`
		BreakMinutes    int    `json:"breakMinutes"`
		EstMinPaisa     *int64 `json:"estMinPaisa,omitempty"`
		EstMaxPaisa     *int64 `json:"estMaxPaisa,omitempty"`
	}
	out := []gigRow{}
	rows, err := h.repo.pool.Query(r.Context(), `
		select booking_id, slot_date::text, slot_hour, zone_id, status::text, tier,
		       no_min_login_hours, break_minutes, est_min_paisa, est_max_paisa
		  from delivery.rider_slot_bookings where rider_id = $1
		 order by slot_date desc, slot_hour desc limit $2`, rider.RiderID, limit)
	if err != nil {
		if isUndefinedTable(err) || isUndefinedColumn(err) {
			httpx.JSON(w, http.StatusOK, map[string]any{"entries": out})
			return
		}
		h.writeErr(w, err)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var g gigRow
		if err := rows.Scan(&g.BookingID, &g.Date, &g.Hour, &g.ZoneID, &g.Status, &g.Tier,
			&g.NoMinLoginHours, &g.BreakMinutes, &g.EstMinPaisa, &g.EstMaxPaisa); err != nil {
			h.writeErr(w, err)
			return
		}
		out = append(out, g)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"entries": out})
}

func (h *Handler) tripsHistory(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	limit := queryLimit(r, 50)
	type tripRow struct {
		OrderID     string `json:"orderId"`
		Status      string `json:"status"`
		DistanceM   int64  `json:"distanceMeters"`
		PayoutPaisa int64  `json:"payoutPaisa"`
		TipPaisa    int64  `json:"tipPaisa"`
		CompletedAt string `json:"completedAt,omitempty"`
		CreatedAt   string `json:"createdAt,omitempty"`
	}
	out := []tripRow{}
	rows, err := h.repo.pool.Query(r.Context(), `
		select o.order_id, o.status::text, o.total_distance_meters,
		       coalesce(p.total_paisa, 0), coalesce(o.tip_paisa, 0), o.completed_at, o.created_at
		  from delivery.delivery_orders o
		  left join delivery.delivery_payouts p on p.order_id = o.order_id and p.voided_at is null
		 where o.rider_id = $1 and o.status in ('ROUTE_COMPLETE', 'CANCELLED', 'RTO')
		 order by coalesce(o.completed_at, o.created_at) desc limit $2`, rider.RiderID, limit)
	if err != nil {
		if isUndefinedTable(err) || isUndefinedColumn(err) {
			httpx.JSON(w, http.StatusOK, map[string]any{"entries": out})
			return
		}
		h.writeErr(w, err)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var t tripRow
		var completed *time.Time
		var created *time.Time
		if err := rows.Scan(&t.OrderID, &t.Status, &t.DistanceM, &t.PayoutPaisa, &t.TipPaisa, &completed, &created); err != nil {
			h.writeErr(w, err)
			return
		}
		if completed != nil {
			t.CompletedAt = completed.UTC().Format(time.RFC3339)
		}
		if created != nil {
			t.CreatedAt = created.UTC().Format(time.RFC3339)
		}
		out = append(out, t)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"entries": out})
}

func queryLimit(r *http.Request, def int) int {
	raw := r.URL.Query().Get("limit")
	if raw == "" {
		return def
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		return def
	}
	if n > 200 {
		return 200
	}
	return n
}
