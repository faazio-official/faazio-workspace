// Referral programme (0223): a customer shares their code, a friend signs up with it, and when the
// friend's FIRST order is delivered the referrer earns 50 Faazio Coins exactly once. The credit runs
// inside the delivery transaction that flips the order to Delivered, so a crash can never pay a
// referral for an order that did not land, and the status guard can never pay it twice.
package rewards

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

const referralRewardCoins = 50

// Referral is one rewards.referrals row.
type Referral struct {
	ReferralID          string     `json:"referralId"`
	ReferrerUserID      string     `json:"referrerUserId"`
	RefereeUserID       string     `json:"refereeUserId"`
	ReferralCode        string     `json:"referralCode"`
	RewardCoins         int        `json:"rewardCoins"`
	Status              string     `json:"status"`
	QualifyingOrderID   string     `json:"qualifyingOrderId,omitempty"`
	RewardedAt          *time.Time `json:"rewardedAt,omitempty"`
	CreatedAt           time.Time  `json:"createdAt"`
}

// ErrReferralSelf is returned when a customer tries to apply their own code.
var ErrReferralSelf = errors.New("rewards: a referral code cannot be applied to its owner")

// ErrReferralAlreadyApplied is returned when the caller already has a referral on record.
var ErrReferralAlreadyApplied = errors.New("rewards: this account already used a referral code")

// EnsureReferralCode mints the caller's shareable code once and returns it. Codes are unique
// (partial unique index) and only ever minted here, so a code resolves to exactly one customer.
func (r *Repo) EnsureReferralCode(ctx context.Context, userID string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("rewards: database not configured")
	}
	var code string
	if err := r.pool.QueryRow(ctx, `
		with minted as (
			update rewards.balances
			   set referral_code = 'FAZ-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))
			 where user_id = $1 and referral_code is null
			returning referral_code
		)
		select coalesce((select referral_code from minted), (select referral_code from rewards.balances where user_id = $1))
		`, userID).Scan(&code); err != nil {
		return "", err
	}
	return code, nil
}

// ApplyReferral records a PENDING referral for the caller (the referee). Idempotent: a customer can
// only ever be referred once, and never by themself.
func (r *Repo) ApplyReferral(ctx context.Context, refereeUserID, referralCode string) (Referral, error) {
	if r.pool == nil {
		return Referral{}, fmt.Errorf("rewards: database not configured")
	}
	code := strings.ToUpper(strings.TrimSpace(referralCode))
	if code == "" {
		return Referral{}, fmt.Errorf("rewards: referral code is required")
	}
	var out Referral
	err := r.pool.QueryRow(ctx, `
		with referrer as (
			select user_id from rewards.balances
			 where upper(referral_code) = $2 and user_id <> $1
		)
		insert into rewards.referrals
			(referral_id, referrer_user_id, referee_user_id, referral_code, reward_coins, status)
		select 'rw-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
		       (select user_id from referrer), $1, $2, $3, 'PENDING'
		where exists (select 1 from referrer)
		returning referral_id, referrer_user_id, referee_user_id, referral_code, reward_coins, status, created_at`,
		refereeUserID, code, referralRewardCoins).
		Scan(&out.ReferralID, &out.ReferrerUserID, &out.RefereeUserID, &out.ReferralCode,
			&out.RewardCoins, &out.Status, &out.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		// Either the code is unknown, or it is the caller's own, or the caller was referred before.
		var self, existing bool
		if e := r.pool.QueryRow(ctx, `
			select exists (select 1 from rewards.balances where upper(referral_code) = $1 and user_id = $2),
			       exists (select 1 from rewards.referrals where referee_user_id = $2)`,
			code, refereeUserID).Scan(&self, &existing); e != nil {
			return Referral{}, e
		}
		switch {
		case self:
			return Referral{}, ErrReferralSelf
		case existing:
			return Referral{}, ErrReferralAlreadyApplied
		default:
			return Referral{}, fmt.Errorf("rewards: unknown referral code")
		}
	}
	return out, err
}

