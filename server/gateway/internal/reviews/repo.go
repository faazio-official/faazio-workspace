// Package reviews serves the product + vendor reviews context. Future service: Go +
// standalone Postgres (monolith-breakdown §1). The rating gate is derived from order
// history, never stored (db-schema §7.7).
package reviews

import (
	"context"
	"fmt"
	"math"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/jackc/pgx/v5"
)

// Summary is the vendor rating aggregate.
type Summary struct {
	VendorID string  `json:"vendorId"`
	Average  float64 `json:"average"`
	Count    int64   `json:"count"`
	// Distribution[i] = count of (i+1)-star ratings, i.e. index 0 = 1 star.
	Distribution [5]int64 `json:"distribution"`
}

// Repo reads/writes reviews.
type Repo struct {
	pool *db.Pool
}

// New returns a reviews repo.
func New(pool *db.Pool) *Repo { return &Repo{pool: pool} }

// ProductReviewsPage returns product-scoped reviews ordered by (created_at desc, id asc) with
// keyset pagination. It fetches limit+1 rows; when a further page exists it reports hasMore and the
// sort key (lastCreatedAt, lastID) of the final returned row for the caller's cursor.
func (r *Repo) ProductReviewsPage(ctx context.Context, productID string, limit int, cursorTime time.Time, cursorID string, hasCursor bool) (out []contracts.Review, lastCreatedAt time.Time, lastID string, hasMore bool, err error) {
	if r.pool == nil {
		return nil, time.Time{}, "", false, fmt.Errorf("reviews: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select id, product_id, app::text, user_name, coalesce(avatar,''), rating, comment, date_label, created_at
		  from reviews.reviews
		 where product_id = $1
		   and (not $2::bool or created_at < $3::timestamptz or (created_at = $3::timestamptz and id > $4))
		 order by created_at desc, id asc
		 limit $5`, productID, hasCursor, cursorTime, cursorID, limit+1)
	if err != nil {
		return nil, time.Time{}, "", false, err
	}
	defer rows.Close()
	out = []contracts.Review{}
	type keyed struct {
		created time.Time
		id      string
	}
	keys := []keyed{}
	for rows.Next() {
		var (
			rv      contracts.Review
			created time.Time
		)
		if err := rows.Scan(&rv.ID, &rv.ProductID, &rv.App, &rv.User, &rv.Avatar, &rv.Rating, &rv.Comment, &rv.Date, &created); err != nil {
			return nil, time.Time{}, "", false, err
		}
		out = append(out, rv)
		keys = append(keys, keyed{created: created, id: rv.ID})
	}
	if err := rows.Err(); err != nil {
		return nil, time.Time{}, "", false, err
	}
	if len(out) > limit {
		out = out[:limit]
		keys = keys[:limit]
		hasMore = true
	}
	if len(keys) > 0 {
		lastCreatedAt = keys[len(keys)-1].created
		lastID = keys[len(keys)-1].id
	}
	return out, lastCreatedAt, lastID, hasMore, nil
}

// VendorReviewsPage returns review rows ordered by (created_at desc, id asc) with keyset
// pagination. It fetches limit+1 rows; when a further page exists it reports hasMore and
// the sort key (lastCreatedAt, lastID) of the final returned row for the caller's cursor.
func (r *Repo) VendorReviewsPage(ctx context.Context, vendorID string, limit int, cursorTime time.Time, cursorID string, hasCursor bool) (out []contracts.VendorReview, lastCreatedAt time.Time, lastID string, hasMore bool, err error) {
	if r.pool == nil {
		return nil, time.Time{}, "", false, fmt.Errorf("reviews: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select id, vendor_id, app::text, user_name, rating, coalesce(comment,''), date_label, created_at
		  from reviews.vendor_reviews
		 where vendor_id = $1
		   and not hidden
		   and (not $2::bool or created_at < $3::timestamptz or (created_at = $3::timestamptz and id > $4))
		 order by created_at desc, id asc
		 limit $5`, vendorID, hasCursor, cursorTime, cursorID, limit+1)
	if err != nil {
		return nil, time.Time{}, "", false, err
	}
	defer rows.Close()
	out = []contracts.VendorReview{}
	type keyed struct {
		created time.Time
		id      string
	}
	keys := []keyed{}
	for rows.Next() {
		var (
			rv      contracts.VendorReview
			created time.Time
		)
		if err := rows.Scan(&rv.ID, &rv.VendorID, &rv.App, &rv.UserName, &rv.Rating, &rv.Comment, &rv.Date, &created); err != nil {
			return nil, time.Time{}, "", false, err
		}
		out = append(out, rv)
		keys = append(keys, keyed{created: created, id: rv.ID})
	}
	if err := rows.Err(); err != nil {
		return nil, time.Time{}, "", false, err
	}
	if len(out) > limit {
		out = out[:limit]
		keys = keys[:limit]
		hasMore = true
	}
	if len(keys) > 0 {
		lastCreatedAt = keys[len(keys)-1].created
		lastID = keys[len(keys)-1].id
	}
	return out, lastCreatedAt, lastID, hasMore, nil
}

// VendorSummary reads the trigger-maintained aggregate (reviews.vendor_summary) — an O(1) PK
// lookup instead of a per-request GROUP BY over reviews.vendor_reviews.
func (r *Repo) VendorSummary(ctx context.Context, vendorID string) (Summary, error) {
	if r.pool == nil {
		return Summary{}, fmt.Errorf("reviews: database not configured")
	}
	s := Summary{VendorID: vendorID}
	var sum int64
	err := r.pool.QueryRow(ctx, `
		select rating_sum, reviews_count, star1, star2, star3, star4, star5
		  from reviews.vendor_summary where vendor_id = $1`, vendorID).
		Scan(&sum, &s.Count,
			&s.Distribution[0], &s.Distribution[1], &s.Distribution[2], &s.Distribution[3], &s.Distribution[4])
	if err != nil {
		if err == pgx.ErrNoRows {
			return s, nil
		}
		return Summary{}, err
	}
	if s.Count > 0 {
		s.Average = math.Round((float64(sum)/float64(s.Count))*10) / 10
	}
	return s, nil
}

// ProductSummary is the product rating aggregate shown on the PDP. Derived from the same
// reviews.reviews rows the list endpoint pages, so the histogram can never disagree with the list.
type ProductSummary struct {
	ProductID string  `json:"productId"`
	Average   float64 `json:"average"`
	Count     int64   `json:"count"`
	// Distribution[i] = count of (i+1)-star ratings, i.e. index 0 = 1 star.
	Distribution [5]int64 `json:"distribution"`
}

// ProductSummary aggregates one product's live reviews by star bucket.
func (r *Repo) ProductSummary(ctx context.Context, productID string) (ProductSummary, error) {
	if r.pool == nil {
		return ProductSummary{}, fmt.Errorf("reviews: database not configured")
	}
	s := ProductSummary{ProductID: productID}
	err := r.pool.QueryRow(ctx, `
		select coalesce(avg(rating), 0), count(*),
		       count(*) filter (where rating = 1),
		       count(*) filter (where rating = 2),
		       count(*) filter (where rating = 3),
		       count(*) filter (where rating = 4),
		       count(*) filter (where rating = 5)
		  from reviews.reviews where product_id = $1`, productID).
		Scan(&s.Average, &s.Count,
			&s.Distribution[0], &s.Distribution[1], &s.Distribution[2], &s.Distribution[3], &s.Distribution[4])
	if err != nil {
		return ProductSummary{}, err
	}
	s.Average = math.Round(s.Average*10) / 10
	return s, nil
}

// UserName returns the display name for a user (public-safe).
func (r *Repo) UserName(ctx context.Context, userID string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("reviews: database not configured")
	}
	var name string
	err := r.pool.QueryRow(ctx, `select name from accounts.profile where id = $1`, userID).Scan(&name)
	if err == pgx.ErrNoRows {
		return "Faazio Customer", nil
	}
	return name, err
}

