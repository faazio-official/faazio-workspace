// Package rewards serves the server-authoritative rewards context (coins / streak / ledger /
// discount card). Future service: Go + CockroachDB (monolith-breakdown.md §1). The client stays
// optimistic; the server is the money-adjacent authority and reconciles on read.
package rewards

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"time"

	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/jackc/pgx/v5"
)

// Reward-rate defaults mirror @data/rewards (frozen). The admin console may override them via the
// single rewards.rates row (0008/0017); the defaults are used when that row or table is absent, so
// reward earning never fails because of a missing config row.
const (
	coinEarnRate        = 1000 // legacy rupees-per-coin (unknown app fallback)
	earnMartRate        = 100  // mart: ₹100 = 1 coin
	earnFoodRate        = 50   // food: ₹100 = 2 coins
	earnPharmaRate      = 50   // pharma: ₹100 = 2 coins
	coinRedeemRate      = 100  // coins per ₹1 of redemption value
	redeemAppDefault    = "FOOD"
	streakTargetDays    = 7
	discountCardPercent = 10
	cardValidityDays    = 5
	milestone6Percent   = 5
	milestone6Day       = 6
)

var ist = func() *time.Location {
	loc, err := time.LoadLocation("Asia/Kolkata")
	if err != nil {
		return time.FixedZone("IST", 5*3600+1800)
	}
	return loc
}()

func calendarDayGap(from, to string) int {
	fromDay, fromErr := time.Parse("2006-01-02", from)
	toDay, toErr := time.Parse("2006-01-02", to)
	if fromErr != nil || toErr != nil {
		return 0
	}
	return int(toDay.Sub(fromDay).Hours() / 24)
}

func liveStreak(streak int64, lastOrderDay, today string, target int64) int64 {
	if lastOrderDay != "" && calendarDayGap(lastOrderDay, today) >= 2 {
		return 0
	}
	if target > 0 && streak > target {
		return target
	}
	return streak
}

