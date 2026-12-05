package sellers

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/faazio/server/gateway/internal/contracts"
)

// Seller "Drain & Purge" deletion.
//
// A Super Admin deleting a seller must not break a customer's paid order, and must not leave a
// half-seller behind. So deletion is two-phase:
//
//  1. DELETE /sellers/{id} immediately hides the seller (stores is_live=false, cart lines dropped)
//     and either purges at once (no live order) or parks the account in `PENDING_DELETION` until
//     its last live order reaches a terminal state.
//  2. The purge hard-deletes catalogue, menus, inventory, ads, stores, KYC and media, detaches the
//     frozen order-line snapshots (`item_removed=true`, product/store ids set null) and the
//     financial ledger rows, and resets the owner account to a plain customer so they can apply
//     through "Sell with us" again from scratch.
//
// `checkout.order_items` keeps name/variant/unit price/qty/image of every past line, so a receipt
// stays complete and readable after the catalogue it came from is gone.

// activeOrderStatuses are the order states that still hold a seller's purge back. Everything else
// (Delivered, Cancelled, RETURNED, REJECTED) is terminal.
var activeOrderStatuses = []string{
	"NEW", "Processing", "ACCEPTED", "PACKED", "Shipped", "OUT_FOR_DELIVERY",
}

// DeletionActiveOrder is one order still in flight for the seller being deleted.
type DeletionActiveOrder struct {
	OrderID     string   `json:"orderId"`
	OrderNumber string   `json:"orderNumber"`
	Status      string   `json:"status"`
	PlacedAt    string   `json:"placedAt,omitempty"`
	Items       []string `json:"items"`
}

// DeletionItemCounts is how many catalogue rows the purge will erase, per vertical.
type DeletionItemCounts struct {
	Mart   int `json:"mart"`
	Food   int `json:"food"`
	Pharma int `json:"pharma"`
	Total  int `json:"total"`
}

// DeletionPreview is the pre-delete report shown in the Super Admin confirmation dialog.
type DeletionPreview struct {
	SellerID             string                `json:"sellerId"`
	ShopName             string                `json:"shopName,omitempty"`
	Status               string                `json:"status"`
	StoreCount           int                   `json:"storeCount"`
	ItemCounts           DeletionItemCounts    `json:"itemCounts"`
	ActiveOrderCount     int                   `json:"activeOrderCount"`
	ActiveOrders         []DeletionActiveOrder `json:"activeOrders"`
	UnsettledPayoutPaisa int64                 `json:"unsettledPayoutPaisa"`
	AdWalletPaisa        int64                 `json:"adWalletPaisa"`
	DeletionRequestedAt  string                `json:"deletionRequestedAt,omitempty"`
}

// DeleteResult is the response of DELETE /sellers/{id}: either queued behind live orders or purged.
type DeleteResult struct {
	Queued  bool            `json:"queued"`
	Purged  bool            `json:"purged"`
	Preview DeletionPreview `json:"preview"`
}