// VendorApp returns the app brand for a vendor id. Two indexed PK lookups (stores, then dining
// venues) instead of scanning the directory.vendors UNION ALL view.
func (r *Repo) VendorApp(ctx context.Context, vendorID string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("reviews: database not configured")
	}
	var app string
	err := r.pool.QueryRow(ctx, `
		select app::text from directory.stores where id = $1
		union all
		select 'FOOD'::text from directory.dining_venues where id = $1
		limit 1`, vendorID).Scan(&app)
	if err == pgx.ErrNoRows {
		return "MART", nil
	}
	return app, err
}

// ProductApp returns the app brand for a product id.
func (r *Repo) ProductApp(ctx context.Context, productID string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("reviews: database not configured")
	}
	var app string
	err := r.pool.QueryRow(ctx, `select app::text from catalog.products where id = $1`, productID).Scan(&app)
	if err == pgx.ErrNoRows {
		return "MART", nil
	}
	return app, err
}

// UpsertProductReview inserts or replaces the user's live review (one per user/product), latest
// wins. The verified-purchase order ids are stored as provenance and never exposed publicly.
func (r *Repo) UpsertProductReview(ctx context.Context, userID, userName, productID, app string, rating int64, comment string, orderIDs []string) error {
	if r.pool == nil {
		return fmt.Errorf("reviews: database not configured")
	}
	if orderIDs == nil {
		orderIDs = []string{}
	}
	_, err := r.pool.Exec(ctx, `
		insert into reviews.reviews
		  (id, product_id, app, user_id, user_name, avatar, rating, comment, order_ids, date_label, created_at, updated_at)
		values ($1, $2, $3::app_brand, $4, $5, null, $6, $7, $8, 'Just now', now(), now())
		on conflict (product_id, user_id) where user_id is not null do update
		  set rating = excluded.rating,
		      comment = excluded.comment,
		      user_name = excluded.user_name,
		      order_ids = excluded.order_ids,
		      date_label = 'Just now',
		      updated_at = now()`,
		"pr-"+userID+"-"+productID, productID, app, userID, userName, rating, comment, orderIDs)
	return err
}