func (r *Repo) resetExpiredStreak(ctx context.Context, userID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("rewards: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update rewards.balances
		   set streak = 0, updated_at = now()
		 where user_id = $1
		   and streak <> 0
		   and last_order_day <= (now() at time zone 'Asia/Kolkata')::date - 2`, userID)
	return tag.RowsAffected() > 0, err
}

// RateSet is the tunable rewards program (rewards.rates). It mirrors the constants above; the admin
// console edits the row, and Earn reads it live so a change applies to the next order. Ear*Rate
// columns are rupees spent per coin earned, per app_brand; RedeemApp is the only app_brand on which
// coins may be spent (checkout rejects a redemption anywhere else).
type RateSet struct {
	CoinEarnRate        int64  `json:"coinEarnRate"`
	EarnMartRate        int64  `json:"earnMartRate"`
	EarnFoodRate        int64  `json:"earnFoodRate"`
	EarnPharmaRate      int64  `json:"earnPharmaRate"`
	RedeemApp           string `json:"redeemApp"`
	CoinRedeemRate      int64  `json:"coinRedeemRate"`
	StreakTargetDays    int64  `json:"streakTargetDays"`
	DiscountCardPercent int64  `json:"discountCardPercent"`
	CardValidityDays    int64  `json:"cardValidityDays"`
	Milestone6Percent   int64  `json:"milestone6Percent"`
	UpdatedAt           string `json:"updatedAt,omitempty"`
}

func defaultRates() RateSet {
	return RateSet{
		CoinEarnRate: coinEarnRate, EarnMartRate: earnMartRate, EarnFoodRate: earnFoodRate,
		EarnPharmaRate: earnPharmaRate, RedeemApp: redeemAppDefault,
		CoinRedeemRate:   coinRedeemRate,
		StreakTargetDays: streakTargetDays, DiscountCardPercent: discountCardPercent,
		CardValidityDays: cardValidityDays, Milestone6Percent: milestone6Percent,
	}
}

// EarnRateFor returns rupees spent per coin earned for an app_brand; unknown/empty falls back to the
// legacy global rate so an order without an app snapshot still earns.
func (rs RateSet) EarnRateFor(app string) int64 {
	switch app {
	case "MART":
		if rs.EarnMartRate > 0 {
			return rs.EarnMartRate
		}
	case "FOOD":
		if rs.EarnFoodRate > 0 {
			return rs.EarnFoodRate
		}
	case "PHARMA":
		if rs.EarnPharmaRate > 0 {
			return rs.EarnPharmaRate
		}
	}
	return rs.CoinEarnRate
}

// Rates returns the configured rewards program, falling back to the frozen defaults when the row or
// table is absent (so it is always safe to call).
func (r *Repo) Rates(ctx context.Context) RateSet {
	rs := defaultRates()
	if r.pool == nil {
		return rs
	}
	var updatedAt time.Time
	err := r.pool.QueryRow(ctx, `
		select coin_earn_rate, earn_mart_rate, earn_food_rate, earn_pharma_rate, redeem_app::text,
		       coin_redeem_rate, streak_target_days, discount_card_percent,
		       card_validity_days, milestone_6_percent, updated_at
		  from rewards.rates where rate_id = 'default'`).
		Scan(&rs.CoinEarnRate, &rs.EarnMartRate, &rs.EarnFoodRate, &rs.EarnPharmaRate, &rs.RedeemApp,
			&rs.CoinRedeemRate, &rs.StreakTargetDays, &rs.DiscountCardPercent,
			&rs.CardValidityDays, &rs.Milestone6Percent, &updatedAt)
	if err != nil {
		return defaultRates()
	}
	rs.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return rs
}

// SetRates upserts the single default rewards program row.
func (r *Repo) SetRates(ctx context.Context, rs RateSet) (RateSet, error) {
	if r.pool == nil {
		return RateSet{}, fmt.Errorf("rewards: database not configured")
	}
	var updatedAt time.Time
	err := r.pool.QueryRow(ctx, `
		insert into rewards.rates
			(rate_id, coin_earn_rate, earn_mart_rate, earn_food_rate, earn_pharma_rate, redeem_app,
			 coin_redeem_rate, streak_target_days, discount_card_percent,
			 card_validity_days, milestone_6_percent)
		values ('default', $1, $2, $3, $4, $5::app_brand, $6, $7, $8, $9, $10)
		on conflict (rate_id) do update
		   set coin_earn_rate = excluded.coin_earn_rate,
		       earn_mart_rate = excluded.earn_mart_rate,
		       earn_food_rate = excluded.earn_food_rate,
		       earn_pharma_rate = excluded.earn_pharma_rate,
		       redeem_app = excluded.redeem_app,
		       coin_redeem_rate = excluded.coin_redeem_rate,
		       streak_target_days = excluded.streak_target_days,
		       discount_card_percent = excluded.discount_card_percent,
		       card_validity_days = excluded.card_validity_days,
		       milestone_6_percent = excluded.milestone_6_percent,
		       updated_at = now()
		returning updated_at`,
		rs.CoinEarnRate, rs.EarnMartRate, rs.EarnFoodRate, rs.EarnPharmaRate, rs.RedeemApp,
		rs.CoinRedeemRate, rs.StreakTargetDays, rs.DiscountCardPercent,
		rs.CardValidityDays, rs.Milestone6Percent).
		Scan(&updatedAt)
	if err != nil {
		return RateSet{}, err
	}
	rs.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return rs, nil
}

// Ledger returns one user's most recent ledger entries (admin view; the server is the only writer).
func (r *Repo) Ledger(ctx context.Context, userID string, limit int) ([]LedgerEntry, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("rewards: database not configured")
	}
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	rows, err := r.pool.Query(ctx, `
		select id, type::text, coins, rupees, coalesce(order_id,''), created_at
		  from rewards.ledger where ($1 = '' or user_id = $1)
		 order by created_at desc limit $2`, userID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []LedgerEntry{}
	for rows.Next() {
		var (
			e  LedgerEntry
			at time.Time
		)
		if err := rows.Scan(&e.ID, &e.Type, &e.Coins, &e.Rupees, &e.OrderID, &at); err != nil {
			return nil, err
		}
		e.At = at.UTC().Format(time.RFC3339)
		out = append(out, e)
	}
	return out, rows.Err()
}

// Balance is a rewards.balances row.
type Balance struct {
	Coins        int64           `json:"coins"`
	Streak       int64           `json:"streak"`
	LastOrderDay string          `json:"lastOrderDay,omitempty"`
	Card         json.RawMessage `json:"card,omitempty"`
	UpdatedAt    string          `json:"updatedAt,omitempty"`
}

// LedgerEntry is one append-only rewards.ledger row.
type LedgerEntry struct {
	ID      string `json:"id"`
	Type    string `json:"type"`
	Coins   int64  `json:"coins"`
	Rupees  int64  `json:"rupees"`
	OrderID string `json:"orderId,omitempty"`
	At      string `json:"at"`
}

// Milestones carries the superadmin-editable streak milestone percents so the client never
// hardcodes them (the day-7 percent is the completed-streak discount card).
type Milestones struct {
	Day6Percent int64 `json:"day6Percent"`
	Day7Percent int64 `json:"day7Percent"`
	TargetDays  int64 `json:"targetDays"`
}

// Achiever is one customer who reached a streak milestone, with the admin directory details.
type Achiever struct {
	UserID      string `json:"userId"`
	Name        string `json:"name"`
	Phone       string `json:"phone,omitempty"`
	Email       string `json:"email,omitempty"`
	OrdersCount int64  `json:"ordersCount"`
	SpendRupees int64  `json:"spendRupees"`
	BestStreak  int64  `json:"bestStreak"`
	ReachedAt   string `json:"reachedAt,omitempty"`
}

// EarnRates is the client-facing earn preview: rupees spent per coin, per app_brand, plus the one
// app_brand on which coins may be redeemed.
type EarnRates struct {
	Mart      int64  `json:"mart"`
	Food      int64  `json:"food"`
	Pharma    int64  `json:"pharma"`
	RedeemApp string `json:"redeemApp"`
}

// View is the GET /rewards payload: balance + milestones + earn rates + recent ledger.
type View struct {
	Balance
	Milestones Milestones    `json:"milestones"`
	EarnRates  EarnRates     `json:"earnRates"`
	Ledger     []LedgerEntry `json:"ledger"`
}

// Repo reads/writes rewards.
type Repo struct {
	pool *db.Pool
}

// New returns a rewards repo.
func New(pool *db.Pool) *Repo { return &Repo{pool: pool} }

// Earn applies an order's reward effect in one transaction: streak evaluation, optional discount-card
// grant, coin earn/redeem, and the matching append-only ledger rows. It is idempotent per order via
// the caller (checkout), which only calls it once per successful order. appBrand selects the
// per-vertical earn rate (MART / FOOD / PHARMA; empty falls back to the legacy global rate).
func (r *Repo) Earn(ctx context.Context, userID, orderID string, paidRupees, coinsRedeemed int64, appBrand string) error {
	if r.pool == nil {
		return fmt.Errorf("rewards: database not configured")
	}
	rates := r.Rates(ctx)
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `insert into rewards.balances (user_id) values ($1) on conflict (user_id) do nothing`, userID); err != nil {
		return err
	}
	var (
		coins   int64
		streak  int64
		lastDay *time.Time
		card    []byte
	)
	if err := tx.QueryRow(ctx, `
		select coins, streak, last_order_day, card from rewards.balances
		 where user_id = $1 for update`, userID).Scan(&coins, &streak, &lastDay, &card); err != nil {
		return err
	}

	now := time.Now().In(ist)
	todayKey := now.Format("2006-01-02")

	// Streak evaluation (IST calendar-date based; mirrors features/rewards/rewardsLogic.evaluateStreak).
	streakChanged := false
	if lastDay == nil {
		streak, streakChanged = 1, true
	} else {
		gap := calendarDayGap(lastDay.Format("2006-01-02"), todayKey)
		switch {
		case gap <= 0:
			// same day — unchanged
		case gap == 1:
			streak, streakChanged = streak+1, true
		default:
			streak, streakChanged = 1, true
		}
	}

	// Discount card grant at the streak target.
	var newCard []byte
	if streakChanged && streak >= rates.StreakTargetDays {
		c := map[string]any{
			"id":        "card-" + shortID(),
			"percent":   rates.DiscountCardPercent,
			"grantedAt": now.Format(time.RFC3339),
			"expiresAt": now.AddDate(0, 0, int(rates.CardValidityDays)).Format(time.RFC3339),
		}
		newCard, _ = json.Marshal(c)
		streak = 0
	}

	// Coin delta: earn on paid rupees, redeem requested coins (clamped to the balance).
	if coinsRedeemed < 0 {
		coinsRedeemed = 0
	}
	if coinsRedeemed > coins {
		coinsRedeemed = coins
	}
	earnRate := rates.EarnRateFor(appBrand)
	if earnRate < 1 {
		earnRate = 1
	}
	earned := paidRupees / earnRate
	if paidRupees < 0 {
		earned = 0
	}
	newCoins := coins + earned - coinsRedeemed
	if newCoins < 0 {
		newCoins = 0
	}

	// Append-only ledger entries (STREAK/REDEEM/EARN), newest first on read. STREAK rows record the
	// streak day they reached (day-6 milestone and the day-7 card grant) for the admin achievers view.
	if streakChanged && streak == milestone6Day {
		if _, err := tx.Exec(ctx, `insert into rewards.ledger (id, user_id, type, coins, rupees, order_id, streak_day) values ($1,$2,'STREAK',0,0,$3,$4)`, "rw-"+shortID(), userID, nullIfEmpty(orderID), streak); err != nil {
			return err
		}
	}
	if streakChanged && len(newCard) > 0 {
		if _, err := tx.Exec(ctx, `insert into rewards.ledger (id, user_id, type, coins, rupees, order_id, streak_day) values ($1,$2,'STREAK',0,0,$3,$4)`, "rw-"+shortID(), userID, nullIfEmpty(orderID), streak); err != nil {
			return err
		}
	}
	if coinsRedeemed > 0 {
		if _, err := tx.Exec(ctx, `insert into rewards.ledger (id, user_id, type, coins, rupees, order_id) values ($1,$2,'REDEEM',$3,$4,$5)`, "rw-"+shortID(), userID, -coinsRedeemed, coinsRedeemed/rates.CoinRedeemRate, nullIfEmpty(orderID)); err != nil {
			return err
		}
	}
	if earned > 0 {
		if _, err := tx.Exec(ctx, `insert into rewards.ledger (id, user_id, type, coins, rupees, order_id) values ($1,$2,'EARN',$3,0,$4)`, "rw-"+shortID(), userID, earned, nullIfEmpty(orderID)); err != nil {
			return err
		}
	}

	cardUpdate := card
	if newCard != nil {
		cardUpdate = newCard
	}
	if _, err := tx.Exec(ctx, `
		update rewards.balances
		   set coins = $2, streak = $3, last_order_day = $4::date, card = $5::jsonb, updated_at = now()
		 where user_id = $1`, userID, newCoins, streak, todayKey, nullIfNilBytes(cardUpdate)); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// RedeemApp returns the app_brand on which coins may be spent (rewards.rates.redeem_app; FOOD by
// default). Checkout rejects a redemption on any other app so coins earned anywhere can only be
// consumed on food purchases.
func (r *Repo) RedeemApp(ctx context.Context) string {
	return r.Rates(ctx).RedeemApp
}

// Coins returns the caller's current coin balance (0 when no rewards row exists yet). Checkout
// calls it to reject a redemption larger than the balance; the ledger write clamps the same value.
func (r *Repo) Coins(ctx context.Context, userID string) (int64, error) {
	if r.pool == nil {
		return 0, fmt.Errorf("rewards: database not configured")
	}
	var coins int64
	err := r.pool.QueryRow(ctx, `select coins from rewards.balances where user_id = $1`, userID).Scan(&coins)
	if err != nil {
		if err == pgx.ErrNoRows {
			return 0, nil
		}
		return 0, err
	}
	return coins, nil
}

// ActiveDiscountCardPercent returns the percent of the caller's unexpired streak card and its id.
// It returns 0/"" when there is no rewards row, no card, a malformed card, or an expired card —
// checkout then treats the card as unavailable rather than trusting a client-asserted percent.
func (r *Repo) ActiveDiscountCardPercent(ctx context.Context, userID string) (int64, string, error) {
	if r.pool == nil {
		return 0, "", fmt.Errorf("rewards: database not configured")
	}
	var card []byte
	err := r.pool.QueryRow(ctx, `select card from rewards.balances where user_id = $1`, userID).Scan(&card)
	if err != nil {
		if err == pgx.ErrNoRows {
			return 0, "", nil
		}
		return 0, "", err
	}
	if len(card) == 0 || string(card) == "null" {
		return 0, "", nil
	}
	var c struct {
		ID        string `json:"id"`
		Percent   int64  `json:"percent"`
		ExpiresAt string `json:"expiresAt"`
	}
	if err := json.Unmarshal(card, &c); err != nil {
		return 0, "", nil
	}
	if c.Percent <= 0 || c.ID == "" {
		return 0, "", nil
	}
	if c.ExpiresAt != "" {
		exp, err := time.Parse(time.RFC3339, c.ExpiresAt)
		if err != nil || !time.Now().UTC().Before(exp) {
			return 0, "", nil
		}
	}
	return c.Percent, c.ID, nil
}

// ConsumeDiscountCard clears the card only when it is still the same card, so a concurrent order
// can never spend a newer card. It is a no-op when the card was already consumed.
func (r *Repo) ConsumeDiscountCard(ctx context.Context, userID, cardID string) error {
	if r.pool == nil {
		return fmt.Errorf("rewards: database not configured")
	}
	if cardID == "" {
		return nil
	}
	_, err := r.pool.Exec(ctx, `
		update rewards.balances set card = null, updated_at = now()
		 where user_id = $1 and card->>'id' = $2`, userID, cardID)
	return err
}

// View returns the caller's balance plus the 50 most recent ledger entries.
func (r *Repo) View(ctx context.Context, userID string) (View, error) {
	if r.pool == nil {
		return View{}, fmt.Errorf("rewards: database not configured")
	}
	rates := r.Rates(ctx)
	var (
		v         View
		lastDay   *time.Time
		card      []byte
		updatedAt time.Time
	)
	v.Milestones = Milestones{
		Day6Percent: rates.Milestone6Percent,
		Day7Percent: rates.DiscountCardPercent,
		TargetDays:  rates.StreakTargetDays,
	}
	err := r.pool.QueryRow(ctx, `
		select coins, streak, last_order_day, card, updated_at from rewards.balances where user_id = $1`, userID).
		Scan(&v.Coins, &v.Streak, &lastDay, &card, &updatedAt)
	if err != nil {
		if err == pgx.ErrNoRows {
			v.Ledger = []LedgerEntry{}
			return v, nil
		}
		return View{}, err
	}
	if lastDay != nil {
		v.LastOrderDay = lastDay.Format("2006-01-02")
		v.Streak = liveStreak(v.Streak, v.LastOrderDay, time.Now().In(ist).Format("2006-01-02"), 0)
	}
	v.Card = json.RawMessage(card)
	v.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)

	rows, err := r.pool.Query(ctx, `
		select id, type::text, coins, rupees, coalesce(order_id,''), created_at
		  from rewards.ledger where user_id = $1 order by created_at desc limit 50`, userID)
	if err != nil {
		return View{}, err
	}
	defer rows.Close()
	v.Ledger = []LedgerEntry{}
	for rows.Next() {
		var (
			e  LedgerEntry
			at time.Time
		)
		if err := rows.Scan(&e.ID, &e.Type, &e.Coins, &e.Rupees, &e.OrderID, &at); err != nil {
			return View{}, err
		}
		e.At = at.UTC().Format(time.RFC3339)
		v.Ledger = append(v.Ledger, e)
	}
	return v, rows.Err()
}

// Achievers lists customers who reached a streak milestone (default: the day-6 milestone), with the
// admin directory details (name, phone, orders, spend). Superadmin-only surface.
func (r *Repo) Achievers(ctx context.Context, minDay int64) ([]Achiever, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("rewards: database not configured")
	}
	if minDay <= 0 {
		minDay = milestone6Day
	}
	rows, err := r.pool.Query(ctx, `
		with achieved as (
			select user_id, max(streak_day)::int8 as best, max(created_at) as reached_at
			  from rewards.ledger
			 where type = 'STREAK' and streak_day >= $1
			 group by user_id
		)
		select a.user_id, coalesce(u.name,''), coalesce(u.phone,''),
		       coalesce(u.orders_count,0)::int8, coalesce(u.spend_paisa,0)::int8 / 100,
		       a.best, a.reached_at
		  from achieved a
		  left join checkout.users_admin u on u.user_id = a.user_id
		 order by a.best desc, a.reached_at desc
		 limit 500`, minDay)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Achiever{}
	for rows.Next() {
		var (
			a  Achiever
			at *time.Time
		)
		if err := rows.Scan(&a.UserID, &a.Name, &a.Phone, &a.OrdersCount, &a.SpendRupees, &a.BestStreak, &at); err != nil {
			return nil, err
		}
		if at != nil {
			a.ReachedAt = at.UTC().Format(time.RFC3339)
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func shortID() string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func nullIfEmpty(v string) any {
	if v == "" {
		return nil
	}
	return v
}

func nullIfNilBytes(v []byte) any {
	if len(v) == 0 {
		return nil
	}
	return string(v)
}