// pgxQuerier is the small query surface shared by the pool and a transaction.
type pgxQuerier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func scalarIDs(ctx context.Context, q pgxQuerier, sql string, args ...any) ([]string, error) {
	rows, err := q.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func sellerStoreIDs(ctx context.Context, q pgxQuerier, sellerID string) ([]string, error) {
	return scalarIDs(ctx, q, `select id from directory.stores where seller_id = $1 order by id`, sellerID)
}

// sellerProductIDs returns every product id sold by the seller's stores, soft-deleted included.
func sellerProductIDs(ctx context.Context, q pgxQuerier, storeIDs []string) ([]string, error) {
	if len(storeIDs) == 0 {
		return nil, nil
	}
	return scalarIDs(ctx, q, `select id from catalog.products where store_id = any($1)`, storeIDs)
}

func sellerVenueIDs(ctx context.Context, q pgxQuerier, sellerID string) ([]string, error) {
	// A dining venue shares its id with its store row (directory.stores.id = directory.dining_venues.id),
	// which is where the seller link lives — dining_venues carries no seller_id of its own.
	return scalarIDs(ctx, q, `
		select v.id from directory.dining_venues v
		  join directory.stores st on st.id = v.id
		 where st.seller_id = $1`, sellerID)
}

// DeletionPreview reports what a delete would purge: live orders, catalogue size, and any money still
// owed to the seller.
func (r *Repo) DeletionPreview(ctx context.Context, sellerID string) (DeletionPreview, bool, error) {
	if r.pool == nil {
		return DeletionPreview{}, false, fmt.Errorf("sellers: database not configured")
	}
	var (
		p           DeletionPreview
		requestedAt *time.Time
	)
	err := r.pool.QueryRow(ctx, `
		select se.seller_id, se.status::text, se.deletion_requested_at,
		       coalesce((select string_agg(st.name, ' · ' order by st.name)
		                   from directory.stores st where st.seller_id = se.seller_id), '')
		  from sellers.sellers se where se.seller_id = $1`, sellerID).
		Scan(&p.SellerID, &p.Status, &requestedAt, &p.ShopName)
	if errors.Is(err, pgx.ErrNoRows) {
		return DeletionPreview{}, false, nil
	}
	if err != nil {
		return DeletionPreview{}, false, err
	}
	if requestedAt != nil {
		p.DeletionRequestedAt = requestedAt.UTC().Format(time.RFC3339)
	}

	stores, err := sellerStoreIDs(ctx, r.pool, sellerID)
	if err != nil {
		return DeletionPreview{}, false, err
	}
	p.StoreCount = len(stores)

	if len(stores) > 0 {
		rows, err := r.pool.Query(ctx, `
			select st.app::text, count(*)
			  from catalog.products p
			  join directory.stores st on st.id = p.store_id
			 where st.id = any($1)
			 group by 1`, stores)
		if err != nil {
			return DeletionPreview{}, false, err
		}
		for rows.Next() {
			var app string
			var n int
			if err := rows.Scan(&app, &n); err != nil {
				rows.Close()
				return DeletionPreview{}, false, err
			}
			switch app {
			case "MART":
				p.ItemCounts.Mart += n
			case "FOOD":
				p.ItemCounts.Food += n
			case "PHARMA":
				p.ItemCounts.Pharma += n
			}
			p.ItemCounts.Total += n
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return DeletionPreview{}, false, err
		}
	}

	// Dining-venue menus are the food catalogue of a venue-backed seller.
	menus, err := scalarIDs(ctx, r.pool, `
		select m.dish_id from directory.menus m
		  join directory.dining_venues v on v.id = m.venue_id
		  join directory.stores st on st.id = v.id
		 where st.seller_id = $1`, sellerID)
	if err != nil {
		return DeletionPreview{}, false, err
	}
	p.ItemCounts.Food += len(menus)
	p.ItemCounts.Total += len(menus)

	orders, err := r.ActiveOrders(ctx, sellerID)
	if err != nil {
		return DeletionPreview{}, false, err
	}
	p.ActiveOrders = orders
	p.ActiveOrderCount = len(orders)

	if err := r.pool.QueryRow(ctx, `
		select coalesce((select sum(l.net_paisa) from payments.settlement_ledger l where l.seller_id = $1),0)
		     - coalesce((select sum(pa.paid_amount_paisa) from payments.payouts pa where pa.seller_id = $1),0)`,
		sellerID).Scan(&p.UnsettledPayoutPaisa); err != nil {
		return DeletionPreview{}, false, err
	}
	if p.UnsettledPayoutPaisa < 0 {
		p.UnsettledPayoutPaisa = 0
	}
	if err := r.pool.QueryRow(ctx,
		`select coalesce((select balance_paisa from ads.wallets where seller_id = $1), 0)`,
		sellerID).Scan(&p.AdWalletPaisa); err != nil {
		return DeletionPreview{}, false, err
	}
	return p, true, nil
}

// ActiveOrders lists the seller's orders that are not yet in a terminal state, with their line names.
func (r *Repo) ActiveOrders(ctx context.Context, sellerID string) ([]DeletionActiveOrder, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select o.order_id, coalesce(o.order_number,''), o.status::text, o.placed_at,
		       coalesce((select string_agg(oi.name || ' x' || oi.qty, ', ' order by oi.line_id)
		                   from checkout.order_items oi
		                   join directory.stores st on st.id = oi.store_id
		                  where oi.order_id = o.order_id and st.seller_id = $1), '')
		  from checkout.orders o
		 where o.status::text = any($2)
		   and exists (select 1
		                 from checkout.order_items oi
		                 join directory.stores st on st.id = oi.store_id
		                where oi.order_id = o.order_id and st.seller_id = $1)
		 order by o.placed_at`, sellerID, activeOrderStatuses)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DeletionActiveOrder{}
	for rows.Next() {
		var (
			o      DeletionActiveOrder
			placed *time.Time
			items  string
		)
		if err := rows.Scan(&o.OrderID, &o.OrderNumber, &o.Status, &placed, &items); err != nil {
			return nil, err
		}
		if placed != nil {
			o.PlacedAt = placed.UTC().Format(time.RFC3339)
		}
		o.Items = splitItems(items)
		out = append(out, o)
	}
	return out, rows.Err()
}

func splitItems(s string) []string {
	out := []string{}
	start := 0
	for i := 0; i <= len(s); i++ {
		if i == len(s) || s[i] == ',' {
			part := s[start:i]
			for len(part) > 0 && part[0] == ' ' {
				part = part[1:]
			}
			if part != "" {
				out = append(out, part)
			}
			start = i + 1
		}
	}
	return out
}

// pruneCartsAndHide removes the seller's lines from every customer cart and takes the seller's
// stores offline. Safe to call repeatedly; the caller decides whether the seller is queued or purged.
func (r *Repo) pruneCartsAndHide(ctx context.Context, tx pgx.Tx, storeIDs, productIDs []string) error {
	if len(storeIDs) > 0 {
		if _, err := tx.Exec(ctx,
			`update directory.stores set is_live = false, updated_at = now() where id = any($1)`,
			storeIDs); err != nil {
			return err
		}
	}
	if len(productIDs) == 0 {
		return nil
	}
	// inventory.carts.items is a JSON array of {productId, qty, ...}; drop the seller's lines.
	_, err := tx.Exec(ctx, `
		update inventory.carts c
		   set items = coalesce((
		         select jsonb_agg(e)
		           from jsonb_array_elements(c.items) e
		          where not (e->>'productId' = any($1))
		       ), '[]'::jsonb),
		       updated_at = now()
		 where exists (
		         select 1 from jsonb_array_elements(c.items) e
		          where e->>'productId' = any($1)
		       )`, productIDs)
	return err
}

// QueueDeletion takes the seller offline immediately and parks them in PENDING_DELETION until their
// last live order finishes. Returns the seller's refreshed state.
func (r *Repo) QueueDeletion(ctx context.Context, sellerID, actorID string) (Seller, error) {
	if r.pool == nil {
		return Seller{}, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	storeIDs, err := sellerStoreIDs(ctx, tx, sellerID)
	if err != nil {
		return Seller{}, err
	}
	productIDs, err := sellerProductIDs(ctx, tx, storeIDs)
	if err != nil {
		return Seller{}, err
	}
	if err := r.pruneCartsAndHide(ctx, tx, storeIDs, productIDs); err != nil {
		return Seller{}, err
	}
	if _, err := tx.Exec(ctx, `
		update sellers.sellers
		   set status = 'PENDING_DELETION',
		       deletion_requested_at = now(),
		       deletion_requested_by = nullif($2,''),
		       updated_at = now()
		 where seller_id = $1`, sellerID, actorID); err != nil {
		return Seller{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, err
	}
	s, ok, err := r.ByID(ctx, sellerID)
	if err != nil {
		return Seller{}, err
	}
	if !ok {
		return Seller{}, fmt.Errorf("sellers: seller disappeared while queueing")
	}
	return s, nil
}

// errNotQueued reports a cancel-deletion request for a seller that is not waiting for the drain.
var errNotQueued = errors.New("sellers: seller is not pending deletion")

// CancelDeletion restores a queued seller to ACTIVE (or SUSPENDED), bringing their stores back.
// Returns ok=false when the seller does not exist.
func (r *Repo) CancelDeletion(ctx context.Context, sellerID, restoreTo string) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	if restoreTo != "ACTIVE" && restoreTo != "SUSPENDED" {
		restoreTo = "ACTIVE"
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var current string
	err = tx.QueryRow(ctx, `select status::text from sellers.sellers where seller_id = $1 for update`, sellerID).Scan(&current)
	if errors.Is(err, pgx.ErrNoRows) {
		return Seller{}, false, nil
	}
	if err != nil {
		return Seller{}, false, err
	}
	if current != "PENDING_DELETION" {
		return Seller{}, false, errNotQueued
	}
	if _, err := tx.Exec(ctx, `
		update sellers.sellers
		   set status = $2,
		       deletion_requested_at = null,
		       deletion_requested_by = null,
		       updated_at = now()
		 where seller_id = $1`, sellerID, restoreTo); err != nil {
		return Seller{}, false, err
	}
	// The stores went dark the moment the delete was requested; bring them back with the seller.
	if restoreTo == "ACTIVE" {
		if _, err := tx.Exec(ctx, `
			update directory.stores set is_live = true, updated_at = now()
			 where seller_id = $1 and approval_status = 'ACTIVE'`, sellerID); err != nil {
			return Seller{}, false, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, false, err
	}
	s, ok, err := r.ByID(ctx, sellerID)
	return s, ok, err
}

// PurgeCompletely hard-deletes everything the seller owns in one transaction and resets the owner
// account to a plain customer. It is idempotent: a seller that is already gone is a no-op.
//
// Money and receipts survive: `checkout.order_items` lines are marked removed and detached (their
// name/variant/price/image are frozen at placement), and payout/settlement/ad-ledger rows lose only
// their seller_id. The customer's own login, addresses and order history are untouched.
func (r *Repo) PurgeCompletely(ctx context.Context, sellerID string) error {
	if r.pool == nil {
		return fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var userID, phone, email string
	err = tx.QueryRow(ctx, `
		select coalesce(user_id,''), coalesce(phone,''), coalesce(contact_email,'')
		  from sellers.sellers where seller_id = $1 for update`, sellerID).
		Scan(&userID, &phone, &email)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}

	storeIDs, err := sellerStoreIDs(ctx, tx, sellerID)
	if err != nil {
		return err
	}
	productIDs, err := sellerProductIDs(ctx, tx, storeIDs)
	if err != nil {
		return err
	}
	venueIDs, err := sellerVenueIDs(ctx, tx, sellerID)
	if err != nil {
		return err
	}

	// 1) Receipts: freeze the last missing image, then mark every affected line removed and detach it.
	if err := freezeOrderLines(ctx, tx, storeIDs, productIDs); err != nil {
		return err
	}

	// 2) Carts + storefront visibility (also covers a seller purged straight from ACTIVE).
	if err := r.pruneCartsAndHide(ctx, tx, storeIDs, productIDs); err != nil {
		return err
	}

	// 3) Stock and pickup points. Stock is keyed by product id and check out with it; a reservation
	// hold is a row inside the checkout transaction, so no standalone table has to be cleared here.
	if len(productIDs) > 0 {
		if _, err := tx.Exec(ctx, `delete from inventory.stock where product_id = any($1)`, productIDs); err != nil {
			return err
		}
	}
	if len(storeIDs) > 0 {
		if _, err := tx.Exec(ctx, `delete from inventory.pickup_points where store_id = any($1)`, storeIDs); err != nil {
			return err
		}
	}

	// 4) Ads: the seller's campaigns/orders/clicks/wallet go; the money ledger keeps its trail.
	if err := purgeAds(ctx, tx, sellerID); err != nil {
		return err
	}

	// 5) Media: queue the R2 objects, then drop the asset rows (no FK ties them to the catalogue).
	if err := queueMediaPurge(ctx, tx, sellerID, storeIDs, productIDs, venueIDs); err != nil {
		return err
	}

	// 6) Menus, add-ons, dining venues.
	if len(venueIDs) > 0 {
		for _, q := range []string{
			`delete from directory.menus where venue_id = any($1)`,
			`delete from directory.addons where venue_id = any($1)`,
			`delete from directory.dining_venues where id = any($1)`,
		} {
			if _, err := tx.Exec(ctx, q, venueIDs); err != nil {
				return err
			}
		}
	}
	if len(storeIDs) > 0 {
		for _, q := range []string{
			`delete from directory.product_addon_links where venue_id = any($1)`,
			`delete from directory.menu_addon_links where venue_id = any($1)`,
		} {
			if _, err := tx.Exec(ctx, q, storeIDs); err != nil {
				return err
			}
		}
	}

	// 7) Catalogue.
	if len(productIDs) > 0 {
		for _, q := range []string{
			`delete from promo.festival_optins where product_id = any($1)`,
			`delete from ads.ad_clicks where product_id = any($1)`,
			`delete from catalog.product_views where product_id = any($1)`,
			`delete from catalog.products where id = any($1)`,
		} {
			if _, err := tx.Exec(ctx, q, productIDs); err != nil {
				return err
			}
		}
	}
	if _, err := tx.Exec(ctx, `delete from catalog.product_views where seller_id = $1`, sellerID); err != nil {
		return err
	}

	// 8) Stores.
	if len(storeIDs) > 0 {
		for _, q := range []string{
			`delete from sellers.document_requests where store_id = any($1)`,
			`delete from directory.stores where id = any($1)`,
		} {
			if _, err := tx.Exec(ctx, q, storeIDs); err != nil {
				return err
			}
		}
	}

	// 9) The owner account: kill the seller console logins, revoke their sessions, drop the draft.
	if err := resetOwnerAccount(ctx, tx, sellerID, userID, phone, email); err != nil {
		return err
	}

	// 10) The account row itself plus any orphaned row for the same identity, so a fresh application
	// through "Sell with us" is a first-time registration.
	if _, err := tx.Exec(ctx, `
		delete from sellers.sellers se
		 where se.seller_id = $1
		    or ((($2 <> '' and se.user_id = $2)
		      or ($3 <> '' and se.phone = $3)
		      or ($4 <> '' and lower(coalesce(se.contact_email,'')) = lower($4)))
		     and not exists (select 1 from directory.stores s where s.seller_id = se.seller_id))`,
		sellerID, userID, phone, email); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `delete from sellers.drafts where lower(coalesce(contact_phone,'')) = lower(nullif($1,''))`, phone); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// freezeOrderLines marks the seller's past order lines removed and detaches their catalogue links.
// The line's own name/variant/qty/unit price/image stay, which is what the receipt renders.
func freezeOrderLines(ctx context.Context, tx pgx.Tx, storeIDs, productIDs []string) error {
	if len(storeIDs) == 0 && len(productIDs) == 0 {
		return nil
	}
	if _, err := tx.Exec(ctx, `
		update checkout.order_items oi
		   set image_url = coalesce(nullif(oi.image_url,''), nullif(p.image_url,''), nullif(p.emoji,''), '')
		  from catalog.products p
		 where p.id = oi.product_id
		   and oi.image_url = ''
		   and (oi.store_id = any($1) or oi.product_id = any($2))`, storeIDs, productIDs); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `
		update checkout.order_items
		   set item_removed = true,
		       product_id = null,
		       store_id = null
		 where store_id = any($1) or product_id = any($2)`, storeIDs, productIDs)
	return err
}

func purgeAds(ctx context.Context, tx pgx.Tx, sellerID string) error {
	for _, q := range []string{
		`delete from ads.ad_clicks
		  where slot_id in (select slot_id from ads.sponsored_slots where seller_id = $1)
		     or order_id in (select order_id from ads.ad_orders where seller_id = $1)`,
		`delete from ads.ad_order_items where seller_id = $1`,
		`delete from ads.ad_orders where seller_id = $1`,
		`delete from ads.sponsored_slots where seller_id = $1`,
		`delete from ads.campaigns where seller_id = $1`,
		`delete from ads.wallets where seller_id = $1`,
	} {
		if _, err := tx.Exec(ctx, q, sellerID); err != nil {
			return err
		}
	}
	return nil
}

// queueMediaPurge moves the seller's R2 object keys into media.purge_queue (drained by the media
// sweeper) and deletes the asset rows. The transaction never talks to R2 itself.
func queueMediaPurge(ctx context.Context, tx pgx.Tx, sellerID string, storeIDs, productIDs, venueIDs []string) error {
	rows, err := tx.Query(ctx, `
		select id, coalesce(bucket,''), coalesce(r2_key,'')
		  from media.assets
		 where (owner_type = 'KYC' and owner_id = $1)
		    or (owner_type = 'SHOP' and owner_id = any($2))
		    or (owner_type = 'PRODUCT' and owner_id = any($3))
		    or id in (select image_asset_id from directory.menus
		               where coalesce(image_asset_id,'') <> '' and venue_id = any($4))`,
		sellerID, storeIDs, productIDs, venueIDs)
	if err != nil {
		return err
	}
	type asset struct{ id, bucket, key string }
	var assets []asset
	for rows.Next() {
		var a asset
		if err := rows.Scan(&a.id, &a.bucket, &a.key); err != nil {
			rows.Close()
			return err
		}
		assets = append(assets, a)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	ids := make([]string, 0, len(assets))
	for _, a := range assets {
		ids = append(ids, a.id)
		if a.key == "" {
			continue
		}
		if _, err := tx.Exec(ctx, `
			insert into media.purge_queue (bucket, object_key, reason)
			values ($1, $2, 'seller-purge')
			on conflict (bucket, object_key) do nothing`, a.bucket, a.key); err != nil {
			return err
		}
	}
	if len(ids) > 0 {
		if _, err := tx.Exec(ctx, `delete from media.assets where id = any($1)`, ids); err != nil {
			return err
		}
	}
	return nil
}

// resetOwnerAccount removes the seller console entitlement: sessions revoked, portal logins deleted,
// onboarding draft cleared. The person keeps their customer login, addresses and order history.
func resetOwnerAccount(ctx context.Context, tx pgx.Tx, sellerID, userID, phone, email string) error {
	if _, err := tx.Exec(ctx, `
		update admins.portal_sessions ps
		   set revoked_at = now()
		 where ps.user_id in (
		         select pu.user_id from admins.portal_users pu
		          where pu.seller_id = $1
		             or (pu.role = 'SELLER' and coalesce(pu.seller_id,'') = '' and $2 <> ''
                 and lower(pu.email) = lower($2)))
		   and ps.revoked_at is null`, sellerID, email); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		delete from admins.portal_users
		 where seller_id = $1
		    or (role = 'SELLER' and coalesce(seller_id,'') = '' and $2 <> ''
        and lower(email) = lower($2))`, sellerID, email); err != nil {
		return err
	}
	if userID != "" {
		if _, err := tx.Exec(ctx, `delete from sellers.drafts where user_id = $1`, userID); err != nil {
			return err
		}
	}
	if phone != "" {
		if _, err := tx.Exec(ctx, `delete from sellers.drafts where contact_phone = $1`, phone); err != nil {
			return err
		}
	}
	return nil
}