// OrderFeedback reads the user's feedback for an order. ok=false when none has been submitted.
func (r *Repo) OrderFeedback(ctx context.Context, userID, orderID string) (contracts.OrderFeedback, bool, error) {
	if r.pool == nil {
		return contracts.OrderFeedback{}, false, fmt.Errorf("reviews: database not configured")
	}
	out := contracts.OrderFeedback{OrderID: orderID}
	var updated time.Time
	err := r.pool.QueryRow(ctx, `
		select rating, comment, updated_at
		  from reviews.order_feedback
		 where order_id = $1 and user_id = $2`, orderID, userID).Scan(&out.Rating, &out.Comment, &updated)
	if err == pgx.ErrNoRows {
		return out, false, nil
	}
	if err != nil {
		return contracts.OrderFeedback{}, false, err
	}
	out.UpdatedAt = updated.UTC().Format(time.RFC3339)
	return out, true, nil
}

// UpsertOrderFeedback inserts or replaces the user's post-delivery feedback for one order.
func (r *Repo) UpsertOrderFeedback(ctx context.Context, userID, userName, orderID string, rating int64, comment string) error {
	if r.pool == nil {
		return fmt.Errorf("reviews: database not configured")
	}
	_, err := r.pool.Exec(ctx, `
		insert into reviews.order_feedback
		  (order_id, user_id, user_name, rating, comment, order_ids, created_at, updated_at)
		values ($1, $2, $3, $4, $5, array[$1], now(), now())
		on conflict (order_id) do update
		  set rating = excluded.rating,
		      comment = excluded.comment,
		      user_name = excluded.user_name,
		      updated_at = now()`,
		orderID, userID, userName, rating, comment)
	return err
}

