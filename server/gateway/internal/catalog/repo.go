// Package catalog serves the catalog context (product detail + batch joins).
// Future service: Go + Postgres/CockroachDB (monolith-breakdown §1).
package catalog

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/faazio/server/gateway/internal/platform/r2"
	"github.com/faazio/server/gateway/internal/platform/storehours"
	"github.com/faazio/server/gateway/internal/translit"
	"github.com/jackc/pgx/v5"
)

// Repo reads catalog.products joined with inventory.stock.
type Repo struct {
	pool *db.Pool
	// cdnBase is the media CDN origin (e.g. https://img.faazio.com). When set, a product's image_key is
	// resolved to its CDN URL on read; empty means media is disabled and image_url is the source.
	cdnBase string
}

// New returns a catalog repo. cdnBase is optional (media CDN origin) and keeps existing call sites valid.
func New(pool *db.Pool, cdnBase ...string) *Repo {
	r := &Repo{pool: pool}
	if len(cdnBase) > 0 {
		r.cdnBase = strings.TrimRight(cdnBase[0], "/")
	}
	return r
}

const productSelect = `
select p.id, p.app::text, p.category, p.name, p.search_tokens,
       p.price_paisa, p.rating, p.reviews_count,
       p.emoji, p.image_url, p.image_key, p.desc_text, p.badge,
       case when coalesce(d.show_seller_name, true) then coalesce(nullif(p.shop,''), d.name, '') else 'Faazio store' end,
       coalesce(p.store_id,''),
       p.unit, p.attributes,
       (coalesce(p.in_stock, true) and s.available and (s.expiry_date is null or s.expiry_date >= current_date)) as available, coalesce(p.in_stock, true) as in_stock, s.price_paisa, s.eta, s.is_prescription,
       coalesce(s.batch_no, ''), s.expiry_date,
       null::float8 as distance_km, coalesce(p.name_ta, ''), coalesce(p.desc_text_ta, ''),
       p.mrp_paisa, coalesce(p.pack_type,''), p.net_qty, coalesce(p.net_unit,''),
        p.gallery_keys, p.is_prescription, coalesce(p.variant_group_id,''), coalesce(p.variant_order, 0),
        coalesce(d.open_time, ''), coalesce(d.close_time, ''), coalesce(p.availability_slots, '[]'::jsonb), coalesce(p.timing_only_mode, false),
       exists (select 1 from catalog.products v
                where v.variant_group_id = p.variant_group_id
                  and v.id <> p.id
                  and v.store_id = p.store_id
                  and v.status = 'ACTIVE' and v.deleted_at is null
                  and not v.admin_locked_disabled) as has_variants,
       coalesce(p.taxonomy_category_id, ''), coalesce(tp.id, ''),
       coalesce(d.manual_closed, false), d.rush_until, coalesce(d.is_live, false), coalesce(d.approval_status::text, ''),
       d.paused_until, d.open_override_until
 from catalog.products p
 left join inventory.stock s on s.product_id = p.id
 left join directory.stores d on d.id = p.store_id
 left join taxonomy.categories tc on tc.id = p.taxonomy_category_id
 left join taxonomy.categories tp on tp.id = tc.parent_id`

// productListSelect is the slim projection for list/search/batch reads. It never fetches the
// TOAST-able desc_text / attributes columns (constant placeholders keep the scan shape identical),
// so search/list stop paying their bytes on the wire and in the Valkey value. Product detail
// (ByID) keeps the full productSelect. name_ta is small and shown on every card, so it stays real;
// desc_text_ta is only painted on the detail screen and follows the same placeholder rule.
const productListSelect = `
select p.id, p.app::text, p.category, p.name, p.search_tokens,
       p.price_paisa, p.rating, p.reviews_count,
       p.emoji, p.image_url, p.image_key, ''::text as desc_text, p.badge,
       case when coalesce(d.show_seller_name, true) then coalesce(d.name, '') else 'Faazio store' end,
       coalesce(p.store_id,''), p.unit, null::jsonb as attributes,
       (coalesce(p.in_stock, true) and s.available and (s.expiry_date is null or s.expiry_date >= current_date)) as available, coalesce(p.in_stock, true) as in_stock, s.price_paisa, s.eta, s.is_prescription,
       coalesce(s.batch_no, ''), s.expiry_date,
       null::float8 as distance_km, coalesce(p.name_ta, ''), ''::text as desc_text_ta,
       p.mrp_paisa, coalesce(p.pack_type,''), p.net_qty, coalesce(p.net_unit,''),
       null::text[] as gallery_keys, p.is_prescription, coalesce(p.variant_group_id,''), coalesce(p.variant_order, 0),
       coalesce(d.open_time, ''), coalesce(d.close_time, ''), coalesce(p.availability_slots, '[]'::jsonb), coalesce(p.timing_only_mode, false),
       exists (select 1 from catalog.products v
                where v.variant_group_id = p.variant_group_id
                  and v.id <> p.id
                  and v.store_id = p.store_id
                  and v.status = 'ACTIVE' and v.deleted_at is null
                  and not v.admin_locked_disabled) as has_variants,
       coalesce(p.taxonomy_category_id, ''), coalesce(tp.id, ''),
       coalesce(d.manual_closed, false), d.rush_until, coalesce(d.is_live, false), coalesce(d.approval_status::text, ''),
       d.paused_until, d.open_override_until
 from catalog.products p
 left join inventory.stock s on s.product_id = p.id
 left join directory.stores d on d.id = p.store_id
 left join taxonomy.categories tc on tc.id = p.taxonomy_category_id
 left join taxonomy.categories tp on tp.id = tc.parent_id`

// ByID returns one ACTIVE product with stock. This is the public detail read (GET /product/{id}, and
// the ProductReader the SDUI/reco feeds compile through), so it must not surface a DRAFT,
// PENDING_REVIEW, REJECTED or DELISTED row: ids are low-entropy and guessable, and the result is
// cached for TTLProduct. An unapproved listing has to be invisible until an admin approves it.
// The shop must also be online and approved (0201): a listing that is still ACTIVE while its shop is
// suspended is not for sale, so its detail page 404s like the rest of the catalogue.
func (r *Repo) ByID(ctx context.Context, id string) (contracts.Product, bool, error) {
	if r.pool == nil {
		return contracts.Product{}, false, fmt.Errorf("catalog: database not configured")
	}
	rows, err := r.pool.Query(ctx, productSelect+` where p.id = $1 and p.status = 'ACTIVE' and p.deleted_at is null
		  and not p.admin_locked_disabled
		  and d.is_live and d.approval_status = 'ACTIVE'`, id)
	if err != nil {
		return contracts.Product{}, false, err
	}
	defer rows.Close()
	products, err := scanProducts(rows, r.cdnBase)
	if err != nil {
		return contracts.Product{}, false, err
	}
	if len(products) == 0 {
		return contracts.Product{}, false, nil
	}
	p := products[0]
	if p.VariantGroupID != "" {
		if siblings, err := r.VariantSiblings(ctx, p.VariantGroupID); err == nil && len(siblings) > 1 {
			p.Variants = siblings
		}
	}
	// The five-language copy rides on the detail read only: the list and search projections stay
	// slim, and the PDP shows the language the shopper picked (`kn` / `hi` / `ml` as well as `ta`).
	translations, err := r.productTranslations(ctx, p.ID)
	if err != nil {
		return contracts.Product{}, false, err
	}
	p.Translations = translations
	return p, true, nil
}