// DrainPurgeQueue purges every seller a terminal order queued, once their last live order is done.
// Called right after an order reaches a terminal state and by the deletion worker, so a drop that
// finishes during a deploy is still swept up.
func (r *Repo) DrainPurgeQueue(ctx context.Context) (int, error) {
	if r.pool == nil {
		return 0, fmt.Errorf("sellers: database not configured")
	}
	ids, err := scalarIDs(ctx, r.pool, `
		select q.seller_id
		  from sellers.purge_queue q
		  join sellers.sellers se on se.seller_id = q.seller_id
		 where se.status = 'PENDING_DELETION'
		   and not exists (
		         select 1
		           from checkout.orders o
		           join checkout.order_items oi on oi.order_id = o.order_id
		           join directory.stores st on st.id = oi.store_id
		          where st.seller_id = q.seller_id
		            and o.status::text = any($1)
		       )`, activeOrderStatuses)
	if err != nil {
		return 0, err
	}
	purged := 0
	for _, id := range ids {
		if err := r.PurgeCompletely(ctx, id); err != nil {
			return purged, err
		}
		purged++
	}
	// Queue rows whose seller vanished (cancelled, purged elsewhere) must not linger.
	if _, err := r.pool.Exec(ctx, `
		delete from sellers.purge_queue q
		 where not exists (select 1 from sellers.sellers se where se.seller_id = q.seller_id)`); err != nil {
		return purged, err
	}
	return purged, nil
}