// ReferralsFor returns the caller's referral history, newest first.
func (r *Repo) ReferralsFor(ctx context.Context, referrerUserID string, limit int) ([]Referral, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("rewards: database not configured")
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := r.pool.Query(ctx, `
		select referral_id, referrer_user_id, referee_user_id, referral_code, reward_coins, status,
		       coalesce(qualifying_order_id, ''), rewarded_at, created_at
		  from rewards.referrals
		 where referrer_user_id = $1
		 order by created_at desc limit $2`, referrerUserID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanReferrals(rows)
}

// ReferralsPage is the Super Admin console list. An empty status means all.
func (r *Repo) ReferralsPage(ctx context.Context, status string, limit, offset int) ([]Referral, int, error) {
	if r.pool == nil {
		return nil, 0, fmt.Errorf("rewards: database not configured")
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	var total int
	if err := r.pool.QueryRow(ctx, `
		select count(*) from rewards.referrals where ($1 = '' or status = $1)`, status).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := r.pool.Query(ctx, `
		select referral_id, referrer_user_id, referee_user_id, referral_code, reward_coins, status,
		       coalesce(qualifying_order_id, ''), rewarded_at, created_at
		  from rewards.referrals
		 where ($1 = '' or status = $1)
		 order by created_at desc limit $2 offset $3`, status, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out, err := scanReferrals(rows)
	return out, total, err
}

// CreditReferralOnDelivery pays the referrer when the delivered order is the referee's FIRST
// delivered order. It runs on the caller's transaction (the delivery DROP completion) and is
// idempotent: the PENDING→REWARDED flip carries the payout, so a replayed transition is a no-op.
func CreditReferralOnDelivery(ctx context.Context, tx pgx.Tx, customerOrderID string) error {
	return payoutReferralTx(ctx, tx, customerOrderID)
}

// scanReferrals drains a referrals result set.
func scanReferrals(rows pgx.Rows) ([]Referral, error) {
	defer rows.Close()
	out := []Referral{}
	for rows.Next() {
		var rf Referral
		if err := rows.Scan(&rf.ReferralID, &rf.ReferrerUserID, &rf.RefereeUserID, &rf.ReferralCode,
			&rf.RewardCoins, &rf.Status, &rf.QualifyingOrderID, &rf.RewardedAt, &rf.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, rf)
	}
	return out, rows.Err()
}

// payoutReferralTx credits the referrer for every referral the flip above paid. Split from
// CreditReferralOnDelivery so the UPDATE ... RETURNING rows are read once, inside the same tx.
func payoutReferralTx(ctx context.Context, tx pgx.Tx, customerOrderID string) error {
	rows, err := tx.Query(ctx, `
		update rewards.referrals
		   set status = 'REWARDED', qualifying_order_id = $1, rewarded_at = now()
		 where referee_user_id in (
		           select o.user_id from checkout.orders o
		            where o.order_id = $1
		              and (select count(*) from checkout.orders p
		                    where p.user_id = o.user_id and p.status::text = 'Delivered') = 1)
		   and status = 'PENDING'
		returning referrer_user_id, reward_coins`, customerOrderID)
	if err != nil {
		return err
	}
	type grant struct {
		userID string
		coins  int
	}
	var grants []grant
	for rows.Next() {
		var g grant
		if err := rows.Scan(&g.userID, &g.coins); err != nil {
			rows.Close()
			return err
		}
		grants = append(grants, g)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, g := range grants {
		if g.coins <= 0 {
			continue
		}
		if _, err := tx.Exec(ctx, `
			insert into rewards.balances (user_id, coins) values ($1, $2)
			on conflict (user_id) do update set coins = rewards.balances.coins + excluded.coins,
			                              updated_at = now()`, g.userID, g.coins); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			insert into rewards.ledger (id, user_id, type, coins, rupees, order_id)
			values ('rw-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12), $1, 'REFERRAL', $2, 0, $3)`,
			g.userID, g.coins, customerOrderID); err != nil {
			return err
		}
	}
	return nil
}