// productTranslations reads one row's authored language map (`ta` / `kn` / `hi` / `ml`, 0214). A
// second tiny read keeps every list/search scan and its column count exactly as they were, so only
// the detail read pays the jsonb. An empty map means "not translated yet": the app falls back to the
// legacy `name_ta`/`desc_text_ta` columns and then to English.
func (r *Repo) productTranslations(ctx context.Context, id string) (map[string]map[string]string, error) {
	var raw []byte
	if err := r.pool.QueryRow(ctx,
		`select coalesce(translations, '{}'::jsonb) from catalog.products where id = $1`, id).Scan(&raw); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	out := map[string]map[string]string{}
	if len(raw) == 0 {
		return out, nil
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// Nearby returns ACTIVE products sold by live stores within radiusKm of (lat, lng), nearest first.
// The bounding box prunes with the store geo index; Haversine orders the survivors.
func (r *Repo) Nearby(ctx context.Context, app, district string, lat, lng, radiusKm float64, limit int) ([]contracts.Product, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	if limit <= 0 || limit > 100 {
		limit = 40
	}
	if radiusKm <= 0 || radiusKm > 100 {
		radiusKm = 25
	}
	latDelta := radiusKm / 111.32
	cosLat := math.Cos(lat * math.Pi / 180)
	if cosLat < 0.01 {
		cosLat = 0.01
	}
	lngDelta := radiusKm / (111.32 * cosLat)
	rows, err := r.pool.Query(ctx, `
		select p.id, p.app::text, p.category, p.name, p.search_tokens,
		       p.price_paisa, p.rating, p.reviews_count,
		       p.emoji, p.image_url, p.image_key, ''::text as desc_text, p.badge,
		       case when coalesce(d.show_seller_name, true) then coalesce(d.name, '') else 'Faazio store' end,
		       coalesce(p.store_id,''), p.unit, null::jsonb as attributes,
		       (coalesce(p.in_stock, true) and s.available and (s.expiry_date is null or s.expiry_date >= current_date)) as available, coalesce(p.in_stock, true) as in_stock, s.price_paisa, s.eta, s.is_prescription,
		       coalesce(s.batch_no, ''), s.expiry_date,
		       (6371.0088 * acos(least(1, greatest(-1,
		           sin(radians($1)) * sin(radians(d.latitude)) +
		           cos(radians($1)) * cos(radians(d.latitude)) * cos(radians(d.longitude) - radians($2))
		       )))) as distance_km, coalesce(p.name_ta, ''), ''::text as desc_text_ta,
		       p.mrp_paisa, coalesce(p.pack_type,''), p.net_qty, coalesce(p.net_unit,''),
		       null::text[] as gallery_keys, p.is_prescription, coalesce(p.variant_group_id,''), coalesce(p.variant_order, 0),
       coalesce(d.open_time, ''), coalesce(d.close_time, ''), coalesce(p.availability_slots, '[]'::jsonb), coalesce(p.timing_only_mode, false),
       exists (select 1 from catalog.products v
                where v.variant_group_id = p.variant_group_id
                  and v.id <> p.id
                  and v.store_id = p.store_id
                  and v.status = 'ACTIVE' and v.deleted_at is null
                  and not v.admin_locked_disabled) as has_variants,
       coalesce(p.taxonomy_category_id, ''), coalesce(tp.id, ''),
       coalesce(d.manual_closed, false), d.rush_until, coalesce(d.is_live, false), coalesce(d.approval_status::text, ''),
       d.paused_until, d.open_override_until
		from catalog.products p
		left join inventory.stock s on s.product_id = p.id
		join directory.stores d on d.id = p.store_id
		left join taxonomy.categories tc on tc.id = p.taxonomy_category_id
		left join taxonomy.categories tp on tp.id = tc.parent_id
		where p.status = 'ACTIVE'
		  and p.deleted_at is null
		  and not p.admin_locked_disabled
		  and d.is_live
		  and d.approval_status = 'ACTIVE'
		  and d.latitude is not null and d.longitude is not null
		  and d.latitude between $3 and $4
		  and d.longitude between $5 and $6
		  and ($7 = '' or p.app::text = $7)
		  and ($9 = '' or d.district_code = $9)
		order by distance_km asc, p.rating desc, p.id asc
		limit $8`,
		lat, lng, lat-latDelta, lat+latDelta, lng-lngDelta, lng+lngDelta, app, limit, district)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	products, err := scanProducts(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	// Same fold as ByStorePage/Search: a multi-pack listing is one card (its primary pack) with
	// HasVariants, so a rail never repeats one product once per size.
	return contracts.CollapseVariants(products), nil
}

// StorePin returns a store's geo pin (for flushing the geo:nearby:products tiles on catalog
// writes). Zero values mean the store has no pin — nothing to flush.
func (r *Repo) StorePin(ctx context.Context, storeID string) (float64, float64, error) {
	if r.pool == nil {
		return 0, 0, fmt.Errorf("catalog: database not configured")
	}
	var lat, lng float64
	err := r.pool.QueryRow(ctx,
		`select coalesce(latitude,0), coalesce(longitude,0) from directory.stores where id = $1`,
		storeID).Scan(&lat, &lng)
	if err != nil {
		return 0, 0, err
	}
	return lat, lng, nil
}

// ByIDs returns ACTIVE products for the given ids (stable input order preserved by app). Mirrors
// ByID: this backs the public POST /products/batch (favourites, Pharma grid, SDUI campaigns, reco),
// so a non-ACTIVE or deleted row must be dropped rather than served.
func (r *Repo) ByIDs(ctx context.Context, ids []string) ([]contracts.Product, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	if len(ids) == 0 {
		return []contracts.Product{}, nil
	}
	rows, err := r.pool.Query(ctx, productListSelect+` where p.id = any($1) and p.status = 'ACTIVE' and p.deleted_at is null
		  and not p.admin_locked_disabled
		  and d.is_live and d.approval_status = 'ACTIVE'`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	products, err := scanProducts(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	// Re-order to the requested id sequence.
	byID := make(map[string]contracts.Product, len(products))
	for _, p := range products {
		byID[p.ID] = p
	}
	out := make([]contracts.Product, 0, len(ids))
	for _, id := range ids {
		if p, ok := byID[id]; ok {
			out = append(out, p)
		}
	}
	// One card per variant group: two requested ids of one group fold to its primary pack.
	return contracts.CollapseVariants(out), nil
}

// ByIDsScoped is ByIDs restricted to the shopper's district (directory.stores.district_code). An
// empty district keeps the nationwide read, so a shopper whose address has not resolved yet still
// sees a Home rail instead of an empty one. Pinned but cross-district ids simply drop out.
func (r *Repo) ByIDsScoped(ctx context.Context, ids []string, district string) ([]contracts.Product, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	if len(ids) == 0 {
		return []contracts.Product{}, nil
	}
	rows, err := r.pool.Query(ctx, productListSelect+`
		where p.id = any($1)
		  and p.status = 'ACTIVE'
		  and p.deleted_at is null
		  and not p.admin_locked_disabled
		  and d.is_live and d.approval_status = 'ACTIVE'
		  and ($2 = '' or d.district_code = $2)`, ids, district)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	products, err := scanProducts(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	// Re-order to the requested id sequence (the admin's pin order wins over approval order).
	byID := make(map[string]contracts.Product, len(products))
	for _, p := range products {
		byID[p.ID] = p
	}
	out := make([]contracts.Product, 0, len(ids))
	for _, id := range ids {
		if p, ok := byID[id]; ok {
			out = append(out, p)
		}
	}
	// Same fold as ByIDs: a group contributes exactly one card, at its first requested position.
	return contracts.CollapseVariants(out), nil
}

// NewestApproved lists the newest ACTIVE products of one app in the shopper's district — the
// auto-fill source for every product rail. Approval time leads (a resubmitted listing re-enters at
// the top), created_at breaks ties for rows approved in the same pass, id keeps it deterministic.
// taxonomyCategoryIDs, when non-empty, restricts the read to those taxonomy.categories rows and their
// subtree: the product row carries the leaf, so a picked root category matches every child leaf of it
// exactly as BrowseByCategory already does. An empty app means every active sub-app, which is how a
// rail authored on Main Home merchandises across MART/FOOD/PHARMA. Empty district (or PAN_INDIA) is
// the nationwide newest set. The shop's IST hours do NOT filter the pool: a rail keeps the rows it
// would show once the shop opens (the row carries `open_time`/`close_time`, so the phone greys a shut
// shop's card and disables its Add) instead of emptying outside 09:00–21:00.
func (r *Repo) NewestApproved(ctx context.Context, app, district string, taxonomyCategoryIDs []string, limit int) ([]contracts.Product, error) {
	return r.newestActive(ctx, app, district, taxonomyCategoryIDs, limit, false)
}

// NewestDiscounted is NewestApproved for rows priced below their MRP (mrp_paisa > effective price),
// the auto-fill source for "Deals of the Day".
func (r *Repo) NewestDiscounted(ctx context.Context, app, district string, taxonomyCategoryIDs []string, limit int) ([]contracts.Product, error) {
	return r.newestActive(ctx, app, district, taxonomyCategoryIDs, limit, true)
}

func (r *Repo) newestActive(ctx context.Context, app, district string, taxonomyCategoryIDs []string, limit int, discountedOnly bool) ([]contracts.Product, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	if limit <= 0 || limit > 60 {
		limit = 20
	}
	if len(taxonomyCategoryIDs) == 0 {
		taxonomyCategoryIDs = nil
	}
	// PAN_INDIA and an unresolved district both mean "nationwide": matching either one against
	// `d.district_code` would drop every live store instead of scoping the read.
	district = contracts.CanonicalDistrict(district)
	rows, err := r.pool.Query(ctx, productListSelect+`
		where p.status = 'ACTIVE'
		  and p.deleted_at is null
		  and not p.admin_locked_disabled
		  and d.is_live and d.approval_status = 'ACTIVE'
		  and ($1::text = '' or p.app::text = $1)
		  and ($2 = '' or d.district_code = $2)
		  and (not $3::bool or p.mrp_paisa > coalesce(s.price_paisa, p.price_paisa))
		  -- A picked root category matches its whole subtree: the row carries the leaf, so the
		  -- parent leaf of the picked id fills the rail instead of returning 0 rows.
		  and ($4::text[] is null or p.taxonomy_category_id = any($4::text[])
		       or tc.parent_id = any($4::text[]))
		  -- Deliberately NOT dayparted by the shop's IST hours: the rail keeps the rows it would
		  -- show once the shop opens, and the phone greys a shut shop's card (and keeps its Add as a
		  -- black, disabled pill) from the open_time / close_time mirrored on the row. Filtering
		  -- here emptied every auto rail outside 09:00–21:00, and a rail authored hideWhenEmpty
		  -- then dropped out of the saved Home feed.
		order by coalesce(p.in_stock, true) desc, p.approved_at desc nulls last, p.created_at desc, p.id asc
		limit $5`, app, district, discountedOnly, taxonomyCategoryIDs, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	products, err := scanProducts(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	// Auto-fill rails draw from this pool, so the fold happens at the read: a rail filled from
	// "newest" never spends two of its slots on the same product's packs.
	return contracts.CollapseVariants(products), nil
}

// using keyset pagination. The query fetches limit+1 rows so the caller can tell whether another page
// exists. Only ACTIVE rows of a live store surface, so a delisted/pending product — or the catalog of
// a shop that has gone offline — never reaches a shopper.
func (r *Repo) ByStorePage(ctx context.Context, storeID string, limit int, cursorRating float64, cursorID string, hasCursor bool) ([]contracts.Product, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	rows, err := r.pool.Query(ctx, productListSelect+`
		where p.store_id = $1
		  and p.status = 'ACTIVE'
		  and p.deleted_at is null
		  and not p.admin_locked_disabled
		  and exists (select 1 from directory.stores d
		               where d.id = p.store_id and d.is_live and d.approval_status = 'ACTIVE')
		  -- One card per product: a multi-pack listing shows its primary pack (lowest variant_order)
		  -- and carries the rest in variants[] for the "Choose an option" sheet. Filtering in SQL
		  -- rather than collapsing the page keeps the keyset cursor exact across pages.
		  and (p.variant_group_id is null or p.id = (
		        select v.id
		          from catalog.products v
		         where v.variant_group_id = p.variant_group_id
		           and v.store_id = p.store_id
		           and v.deleted_at is null
		           and v.status = 'ACTIVE'
		           and not v.admin_locked_disabled
		         order by coalesce(v.variant_order, 0) asc, v.id asc
		         limit 1))
		  and (not $2::bool or p.rating < $3::float8 or (p.rating = $3::float8 and p.id > $4))
		order by p.rating desc, p.id asc
		limit $5`, storeID, hasCursor, cursorRating, cursorID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	products, err := scanProducts(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	// Safety net for a legacy group whose rows slipped through the primary-pack filter.
	return contracts.CollapseVariants(products), nil
}

// Search runs the Postgres FTS query (tsvector + pg_trgm), optionally app- and district-scoped.
func (r *Repo) Search(ctx context.Context, q, app, district string, limit int) ([]contracts.Product, error) {
	return r.SearchScoped(ctx, q, app, district, limit)
}

// SearchScoped is Search with an explicit app filter. Only ACTIVE rows surface (mirroring Nearby and
// ByStorePage) so a PENDING_REVIEW/DRAFT/REJECTED/DELISTED listing never leaks into shopper search or
// the category drill-in before an admin approves it.
func (r *Repo) SearchScoped(ctx context.Context, q, app, district string, limit int) ([]contracts.Product, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	if limit <= 0 || limit > 100 {
		limit = 40
	}
	var (
		rows pgx.Rows
		err  error
	)
	// Multi-pack siblings collapse to one card (primary pack) instead of repeating the product per size,
	// so the read over-fetches and cuts back to limit — same rule as BrowseByCategory and Nearby.
	fetch := limit * 3
	if q == "" {
		rows, err = r.pool.Query(ctx, productListSelect+
			` where p.deleted_at is null and p.status = 'ACTIVE' and not p.admin_locked_disabled
			    and ($1 = '' or p.app::text = $1)
			    and d.is_live and d.approval_status = 'ACTIVE'
			    and ($3 = '' or d.district_code = $3)
			  order by p.created_at desc, p.id desc limit $2`, app, fetch, district)
	} else {
		// FTS only: the pg_trgm `%` fallback was dropped with products_name_trgm_idx (0005) so the
		// planner stays on products_search_vec_idx instead of seq-scanning the OR.
		rows, err = r.pool.Query(ctx, productListSelect+`
			where p.deleted_at is null
			  and p.status = 'ACTIVE'
			  and not p.admin_locked_disabled
			  and d.is_live and d.approval_status = 'ACTIVE'
			  and p.search_vec @@ websearch_to_tsquery('simple', catalog.immutable_unaccent($1))
			  and ($2 = '' or p.app::text = $2)
			  and ($4 = '' or d.district_code = $4)
			order by ts_rank(p.search_vec, websearch_to_tsquery('simple', catalog.immutable_unaccent($1))) desc,
			         p.rating desc
			limit $3`, q, app, fetch, district)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	products, err := scanProducts(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	products = contracts.CollapseVariants(products)
	if len(products) > limit {
		products = products[:limit]
	}
	return products, nil
}

// BrowseByCategory is the id-based category drill-in behind `?category_id=` / `?subcategory_id=`
// on GET /search. categoryID matches a leaf id directly or a root id (any active child leaf of it),
// so a drill-in from the Mart home grid and one from a subcategory pill run the same read.
// subcategoryID narrows to one leaf. Only ACTIVE rows surface (mirroring SearchScoped). In-stock
// first, then newest approval (approved_at, then created_at) so a listing approved a minute ago is
// the first card under its category. Multi-pack siblings collapse to one card (primary pack) rather
// than repeating the same product per size, so the read over-fetches and cuts back to limit.
func (r *Repo) BrowseByCategory(ctx context.Context, app, categoryID, subcategoryID, district string, limit int) ([]contracts.Product, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	if limit <= 0 || limit > 100 {
		limit = 40
	}
	rows, err := r.pool.Query(ctx, productListSelect+`
 where p.deleted_at is null and p.status = 'ACTIVE' and not p.admin_locked_disabled
   and d.is_live and d.approval_status = 'ACTIVE'
   and ($1::text = '' or p.app::text = $1)
   and ($2::text = '' or p.taxonomy_category_id = $2 or tc.parent_id = $2)
   and ($3::text = '' or p.taxonomy_category_id = $3)
   and ($5::text = '' or d.district_code = $5)
 order by coalesce(p.in_stock, true) desc, coalesce(p.variant_order, 0) asc,
          p.approved_at desc nulls last, p.created_at desc, p.id asc
 limit $4`, app, categoryID, subcategoryID, limit*3, district)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	products, err := scanProducts(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	products = contracts.CollapseVariants(products)
	if len(products) > limit {
		products = products[:limit]
	}
	return products, nil
}

// BrowseByCategoryNear is the distance-bounded drill-in behind
// GET /categories/{id}/products?lat&lng&radiusKm — the "View all >" screen. It keeps the member of
// each variant group that BrowseByCategory would pick, and adds three conditions: the product is ACTIVE
// and in stock, and its store's own coordinates are inside radiusKm of the shopper. A store without
// coordinates cannot be proven in range, so its rows are excluded rather than assumed close; an empty
// result is the screen's empty state, not a fallback list.
func (r *Repo) BrowseByCategoryNear(ctx context.Context, app, categoryID, subcategoryID, district string, lat, lng, radiusKm float64, limit int) ([]contracts.Product, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	if limit <= 0 || limit > 100 {
		limit = 40
	}
	rows, err := r.pool.Query(ctx, productListSelect+`
 where p.deleted_at is null and p.status = 'ACTIVE' and not p.admin_locked_disabled
   and coalesce(p.in_stock, true) and s.available
   and d.is_live and d.approval_status = 'ACTIVE'
   and ($1::text = '' or p.app::text = $1)
   and ($2::text = '' or p.taxonomy_category_id = $2 or tc.parent_id = $2)
   and ($3::text = '' or p.taxonomy_category_id = $3)
   and ($5::text = '' or d.district_code = $5)
   and d.latitude is not null and d.longitude is not null
   and 2 * 6371.0088 * asin(sqrt(
         power(sin(radians(d.latitude - $6::float8) / 2), 2) +
         cos(radians($6::float8)) * cos(radians(d.latitude)) *
         power(sin(radians(d.longitude - $7::float8) / 2), 2))) <= $8::float8
 order by coalesce(p.variant_order, 0) asc,
          p.approved_at desc nulls last, p.created_at desc, p.id asc
 limit $4`, app, categoryID, subcategoryID, limit*3, district, lat, lng, radiusKm)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	products, err := scanProducts(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	products = contracts.CollapseVariants(products)
	if len(products) > limit {
		products = products[:limit]
	}
	return products, nil
}

// SalesCounts returns each product's unit volume over the last 90 days, the window the "most_bought"
// rail sort ranks on. Only orders that were actually fulfilled or are in flight count: Cancelled is
// excluded, so a refunded spike cannot outrank a genuine bestseller. A product with no recent volume
// is simply absent from the map (zero), never an error.
func (r *Repo) SalesCounts(ctx context.Context, productIDs []string) (map[string]int64, error) {
	out := make(map[string]int64, len(productIDs))
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	if len(productIDs) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `
 select oi.product_id, sum(oi.qty)::bigint
   from checkout.order_items oi
   join checkout.orders o on o.order_id = oi.order_id
  where oi.product_id = any($1::text[])
    and o.status in ('Processing', 'Shipped', 'Delivered')
    and o.created_at >= now() - interval '90 days'
  group by oi.product_id`, productIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var (
			productID string
			qty       int64
		)
		if err := rows.Scan(&productID, &qty); err != nil {
			return nil, err
		}
		out[productID] = qty
	}
	return out, rows.Err()
}

const voiceSearchText = `lower(coalesce(p.name, '') || ' ' ||
          coalesce(p.name_ta, '') || ' ' ||
          coalesce(p.name_ml, '') || ' ' ||
          coalesce(p.name_te, '') || ' ' ||
          coalesce(p.name_hi, '') || ' ' ||
          coalesce(p.phonetic_aliases, ''))`

// VoiceSearch runs the pg_trgm word-similarity query over the unified name +
// alias blob. Up to three speech-recognition candidates are matched; a
// transaction-local threshold (0.3) keeps short spoken words recall-friendly
// while still allowing the GIN trigram index to drive the scan.
func (r *Repo) VoiceSearch(ctx context.Context, candidates []string, app, district string, limit int) ([]contracts.Product, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	if limit <= 0 || limit > 100 {
		limit = 40
	}
	var q1, q2, q3 string
	if len(candidates) > 0 {
		q1 = candidates[0]
	}
	if len(candidates) > 1 {
		q2 = candidates[1]
	}
	if len(candidates) > 2 {
		q3 = candidates[2]
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `select set_config('pg_trgm.word_similarity_threshold', '0.3', true)`); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, productListSelect+`
		where p.deleted_at is null
		  and p.status = 'ACTIVE'
		  and not p.admin_locked_disabled
		  and d.is_live and d.approval_status = 'ACTIVE'
		  and ($4 = '' or p.app::text = $4)
		  and ($6 = '' or d.district_code = $6)
		  and ($1 <% `+voiceSearchText+`
		       or $2 <% `+voiceSearchText+`
		       or $3 <% `+voiceSearchText+`)
		order by greatest(
		           word_similarity($1, `+voiceSearchText+`),
		           word_similarity($2, `+voiceSearchText+`),
		           word_similarity($3, `+voiceSearchText+`)
		         ) desc,
		         p.rating desc,
		         p.reviews_count desc
		limit $5`, q1, q2, q3, app, limit, district)
	if err != nil {
		return nil, err
	}
	products, err := scanProducts(rows, r.cdnBase)
	rows.Close()
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return products, nil
}

// mediaURL is the displayable URL for a product image: a media-registry key wins over the legacy
// image_url whenever a media base is configured, so a row that stored only the key still renders. A
// legacy absolute `/assets/{key}` reference is moved onto the current media base, so an origin written
// by an earlier deployment never reaches the client as a dead host.
func mediaURL(base, imageURL string, key *string) string {
	if key != nil && *key != "" && base != "" {
		return base + "/" + *key
	}
	return r2.RewriteAssetOrigin(base, imageURL)
}

// imageURLForWrite is the value persisted into catalog.products.image_url. A key is resolved against
// the media base at write time so every stored row stays self-describing for readers that have no
// media configuration of their own (mobile, exports, ops SQL).
func imageURLForWrite(base, imageURL, key string) string {
	imageURL = strings.TrimSpace(imageURL)
	if imageURL != "" || strings.TrimSpace(key) == "" || base == "" {
		return imageURL
	}
	return base + "/" + strings.TrimSpace(key)
}

func scanProducts(rows pgx.Rows, cdnBase string) ([]contracts.Product, error) {
	out := []contracts.Product{}
	for rows.Next() {
		var (
			p                      contracts.Product
			pricePaisa, stockPrice *int64
			mrpPaisa               *int64
			rating                 float64
			reviewsCount           *int64
			attrsRaw               []byte
			badge, shop, unit      *string
			packType               string
			netQty                 *float64
			netUnit                string
			galleryKeys            []string
			productRx              bool
			variantGroupID         string
			hasVariants            bool
			openTime, closeTime    string
			slotsRaw               []byte
			imageKey               *string
			sAvail                 *bool
			sInStock               bool
			sETA                   *string
			sRx                    *bool
			sBatch                 *string
			sExpiry                *time.Time
			distance               *float64
			manualClosed           bool
			rushUntil              *time.Time
			storeLive              bool
			storeApproval          string
			// 0213: the shop's pause expiry and its temporary hours override.
			pausedUntil       *time.Time
			openOverrideUntil *time.Time
			timingOnly        bool
		)
		if err := rows.Scan(
			&p.ID, &p.App, &p.Category, &p.Name, &p.SearchTokens,
			&pricePaisa, &rating, &reviewsCount,
			&p.Emoji, &p.Image, &imageKey, &p.Desc, &badge, &shop, &p.StoreID, &unit, &attrsRaw,
			&sAvail, &sInStock, &stockPrice, &sETA, &sRx, &sBatch, &sExpiry,
			&distance, &p.NameTA, &p.DescTA,
			&mrpPaisa, &packType, &netQty, &netUnit,
			&galleryKeys, &productRx, &variantGroupID, &p.VariantOrder, &openTime, &closeTime, &slotsRaw, &timingOnly, &hasVariants,
			&p.TaxonomyCategoryID, &p.ParentCategoryID,
			&manualClosed, &rushUntil, &storeLive, &storeApproval,
			&pausedUntil, &openOverrideUntil,
		); err != nil {
			return nil, err
		}
		// The selling shop's pause (0199) and its hours override (0213) ride on the row so a card
		// greys in place: the app never re-derives the rule, it renders this flag.
		p.ManualClosed = manualClosed
		p.IsOpen = storeLive && storeApproval == "ACTIVE" &&
			storehours.IsOpen(manualClosed, pausedUntil, openOverrideUntil, openTime, closeTime, time.Now())
		// A media-registry key wins over the legacy image_url once R2 owns the image; a row written
		// before image_url was persisted still resolves through the key.
		p.Image = mediaURL(cdnBase, p.Image, imageKey)
		// rating is stored as real (float4); round to the 1-decimal domain precision so the JSON
		// number is exact (e.g. 4.9, not 4.900000095367432). Keep the raw value for the keyset cursor.
		p.RatingRaw = rating
		p.Rating = math.Round(rating*10) / 10
		p.Price = toRupees(pricePaisa)
		p.OriginalPrice = toRupeesPtr(mrpPaisa)
		p.ReviewsCount = reviewsCount
		p.Badge = deref(badge)
		p.Shop = deref(shop)
		p.Unit = deref(unit)
		p.PackType = packType
		p.NetQty = netQty
		p.NetUnit = netUnit
		p.IsPrescription = productRx
		p.VariantGroupID = variantGroupID
		p.HasVariants = hasVariants
		p.OpenTime = openTime
		p.CloseTime = closeTime
		applyAvailability(&p, slotsRaw, pausedUntil, openOverrideUntil, timingOnly)
		p.Gallery = resolveGallery(galleryKeys, cdnBase)
		p.DistanceKm = distance
		if len(attrsRaw) > 0 {
			_ = json.Unmarshal(attrsRaw, &p.Attributes)
		}
		if sAvail != nil {
			st := &contracts.Stock{
				ProductID:      p.ID,
				Available:      *sAvail,
				InStock:        sInStock,
				Price:          toRupees(stockPrice),
				IsPrescription: sRx != nil && *sRx,
				BatchNo:        deref(sBatch),
			}
			if sETA != nil {
				st.ETA = *sETA
			}
			if sExpiry != nil {
				st.ExpiryDate = sExpiry.Format("2006-01-02")
			}
			p.Stock = st
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// applyAvailability decodes an item's JSON selling windows and stamps the read-time flags every
// customer surface renders (0195, 0213). A malformed payload reads as "inherit the store window"; the
// shop's pause, pause expiry and hours override are passed in so an item with no slots inherits the
// shop's real answer instead of only its clocks — the `409 item_unavailable` a shopper used to get on
// an hours-override cart line came from exactly that gap.
func applyAvailability(p *contracts.Product, raw []byte, pausedUntil, openOverrideUntil *time.Time, timingOnly bool) {
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &p.AvailabilitySlots)
	}
	p.IsAvailableNow, p.NextAvailableAt = storehours.IsItemAvailableTimed(
		p.ManualClosed, pausedUntil, openOverrideUntil, p.OpenTime, p.CloseTime, p.AvailabilitySlots, timingOnly, time.Now())
}

// encodeSlots renders selling windows as the JSONB literal the database stores.
func encodeSlots(slots []storehours.TimeSlot) ([]byte, error) {
	if slots == nil {
		slots = []storehours.TimeSlot{}
	}
	return json.Marshal(slots)
}

// slotsJSON is encodeSlots for a write that cannot fail on the seller's behalf: a marshal error
// degrades to the empty list, which reads as "inherit the store window" rather than blocking.
func slotsJSON(slots []storehours.TimeSlot) []byte {
	raw, err := encodeSlots(slots)
	if err != nil {
		return []byte("[]")
	}
	return raw
}

func toRupees(paisa *int64) int64 {
	if paisa == nil {
		return 0
	}
	return *paisa / 100
}

func toRupeesPtr(paisa *int64) *int64 {
	if paisa == nil {
		return nil
	}
	v := *paisa / 100
	return &v
}

// resolveGallery turns stored image keys into browser-usable CDN URLs (primary image uses the same
// rule). A legacy absolute URL is kept verbatim; with no CDN configured the keys are returned so the
// caller can still resolve them.
func resolveGallery(keys []string, cdnBase string) []string {
	if len(keys) == 0 {
		return nil
	}
	out := make([]string, 0, len(keys))
	for _, key := range keys {
		key = strings.TrimSpace(key)
		if key == "" {
			continue
		}
		if strings.HasPrefix(key, "http://") || strings.HasPrefix(key, "https://") || cdnBase == "" {
			out = append(out, key)
			continue
		}
		out = append(out, cdnBase+"/"+key)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// packUnitLocks maps a packaging form to its mandatory net unit. KG/G/L/ML/PIECE carry the unit in
// the form itself, so a conflicting net_unit is a data error rather than a seller choice.
func packUnitLocks(packType string) (string, bool) {
	switch packType {
	case "KG":
		return "kg", true
	case "G":
		return "g", true
	case "L":
		return "l", true
	case "ML":
		return "ml", true
	case "PIECE":
		return "piece", true
	default:
		return "", false
	}
}

// ValidPackType reports whether the packaging form is one the catalog accepts.
func ValidPackType(packType string) bool {
	switch packType {
	case "PIECE", "PACKET", "BUNDLE", "BOX", "KG", "G", "L", "ML", "STRIP", "DOZEN", "SET":
		return true
	default:
		return false
	}
}

// ValidNetUnit reports whether the net unit is one the catalog accepts.
func ValidNetUnit(netUnit string) bool {
	switch netUnit {
	case "g", "kg", "ml", "l", "piece", "tablet", "sheet", "pack":
		return true
	default:
		return false
	}
}

// deriveUnit is the single source of the legacy display `unit` string. The structured pack fields
// are canonical; every reader that still shows "Pack size" reads this derived value.
func deriveUnit(packType string, netQty *float64, netUnit string) string {
	if packType == "" || netQty == nil || *netQty <= 0 {
		return ""
	}
	q := formatQty(*netQty)
	switch packType {
	case "KG", "G", "L", "ML":
		return q + " " + netUnit
	case "PIECE":
		if *netQty == 1 {
			return "1 piece"
		}
		return q + " pieces"
	case "PACKET":
		return "Pack of " + q
	case "BOX":
		return "Box of " + q
	case "BUNDLE":
		return "Bundle of " + q
	case "DOZEN":
		return "Dozen (" + q + ")"
	case "SET":
		return "Set of " + q
	case "STRIP":
		unit := "tablets"
		if *netQty == 1 {
			unit = "tablet"
		}
		return "Strip of " + q + " " + unit
	default:
		return ""
	}
}

func formatQty(v float64) string {
	return strconv.FormatFloat(v, 'f', -1, 64)
}

// normalizeGalleryKeys trims, drops blanks, caps at 5 and de-duplicates the extra image keys.
func normalizeGalleryKeys(keys []string) []string {
	out := make([]string, 0, len(keys))
	seen := make(map[string]struct{}, len(keys))
	for _, key := range keys {
		key = strings.TrimSpace(key)
		if key == "" {
			continue
		}
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, key)
		if len(out) == 5 {
			break
		}
	}
	return out
}

func nullIfEmpty(v string) *string {
	v = strings.TrimSpace(v)
	if v == "" {
		return nil
	}
	return &v
}

// VariantSiblings returns the ACTIVE sibling SKUs in a variant group, current product included.
func (r *Repo) VariantSiblings(ctx context.Context, groupID string) ([]contracts.ProductVariant, error) {
	if r.pool == nil || strings.TrimSpace(groupID) == "" {
		return nil, nil
	}
	rows, err := r.pool.Query(ctx, `
		select p.id, coalesce(p.variant_label,''), p.price_paisa, p.mrp_paisa, coalesce(p.unit,''),
		       coalesce(p.variant_order, 0),
		       coalesce(p.in_stock, true)
		         and coalesce(s.available, true)
		         and (s.expiry_date is null or s.expiry_date >= current_date),
		       coalesce(st.open_time, ''), coalesce(st.close_time, ''),
		       coalesce(p.availability_slots, '[]'::jsonb),
		       coalesce(p.timing_only_mode, false),
		       coalesce(st.manual_closed, false), st.paused_until, st.open_override_until
		  from catalog.products p
		  left join inventory.stock s on s.product_id = p.id
		  left join directory.stores st on st.id = p.store_id
		 where p.variant_group_id = $1 and p.status = 'ACTIVE' and p.deleted_at is null
		   and not p.admin_locked_disabled
		 order by coalesce(p.variant_order,0) asc, p.price_paisa asc`, groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []contracts.ProductVariant{}
	for rows.Next() {
		var (
			v                 contracts.ProductVariant
			mrpPaisa          *int64
			price             int64
			openTime          string
			closeAt           string
			slotsRaw          []byte
			timingOnly        bool
			manualClosed      bool
			pausedUntil       *time.Time
			openOverrideUntil *time.Time
		)
		if err := rows.Scan(&v.ID, &v.Label, &price, &mrpPaisa, &v.Unit, &v.Order, &v.Available,
			&openTime, &closeAt, &slotsRaw, &timingOnly,
			&manualClosed, &pausedUntil, &openOverrideUntil); err != nil {
			return nil, err
		}
		v.Price = price / 100
		v.OriginalPrice = toRupeesPtr(mrpPaisa)
		if v.Label == "" {
			v.Label = v.Unit
		}
		// Per-pack window (0195): the option sheet must grey the same pack the server would refuse,
		// and the shop's own pause/override (0213) decides the packs that inherit its window.
		var slots []storehours.TimeSlot
		if len(slotsRaw) > 0 {
			_ = json.Unmarshal(slotsRaw, &slots)
		}
		v.IsAvailableNow, v.NextAvailableAt = storehours.IsItemAvailableTimed(
			manualClosed, pausedUntil, openOverrideUntil, openTime, closeAt, slots, timingOnly, time.Now())
		out = append(out, v)
	}
	return out, rows.Err()
}

// VariantGroupIDs returns every product id in a variant group so a write can purge all cached
// detail rows (each embeds its siblings).
func (r *Repo) VariantGroupIDs(ctx context.Context, groupID string) ([]string, error) {
	if r.pool == nil || strings.TrimSpace(groupID) == "" {
		return nil, nil
	}
	rows, err := r.pool.Query(ctx, `select id from catalog.products where variant_group_id = $1`, groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

func derefInt(v *int64) int64 {
	if v == nil {
		return 0
	}
	return *v
}

func deref(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

// SellerProduct is the portal-facing product-management projection (not the mobile catalog shape).
// It carries the catalog identity plus the inventory.stock fields the seller inventory/pricing
// console needs, so one read hydrates the products + stock slices.
type SellerProduct struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	App        string `json:"app"`
	Category   string `json:"category"`
	Status     string `json:"status"`
	SellerID   string `json:"sellerId,omitempty"`
	StoreID    string `json:"storeId,omitempty"`
	StoreName  string `json:"storeName,omitempty"`
	SellerName string `json:"sellerName,omitempty"`
	Price      int64  `json:"price"`         // rupees
	Mrp        int64  `json:"mrp,omitempty"` // rupees; 0 = no declared list price
	// PricePaisa/MrpPaisa carry the exact stored paisa, so a consumer never has to rebuild paisa
	// from the rounded rupee fields above. MrpPaisa is 0 when no list price is declared.
	PricePaisa         int64          `json:"pricePaisa"`
	MrpPaisa           int64          `json:"mrpPaisa,omitempty"`
	PackType           string         `json:"packType,omitempty"`
	NetQty             *float64       `json:"netQty,omitempty"`
	NetUnit            string         `json:"netUnit,omitempty"`
	GalleryKeys        []string       `json:"galleryKeys,omitempty"`
	VariantGroupID     string         `json:"variantGroupId,omitempty"`
	VariantLabel       string         `json:"variantLabel,omitempty"`
	VariantOrder       int            `json:"variantOrder,omitempty"`
	Attributes         map[string]any `json:"attributes,omitempty"`
	TaxonomyCategoryID string         `json:"taxonomyCategoryId,omitempty"`
	// ParentCategoryID/Name are derived from taxonomy.categories.parent_id at read time (never
	// stored): the drill-in groups siblings by the root and the portal summary card shows the
	// bound parent (e.g. "Super market") next to the leaf.
	ParentCategoryID   string `json:"parentCategoryId,omitempty"`
	ParentCategoryName string `json:"parentCategoryName,omitempty"`
	// GSTRatePct is the leaf's mandatory rate (defaults to 5). AllowedUnits/PackSizeSpecs are the
	// leaf's pack vocabulary (0186), used by the portal form's unit list and size chips.
	GSTRatePct     int      `json:"gstRatePct,omitempty"`
	AllowedUnits   []string `json:"allowedUnits,omitempty"`
	PackSizeSpecs  []string `json:"packSizeSpecs,omitempty"`
	Description    string   `json:"description,omitempty"`
	NameTA         string   `json:"nameTa,omitempty"`
	DescriptionTA  string   `json:"descriptionTa,omitempty"`
	// Translations is the listing's name/description per language (`ta` / `kn` / `hi` / `ml`,
	// 0214). Filled on the operator detail read only (ProductWithSiblings), so the portal edit
	// form loads the copy that was authored in all four languages.
	Translations map[string]map[string]string `json:"translations,omitempty"`
	Unit         string   `json:"unit,omitempty"`
	Emoji          string   `json:"emoji,omitempty"`
	ImageURL       string   `json:"imageUrl,omitempty"`
	ImageKey       string   `json:"imageKey,omitempty"`
	IsVeg          *bool    `json:"isVeg,omitempty"`
	IsPrescription bool     `json:"isPrescription"`
	// DrugSchedule is the CDSCO schedule (OTC | H | H1 | X, 0265). H/H1/X require a prescription.
	DrugSchedule string `json:"drugSchedule,omitempty"`
	// HSNCode is the GST HSN/SAC classification (4-8 digits, 0265) used on tax invoices.
	HSNCode string `json:"hsnCode,omitempty"`
	// InStock is the seller's In stock / Out of stock toggle (catalog.products.in_stock).
	InStock bool `json:"inStock"`
	// Wave 3 unit counts and order limits (0265). Nil stock_qty is unlimited; nil min/max unbounded.
	StockQty          *int64 `json:"stockQty,omitempty"`
	LowStockThreshold *int64 `json:"lowStockThreshold,omitempty"`
	MinQty            *int64 `json:"minQty,omitempty"`
	MaxQty            *int64 `json:"maxQty,omitempty"`
	// AvailabilitySlots are the item's IST selling windows (0195); empty inherits the store window.
	AvailabilitySlots []storehours.TimeSlot `json:"availabilitySlots"`
	Available         bool                  `json:"available"`
	Eta               string                `json:"eta,omitempty"` // free-text ETA carried from inventory.stock
	// BatchNo/ExpiryDate are the regulated/perishable lot (0123). Empty when the SKU carries none;
	// a past expiry makes Available false on every read.
	BatchNo    string `json:"batchNo,omitempty"`
	ExpiryDate string `json:"expiryDate,omitempty"` // YYYY-MM-DD
	// ReviewReason is the admin's moderation note on a REJECTED or CHANGES_REQUESTED listing (empty
	// otherwise). It stays on the row after a resubmission so the reviewer can see what was asked.
	ReviewReason string `json:"reviewReason,omitempty"`
	UpdatedAt    string `json:"updatedAt"`
	// SubmittedAt is when the listing last entered PENDING_REVIEW (create or seller resubmission,
	// 0190). Empty for drafts that were never submitted.
	SubmittedAt string `json:"submittedAt,omitempty"`
	// Resubmitted is set on the response of a PUT that moved a CHANGES_REQUESTED/REJECTED (or
	// `resubmit: true`) listing back into PENDING_REVIEW. Response-only, never a column.
	Resubmitted bool `json:"resubmitted,omitempty"`
	// DeletedAt/DeleteReason/PurgeAt describe a listing in the trash (soft deleted). Empty on a live
	// listing. PurgeAt is the moment the row is permanently removed (7 days after the delete).
	DeletedAt    string `json:"deletedAt,omitempty"`
	DeleteReason string `json:"deleteReason,omitempty"`
	PurgeAt      string `json:"purgeAt,omitempty"`
}

// sellerProductSelect projects a product with its owner derived through the vendor store. Ownership
// lives on directory.stores only (0070 dropped catalog.products.seller_id), so every seller-scoped
// read joins the store rather than trusting a duplicated column.
const sellerProductSelect = `
select p.id, p.name, p.app::text, p.category, p.status::text, coalesce(st.seller_id,''),
       coalesce(p.store_id,''), p.price_paisa,
       coalesce(p.desc_text,''), coalesce(p.unit,''), coalesce(p.emoji,''),
       coalesce(p.image_url,''), coalesce(p.image_key,''), p.is_veg, p.is_prescription,
       coalesce(p.in_stock, true),
       coalesce(s.available, true) and (s.expiry_date is null or s.expiry_date >= current_date),
       coalesce(s.eta, ''), coalesce(s.batch_no, ''), s.expiry_date,
       coalesce(p.review_reason, ''), p.updated_at, p.deleted_at, coalesce(p.delete_reason, ''),
       coalesce(p.name_ta, ''), coalesce(p.desc_text_ta, ''),
       p.mrp_paisa, coalesce(p.pack_type,''), p.net_qty, coalesce(p.net_unit,''),
       p.submitted_at,
       p.gallery_keys, coalesce(p.variant_group_id,''), coalesce(p.variant_label,''), coalesce(p.variant_order,0),
       p.attributes, coalesce(p.taxonomy_category_id,''),
       coalesce(t.parent_id,''), coalesce(t.parent_name,''),
       coalesce((select g.gst_rate_pct from tax.category_gst_rates g where g.category_id = p.taxonomy_category_id), 0),
       coalesce((select s.allowed_units from taxonomy.category_pack_specs s where s.category_id = p.taxonomy_category_id), '{}'::text[]),
       coalesce((select s.pack_size_specs from taxonomy.category_pack_specs s where s.category_id = p.taxonomy_category_id), '{}'::text[]),
       coalesce(p.availability_slots, '[]'::jsonb),
       coalesce(st.name, ''), coalesce(sl.owner_name, ''),
       s.stock_qty, s.low_stock_threshold, s.min_qty, s.max_qty,
       coalesce(p.drug_schedule, 'OTC'), coalesce(p.hsn_code, '')
from catalog.products p
left join inventory.stock s on s.product_id = p.id
left join directory.stores st on st.id = p.store_id
left join sellers.sellers sl on sl.seller_id = st.seller_id
left join lateral (
  select par.id as parent_id, par.name as parent_name
    from taxonomy.categories leaf
    join taxonomy.categories par on par.id = leaf.parent_id
   where leaf.id = p.taxonomy_category_id
) t on true`

// SellerProducts lists a seller's products (status "" = all), newest edit first.
// SellerProducts lists products scoped to a seller or a district. A district admin passes
// district (strict: the seller must belong to it); a seller passes sellerID; a super admin passes
// neither and sees every product.
func (r *Repo) SellerProducts(ctx context.Context, sellerID, district, status string) ([]SellerProduct, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	rows, err := r.pool.Query(ctx, sellerProductSelect+`
		where p.deleted_at is null
		  and ($1 = '' or st.seller_id = $1)
		  and ($2 = '' or exists (
		         select 1 from sellers.sellers se
		          where se.seller_id = st.seller_id and se.district_code = $2))
		  and ($3 = '' or p.status::text = $3)
		order by p.updated_at desc`, sellerID, district, status)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanSellerProducts(rows, r.cdnBase)
}

// SetProductStatus transitions a product's status. The write is scoped to the caller's seller_id or
// district (strict). Passing neither is the super-admin all-products case. reason is the admin's
// moderation note; it is stored only for REJECTED and cleared on any other transition.
// SetProductStatus records the review decision and moves the whole product with it: every live option
// sharing the target row's variant_group_id moves to `status` in the same transaction, so approving a
// 3-pack submission can never leave two packs behind in PENDING_REVIEW (which would also hide them from
// the "Choose an option" sheet, since siblings are read ACTIVE-only). The returned count is the number
// of option rows moved — 0 means the id does not exist in the caller's scope.
func (r *Repo) SetProductStatus(ctx context.Context, id, sellerID, district, status, reason string) (SellerProduct, int, error) {
	if r.pool == nil {
		return SellerProduct{}, 0, fmt.Errorf("catalog: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return SellerProduct{}, 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var moved int
	rows, err := tx.Query(ctx, `
		with target as (
		    select p.id, p.store_id, p.variant_group_id
		      from catalog.products p
		      join directory.stores st on st.id = p.store_id
		     where p.id = $1 and p.deleted_at is null and (
		           ($2 <> '' and st.seller_id = $2) or
		           ($3 <> '' and exists (
		              select 1 from sellers.sellers se
		               where se.seller_id = st.seller_id and se.district_code = $3)) or
		           ($2 = '' and $3 = ''))
		)
		update catalog.products p set
		       status = $4::product_status,
		       review_reason = case when $4 in ('REJECTED','CHANGES_REQUESTED','DELISTED') then nullif($5, '') else null end,
		       submitted_at = case when $4 = 'PENDING_REVIEW' then now() else p.submitted_at end,
		       approved_at = case when $4 = 'ACTIVE' then now() else p.approved_at end
		  from target t
		 where p.deleted_at is null
		   and p.store_id = t.store_id
		   and (p.id = t.id or (t.variant_group_id is not null and p.variant_group_id = t.variant_group_id))
		returning p.id`, id, sellerID, district, status, reason)
	if err != nil {
		return SellerProduct{}, 0, err
	}
	for rows.Next() {
		var movedID string
		if err := rows.Scan(&movedID); err != nil {
			rows.Close()
			return SellerProduct{}, 0, err
		}
		moved++
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return SellerProduct{}, 0, err
	}
	rows.Close()

	if moved == 0 {
		return SellerProduct{}, 0, nil
	}
	if err := tx.Commit(ctx); err != nil {
		return SellerProduct{}, 0, err
	}
	p, ok, err := r.sellerProductByID(ctx, id)
	if err != nil {
		return SellerProduct{}, 0, err
	}
	if !ok {
		return SellerProduct{}, 0, nil
	}
	return p, moved, nil
}

// SetGroupStock flips the stock switch for every live option of one product at once. A seller toggling
// "Ghee" off must not leave the 500 g pack orderable, so both facts that gate a card
// (catalog.products.in_stock and inventory.stock.available) move together for the whole
// variant_group_id, inside the caller's store scope. Returns the number of options updated.
func (r *Repo) SetGroupStock(ctx context.Context, groupID, sellerID, district string, inStock bool) (int, string, error) {
	if r.pool == nil {
		return 0, "", fmt.Errorf("catalog: database not configured")
	}
	groupID = strings.TrimSpace(groupID)
	if groupID == "" {
		return 0, "", fmt.Errorf("catalog: variant group is required")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return 0, "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var moved int
	var storeID string
	rows, err := tx.Query(ctx, `
		with target as (
		    select p.store_id
		      from catalog.products p
		      join directory.stores st on st.id = p.store_id
		     where p.variant_group_id = $1 and p.deleted_at is null and (
		           ($2 <> '' and st.seller_id = $2) or
		           ($3 <> '' and exists (
		              select 1 from sellers.sellers se
		               where se.seller_id = st.seller_id and se.district_code = $3)) or
		           ($2 = '' and $3 = ''))
		     limit 1
		)
		update catalog.products p set in_stock = $4
		  from target t
		 where p.variant_group_id = $1 and p.store_id = t.store_id and p.deleted_at is null
		returning p.id, p.store_id`, groupID, sellerID, district, inStock)
	if err != nil {
		return 0, "", err
	}
	for rows.Next() {
		var updatedID string
		if err := rows.Scan(&updatedID, &storeID); err != nil {
			rows.Close()
			return 0, "", err
		}
		moved++
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, "", err
	}
	rows.Close()
	if moved == 0 {
		return 0, "", nil
	}

	if _, err := tx.Exec(ctx, `
		update inventory.stock s
		   set available = $2, updated_at = now()
		  from catalog.products p
		 where p.id = s.product_id and p.variant_group_id = $1 and p.deleted_at is null`,
		groupID, inStock); err != nil {
		return 0, "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, "", err
	}
	return moved, storeID, nil
}

// ProductCreateInput is the seller create-product payload. Money is whole rupees on the wire (the
// repo converts to paisa at the insert boundary, matching ProductEdit).
type ProductCreateInput struct {
	// Translations is the listing's name/description per language (`ta` / `kn` / `hi` / `ml`), written
	// after the row is created so one save ships five languages; nil writes none.
	Translations       map[string]map[string]string
	StoreID            string
	Name               string
	Category           string
	TaxonomyCategoryID string
	Desc               string
	NameTA             string
	DescTA             string
	Price              int64  // rupees
	Mrp                *int64 // rupees; nil means "same as price"
	PackType           string
	NetQty             *float64
	NetUnit            string
	GalleryKeys        []string
	VariantGroupID     string
	VariantLabel       string
	VariantOrder       int
	Unit               string
	Emoji              string
	ImageURL           string
	ImageKey           *string
	ImageAssetID       *string
	IsVeg              *bool
	IsPrescription     bool
	DrugSchedule       string
	HSNCode            string
	Attributes         map[string]any
	// InStock is the seller's In stock / Out of stock toggle (defaults true).
	InStock *bool
	// Options is the inline multi-pack builder payload: one row per pack/option. Empty means the
	// legacy single-item call (the product-level PackType/NetQty/Price/Mrp/VariantLabel apply).
	// 2+ options are inserted as one variant group in this transaction.
	Options []ProductOption
	// VariantOf names the source product of a ?variantOf=<id> creation. When the base product has
	// no variant_group_id it is adopted into the new group in the same transaction, so the mobile
	// "Add → Choose an option" sheet always links the first size with its siblings.
	VariantOf string
	// AvailabilitySlots are the item's IST selling windows (0195); empty inherits the store window.
	AvailabilitySlots []storehours.TimeSlot
}

// ProductOption is one pack/option row of the seller's inline builder. Price/Mrp are rupees;
// VariantLabel is the storefront label ("500 ml", "1 L") and defaults to the derived unit.
type ProductOption struct {
	// ID is the sibling row this option edits on an update. Empty means "insert a new pack row";
	// it is ignored by CreateProduct, which always allocates fresh ids.
	ID           string
	PackType     string
	NetQty       *float64
	NetUnit      string
	VariantLabel string
	Price        int64
	Mrp          *int64
	// InStock is the seller's In stock / Out of stock toggle on the option row (nil = true).
	InStock *bool
}

// newVariantGroupID returns a random group id shared by every option of one created product.
func newVariantGroupID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return "vg-" + hex.EncodeToString(b)
}

// resolvedPack is one option's pack columns after validation: the same input always produces the same
// `unit` and `variant_label`, so create and update cannot disagree about what a pack is called.
type resolvedPack struct {
	PackType string
	NetQty   *float64
	NetUnit  string
	Unit     string
	Label    string
}

// resolvePackFields validates one option's pack columns and derives the unit/label the row stores.
// defaultUnit is the product-level display unit used when the option carries no pack type.
func resolvePackFields(packType, netUnit string, netQty *float64, variantLabel, defaultUnit string) (resolvedPack, error) {
	packType = strings.TrimSpace(packType)
	netUnit = strings.TrimSpace(netUnit)
	unit := strings.TrimSpace(defaultUnit)
	if packType != "" {
		if !ValidPackType(packType) {
			return resolvedPack{}, fmt.Errorf("catalog: invalid pack type")
		}
		if lock, ok := packUnitLocks(packType); ok {
			netUnit = lock
		} else {
			if netUnit == "" {
				netUnit = "piece"
			}
			if !ValidNetUnit(netUnit) {
				return resolvedPack{}, fmt.Errorf("catalog: invalid net unit")
			}
		}
		if netQty == nil || *netQty <= 0 {
			return resolvedPack{}, fmt.Errorf("catalog: net quantity is required")
		}
		unit = deriveUnit(packType, netQty, netUnit)
	}
	// The label the storefront and the option sheet show ("500 ml", "1 L"). Defaults to the derived
	// unit so a seller who only picks a size chip still gets a clean label.
	label := strings.TrimSpace(variantLabel)
	if label == "" {
		label = unit
	}
	return resolvedPack{PackType: packType, NetQty: netQty, NetUnit: netUnit, Unit: unit, Label: label}, nil
}

// normalizeVariantLabel mirrors the key of products_variant_group_label_uidx: lower(btrim(label)).
func normalizeVariantLabel(label string) string {
	return strings.ToLower(strings.TrimSpace(label))
}

// duplicateOptionLabel reports the first label two options of one request share ("" when all differ).
func duplicateOptionLabel(labels []string) string {
	seen := make(map[string]struct{}, len(labels))
	for _, label := range labels {
		key := normalizeVariantLabel(label)
		if key == "" {
			continue
		}
		if _, dup := seen[key]; dup {
			return strings.TrimSpace(label)
		}
		seen[key] = struct{}{}
	}
	return ""
}

// ensureVariantLabelsFree rejects a write whose labels collide with each other or with a live sibling
// already in the target group. excludeIDs are the rows this request rewrites, whose current labels are
// about to be replaced. groupID/baseID may be empty when the request targets no existing group.
func ensureVariantLabelsFree(ctx context.Context, tx pgx.Tx, groupID, baseID string, labels []string, excludeIDs []string) error {
	if dup := duplicateOptionLabel(labels); dup != "" {
		return fmt.Errorf("%w: %q", ErrDuplicateVariantLabel, dup)
	}
	groupID = strings.TrimSpace(groupID)
	baseID = strings.TrimSpace(baseID)
	if groupID == "" && baseID == "" {
		return nil
	}
	rows, err := tx.Query(ctx, `
		select coalesce(variant_label, '')
		  from catalog.products
		 where deleted_at is null
		   and variant_label is not null and btrim(variant_label) <> ''
		   and (($1 <> '' and variant_group_id = $1) or ($2 <> '' and id = $2))
		   and not (id = any($3::text[]))`, groupID, baseID, excludeIDs)
	if err != nil {
		return err
	}
	defer rows.Close()
	taken := make(map[string]struct{})
	for rows.Next() {
		var existing string
		if err := rows.Scan(&existing); err != nil {
			return err
		}
		taken[normalizeVariantLabel(existing)] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, label := range labels {
		if _, clash := taken[normalizeVariantLabel(label)]; clash {
			return fmt.Errorf("%w: %q", ErrDuplicateVariantLabel, strings.TrimSpace(label))
		}
	}
	return nil
}

// ErrInvalidTaxonomy is returned when a product's taxonomy_category_id is not an active leaf of the
// store's app brand. The handler maps it to 400 (the store itself was valid).
var ErrInvalidTaxonomy = errors.New("catalog: invalid taxonomy category")

// ErrDuplicateVariantLabel is returned when two pack options of one variant group share a pack label
// (case/whitespace-insensitive, matching products_variant_group_label_uidx). The handler maps it to
// 409 instead of letting the unique index surface as a 500.
var ErrDuplicateVariantLabel = errors.New("catalog: each option must have a unique pack size or label")

// ErrStoreCategoryUnbound is returned when a MART store has no registered root category (a legacy row
// written before 0192). The handler maps it to 400: the shop must be bound before it can list.
var ErrStoreCategoryUnbound = errors.New("catalog: store has no registered Mart category")

// ErrCategoryNotAllowed is returned when a MART seller submits a leaf outside the root category its
// shop registered for. The handler maps it to 403 with the bound category name.
var ErrCategoryNotAllowed = errors.New("catalog: category outside the store's registered category")

// ErrFoodStoreUsesMenu is returned when a listing is filed under a FOOD shop. A Food shop sells
// `directory.menus` dishes, never `catalog.products` rows: a catalogue row written there is read by no
// Food screen (the venue menu, the food rails and the food cart all read the menu table) while it does
// surface on Main Home product rails, i.e. it is a listing nobody can buy. The handler maps it to 409
// so the portal sends the seller to /seller/menus.
var ErrFoodStoreUsesMenu = errors.New("catalog: a Food shop lists dishes in its menu, not catalog products")

// CategoryNotAllowedError carries the bound root category into the 403 message so the seller is told
// exactly which category the shop is registered for.
type CategoryNotAllowedError struct{ BoundCategory string }

func (e *CategoryNotAllowedError) Error() string {
	return "catalog: product category is outside " + e.BoundCategory
}

func (e *CategoryNotAllowedError) Is(target error) bool { return target == ErrCategoryNotAllowed }

// enforceStoreCategory is the Mart binding rule (0192): a shop sells only under leaves of the one root
// category it registered for. scope is the caller's seller id — admins curating a catalogue are not
// constrained by a seller's registration. Non-MART shops have no such binding.
func enforceStoreCategory(scope, app, boundID, boundName string, tax taxonomyLeafInfo) error {
	if scope == "" || app != "MART" {
		return nil
	}
	if boundID == "" {
		return ErrStoreCategoryUnbound
	}
	if tax.ParentID != boundID {
		return &CategoryNotAllowedError{BoundCategory: boundName}
	}
	return nil
}

// taxonomyLeafInfo is what the seller product flows need from a leaf row: its display name, the
// vendor search query, its parent root (for the drill-in grouping and the portal summary card),
// the mandatory GST rate and the leaf's pack vocabulary (0186).
type taxonomyLeafInfo struct {
	ID            string
	Name          string
	Query         string
	ParentID      string
	ParentName    string
	GSTRatePct    int
	AllowedUnits  []string
	PackSizeSpecs []string
}

// taxonomyLeaf resolves an active LEAF category for the app. A top-level (container) id is rejected
// outright — parent_id is not null is a hard requirement, not just "has no active children" — so a
// root is never a product target even while it temporarily has zero active children. The parent
// (root) columns come from taxonomy.categories.parent_id — derived server-side, never trusted from
// the client.
func (r *Repo) taxonomyLeaf(ctx context.Context, q pgxQuerier, app, id string) (taxonomyLeafInfo, error) {
	var info taxonomyLeafInfo
	err := q.QueryRow(ctx, `
		select t.id, t.name, coalesce(t.search_query, ''),
		       coalesce(p.id, ''), coalesce(p.name, ''),
		       coalesce((select g.gst_rate_pct from tax.category_gst_rates g
		          where g.category_id = t.id), 5),
		       coalesce((select s.allowed_units from taxonomy.category_pack_specs s
		          where s.category_id = t.id), '{}'::text[]),
		       coalesce((select s.pack_size_specs from taxonomy.category_pack_specs s
		          where s.category_id = t.id), '{}'::text[])
		  from taxonomy.categories t
		  left join taxonomy.categories p on p.id = t.parent_id
		 where t.id = $1 and t.app::text = $2 and t.is_active
		   and t.parent_id is not null
		   and not exists (
		     select 1 from taxonomy.categories c where c.parent_id = t.id and c.is_active
		   )`, id, app).
		Scan(&info.ID, &info.Name, &info.Query, &info.ParentID, &info.ParentName,
			&info.GSTRatePct, &info.AllowedUnits, &info.PackSizeSpecs)
	if errors.Is(err, pgx.ErrNoRows) {
		return taxonomyLeafInfo{}, ErrInvalidTaxonomy
	}
	return info, err
}

// pgxQuerier is satisfied by both *pgxpool.Pool and pgx.Tx.
type pgxQuerier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

// CreateProduct inserts a new catalog product owned by the calling seller and seeds its
// inventory.stock row in one transaction. The listing opens as PENDING_REVIEW so a district admin
// activates it before buyers see it (mirrors the portal create flow).
//
// Scope: a seller (sellerID != "") may only create under a live store they own. A district admin
// (district != "") is confined to stores whose seller belongs to that district. A super admin
// (both empty) may create under any existing store. The product's app is derived from the store,
// never trusted from the client, and the stored seller_id is the store owner for admin creates.
// Returns ok=false when the store is absent or outside the caller's scope.
// ErrInvalidDrugSchedule rejects anything outside the CDSCO schedules stored in 0265.
var ErrInvalidDrugSchedule = errors.New("catalog: invalid drug schedule")

// ErrInvalidHSNCode rejects an HSN/SAC that is not 4-8 digits.
var ErrInvalidHSNCode = errors.New("catalog: invalid hsn code")

// NormalizeHSNCode trims and validates a GST HSN/SAC code (empty clears it).
func NormalizeHSNCode(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil
	}
	if len(s) < 4 || len(s) > 8 {
		return "", ErrInvalidHSNCode
	}
	for _, c := range s {
		if c < '0' || c > '9' {
			return "", ErrInvalidHSNCode
		}
	}
	return s, nil
}

// NormalizeDrugSchedule canonicalises the seller-supplied schedule. Empty defaults to OTC.
func NormalizeDrugSchedule(raw string) (string, error) {
	s := strings.ToUpper(strings.TrimSpace(raw))
	if s == "" {
		return "OTC", nil
	}
	switch s {
	case "OTC", "H", "H1", "X":
		return s, nil
	}
	return "", ErrInvalidDrugSchedule
}

func (r *Repo) CreateProduct(ctx context.Context, sellerID, district string, e ProductCreateInput) (SellerProduct, bool, error) {
	if r.pool == nil {
		return SellerProduct{}, false, fmt.Errorf("catalog: database not configured")
	}
	if e.Price < 0 || e.Price > 10_000_000 {
		return SellerProduct{}, false, fmt.Errorf("catalog: invalid price")
	}
	schedule, err := NormalizeDrugSchedule(e.DrugSchedule)
	if err != nil {
		return SellerProduct{}, false, err
	}
	if schedule != "OTC" {
		e.IsPrescription = true
	}
	hsnCode, err := NormalizeHSNCode(e.HSNCode)
	if err != nil {
		return SellerProduct{}, false, err
	}
	storeID := strings.TrimSpace(e.StoreID)
	name := strings.TrimSpace(e.Name)
	category := strings.TrimSpace(e.Category)
	taxonomyID := strings.TrimSpace(e.TaxonomyCategoryID)
	if storeID == "" || name == "" || (category == "" && taxonomyID == "") {
		return SellerProduct{}, false, fmt.Errorf("catalog: store, name and category are required")
	}

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return SellerProduct{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var (
		app             string
		storeSeller     string
		storeLive       bool
		storeDistrict   string
		storeCategory   string
		storeCategoryNm string
	)
	if err := tx.QueryRow(ctx, `
		select s.app::text, coalesce(s.seller_id, ''), (s.is_live and s.approval_status = 'ACTIVE'), coalesce(se.district_code, ''),
		       coalesce(s.seller_category_id, ''), coalesce(sc.name, '')
		  from directory.stores s
		  left join sellers.sellers se on se.seller_id = s.seller_id
		  left join taxonomy.categories sc on sc.id = s.seller_category_id
		 where s.id = $1`, storeID).
		Scan(&app, &storeSeller, &storeLive, &storeDistrict, &storeCategory, &storeCategoryNm); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SellerProduct{}, false, nil
		}
		return SellerProduct{}, false, err
	}
	switch {
	case sellerID != "":
		if storeSeller != sellerID || !storeLive {
			return SellerProduct{}, false, nil
		}
	case district != "":
		if storeSeller == "" || storeDistrict != district {
			return SellerProduct{}, false, nil
		}
	}
	// A FOOD shop has no catalogue listing: its items are `directory.menus` dishes, written from the
	// portal's menu builder. Filed here the row would render on Main Home product rails while no Food
	// screen reads it (the venue menu, dish detail and food cart all read the menu table), i.e. a
	// listing a shopper sees but cannot buy. Refused for every caller, seller and admin alike.
	if app == "FOOD" {
		return SellerProduct{}, false, ErrFoodStoreUsesMenu
	}

	var attrJSON []byte
	if e.Attributes != nil {
		b, err := json.Marshal(sanitizeProductAttributes(e.Attributes))
		if err != nil {
			return SellerProduct{}, false, err
		}
		attrJSON = b
	}

	taxonomyName, taxonomyQuery := "", ""
	tax := taxonomyLeafInfo{Name: "", ParentName: ""}
	var taxonomyPtr *string
	if taxonomyID != "" {
		tax, err = r.taxonomyLeaf(ctx, tx, app, taxonomyID)
		if err != nil {
			return SellerProduct{}, false, err
		}
		taxonomyName, taxonomyQuery = tax.Name, tax.Query
		taxonomyPtr = &taxonomyID
		// 0192: a Mart shop lists only under leaves of the root category it registered for.
		if err := enforceStoreCategory(sellerID, app, storeCategory, storeCategoryNm, tax); err != nil {
			return SellerProduct{}, false, err
		}
		if category == "" {
			// The GST label was omitted: fall back to the leaf name. It is a display label only —
			// checkout resolves the rate from `taxonomy_category_id` → `tax.category_gst_rates`.
			category = taxonomyName
		}
	}

	id := newProductID(app)
	galleryKeys := normalizeGalleryKeys(e.GalleryKeys)
	// A seller may skip the Tamil field; the name then gets a deterministic
	// transliteration so Tamil shoppers and voice search still see it (same rule
	// the live /transliterate typeahead uses). Every other translated language is
	// filled from the same pass, so a blank field never leaves a blank language.
	nameTA := strings.TrimSpace(e.NameTA)
	translations := mergeTranslations(e.Translations, name, nameTA)
	if nameTA == "" {
		nameTA = translations["ta"]["name"]
	}
	if nameTA == "" {
		nameTA = translit.Tamil(name)
	}
	descTA := strings.TrimSpace(e.DescTA)
	translationsJSON, _ := json.Marshal(translations)
	if len(translations) == 0 {
		translationsJSON = []byte("{}")
	}

	// One row per pack/option. A single-item payload (no `options` array) keeps the product-level
	// pack fields, so the existing single-pack callers stay byte-compatible.
	options := e.Options
	if len(options) == 0 {
		options = []ProductOption{{
			PackType: e.PackType, NetQty: e.NetQty, NetUnit: e.NetUnit,
			VariantLabel: e.VariantLabel, Price: e.Price, Mrp: e.Mrp, InStock: e.InStock,
		}}
	}
	// 2+ options are one variant group: a single shared id and sequential variant_order, all rows
	// inserted in this transaction so a half-built group can never be committed.
	// Every listing carries a group id, even a single option: a one-pack product is a group of one, so
	// adding a second pack later and grouping the stock/approval consoles are never special cases.
	groupID := strings.TrimSpace(e.VariantGroupID)
	if groupID == "" {
		groupID = newVariantGroupID()
	}

	// Resolve every option before any row is written: two packs of one group may not share a pack
	// label (products_variant_group_label_uidx), whatever the caller's casing or spacing.
	type resolvedRow struct {
		rowID      string
		pack       resolvedPack
		pricePaisa int64
		mrpRupees  int64
		order      int
		inStock    bool
	}
	resolvedRows := make([]resolvedRow, 0, len(options))
	labels := make([]string, 0, len(options))
	for i, opt := range options {
		pack, err := resolvePackFields(opt.PackType, opt.NetUnit, opt.NetQty, opt.VariantLabel, e.Unit)
		if err != nil {
			return SellerProduct{}, false, err
		}
		if opt.Price < 0 || opt.Price > 10_000_000 {
			return SellerProduct{}, false, fmt.Errorf("catalog: invalid price")
		}
		mrpRupees := opt.Price
		if opt.Mrp != nil {
			mrpRupees = *opt.Mrp
		}
		if mrpRupees < 0 || mrpRupees > 10_000_000 || mrpRupees < opt.Price {
			return SellerProduct{}, false, fmt.Errorf("catalog: invalid mrp")
		}
		rowID := id
		if i > 0 {
			rowID = newProductID(app)
		}
		order := e.VariantOrder
		if len(options) >= 2 {
			order = i
		}
		inStock := true
		if opt.InStock != nil {
			inStock = *opt.InStock
		}
		resolvedRows = append(resolvedRows, resolvedRow{
			rowID: rowID, pack: pack, pricePaisa: opt.Price * 100, mrpRupees: mrpRupees,
			order: order, inStock: inStock,
		})
		labels = append(labels, pack.Label)
	}
	if err := ensureVariantLabelsFree(ctx, tx, e.VariantGroupID, e.VariantOf, labels, nil); err != nil {
		return SellerProduct{}, false, err
	}
	firstID := id
	for _, row := range resolvedRows {
		// Ownership is not written here: the product's owner is its store's owner (0070).
		if _, err := tx.Exec(ctx, `
			insert into catalog.products
			  (id, app, category, name, search_tokens, price_paisa, rating, reviews_count,
			   emoji, image_url, image_key, image_asset_id, desc_text, unit, store_id, is_prescription,
			   is_veg, attributes, taxonomy_category_id, status, name_ta, desc_text_ta,
			   mrp_paisa, pack_type, net_qty, net_unit, gallery_keys,
			   variant_group_id, variant_label, variant_order, phonetic_aliases, in_stock, availability_slots,
			   translations, submitted_at, drug_schedule, hsn_code)
			values ($1, $2::app_brand, $3, $4, $5, $6, 0, 0,
			        $7, $8, $9, $10, $11, $12, $13, $14,
			        $15, $16, $17, 'PENDING_REVIEW'::product_status, $18, $19,
			        $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30::jsonb,
			        $31::jsonb, now(), $32, $33)`,
			row.rowID, app, category, name,
			searchTokens(name, category, e.Desc, taxonomyName, taxonomyQuery), row.pricePaisa,
			strings.TrimSpace(e.Emoji), imageURLForWrite(r.cdnBase, e.ImageURL, deref(e.ImageKey)), e.ImageKey, e.ImageAssetID,
			strings.TrimSpace(e.Desc), row.pack.Unit, storeID, e.IsPrescription, e.IsVeg,
			attrJSON, taxonomyPtr, nameTA, descTA,
			row.mrpRupees*100, nullIfEmpty(row.pack.PackType), row.pack.NetQty,
			nullIfEmpty(row.pack.NetUnit), galleryKeys,
			nullIfEmpty(groupID), nullIfEmpty(row.pack.Label), row.order,
			translit.Aliases(name, nameTA), row.inStock, slotsJSON(e.AvailabilitySlots),
			string(translationsJSON), schedule, hsnCode); err != nil {
			return SellerProduct{}, false, err
		}
		if _, err := tx.Exec(ctx, `
			insert into inventory.stock
			  (product_id, available, price_paisa, eta, is_prescription)
			values ($1, true, $2, '', $3)`,
			row.rowID, row.pricePaisa, e.IsPrescription); err != nil {
			return SellerProduct{}, false, err
		}
	}
	// ?variantOf=<id>: a base product created before variant groups existed has no group id, so
	// "Add → Choose an option" could never link its first size. Adopt it into this group in the
	// same transaction (only when the base is still ungrouped, so an existing group is never split).
	if baseID := strings.TrimSpace(e.VariantOf); baseID != "" && groupID != "" {
		if _, err := tx.Exec(ctx, `
			update catalog.products
			   set variant_group_id = $2
			 where id = $1 and variant_group_id is null and deleted_at is null`,
			baseID, groupID); err != nil {
			return SellerProduct{}, false, err
		}
	}
	if len(e.Translations) > 0 {
		// The listing's name in the four translated languages, written once per save; the 0214
		// trigger copies each language that has no name_<lang> column into it.
		payload, err := json.Marshal(e.Translations)
		if err != nil {
			return SellerProduct{}, false, err
		}
		if _, err := tx.Exec(ctx, `
			update catalog.products
			   set translations = $2::jsonb
			 where id = $1`, firstID, payload); err != nil {
			return SellerProduct{}, false, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return SellerProduct{}, false, err
	}
	return r.sellerProductByID(ctx, firstID)
}

// searchTokens mirrors the client tokenizer: lowercase, split on non [a-z0-9], de-duplicated.
func searchTokens(parts ...string) []string {
	seen := make(map[string]struct{})
	out := make([]string, 0, 24)
	for _, part := range parts {
		for _, token := range strings.FieldsFunc(strings.ToLower(part), func(r rune) bool {
			return !((r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'))
		}) {
			if _, ok := seen[token]; ok {
				continue
			}
			seen[token] = struct{}{}
			out = append(out, token)
		}
	}
	return out
}

// newProductID returns an app-prefixed id (e.g. "ma-1a2b3c4d5e"). Random so a seller cannot pick a
// collision-prone, client-controlled primary key.
func newProductID(app string) string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	prefix := strings.ToLower(app)
	if len(prefix) > 2 {
		prefix = prefix[:2]
	}
	return prefix + "-" + hex.EncodeToString(b)
}

// ProductEdit is the seller price/stock/image edit payload (money in whole rupees; nil = leave
// unchanged). ImageKey/ImageAssetID link a confirmed media asset; a pointer to "" clears the image.
type ProductEdit struct {
	// Translations is the product's name/description per language (`ta` / `kn` / `hi` / `ml`). nil
	// leaves the stored map alone; the 0214 trigger fills a language with no name_<lang> column.
	Translations map[string]map[string]string
	Price        *int64
	// InStock flips the seller's In stock / Out of stock toggle (nil = leave unchanged). The numeric
	// stock counts it replaced are gone (0187).
	InStock            *bool
	Available          *bool
	Eta                *string
	ImageKey           *string
	ImageAssetID       *string
	Name               *string
	Description        *string
	NameTA             *string
	DescriptionTA      *string
	Category           *string
	TaxonomyCategoryID *string
	IsVeg              *bool
	IsPrescription     *bool
	DrugSchedule       *string
	HSNCode            *string
	// Rich PDP attributes (0137). Nil = leave unchanged; a pointer to "" clears a text column.
	Mrp            *int64 // rupees
	PackType       *string
	NetQty         *float64
	NetUnit        *string
	GalleryKeys    *[]string
	VariantGroupID *string
	VariantLabel   *string
	VariantOrder   *int
	// BatchNo/ExpiryDate are the lot metadata (0123). nil keeps the current value; a pointer to an
	// empty string clears the column. ExpiryDate is a YYYY-MM-DD string ("" clears it).
	BatchNo    *string
	ExpiryDate *string
	// Options syncs the whole pack group in the same transaction: rows whose ID matches are updated,
	// rows without an ID are inserted under the same variant_group_id, and live siblings missing from
	// the list are soft deleted. nil leaves the group untouched (price/stock-only edits).
	Options *[]ProductOption
	// AvailabilitySlots replaces the item's IST selling windows (0195) when non-nil. Like InStock it
	// writes straight through, so an ACTIVE listing starts or stops selling at once without a review.
	AvailabilitySlots *[]storehours.TimeSlot
	// Resubmit moves a CHANGES_REQUESTED/REJECTED listing back into PENDING_REVIEW (and stamps
	// submitted_at) inside the edit transaction. Only the seller path sets it — an admin editing a
	// listing keeps its review status so the approve / request-changes decision stays theirs.
	Resubmit bool
}

// UpdateProduct edits price/stock for a seller's product. The row must belong to sellerID, or
// to a seller in district (strict); passing neither is the super-admin case. Price is written to
// both catalog.products and inventory.stock so the two stay in lockstep. Returns ok=false when the
// product is absent or outside the caller's scope.
func (r *Repo) UpdateProduct(ctx context.Context, id, sellerID, district string, e ProductEdit) (SellerProduct, bool, error) {
	if r.pool == nil {
		return SellerProduct{}, false, fmt.Errorf("catalog: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return SellerProduct{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var (
		owner           *string
		ownerDistrict   string
		app             string
		storeCategory   string
		storeCategoryNm string
		curName         string
		curDesc         string
		curCategory     string
		curTaxonomy     string
		curPackType     string
		curNetQty       *float64
		curNetUnit      string
		curMrpPaisa     *int64
		curGroupID      string
		curStatus       string
	)
	if err := tx.QueryRow(ctx, `
		select st.seller_id, coalesce(se.district_code, ''), st.app::text, p.name,
		       coalesce(p.desc_text,''), p.category, coalesce(p.taxonomy_category_id, ''),
		       coalesce(p.pack_type,''), p.net_qty, coalesce(p.net_unit,''), p.mrp_paisa,
		       coalesce(p.variant_group_id,''), p.status::text,
		       coalesce(st.seller_category_id, ''), coalesce(sc.name, '')
		  from catalog.products p
		  join directory.stores st on st.id = p.store_id
		  left join sellers.sellers se on se.seller_id = st.seller_id
		  left join taxonomy.categories sc on sc.id = st.seller_category_id
		 where p.id = $1 and p.deleted_at is null
		 for update of p`, id).Scan(&owner, &ownerDistrict, &app, &curName, &curDesc, &curCategory, &curTaxonomy,
		&curPackType, &curNetQty, &curNetUnit, &curMrpPaisa, &curGroupID, &curStatus,
		&storeCategory, &storeCategoryNm); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SellerProduct{}, false, nil
		}
		return SellerProduct{}, false, err
	}
	switch {
	case sellerID != "":
		if owner == nil || *owner != sellerID {
			return SellerProduct{}, false, nil
		}
	case district != "":
		if owner == nil || ownerDistrict != district {
			return SellerProduct{}, false, nil
		}
	}
	var newSchedule string
	if e.DrugSchedule != nil {
		s, err := NormalizeDrugSchedule(*e.DrugSchedule)
		if err != nil {
			return SellerProduct{}, false, err
		}
		newSchedule = s
	}
	var newHSN string
	if e.HSNCode != nil {
		s, err := NormalizeHSNCode(*e.HSNCode)
		if err != nil {
			return SellerProduct{}, false, err
		}
		newHSN = s
	}
	newName, newDesc, newCategory := curName, curDesc, curCategory
	if e.Name != nil || e.Description != nil || e.NameTA != nil || e.DescriptionTA != nil || e.Category != nil || e.TaxonomyCategoryID != nil || e.IsVeg != nil || e.IsPrescription != nil {
		if e.Name != nil {
			newName = strings.TrimSpace(*e.Name)
		}
		if e.Description != nil {
			newDesc = strings.TrimSpace(*e.Description)
		}
		if e.Category != nil {
			newCategory = strings.TrimSpace(*e.Category)
		}
		taxonomyID := curTaxonomy
		if e.TaxonomyCategoryID != nil {
			taxonomyID = strings.TrimSpace(*e.TaxonomyCategoryID)
		}
		taxonomyName, taxonomyQuery := "", ""
		if taxonomyID != "" {
			tax, err := r.taxonomyLeaf(ctx, tx, app, taxonomyID)
			if err != nil {
				return SellerProduct{}, false, err
			}
			taxonomyName, taxonomyQuery = tax.Name, tax.Query
			// 0192: editing a product may not move it outside the root category the shop registered for.
			if err := enforceStoreCategory(sellerID, app, storeCategory, storeCategoryNm, tax); err != nil {
				return SellerProduct{}, false, err
			}
			if newCategory == "" {
				newCategory = taxonomyName
			}
		}
		var taxonomyPtr *string
		if taxonomyID != "" {
			taxonomyPtr = &taxonomyID
		}
		// An empty submitted Tamil name is filled from the English one; a missing
		// field (nil) leaves the stored spelling alone. Every other language with no
		// authored text is filled from the same transliteration pass.
		submitTA := trimPtr(e.NameTA)
		nameTA := submitTA
		if submitTA != nil && *submitTA == "" {
			nameTA = nullIfEmpty(translit.Tamil(newName))
		}
		if _, err := tx.Exec(ctx, `
			update catalog.products
			   set name            = $2,
			       desc_text       = $3,
			       category        = $4,
			       search_tokens   = $5,
			       is_veg          = coalesce($6, is_veg),
			       is_prescription = coalesce($7, is_prescription),
			       taxonomy_category_id = $8,
			       name_ta             = coalesce($9, name_ta),
			       desc_text_ta        = coalesce($10, desc_text_ta),
			       phonetic_aliases    = $11
			 where id = $1`,
			id, newName, newDesc, newCategory,
			searchTokens(newName, newCategory, newDesc, taxonomyName, taxonomyQuery),
			e.IsVeg, e.IsPrescription, taxonomyPtr, nameTA, trimPtr(e.DescriptionTA),
			translit.Aliases(newName, deref(nameTA))); err != nil {
			return SellerProduct{}, false, err
		}
	}
	if e.Price != nil {
		if _, err := tx.Exec(ctx, `
			update catalog.products
			   set price_paisa = coalesce($2, price_paisa)
			 where id = $1`, id, mul100(e.Price)); err != nil {
			return SellerProduct{}, false, err
		}
	}
	if e.DrugSchedule != nil {
		if _, err := tx.Exec(ctx, `
			update catalog.products
			   set drug_schedule = $2,
			       is_prescription = case when $2 <> 'OTC' then true else is_prescription end
			 where id = $1`, id, newSchedule); err != nil {
			return SellerProduct{}, false, err
		}
	}
	if e.HSNCode != nil {
		if _, err := tx.Exec(ctx, `
			update catalog.products
			   set hsn_code = $2
			 where id = $1`, id, newHSN); err != nil {
			return SellerProduct{}, false, err
		}
	}
	if e.Translations != nil || e.Name != nil || e.NameTA != nil {
		// The seller authored the same name in all five languages (or changed the English
		// name): one jsonb write per save, with any blank language filled from the
		// deterministic transliteration so no language column stays behind.
		merged := mergeTranslations(e.Translations, newName, deref(trimPtr(e.NameTA)))
		if payload, err := json.Marshal(merged); err == nil && len(merged) > 0 {
			if _, err := tx.Exec(ctx, `
				update catalog.products
				   set translations = $2::jsonb
				 where id = $1`, id, payload); err != nil {
				return SellerProduct{}, false, err
			}
		}
	}
	if e.Mrp != nil {
		if *e.Mrp < 0 || *e.Mrp > 10_000_000 {
			return SellerProduct{}, false, fmt.Errorf("catalog: invalid mrp")
		}
		if _, err := tx.Exec(ctx, `
			update catalog.products
			   set mrp_paisa = case when $2 <= 0 then null else $2 end
			 where id = $1`, id, *e.Mrp*100); err != nil {
			return SellerProduct{}, false, err
		}
	}
	if e.PackType != nil || e.NetQty != nil || e.NetUnit != nil {
		packType := curPackType
		netQty := curNetQty
		netUnit := curNetUnit
		if e.PackType != nil {
			packType = strings.TrimSpace(*e.PackType)
		}
		if e.NetQty != nil {
			netQty = e.NetQty
		}
		if e.NetUnit != nil {
			netUnit = strings.TrimSpace(*e.NetUnit)
		}
		if packType != "" {
			if !ValidPackType(packType) {
				return SellerProduct{}, false, fmt.Errorf("catalog: invalid pack type")
			}
			if lock, ok := packUnitLocks(packType); ok {
				netUnit = lock
			} else {
				if netUnit == "" {
					netUnit = "piece"
				}
				if !ValidNetUnit(netUnit) {
					return SellerProduct{}, false, fmt.Errorf("catalog: invalid net unit")
				}
			}
			if netQty == nil || *netQty <= 0 {
				return SellerProduct{}, false, fmt.Errorf("catalog: net quantity is required")
			}
		}
		derived := deriveUnit(packType, netQty, netUnit)
		if _, err := tx.Exec(ctx, `
			update catalog.products
			   set pack_type = nullif($2, ''),
			       net_qty   = $3,
			       net_unit  = nullif($4, ''),
			       unit      = nullif($5, '')
			 where id = $1`, id, packType, netQty, netUnit, derived); err != nil {
			return SellerProduct{}, false, err
		}
	}
	if e.GalleryKeys != nil {
		if _, err := tx.Exec(ctx, `
			update catalog.products
			   set gallery_keys = $2
			 where id = $1`, id, normalizeGalleryKeys(*e.GalleryKeys)); err != nil {
			return SellerProduct{}, false, err
		}
	}
	if e.VariantLabel != nil {
		if label := strings.TrimSpace(*e.VariantLabel); label != "" {
			// A pack label is unique per group (products_variant_group_label_uidx): catch a rename that
			// reuses a sibling's label here, before the unique index can turn it into a 500.
			targetGroup := ""
			if e.VariantGroupID != nil {
				targetGroup = strings.TrimSpace(*e.VariantGroupID)
			} else if err := tx.QueryRow(ctx, `
				select coalesce(variant_group_id, '') from catalog.products where id = $1`, id).
				Scan(&targetGroup); err != nil {
				return SellerProduct{}, false, err
			}
			if err := ensureVariantLabelsFree(ctx, tx, targetGroup, "", []string{label}, []string{id}); err != nil {
				return SellerProduct{}, false, err
			}
		}
	}
	if e.VariantGroupID != nil || e.VariantLabel != nil || e.VariantOrder != nil {
		if _, err := tx.Exec(ctx, `
			update catalog.products
			   set variant_group_id = case when $2::bool then nullif($3,'') else variant_group_id end,
			       variant_label    = case when $4::bool then nullif($5,'') else variant_label end,
			       variant_order    = coalesce($6, variant_order)
			 where id = $1`,
			id,
			e.VariantGroupID != nil, trimPtr(e.VariantGroupID),
			e.VariantLabel != nil, trimPtr(e.VariantLabel),
			e.VariantOrder); err != nil {
			return SellerProduct{}, false, err
		}
	}
	if e.ImageKey != nil || e.ImageAssetID != nil {
		// A replacement key also rewrites image_url, so the persisted row never depends on the
		// reader having a media base of its own. A cleared key clears the URL in the same statement:
		// the two columns are one image and must never point at different objects.
		if _, err := tx.Exec(ctx, `
			update catalog.products
			   set image_key      = coalesce($2, image_key),
			       image_asset_id = coalesce($3, image_asset_id),
			       image_url      = case
			           when $2::text is null then image_url
			           when $2::text = '' then ''
			           when $4 <> '' then $4 || '/' || $2::text
			           else ''
			       end
			 where id = $1`, id, e.ImageKey, e.ImageAssetID, r.cdnBase); err != nil {
			return SellerProduct{}, false, err
		}
	}
	if e.InStock != nil {
		if _, err := tx.Exec(ctx, `
			update catalog.products
			   set in_stock = $2
			 where id = $1`, id, *e.InStock); err != nil {
			return SellerProduct{}, false, err
		}
	}
	if e.AvailabilitySlots != nil {
		slots, err := encodeSlots(*e.AvailabilitySlots)
		if err != nil {
			return SellerProduct{}, false, err
		}
		if _, err := tx.Exec(ctx, `
			update catalog.products s
			   set availability_slots = $2::jsonb
			 where s.id = $1
			    or (s.deleted_at is null
			        and s.variant_group_id is not null
			        and s.variant_group_id = (select p.variant_group_id
			                                    from catalog.products p
			                                   where p.id = $1))`, id, slots); err != nil {
			return SellerProduct{}, false, err
		}
	}
	resubmitted := false
	if e.Resubmit && (curStatus == "CHANGES_REQUESTED" || curStatus == "REJECTED" || curStatus == "DRAFT") {
		// The seller resubmits the product, not one pack: every live option sharing its
		// variant_group_id re-enters the review queue in the same transaction, otherwise a group
		// could sit in two moderation states at once. id / variant_group_id stay put so Super Admin
		// sees the updated listing inside the same review item; the old note is cleared group-wide
		// for the same reason.
		if _, err := tx.Exec(ctx, `
			update catalog.products p
			   set status = 'PENDING_REVIEW'::product_status,
			       review_reason = null,
			       submitted_at = now()
			 from catalog.products t
			 where (p.id = t.id or (t.variant_group_id is not null and p.variant_group_id = t.variant_group_id))
			   and t.id = $1
			   and p.deleted_at is null`, id); err != nil {
			return SellerProduct{}, false, err
		}
		resubmitted = true
	}
	if e.Options != nil {
		if err := r.syncProductOptions(ctx, tx, id, curGroupID, app, *e.Options); err != nil {
			return SellerProduct{}, false, err
		}
	}
	if e.Available != nil || e.Price != nil || e.Eta != nil || e.IsPrescription != nil ||
		e.BatchNo != nil || e.ExpiryDate != nil {
		// Batch/expiry clear on an explicit empty string rather than keeping the old value, so a
		// seller can retire a lot. A null pointer still means "leave it alone".
		if _, err := tx.Exec(ctx, `
			update inventory.stock
			   set price_paisa     = coalesce($2, price_paisa),
			       available       = coalesce($3, available),
			       eta             = coalesce($4, eta),
			       is_prescription = coalesce($5, is_prescription),
			       batch_no        = case when $6::bool then nullif($7,'') else batch_no end,
			       expiry_date     = case when $8::bool then nullif($9,'')::date else expiry_date end,
			       updated_at      = now()
			 where product_id = $1`, id,
			mul100(e.Price), e.Available, e.Eta, e.IsPrescription,
			e.BatchNo != nil, trimPtr(e.BatchNo),
			e.ExpiryDate != nil, trimPtr(e.ExpiryDate)); err != nil {
			return SellerProduct{}, false, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return SellerProduct{}, false, err
	}
	p, found, err := r.sellerProductByID(ctx, id)
	if err != nil || !found {
		return p, found, err
	}
	p.Resubmitted = resubmitted
	return p, true, nil
}

// syncProductOptions reconciles one variant group with the pack rows the client submitted, inside the
// caller's transaction. Rows with an ID are updated, rows without one are inserted as new siblings of
// the same variant_group_id, and live siblings the client dropped are soft deleted. The group's
// editorial columns (name/description/Tamil/category/image/flags) are then spread from the edited row
// so every pack of one product reads the same in the storefront and the review queue.
func (r *Repo) syncProductOptions(ctx context.Context, tx pgx.Tx, baseID, groupID, app string, options []ProductOption) error {
	group := strings.TrimSpace(groupID)
	if group == "" {
		group = newVariantGroupID()
	}
	// The base row joins the group before its siblings are written, so a listing created before groups
	// existed (or a first pack added to a single-option product) is adopted rather than orphaned.
	if _, err := tx.Exec(ctx, `
		update catalog.products
		   set variant_group_id = $2
		 where id = $1 and variant_group_id is null`, baseID, group); err != nil {
		return err
	}
	// Resolve every submitted row first: a pack label must be unique inside the group (0196 index),
	// so a collision is rejected before anything is written instead of surfacing as a 500.
	type resolvedRow struct {
		id         string
		pack       resolvedPack
		pricePaisa int64
		mrpPaisa   int64
		inStock    bool
	}
	resolvedRows := make([]resolvedRow, 0, len(options))
	labels := make([]string, 0, len(options))
	requestIDs := make([]string, 0, len(options))
	for _, opt := range options {
		pack, err := resolvePackFields(opt.PackType, opt.NetUnit, opt.NetQty, opt.VariantLabel, "")
		if err != nil {
			return err
		}
		if opt.Price <= 0 || opt.Price > 10_000_000 {
			return fmt.Errorf("catalog: invalid price")
		}
		mrp := opt.Price
		if opt.Mrp != nil {
			mrp = *opt.Mrp
		}
		if mrp < opt.Price || mrp > 10_000_000 {
			return fmt.Errorf("catalog: invalid mrp")
		}
		inStock := true
		if opt.InStock != nil {
			inStock = *opt.InStock
		}
		rowID := strings.TrimSpace(opt.ID)
		if rowID != "" {
			requestIDs = append(requestIDs, rowID)
		}
		resolvedRows = append(resolvedRows, resolvedRow{
			id: rowID, pack: pack, pricePaisa: opt.Price * 100, mrpPaisa: mrp * 100, inStock: inStock,
		})
		labels = append(labels, pack.Label)
	}
	keep := make([]string, 0, len(requestIDs)+1)
	keep = append(keep, baseID)
	keep = append(keep, requestIDs...)
	// Dropped packs leave the group before any pack is written: their labels must be free so a
	// renamed or newly added pack may reuse one without tripping the unique index mid-transaction.
	if _, err := tx.Exec(ctx, `
		update catalog.products
		   set deleted_at = now(), delete_reason = 'Pack option removed'
		 where variant_group_id = $1 and deleted_at is null and not (id = any($2))`,
		group, keep); err != nil {
		return err
	}
	// Checked after the drop, so a label a removed pack frees may be taken by a pack in this save.
	if err := ensureVariantLabelsFree(ctx, tx, group, "", labels, requestIDs); err != nil {
		return err
	}
	// Detach the labels of the rows this request rewrites so two packs may swap labels in one save
	// without a transient duplicate; each final label is written back in the loop below.
	if len(requestIDs) > 0 {
		if _, err := tx.Exec(ctx, `
			update catalog.products
			   set variant_label = null
			 where variant_group_id = $1 and id = any($2) and deleted_at is null`,
			group, requestIDs); err != nil {
			return err
		}
	}
	for i, row := range resolvedRows {
		pricePaisa := row.pricePaisa
		if row.id != "" {
			tag, err := tx.Exec(ctx, `
				update catalog.products
				   set price_paisa   = $2,
				       mrp_paisa     = $3,
				       pack_type     = nullif($4,''),
				       net_qty       = $5,
				       net_unit      = nullif($6,''),
				       unit          = nullif($7,''),
				       variant_label = nullif($8,''),
				       variant_order = $9,
				       in_stock      = $10
				 where id = $1 and deleted_at is null
				   and (id = $11 or variant_group_id = $12)`,
				row.id, pricePaisa, row.mrpPaisa, row.pack.PackType, row.pack.NetQty,
				row.pack.NetUnit, row.pack.Unit, row.pack.Label, i, row.inStock,
				baseID, group)
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				return fmt.Errorf("catalog: unknown pack option")
			}
			// The stock row follows the option's own switch: saving a pack that the seller marked out of
			// stock must not silently make it orderable again (availability is in_stock AND available).
			if _, err := tx.Exec(ctx, `
				update inventory.stock
				   set price_paisa = $2, available = $3, updated_at = now()
				 where product_id = $1`, row.id, pricePaisa, row.inStock); err != nil {
				return err
			}
			continue
		}
		// A newly added pack row copies the base listing's editorial columns and overrides the pack.
		newID := newProductID(app)
		if _, err := tx.Exec(ctx, `
			insert into catalog.products
			  (id, app, category, name, search_tokens, price_paisa, rating, reviews_count, emoji,
			   image_url, image_key, image_asset_id, desc_text, unit, store_id, is_prescription,
			   is_veg, attributes, taxonomy_category_id, status, name_ta, desc_text_ta, mrp_paisa,
			   pack_type, net_qty, net_unit, gallery_keys, variant_group_id, variant_label,
			   variant_order, phonetic_aliases, in_stock, availability_slots, submitted_at)
			select $2, b.app, b.category, b.name, b.search_tokens, $3, b.rating, b.reviews_count,
			       b.emoji, b.image_url, b.image_key, b.image_asset_id, b.desc_text, $4, b.store_id,
			       b.is_prescription, b.is_veg, b.attributes, b.taxonomy_category_id, b.status,
			       b.name_ta, b.desc_text_ta, $5, nullif($6,''), $7, nullif($8,''), b.gallery_keys,
			       $9, nullif($10,''), $11, b.phonetic_aliases, $12, b.availability_slots, b.submitted_at
			  from catalog.products b
			 where b.id = $1`, baseID, newID, pricePaisa, row.pack.Unit, row.mrpPaisa,
			row.pack.PackType, row.pack.NetQty, row.pack.NetUnit, group, row.pack.Label, i,
			row.inStock); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			insert into inventory.stock (product_id, available, price_paisa, eta, is_prescription)
			select $2, true, $3, coalesce(s.eta,''), s.is_prescription
			  from inventory.stock s where s.product_id = $1`, baseID, newID, pricePaisa); err != nil {
			return err
		}
	}
	if group != "" {
		// One product, one story: every live sibling shares the edited row's editorial columns and
		// review status (so a resubmission moves the whole group back into the queue together).
		if _, err := tx.Exec(ctx, `
			update catalog.products s
			   set name = b.name, search_tokens = b.search_tokens, desc_text = b.desc_text,
			       name_ta = b.name_ta, desc_text_ta = b.desc_text_ta, category = b.category,
			       taxonomy_category_id = b.taxonomy_category_id, is_veg = b.is_veg,
			       is_prescription = b.is_prescription, image_url = b.image_url,
			       image_key = b.image_key, image_asset_id = b.image_asset_id,
			       gallery_keys = b.gallery_keys, attributes = b.attributes,
			       phonetic_aliases = b.phonetic_aliases, status = b.status,
			       submitted_at = b.submitted_at, availability_slots = b.availability_slots
			  from catalog.products b
			 where b.id = $1 and s.variant_group_id = $2 and s.id <> b.id and s.deleted_at is null`,
			baseID, group); err != nil {
			return err
		}
	}
	return nil
}

// SoftDeleteProduct moves a listing to the trash (deleted_at = now()) instead of removing the row.
// Scope matches UpdateProduct: seller_id for a seller, strict district for a district admin, neither
// for a super admin. Returns ok=false when the product is absent, already deleted, or out of scope.
func (r *Repo) SoftDeleteProduct(ctx context.Context, id, sellerID, district, reason string) (SellerProduct, bool, error) {
	if r.pool == nil {
		return SellerProduct{}, false, fmt.Errorf("catalog: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update catalog.products p
		   set deleted_at = now(), delete_reason = $4
		 from directory.stores st
		 where p.id = $1 and st.id = p.store_id and p.deleted_at is null and (
		       ($2 <> '' and st.seller_id = $2) or
		       ($3 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = st.seller_id and se.district_code = $3)) or
		       ($2 = '' and $3 = ''))`,
		id, sellerID, district, strings.TrimSpace(reason))
	if err != nil {
		return SellerProduct{}, false, err
	}
	if tag.RowsAffected() == 0 {
		return SellerProduct{}, false, nil
	}
	return r.sellerProductByID(ctx, id)
}

// DeleteProductGroup soft-deletes every live option of one variant group and returns the rows that
// moved. A seller-managed product is one thing in the console but many catalog.products rows, so
// deleting it takes the whole group to the trash together; scope is identical to SoftDeleteProduct,
// and a group outside it moves nothing. Restore/purge stay per row.
func (r *Repo) DeleteProductGroup(ctx context.Context, sellerID, district, variantGroupID, reason string) ([]SellerProduct, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	groupID := strings.TrimSpace(variantGroupID)
	if groupID == "" {
		return nil, fmt.Errorf("catalog: variant group is required")
	}
	rows, err := r.pool.Query(ctx, `
		update catalog.products p
		   set deleted_at = now(), delete_reason = $4
		 from directory.stores st
		 where p.variant_group_id = $1 and st.id = p.store_id and p.deleted_at is null and (
		       ($2 <> '' and st.seller_id = $2) or
		       ($3 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = st.seller_id and se.district_code = $3)) or
		       ($2 = '' and $3 = ''))
		 returning p.id`, groupID, sellerID, district, strings.TrimSpace(reason))
	if err != nil {
		return nil, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	deleted := make([]SellerProduct, 0, len(ids))
	for _, id := range ids {
		p, found, err := r.sellerProductByID(ctx, id)
		if err != nil {
			return nil, err
		}
		if found {
			deleted = append(deleted, p)
		}
	}
	return deleted, nil
}

// RestoreProduct clears a soft delete so the listing returns to its previous status/lifecycle.
// Scope is identical to SoftDeleteProduct; ok=false when the row is absent, not deleted, or out of
// scope. A listing past the 7-day window may already have been purged and will read as not found.
func (r *Repo) RestoreProduct(ctx context.Context, id, sellerID, district string) (SellerProduct, bool, error) {
	if r.pool == nil {
		return SellerProduct{}, false, fmt.Errorf("catalog: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update catalog.products p
		   set deleted_at = null, delete_reason = ''
		 from directory.stores st
		 where p.id = $1 and st.id = p.store_id and p.deleted_at is not null and (
		       ($2 <> '' and st.seller_id = $2) or
		       ($3 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = st.seller_id and se.district_code = $3)) or
		       ($2 = '' and $3 = ''))`,
		id, sellerID, district)
	if err != nil {
		return SellerProduct{}, false, err
	}
	if tag.RowsAffected() == 0 {
		return SellerProduct{}, false, nil
	}
	return r.sellerProductByID(ctx, id)
}

// DeletedProducts lists the caller-scoped trash, newest deletion first.
func (r *Repo) DeletedProducts(ctx context.Context, sellerID, district string) ([]SellerProduct, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	rows, err := r.pool.Query(ctx, sellerProductSelect+`
		where p.deleted_at is not null
		  and ($1 = '' or st.seller_id = $1)
		  and ($2 = '' or exists (
		         select 1 from sellers.sellers se
		          where se.seller_id = st.seller_id and se.district_code = $2))
		order by p.deleted_at desc`, sellerID, district)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SellerProduct{}
	for rows.Next() {
		p, err := scanSellerProduct(rows, r.cdnBase)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// PurgeDeletedProducts permanently removes trash rows older than maxAge and their stock rows.
// Order history is preserved (it is a historical record, not a live catalogue row). Global sweep;
// callers run it with the productTrashWindow.
func (r *Repo) PurgeDeletedProducts(ctx context.Context, maxAge time.Duration) (int64, error) {
	if r.pool == nil {
		return 0, fmt.Errorf("catalog: database not configured")
	}
	cutoff := time.Now().Add(-maxAge)
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `
		delete from inventory.stock s
		 using catalog.products p
		 where s.product_id = p.id
		   and p.deleted_at is not null
		   and p.deleted_at < $1`, cutoff); err != nil {
		return 0, err
	}
	tag, err := tx.Exec(ctx, `
		delete from catalog.products
		 where deleted_at is not null and deleted_at < $1`, cutoff)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// PurgeProduct permanently removes one trashed listing and its stock row now (the console's
// "delete forever"). Scope matches RestoreProduct: seller, strict district, or super admin. Returns
// the store id for the caller's cache purge; ok=false when the row is missing, live, or out of scope.
func (r *Repo) PurgeProduct(ctx context.Context, id, sellerID, district string) (string, bool, error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("catalog: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return "", false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var storeID string
	err = tx.QueryRow(ctx, `
		select p.store_id
		  from catalog.products p
		  join directory.stores st on st.id = p.store_id
		 where p.id = $1 and p.deleted_at is not null and (
		       ($2 <> '' and st.seller_id = $2) or
		       ($3 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = st.seller_id and se.district_code = $3)) or
		       ($2 = '' and $3 = ''))`, id, sellerID, district).Scan(&storeID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", false, nil
		}
		return "", false, err
	}
	if _, err := tx.Exec(ctx, `delete from inventory.stock where product_id = $1`, id); err != nil {
		return "", false, err
	}
	tag, err := tx.Exec(ctx, `delete from catalog.products where id = $1 and deleted_at is not null`, id)
	if err != nil {
		return "", false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", false, err
	}
	return storeID, tag.RowsAffected() == 1, nil
}

// RecordView logs one customer-app visit to a live product (catalog.product_views, 0151). A
// signed-in customer counts once per product per IST day; a guest visit is recorded as its own row.
// The store and seller are resolved from the product in the same statement, so a view cannot be
// filed against a store the product does not belong to. ok=false when the product is missing or
// soft-deleted — callers treat that as "nothing to count", not an error.
func (r *Repo) RecordView(ctx context.Context, productID, customerID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("catalog: database not configured")
	}
	var viewer any
	if customerID != "" {
		viewer = customerID
	}
	tag, err := r.pool.Exec(ctx, `
		insert into catalog.product_views (product_id, store_id, seller_id, customer_id)
		select p.id, p.store_id, st.seller_id, $2
		  from catalog.products p
		  join directory.stores st on st.id = p.store_id
		 where p.id = $1 and p.deleted_at is null
		on conflict (product_id, customer_id, viewed_on) where customer_id is not null do nothing`,
		productID, viewer)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// ProductWithSiblings loads one listing plus every live sibling sharing its variant_group_id, ordered
// by variant_order (the first element is always the requested id). Scope matches UpdateProduct:
// sellerID scopes to one seller, district scopes to that district, both empty means super admin.
func (r *Repo) ProductWithSiblings(ctx context.Context, id, sellerID, district string) ([]SellerProduct, bool, error) {
	if r.pool == nil {
		return nil, false, fmt.Errorf("catalog: database not configured")
	}
	base, err := scanSellerProduct(r.pool.QueryRow(ctx, sellerProductSelect+`
		 where p.id = $1 and p.deleted_at is null and (
		       ($2 <> '' and st.seller_id = $2) or
		       ($3 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = st.seller_id and se.district_code = $3)) or
		       ($2 = '' and $3 = ''))`, id, sellerID, district), r.cdnBase)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, false, nil
		}
		return nil, false, err
	}
	// The edit form loads what the seller authored in every language: the listing's own map rides
	// on this detail read only, so the list boards keep their slim projection.
	translations, err := r.productTranslations(ctx, base.ID)
	if err != nil {
		return nil, false, err
	}
	if len(translations) > 0 {
		base.Translations = translations
	}
	out := []SellerProduct{base}
	if base.VariantGroupID == "" {
		return out, true, nil
	}
	rows, err := r.pool.Query(ctx, sellerProductSelect+`
		 where p.variant_group_id = $1 and p.deleted_at is null
		 order by coalesce(p.variant_order, 0), p.id`, base.VariantGroupID)
	if err != nil {
		return nil, false, err
	}
	siblings, err := scanSellerProducts(rows, r.cdnBase)
	if err != nil {
		return nil, false, err
	}
	for _, s := range siblings {
		if s.ID != base.ID {
			out = append(out, s)
		}
	}
	return out, true, nil
}

func (r *Repo) sellerProductByID(ctx context.Context, id string) (SellerProduct, bool, error) {
	p, err := scanSellerProduct(r.pool.QueryRow(ctx, sellerProductSelect+` where p.id = $1`, id), r.cdnBase)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SellerProduct{}, false, nil
		}
		return SellerProduct{}, false, err
	}
	return p, true, nil
}

func mul100(v *int64) *int64 {
	if v == nil {
		return nil
	}
	r := *v * 100
	return &r
}

// trimPtr trims a optional edit string, preserving nil (= leave the column unchanged).
func trimPtr(v *string) *string {
	if v == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*v)
	return &trimmed
}

type sellerProductScanner interface{ Scan(dest ...any) error }

func scanSellerProduct(row sellerProductScanner, cdnBase string) (SellerProduct, error) {
	var (
		p         SellerProduct
		updatedAt time.Time
		deletedAt *time.Time
		expiry    *time.Time
		mrpPaisa  *int64
		attrsRaw  []byte
		slotsRaw  []byte
		submitted *time.Time
	)
	if err := row.Scan(&p.ID, &p.Name, &p.App, &p.Category, &p.Status, &p.SellerID, &p.StoreID,
		&p.Price, &p.Description, &p.Unit, &p.Emoji, &p.ImageURL, &p.ImageKey,
		&p.IsVeg, &p.IsPrescription, &p.InStock, &p.Available, &p.Eta, &p.BatchNo,
		&expiry, &p.ReviewReason, &updatedAt, &deletedAt, &p.DeleteReason,
		&p.NameTA, &p.DescriptionTA,
		&mrpPaisa, &p.PackType, &p.NetQty, &p.NetUnit,
		&submitted,
		&p.GalleryKeys, &p.VariantGroupID, &p.VariantLabel, &p.VariantOrder, &attrsRaw, &p.TaxonomyCategoryID,
		&p.ParentCategoryID, &p.ParentCategoryName, &p.GSTRatePct, &p.AllowedUnits, &p.PackSizeSpecs, &slotsRaw,
		&p.StoreName, &p.SellerName,
		&p.StockQty, &p.LowStockThreshold, &p.MinQty, &p.MaxQty,
		&p.DrugSchedule, &p.HSNCode); err != nil {
		return SellerProduct{}, err
	}
	if len(slotsRaw) > 0 {
		_ = json.Unmarshal(slotsRaw, &p.AvailabilitySlots)
	}
	if submitted != nil {
		p.SubmittedAt = submitted.UTC().Format(time.RFC3339)
	}
	if p.AllowedUnits == nil {
		p.AllowedUnits = []string{}
	}
	if p.PackSizeSpecs == nil {
		p.PackSizeSpecs = []string{}
	}
	if len(attrsRaw) > 0 {
		_ = json.Unmarshal(attrsRaw, &p.Attributes)
	}
	if expiry != nil {
		p.ExpiryDate = expiry.Format("2006-01-02")
	}
	p.PricePaisa = p.Price
	if mrpPaisa != nil {
		p.MrpPaisa = *mrpPaisa
		p.Mrp = *mrpPaisa / 100
	}
	// The stored row keeps image_key as the source of truth; only the response projection becomes a
	// displayable URL, so <img src> never receives a bare `r2:`/storage key. ImageKey stays intact for
	// the edit round-trip (the portal sends it back on update).
	// An explicit legacy URL is the seller's own choice and survives a key; without one, the key
	// resolves against the media base.
	if p.ImageURL == "" {
		p.ImageURL = mediaURL(cdnBase, p.ImageURL, &p.ImageKey)
	}
	p.Price /= 100
	p.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	if deletedAt != nil {
		p.DeletedAt = deletedAt.UTC().Format(time.RFC3339)
		p.PurgeAt = deletedAt.Add(productTrashWindow).UTC().Format(time.RFC3339)
	}
	return p, nil
}

// productTrashWindow is how long a soft-deleted listing stays restorable before it is purged.
const productTrashWindow = 7 * 24 * time.Hour

func scanSellerProducts(rows pgx.Rows, cdnBase string) ([]SellerProduct, error) {
	out := []SellerProduct{}
	for rows.Next() {
		p, err := scanSellerProduct(rows, cdnBase)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// ProductApp returns a product's vertical so a scoped district admin's moderation can be checked
// before any write. ok=false when the product is absent.
func (r *Repo) ProductApp(ctx context.Context, id string) (string, bool, error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("catalog: database not configured")
	}
	var app string
	err := r.pool.QueryRow(ctx, `select app::text from catalog.products where id = $1`, id).Scan(&app)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return app, true, nil
}

// ProductAdminLock reports the Super Admin lock state (0224) of a catalog product so a seller's
// edit/delete/status/stock write can refuse a locked listing instead of silently overwriting it.
// ok=false when the product is absent.
func (r *Repo) ProductAdminLock(ctx context.Context, id string) (locked bool, reason string, ok bool, err error) {
	if r.pool == nil {
		return false, "", false, fmt.Errorf("catalog: database not configured")
	}
	err = r.pool.QueryRow(ctx,
		`select admin_locked_disabled, coalesce(admin_lock_reason, '') from catalog.products where id = $1`, id).
		Scan(&locked, &reason)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, "", false, nil
	}
	if err != nil {
		return false, "", false, err
	}
	return locked, reason, true, nil
}

// SetAdminOverride applies the Super Admin's listing override (0224): admin_locked_disabled plus an
// optional reason. found=false when the product is absent. Reason is cleared when disabled=false.
func (r *Repo) SetAdminOverride(ctx context.Context, id string, disabled bool, reason string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("catalog: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update catalog.products
		   set admin_locked_disabled = $2,
		       admin_lock_reason     = case when $2 then nullif($3, '') else null end
		 where id = $1`, id, disabled, reason)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// SellerCombo is one seller-created bundle (catalog.seller_combos, 0223/0224).
type SellerCombo struct {
	ComboID        string                       `json:"comboId"`
	SellerID       string                       `json:"sellerId"`
	StoreID        string                       `json:"storeId"`
	StoreName      string                       `json:"storeName,omitempty"`
	SellerName     string                       `json:"sellerName,omitempty"`
	Name           string                       `json:"name"`
	Translations   map[string]map[string]string `json:"translations,omitempty"`
	ItemIDs        []string                     `json:"itemIds"`
	ComboPricePaisa int64                       `json:"comboPricePaisa"`
	ViewsCount     int64                        `json:"viewsCount"`
	OrdersCount    int64                        `json:"ordersCount"`
	ConversionPct  float64                      `json:"conversionPct"`
	Active         bool                         `json:"active"`
	CreatedAt      string                       `json:"createdAt,omitempty"`
}

const comboSelect = `
select c.combo_id, c.seller_id, c.store_id, coalesce(st.name, ''), coalesce(sl.owner_name, ''),
       c.name, c.translations, c.item_ids, c.combo_price_paisa, c.views_count, c.orders_count,
       c.active, c.created_at
  from catalog.seller_combos c
  left join directory.stores st on st.id = c.store_id
  left join sellers.sellers sl on sl.seller_id = c.seller_id`

func scanCombo(row pgx.Row) (SellerCombo, error) {
	var c SellerCombo
	var raw []byte
	var created time.Time
	if err := row.Scan(&c.ComboID, &c.SellerID, &c.StoreID, &c.StoreName, &c.SellerName,
		&c.Name, &raw, &c.ItemIDs, &c.ComboPricePaisa, &c.ViewsCount, &c.OrdersCount,
		&c.Active, &created); err != nil {
		return SellerCombo{}, err
	}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &c.Translations)
	}
	if c.ViewsCount > 0 {
		c.ConversionPct = float64(c.OrdersCount) * 100 / float64(c.ViewsCount)
	}
	c.CreatedAt = created.UTC().Format(time.RFC3339)
	return c, nil
}

func scanCombos(rows pgx.Rows) ([]SellerCombo, error) {
	out := []SellerCombo{}
	for rows.Next() {
		c, err := scanCombo(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// SellerCombos lists a seller's own combos (or a district's combos for a district admin).
func (r *Repo) SellerCombos(ctx context.Context, sellerID, district string) ([]SellerCombo, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	rows, err := r.pool.Query(ctx, comboSelect+`
		where ($1 = '' or c.seller_id = $1)
		  and ($2 = '' or exists (
		         select 1 from sellers.sellers se
		          where se.seller_id = c.seller_id and se.district_code = $2))
		order by c.created_at desc`, sellerID, district)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanCombos(rows)
}

// AdminCombos lists every seller combo (scoped by district/state) with its conversion rate.
func (r *Repo) AdminCombos(ctx context.Context, district, state string, limit int) ([]SellerCombo, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	rows, err := r.pool.Query(ctx, comboSelect+`
		where ($1 = '' or exists (
		         select 1 from sellers.sellers se
		          where se.seller_id = c.seller_id and se.district_code = $1))
		  and ($2 = '' or exists (
		         select 1 from sellers.sellers se
		          where se.seller_id = c.seller_id and se.state_code = $2))
		order by c.orders_count desc, c.views_count desc
		limit $3`, district, state, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanCombos(rows)
}

// UpsertCombo creates or updates a seller's combo, validating that its store belongs to the
// seller (or district admin scope) and that it bundles at least two items.
func (r *Repo) UpsertCombo(ctx context.Context, sellerID, district, comboID, storeID, name string,
	translations map[string]map[string]string, itemIDs []string, pricePaisa int64, active bool) (SellerCombo, bool, error) {
	if r.pool == nil {
		return SellerCombo{}, false, fmt.Errorf("catalog: database not configured")
	}
	if strings.TrimSpace(name) == "" || len(itemIDs) < 2 || pricePaisa <= 0 {
		return SellerCombo{}, false, fmt.Errorf("catalog: combo needs a name, 2+ items and a price")
	}
	if comboID == "" {
		b := make([]byte, 8)
		_, _ = rand.Read(b)
		comboID = "cmb-" + hex.EncodeToString(b)
	}
	if translations == nil {
		translations = mergeTranslations(nil, name, "")
	}
	raw, _ := json.Marshal(translations)
	var outID string
	err := r.pool.QueryRow(ctx, `
		insert into catalog.seller_combos
		  (combo_id, seller_id, store_id, name, translations, item_ids, combo_price_paisa, active)
		select $1, $2, $3, $4, $5::jsonb, $6, $7, $8
		 where ($2 = '' or exists (
		        select 1 from directory.stores st
		         where st.id = $3 and st.seller_id = $2
		           and ($9 = '' or exists (
		                select 1 from sellers.sellers se
		                 where se.seller_id = $2 and se.district_code = $9))))
		on conflict (combo_id) do update
		   set name = excluded.name, translations = excluded.translations,
		       item_ids = excluded.item_ids, combo_price_paisa = excluded.combo_price_paisa,
		       active = excluded.active
		 where ($2 = '' or catalog.seller_combos.seller_id = $2)
		returning combo_id`,
		comboID, sellerID, storeID, name, string(raw), itemIDs, pricePaisa, active, district).
		Scan(&outID)
	if errors.Is(err, pgx.ErrNoRows) {
		return SellerCombo{}, false, nil
	}
	if err != nil {
		return SellerCombo{}, false, err
	}
	c, err := scanCombo(r.pool.QueryRow(ctx, comboSelect+` where c.combo_id = $1`, outID))
	if err != nil {
		return SellerCombo{}, false, err
	}
	return c, true, nil
}

// DeleteCombo removes a seller's combo inside its own scope.
func (r *Repo) DeleteCombo(ctx context.Context, sellerID, district, comboID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("catalog: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		delete from catalog.seller_combos c
		 where c.combo_id = $1
		   and ($2 = '' or c.seller_id = $2)
		   and ($3 = '' or exists (
		        select 1 from sellers.sellers se
		         where se.seller_id = c.seller_id and se.district_code = $3))`,
		comboID, sellerID, district)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// IncrementComboViews bumps the view counter when a combo is shown on its store card.
func (r *Repo) IncrementComboViews(ctx context.Context, comboID string) error {
	if r.pool == nil || comboID == "" {
		return nil
	}
	_, err := r.pool.Exec(ctx,
		`update catalog.seller_combos set views_count = views_count + 1 where combo_id = $1`, comboID)
	return err
}

// IncrementComboOrders bumps the order counter when a combo is ordered at checkout.
func (r *Repo) IncrementComboOrders(ctx context.Context, comboID string) error {
	if r.pool == nil || comboID == "" {
		return nil
	}
	_, err := r.pool.Exec(ctx,
		`update catalog.seller_combos set orders_count = orders_count + 1 where combo_id = $1`, comboID)
	return err
}

// mergeTranslations combines the seller's authored language map with the deterministic
// transliteration of the English name, so a blank ta/kn/hi/ml field is always populated.
func mergeTranslations(in map[string]map[string]string, name, nameTA string) map[string]map[string]string {
	out := map[string]map[string]string{}
	for lang, v := range in {
		cp := map[string]string{}
		for k, s := range v {
			cp[k] = s
		}
		out[lang] = cp
	}
	if strings.TrimSpace(nameTA) != "" {
		if out["ta"] == nil {
			out["ta"] = map[string]string{}
		}
		if strings.TrimSpace(out["ta"]["name"]) == "" {
			out["ta"]["name"] = strings.TrimSpace(nameTA)
		}
	}
	all := translit.TransliterateAll(name)
	for _, lang := range []string{"ta", "kn", "hi", "ml"} {
		if out[lang] == nil {
			out[lang] = map[string]string{}
		}
		if strings.TrimSpace(out[lang]["name"]) == "" && all[lang].Text != "" {
			out[lang]["name"] = all[lang].Text
		}
	}
	return out
}