// DrainPendingDeletions retries every seller already parked in PENDING_DELETION whose live orders are
// all finished. The worker runs this so a missing terminal-order event cannot strand an account.
func (r *Repo) DrainPendingDeletions(ctx context.Context) (int, error) {
	if r.pool == nil {
		return 0, fmt.Errorf("sellers: database not configured")
	}
	ids, err := scalarIDs(ctx, r.pool, `
		select se.seller_id
		  from sellers.sellers se
		 where se.status = 'PENDING_DELETION'
		   and not exists (
		         select 1
		           from checkout.orders o
		           join checkout.order_items oi on oi.order_id = o.order_id
		           join directory.stores st on st.id = oi.store_id
		          where st.seller_id = se.seller_id
		            and o.status::text = any($1)
		       )`, activeOrderStatuses)
	if err != nil {
		return 0, err
	}
	purged := 0
	for _, id := range ids {
		if err := r.PurgeCompletely(ctx, id); err != nil {
			return purged, err
		}
		purged++
	}
	return purged, nil
}

// SellerAcceptsOrders reports whether a seller may take new orders/cart lines right now. It is the
// gate POST /orders and POST /cart/items consult: a queued-for-deletion seller cannot sell.
func SellerAcceptsOrders(ctx context.Context, q pgxQuerier, sellerID string) (bool, error) {
	var ok bool
	err := q.QueryRow(ctx, `
		select not exists (
		         select 1 from sellers.sellers se
		          where se.seller_id = $1 and se.status = 'PENDING_DELETION')`, sellerID).Scan(&ok)
	return ok, err
}

// ensure contracts is referenced (the sentinel lives in contracts so checkout can match it).
var _ = contracts.ErrSellerDeleting