// SetVendorReviewHidden flips the moderation flag on a vendor review. Returns ok=false when absent.
func (r *Repo) SetVendorReviewHidden(ctx context.Context, id string, hidden bool) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("reviews: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `update reviews.vendor_reviews set hidden = $2, updated_at = now() where id = $1`, id, hidden)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// UpsertRating inserts or replaces the user's live rating (one per user/vendor).
func (r *Repo) UpsertRating(ctx context.Context, userID, userName, vendorID, app string, rating int64, comment string, orderIDs []string) error {
	if r.pool == nil {
		return fmt.Errorf("reviews: database not configured")
	}
	if orderIDs == nil {
		orderIDs = []string{}
	}
	_, err := r.pool.Exec(ctx, `
		insert into reviews.vendor_reviews
		  (id, vendor_id, app, user_id, user_name, rating, comment, order_ids, date_label, created_at, updated_at)
		values ($1, $2, $3::app_brand, $4, $5, $6, $7, $8, 'Just now', now(), now())
		on conflict (vendor_id, user_id) do update
		  set rating = excluded.rating,
		      comment = excluded.comment,
		      user_name = excluded.user_name,
		      order_ids = excluded.order_ids,
		      date_label = 'Just now',
		      updated_at = now()`,
		"vr-"+userID+"-"+vendorID, vendorID, app, userID, userName, rating, comment, orderIDs)
	return err
}

// SellerReview is one store review as the seller sees it: the public projection plus their reply
// and the moderation flag. Seller reviews are scoped to the caller's stores, never another's.
type SellerReview struct {
	ID        string `json:"id"`
	VendorID  string `json:"vendorId"`
	StoreName string `json:"storeName"`
	App       string `json:"app"`
	UserName  string `json:"userName"`
	Rating    int64  `json:"rating"`
	Comment   string `json:"comment"`
	Date      string `json:"date"`
	CreatedAt string `json:"createdAt"`
	Reply     string `json:"reply"`
	RepliedAt string `json:"repliedAt,omitempty"`
	Hidden    bool   `json:"hidden"`
}

// SellerReviews lists the store reviews for the caller's stores, newest first (0199).
func (r *Repo) SellerReviews(ctx context.Context, sellerID string, limit int) ([]SellerReview, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("reviews: database not configured")
	}
	if limit <= 0 || limit > maxReviewLimit {
		limit = maxReviewLimit
	}
	rows, err := r.pool.Query(ctx, `
		select rv.id, rv.vendor_id, coalesce(s.name,''), rv.app::text, rv.user_name, rv.rating,
		       rv.comment, rv.date_label, rv.created_at,
		       coalesce(rv.seller_reply,''), rv.seller_reply_at, rv.hidden
		  from reviews.vendor_reviews rv
		  left join directory.stores s on s.id = rv.vendor_id
		 where rv.vendor_id in (select id from directory.stores where seller_id = $1)
		 order by rv.created_at desc
		 limit $2`, sellerID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SellerReview, 0, limit)
	for rows.Next() {
		var (
			sr        SellerReview
			createdAt time.Time
			repliedAt *time.Time
		)
		if err := rows.Scan(&sr.ID, &sr.VendorID, &sr.StoreName, &sr.App, &sr.UserName, &sr.Rating,
			&sr.Comment, &sr.Date, &createdAt, &sr.Reply, &repliedAt, &sr.Hidden); err != nil {
			return nil, err
		}
		sr.CreatedAt = createdAt.UTC().Format(time.RFC3339)
		if repliedAt != nil {
			sr.RepliedAt = repliedAt.UTC().Format(time.RFC3339)
		}
		out = append(out, sr)
	}
	return out, rows.Err()
}

// SetSellerReply writes (or clears) the seller's reply to one of their store reviews. ok=false when
// the review is not on any of the caller's stores.
func (r *Repo) SetSellerReply(ctx context.Context, id, sellerID, reply string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("reviews: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update reviews.vendor_reviews rv
		   set seller_reply = $3,
		       seller_reply_at = case when $3 = '' then null else now() end,
		       updated_at = now()
		 where rv.id = $1
		   and rv.vendor_id in (select id from directory.stores where seller_id = $2)`,
		id, sellerID, reply)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}
