// Package directory serves the store directory context. Future service: Go +
// Postgres/CockroachDB (monolith-breakdown §1).
package directory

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

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/faazio/server/gateway/internal/platform/r2"
	"github.com/faazio/server/gateway/internal/platform/storehours"
	"github.com/faazio/server/gateway/internal/translit"
	"github.com/jackc/pgx/v5"
)

// Repo reads directory.stores.
type Repo struct {
	pool *db.Pool
	// cdnBase is the media CDN origin; when set, store cover_image_key / menu image_key resolve to CDN
	// URLs on read (falling back to the legacy cover_image / image text column).
	cdnBase string
}

// New returns a directory repo. cdnBase is optional (media CDN origin) and keeps existing call sites valid.
func New(pool *db.Pool, cdnBase ...string) *Repo {
	r := &Repo{pool: pool}
	if len(cdnBase) > 0 {
		r.cdnBase = strings.TrimRight(cdnBase[0], "/")
	}
	return r
}

const storeSelect = `
select id, app::text, name, categories, rating, reviews_count, delivery_time, distance,
       cover_image, cover_image_key, emoji, desc_text, offer_tag, is_veg, address, phone, hours,
       coalesce(state_code,''), latitude, longitude, null::float8 as distance_km,
       coalesce(name_ta, ''), coalesce(desc_text_ta, ''), is_live,
       instant_delivery, accepts_scheduled_orders, schedule_lead_time_minutes, schedule_slots,
       coalesce(open_time::text,''), coalesce(close_time::text,''), coalesce(fssai_number,''),
       case when app::text = 'PHARMA' then coalesce(drug_license_number,'') else '' end,
       show_seller_name, show_address,
       coalesce(manual_closed, false), rush_until, approval_status::text,
       coalesce(seller_subcategory_ids, '{}'::text[]), coalesce(dietary_mode, 'BOTH'),
       open_override_until, paused_until, coalesce(rush_prep_buffer_mins, 0)
  from directory.stores`

// storeListSelect is the public list projection: it never fetches the PII columns (address/phone),
// so they cannot reach the gateway, the wire, or the edge cache. Product detail keeps storeSelect.
const storeListSelect = `
select id, app::text, name, categories, rating, reviews_count, delivery_time, distance,
       cover_image, cover_image_key, emoji, desc_text, offer_tag, is_veg, null::text as address, null::text as phone, hours,
       coalesce(state_code,''), latitude, longitude, null::float8 as distance_km,
       coalesce(name_ta, ''), coalesce(desc_text_ta, ''), is_live,
       instant_delivery, accepts_scheduled_orders, schedule_lead_time_minutes, schedule_slots,
       coalesce(open_time::text,''), coalesce(close_time::text,''), coalesce(fssai_number,''),
       case when app::text = 'PHARMA' then coalesce(drug_license_number,'') else '' end,
       show_seller_name, show_address,
       coalesce(manual_closed, false), rush_until, approval_status::text,
       coalesce(seller_subcategory_ids, '{}'::text[]), coalesce(dietary_mode, 'BOTH'),
       open_override_until, paused_until, coalesce(rush_prep_buffer_mins, 0)
  from directory.stores`

// ByApp returns stores for one app (empty app = all).
func (r *Repo) ByApp(ctx context.Context, app string) ([]contracts.Store, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	rows, err := r.pool.Query(ctx, storeSelect+` where ($1 = '' or app::text = $1) order by rating desc`, app)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	stores, err := scanStores(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	applyCustomerStoreViews(stores)
	return stores, nil
}

// ByAppPage returns stores ordered by (rating desc, id asc) using keyset pagination.
// When hasCursor is true, rows at or before (cursorRating, cursorID) are skipped. The
// query fetches limit+1 rows so the caller can tell whether another page exists.
func (r *Repo) ByAppPage(ctx context.Context, app, district string, limit int, cursorRating float64, cursorID string, hasCursor bool) ([]contracts.Store, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	rows, err := r.pool.Query(ctx, storeListSelect+`
		where ($1 = '' or app::text = $1)
		  and ($6 = '' or district_code = $6)
		  and is_live
		  and approval_status = 'ACTIVE'
		  and (not $2::bool or rating < $3::float8 or (rating = $3::float8 and id > $4))
		order by rating desc, id asc
		limit $5`, app, hasCursor, cursorRating, cursorID, limit, district)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	stores, err := scanStores(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	applyCustomerStoreViews(stores)
	return stores, nil
}

// TopRatedStores lists the live stores of one app in the district, best-rated first then most
// recently opened. The dining rails' dish-count rule is a Food rule only: a Food read keeps just the
// venues that actually run a menu of at least minDishes ACTIVE dishes, while a Mart or Pharma read
// ranks every live, ACTIVE shop of that app (those verticals do not publish menus). An empty app
// means every app, again without the menu rule. taxonomyCategoryIDs narrows a Food read further, to
// the restaurants that serve at least one ACTIVE dish filed under one of those taxonomy.categories
// rows — a picked section (root) matches every leaf under it, a leaf matches itself — so a
// "restaurants that serve Biryani" rail is a real scope and not a silent no-op.
func (r *Repo) TopRatedStores(ctx context.Context, app, district string, taxonomyCategoryIDs []string, minDishes, limit int) ([]contracts.Store, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	if limit <= 0 || limit > 60 {
		limit = 12
	}
	if minDishes < 0 {
		minDishes = 0
	}
	if len(taxonomyCategoryIDs) == 0 {
		taxonomyCategoryIDs = nil
	}
	rows, err := r.pool.Query(ctx, storeListSelect+`
		where ($1 = '' or app::text = $1)
		  and ($2 = '' or district_code = $2)
		  and is_live
		  and approval_status = 'ACTIVE'
		  and (upper($1) <> 'FOOD' or not $3::bool or (select count(*) from directory.menus m
		                         where m.venue_id = directory.stores.id
		                           and m.status = 'ACTIVE'::product_status
		                           and not m.admin_locked_disabled) >= $4)
		  and (upper($1) <> 'FOOD' or $6::text[] is null or exists (
		        select 1 from directory.menus tm
		          left join taxonomy.categories tsub on tsub.id = tm.sub_category_id
		         where tm.venue_id = directory.stores.id
		           and tm.status = 'ACTIVE'::product_status
		           and not tm.admin_locked_disabled
		           and (tm.sub_category_id = any($6::text[])
		                or coalesce(tm.section_id, tsub.parent_id) = any($6::text[]))))
		order by rating desc nulls last, created_at desc nulls last, id asc
		limit $5`, app, district, minDishes > 0, minDishes, limit, taxonomyCategoryIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	stores, err := scanStores(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	applyCustomerStoreViews(stores)
	return stores, nil
}

// ByID returns one store. Callers decide liveness: the public handler rejects an offline shop, while
// the dispatch path still resolves a store that closed after an order was placed.
func (r *Repo) ByID(ctx context.Context, id string) (contracts.Store, bool, error) {
	if r.pool == nil {
		return contracts.Store{}, false, fmt.Errorf("directory: database not configured")
	}
	rows, err := r.pool.Query(ctx, storeSelect+` where id = $1`, id)
	if err != nil {
		return contracts.Store{}, false, err
	}
	defer rows.Close()
	stores, err := scanStores(rows, r.cdnBase)
	if err != nil {
		return contracts.Store{}, false, err
	}
	if len(stores) == 0 {
		return contracts.Store{}, false, nil
	}
	return stores[0], true, nil
}

// Nearby returns live stores within radiusKm of (lat, lng), nearest first. The bounding box
// prunes with the geo index; the Haversine expression orders the survivors. Public projection only.
func (r *Repo) Nearby(ctx context.Context, app, district string, lat, lng, radiusKm float64, limit int) ([]contracts.Store, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	if limit <= 0 || limit > 200 {
		limit = 100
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
		select id, app::text, name, categories, rating, reviews_count, delivery_time, distance,
		       cover_image, cover_image_key, emoji, desc_text, offer_tag, is_veg,
		       null::text as address, null::text as phone, hours,
		       coalesce(state_code,''), latitude, longitude,
		       (6371.0088 * acos(least(1, greatest(-1,
		           sin(radians($1)) * sin(radians(latitude)) +
		           cos(radians($1)) * cos(radians(latitude)) * cos(radians(longitude) - radians($2))
		       )))) as distance_km,
		       coalesce(name_ta, ''), coalesce(desc_text_ta, ''), true as is_live,
		       instant_delivery, accepts_scheduled_orders, schedule_lead_time_minutes, schedule_slots,
		       coalesce(open_time::text,''), coalesce(close_time::text,''), coalesce(fssai_number,''),
		       case when app::text = 'PHARMA' then coalesce(drug_license_number,'') else '' end,
		       show_seller_name, show_address,
		       coalesce(manual_closed, false), rush_until, approval_status::text,
		       coalesce(seller_subcategory_ids, '{}'::text[]), coalesce(dietary_mode, 'BOTH'),
		       open_override_until, paused_until, coalesce(rush_prep_buffer_mins, 0)
		from directory.stores
		where is_live
		  and approval_status = 'ACTIVE'
		  and latitude is not null and longitude is not null
		  and latitude between $3 and $4
		  and longitude between $5 and $6
		  and ($7 = '' or app::text = $7)
		  and ($9 = '' or district_code = $9)
		order by distance_km asc, rating desc, id asc
		limit $8`,
		lat, lng, lat-latDelta, lat+latDelta, lng-lngDelta, lng+lngDelta, app, limit, district)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	stores, err := scanStores(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	applyCustomerStoreViews(stores)
	return stores, nil
}

// ByIDs returns live stores for the given ids using the PII-free list projection (public reads only),
// preserving the requested id order. Used by the SDUI compiler to join Home store rails; an offline
// store is dropped so a deactivated shop never reappears in a compiled feed.
func (r *Repo) ByIDs(ctx context.Context, ids []string) ([]contracts.Store, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	if len(ids) == 0 {
		return []contracts.Store{}, nil
	}
	rows, err := r.pool.Query(ctx, storeListSelect+` where id = any($1) and is_live and approval_status = 'ACTIVE'`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	stores, err := scanStores(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]contracts.Store, len(stores))
	for _, s := range stores {
		applyCustomerStoreView(&s)
		byID[s.ID] = s
	}
	out := make([]contracts.Store, 0, len(ids))
	for _, id := range ids {
		if s, ok := byID[id]; ok {
			out = append(out, s)
		}
	}
	return out, nil
}

// PickupPoints returns active pickup points. When storeIDs is non-empty it returns only those
// stores plus the neutral fallback hub; otherwise every active point.
func (r *Repo) PickupPoints(ctx context.Context, storeIDs []string) ([]contracts.PickupPoint, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	if len(storeIDs) == 0 {
		storeIDs = nil
	}
	rows, err := r.pool.Query(ctx, `
		select id, coalesce(store_id,''), name, address, coalesce(phone,''), coalesce(hours,''), is_active
		  from inventory.pickup_points
		 where is_active
		   and ($1::text[] is null or id = any($1) or id = 'pickup-neutral')
		 order by name`, storeIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []contracts.PickupPoint{}
	for rows.Next() {
		var p contracts.PickupPoint
		if err := rows.Scan(&p.ID, &p.StoreID, &p.Name, &p.Address, &p.Phone, &p.Hours, &p.IsActive); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// Menu returns one Food restaurant's menu rows (public catalog data), ordered by rating then name.
// `venue_id` is a `directory.stores` id, so the read validates the restaurant itself: only a live,
// approved FOOD shop serves a menu, and a MART/PHARMA store never does.
func (r *Repo) Menu(ctx context.Context, venueID string) ([]contracts.MenuDish, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select m.dish_id, m.name, m.price_paisa, m.mrp_paisa, m.is_veg, m.cuisine, m.rating, m.image, m.image_key,
		       m.description, m.emoji, m.delivery_time,
		       coalesce(m.name_ta, ''), coalesce(m.description_ta, ''),
		       coalesce(m.section_id, ''), coalesce(m.sub_category_id, ''),
		       coalesce(sec.name, ''), coalesce(sub.name, ''), coalesce(m.dietary_type, ''),
		       coalesce((select array_agg(a.option_id order by a.option_id)
		                   from directory.menu_item_attributes a
		                  where a.venue_id = m.venue_id and a.dish_id = m.dish_id), '{}'::text[]),
		       coalesce(m.in_stock, true),
		       coalesce(st.open_time, ''), coalesce(st.close_time, ''),
		       coalesce(m.availability_slots, '[]'::jsonb),
		       coalesce(m.timing_only_mode, false),
		       coalesce(st.manual_closed, false), st.paused_until, st.open_override_until,
		       coalesce(m.store_section_id, ''), coalesce(ss.name, ''), coalesce(ss.sort_order, 2147483647)
		  from directory.menus m
		  join directory.stores st on st.id = m.venue_id
		  left join taxonomy.categories sub on sub.id = m.sub_category_id
		  left join taxonomy.categories sec on sec.id = coalesce(m.section_id, sub.parent_id)
		  left join directory.store_menu_sections ss on ss.section_id = m.store_section_id and ss.is_active
		 where m.venue_id = $1 and m.status = 'ACTIVE'::product_status
		   and st.app = 'FOOD'::app_brand
		   and st.is_live
		   and st.approval_status = 'ACTIVE'
		   and not m.admin_locked_disabled
		 order by ss.sort_order asc nulls last, coalesce(sec.sort_order, 0) asc, coalesce(sub.sort_order, 0) asc, m.rating desc nulls last, m.name asc`, venueID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []contracts.MenuDish{}
	for rows.Next() {
		var (
			d          contracts.MenuDish
			mrp        *int64
			isVeg      *bool
			cuisine    *string
			rating     *float64
			desc       *string
			emoji      *string
			delivery   *string
			imageKey   *string
			openTime   string
			closeTime  string
			slotsRaw   []byte
			timingOnly bool
			// 0213: the venue's pause and its hours override, so a dish's selling window is judged
			// against the shop the shopper would actually order from.
			manualOut         bool
			pausedUntil       *time.Time
			openOverrideUntil *time.Time
			storeSort         int
		)
		if err := rows.Scan(&d.ID, &d.Name, &d.Price, &mrp, &isVeg, &cuisine, &rating, &d.Image, &imageKey, &desc, &emoji, &delivery,
			&d.NameTA, &d.DescriptionTA,
			&d.SectionID, &d.SubCategoryID, &d.SectionName, &d.SubCategoryName, &d.DietaryType,
			&d.AttributeOptionIDs, &d.InStock, &openTime, &closeTime, &slotsRaw, &timingOnly,
			&manualOut, &pausedUntil, &openOverrideUntil,
			&d.StoreSectionID, &d.StoreSectionName, &storeSort); err != nil {
			return nil, err
		}
		d.AvailabilitySlots, d.IsAvailableNow, d.NextAvailableAt = dishAvailability(openTime, closeTime, slotsRaw, manualOut, pausedUntil, openOverrideUntil, timingOnly)
		// The registry key wins when it can be resolved; otherwise the row's stored image text is
		// used, moved onto the current media base if it is a legacy `/assets/{key}` reference.
		if imageKey != nil && *imageKey != "" && r.cdnBase != "" {
			d.Image = r.cdnBase + "/" + *imageKey
		} else {
			d.Image = r2.RewriteAssetOrigin(r.cdnBase, d.Image)
		}
		d.Price = d.Price / 100
		d.OriginalPrice = rupeesPtr(mrp)
		d.IsVeg = isVeg
		d.Rating = rating
		d.Description = derefStr(desc)
		d.Emoji = derefStr(emoji)
		d.DeliveryTime = derefStr(delivery)
		if cuisine != nil {
			d.Cuisine = *cuisine
		}
		out = append(out, d)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	// Resolve the facet tags to their group + label for the whole menu in one read (never one query
	// per dish), so a card can badge a dish without a second taxonomy call.
	if err := r.attachMenuAttributes(ctx, venueID, out); err != nil {
		return nil, err
	}
	if err := r.attachPublicOptionGroups(ctx, venueID, out); err != nil {
		return nil, err
	}
	return out, nil
}

// attachPublicOptionGroups fills MenuDish.VariantGroups/ModifierGroups for the whole menu in two
// grouped reads (never one query per dish).
func (r *Repo) attachPublicOptionGroups(ctx context.Context, venueID string, dishes []contracts.MenuDish) error {
	if len(dishes) == 0 {
		return nil
	}
	variantByDish, err := r.readOptionGroups(ctx, r.pool, venueID, "variant")
	if err != nil {
		return err
	}
	modifierByDish, err := r.readOptionGroups(ctx, r.pool, venueID, "modifier")
	if err != nil {
		return err
	}
	for i := range dishes {
		if g, ok := variantByDish[dishes[i].ID]; ok {
			dishes[i].VariantGroups = g
		}
		if g, ok := modifierByDish[dishes[i].ID]; ok {
			dishes[i].ModifierGroups = g
		}
	}
	return nil
}

// attachMenuAttributes fills MenuDish.Attributes from directory.menu_item_attributes, joining the
// superadmin group and option so every id becomes a readable "Patty: Grilled Chicken". The order is
// the group's then the option's display order, matching the seller form. A dish with no tags keeps a
// nil slice, so the JSON omits `attributes` entirely.
func (r *Repo) attachMenuAttributes(ctx context.Context, venueID string, dishes []contracts.MenuDish) error {
	if len(dishes) == 0 {
		return nil
	}
	rows, err := r.pool.Query(ctx, `
		select a.dish_id, a.option_id, ag.display_name, ao.label, coalesce(ao.name_ta, '')
		  from directory.menu_item_attributes a
		  join taxonomy.attribute_options ao on ao.id = a.option_id
		  join taxonomy.subcategory_attribute_groups ag on ag.id = ao.group_id
		 where a.venue_id = $1
		 order by a.dish_id, ag.display_order asc, ao.display_order asc, lower(ao.label) asc`, venueID)
	if err != nil {
		return err
	}
	defer rows.Close()
	index := make(map[string]int, len(dishes))
	for i := range dishes {
		index[dishes[i].ID] = i
	}
	// 5 selected columns → 5 scan destinations, in order.
	for rows.Next() {
		var (
			dishID string
			attr   contracts.DishAttribute
		)
		if err := rows.Scan(&dishID, &attr.OptionID, &attr.GroupName, &attr.Label, &attr.NameTa); err != nil {
			return err
		}
		if i, ok := index[dishID]; ok {
			dishes[i].Attributes = append(dishes[i].Attributes, attr)
		}
	}
	return rows.Err()
}

// NewestDishes lists the ACTIVE, in-stock dishes of live restaurants in the district, newest
// approval first — the auto-fill source for a Food dish rail, so a dish a restaurant published a
// minute ago appears without any Studio edit. taxonomyCategoryIDs, when non-empty, restricts the read
// to those taxonomy.categories rows: a leaf id matches the dishes filed under that leaf, a root
// (section) id matches the dishes filed under any of its leaves, so one rail can scope a whole
// "Biryani" section or a single sub-category. A dish only surfaces while its venue is a live,
// approved FOOD shop in the shopper's district; an empty district falls back to the nationwide newest
// set rather than an empty rail. Only in-stock dishes are returned, because a sold-out dish cannot be
// added from a rail card. The venue's IST hours do NOT filter the pool: a rail keeps the dishes it
// would show once the kitchen opens (the row carries `open_time`/`close_time`, so the phone greys a
// shut kitchen's card and disables its Add) instead of emptying outside 09:00–21:00.
func (r *Repo) NewestDishes(ctx context.Context, district string, taxonomyCategoryIDs []string, limit int) ([]contracts.DishCard, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	if limit <= 0 || limit > 60 {
		limit = 20
	}
	if len(taxonomyCategoryIDs) == 0 {
		taxonomyCategoryIDs = nil
	}
	rows, err := r.pool.Query(ctx, `
		select m.dish_id, m.venue_id, coalesce(st.name, ''), m.name, coalesce(m.name_ta, ''),
		       m.price_paisa, m.mrp_paisa, coalesce(m.image_key, ''), coalesce(m.image, ''),
		       coalesce(m.cuisine, ''), m.is_veg, m.rating, coalesce(m.in_stock, true),
		       coalesce(st.open_time, ''), coalesce(st.close_time, ''),
		       coalesce(m.availability_slots, '[]'::jsonb),
		       coalesce(m.timing_only_mode, false),
		       coalesce(st.manual_closed, false), st.rush_until, st.is_live, st.approval_status::text,
		       st.open_override_until, st.paused_until, coalesce(st.rush_prep_buffer_mins, 0),
		       coalesce(m.sub_category_id, ''), coalesce(sub.name, ''),
		       coalesce(m.section_id, coalesce(sub.parent_id, '')), coalesce(sec.name, '')
		  from directory.menus m
		  join directory.stores st on st.id = m.venue_id
		  left join taxonomy.categories sub on sub.id = m.sub_category_id
		  left join taxonomy.categories sec on sec.id = coalesce(m.section_id, sub.parent_id)
		 where m.status = 'ACTIVE'::product_status
		   and st.app = 'FOOD'::app_brand
		   and st.is_live
		   and st.approval_status = 'ACTIVE'
		   and coalesce(m.in_stock, true)
		   and not m.admin_locked_disabled
		   and ($1 = '' or st.district_code = $1)
		   and ($2::text[] is null
		        or m.sub_category_id = any($2::text[])
		        or coalesce(m.section_id, sub.parent_id) = any($2::text[]))
		   -- Deliberately NOT dayparted by the venue's IST hours: the rail keeps the dishes it
		   -- would show once the kitchen opens, and the phone greys a shut kitchen's card (and keeps
		   -- its Add as a black, disabled pill) from the open_time / close_time mirrored on the
		   -- row. Filtering here emptied every auto dish rail outside 09:00–21:00, and a rail
		   -- authored hideWhenEmpty then dropped out of the saved feed.
		 order by coalesce(m.in_stock, true) desc, m.approved_at desc nulls last, m.dish_id asc
		 limit $3`, district, taxonomyCategoryIDs, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []contracts.DishCard{}
	for rows.Next() {
		var (
			d                 contracts.DishCard
			price             int64
			mrp               *int64
			imageKey          string
			imageOld          string
			isVeg             *bool
			rating            *float64
			openTime          string
			closeTime         string
			slotsRaw          []byte
			manualOut         bool
			rushUntil         *time.Time
			live              bool
			approval          string
			openOverrideUntil *time.Time
			pausedUntil       *time.Time
			rushPrepMins      int
			timingOnly        bool
		)
		if err := rows.Scan(&d.DishID, &d.VenueID, &d.Venue, &d.Name, &d.NameTA,
			&price, &mrp, &imageKey, &imageOld, &d.Cuisine, &isVeg, &rating, &d.InStock, &openTime, &closeTime, &slotsRaw,
			&timingOnly, &manualOut, &rushUntil, &live, &approval,
			&openOverrideUntil, &pausedUntil, &rushPrepMins,
			&d.SubCategoryID, &d.SubCategoryName, &d.SectionID, &d.SectionName); err != nil {
			return nil, err
		}
		d.AvailabilitySlots, d.IsAvailableNow, d.NextAvailableAt = dishAvailability(openTime, closeTime, slotsRaw, manualOut, pausedUntil, openOverrideUntil, timingOnly)
		// The venue window travels with the card so the SDUI rail can re-evaluate the flag when the
		// five-minute cached feed is served; the pause flag travels with it for the same reason.
		d.OpenTime, d.CloseTime = openTime, closeTime
		d.ManualClosed = manualOut
		d.IsOpen = storeOrderable(live, approval, manualOut, pausedUntil, openOverrideUntil, openTime, closeTime)
		d.Price = price / 100
		if mrp != nil && *mrp > price {
			orig := *mrp / 100
			d.Original = &orig
		}
		// Same resolution as Menu(): the registry key first, then the row's stored image text (a
		// legacy absolute URL, rewritten onto the current media base).
		d.Image = menuImageURL(imageKey, r.cdnBase)
		if d.Image == "" {
			d.Image = r2.RewriteAssetOrigin(r.cdnBase, imageOld)
		}
		d.IsVeg = isVeg
		d.Rating = rating
		out = append(out, d)
	}
	return out, rows.Err()
}

// CuisinePills lists the cuisines that actually have an ACTIVE dish in the shopper's district, most
// dishes first — the real Food chips behind "What's on your mind". A district with no live kitchen
// returns an empty slice (never a hardcoded list), so the rail stays honest.
func (r *Repo) CuisinePills(ctx context.Context, district string, limit int) ([]contracts.CuisinePill, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	if limit <= 0 || limit > 40 {
		limit = 20
	}
	rows, err := r.pool.Query(ctx, `
		select coalesce(m.cuisine, ''), count(*)
		  from directory.menus m
		  join directory.stores st on st.id = m.venue_id
		 where m.status = 'ACTIVE'::product_status
		   and st.is_live
		   and st.approval_status = 'ACTIVE'
		   and not m.admin_locked_disabled
		   and coalesce(m.cuisine, '') <> ''
		   and ($1 = '' or st.district_code = $1)
		 group by 1
		 order by count(*) desc, 1 asc
		 limit $2`, district, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []contracts.CuisinePill{}
	for rows.Next() {
		var p contracts.CuisinePill
		if err := rows.Scan(&p.Label, &p.Count); err != nil {
			return nil, err
		}
		p.ID = cuisineSlug(p.Label)
		out = append(out, p)
	}
	return out, rows.Err()
}

// cuisineSlug is the stable id a chip sends back as the drill-in filter. It is the label lowercased
// with runs of non-alphanumerics collapsed to one dash, so "South Indian" and "south-indian" arrive
// as the same filter.
func cuisineSlug(label string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(label) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			if dash && b.Len() > 0 {
				b.WriteByte('-')
			}
			dash = false
			b.WriteRune(r)
		default:
			dash = true
		}
	}
	return b.String()
}

// SearchDishes is the typed full-text read over directory.menus (contracts.DishSearcher).
// A dish is findable by its English name, Tamil name, Malayalam/Telugu/Hindi name, phonetic alias,
// its cuisine, and the name of the section or sub-category it is filed under — none of which the
// catalogue FTS can see, because a dish is not a catalog.products row. Rows come back
// Product-shaped with IsDish set so /search can merge both id spaces into one result list.
func (r *Repo) SearchDishes(ctx context.Context, query, district, categoryID, subCategoryID string, limit int) ([]contracts.Product, error) {
	q := strings.TrimSpace(query)
	var candidates []string
	if q != "" {
		candidates = []string{q}
	}
	return r.searchDishes(ctx, candidates, district, categoryID, subCategoryID, limit)
}

// VoiceSearchDishes is SearchDishes for up to three STT alternatives, so a spoken Tamil or English
// dish name matches the same alias set the trigram index was built over (0161).
func (r *Repo) VoiceSearchDishes(ctx context.Context, candidates []string, district string, limit int) ([]contracts.Product, error) {
	terms := make([]string, 0, len(candidates))
	for _, c := range candidates {
		if t := strings.TrimSpace(c); t != "" {
			terms = append(terms, t)
		}
	}
	if len(terms) == 0 {
		return []contracts.Product{}, nil
	}
	return r.searchDishes(ctx, terms, district, "", "", limit)
}

// dishVoiceText mirrors the menus_voice_search_trgm_idx expression (0214) byte for byte: the
// language list is written once in the migration and once here, so the index and the query can never
// drift apart and silently fall back to a sequential scan.
const dishVoiceText = `lower(coalesce(m.name, '') || ' ' ||
          coalesce(m.name_ta, '') || ' ' ||
          coalesce(m.name_kn, '') || ' ' ||
          coalesce(m.name_hi, '') || ' ' ||
          coalesce(m.name_ml, '') || ' ' ||
          catalog.localized_name(m.translations, 'ta') || ' ' ||
          catalog.localized_name(m.translations, 'kn') || ' ' ||
          catalog.localized_name(m.translations, 'hi') || ' ' ||
          catalog.localized_name(m.translations, 'ml') || ' ' ||
          coalesce(m.phonetic_aliases, ''))`

// addonVoiceText mirrors addons_voice_search_trgm_idx (0214) for the add-ons a dish offers, so a
// shopper who says "extra cheese" finds the dishes that carry that add-on.
const addonVoiceText = `lower(coalesce(a.name, '') || ' ' ||
          coalesce(a.name_ta, '') || ' ' ||
          coalesce(a.name_kn, '') || ' ' ||
          coalesce(a.name_hi, '') || ' ' ||
          coalesce(a.name_ml, '') || ' ' ||
          catalog.localized_name(a.translations, 'ta') || ' ' ||
          catalog.localized_name(a.translations, 'kn') || ' ' ||
          catalog.localized_name(a.translations, 'hi') || ' ' ||
          catalog.localized_name(a.translations, 'ml') || ' ' ||
          coalesce(a.phonetic_aliases, ''))`

// searchDishes runs the one dish search: ACTIVE, in-stock dishes of live, approved FOOD shops in
// the district. An empty term list means "no text filter" (a pure leaf drill-in). categoryID matches
// the dish's section root or that same leaf, subCategoryID matches the leaf alone, so both customer
// drill-ins and a Studio-scoped rail resolve through the same read.
//
// The text leg is pg_trgm word-similarity over the five-language name/translation/alias blob, exactly
// as catalog/repo.go matches a product: a shopper who types or says "dhosa" or "upitu" still finds
// dosa and uppuma, and a Kannada or Malayalam speaker matches the dish's own spelling. The threshold
// is transaction-local (0.3) so the GIN trigram index drives the scan while a short spoken word stays
// recall-friendly. The section and sub-category labels stay a substring match: they are short curated
// labels ("snacks" inside "Snacks & Biscuits"), where a trigram would only add false negatives.
func (r *Repo) searchDishes(ctx context.Context, candidates []string, district, categoryID, subCategoryID string, limit int) ([]contracts.Product, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	if limit <= 0 || limit > 100 {
		limit = 40
	}
	if len(candidates) == 0 {
		candidates = nil
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `select set_config('pg_trgm.word_similarity_threshold', '0.3', true)`); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `
		select m.dish_id, m.venue_id, coalesce(st.name, ''), m.name, coalesce(m.name_ta, ''),
		       coalesce(m.description, ''), coalesce(m.description_ta, ''),
		       m.price_paisa, m.mrp_paisa, m.is_veg, m.rating, coalesce(m.cuisine, ''),
		       coalesce(m.image_key, ''), coalesce(m.image, ''),
		       coalesce(st.open_time, ''), coalesce(st.close_time, ''),
		       coalesce(m.availability_slots, '[]'::jsonb),
		       coalesce(m.timing_only_mode, false),
		       coalesce(st.manual_closed, false), st.rush_until, st.is_live, st.approval_status::text,
		       st.open_override_until, st.paused_until, coalesce(st.rush_prep_buffer_mins, 0),
		       coalesce(m.sub_category_id, ''), coalesce(sub.name, ''),
		       coalesce(m.section_id, coalesce(sub.parent_id, '')), coalesce(sec.name, '')
		  from directory.menus m
		  join directory.stores st on st.id = m.venue_id
		  left join taxonomy.categories sub on sub.id = m.sub_category_id
		  left join taxonomy.categories sec on sec.id = coalesce(m.section_id, sub.parent_id)
		 where m.status = 'ACTIVE'::product_status
		   and coalesce(m.in_stock, true)
		   and st.app = 'FOOD'::app_brand
		   and st.is_live
		   and st.approval_status = 'ACTIVE'
		   and not m.admin_locked_disabled
		   and ($2 = '' or st.district_code = $2)
		   and ($3 = '' or coalesce(m.sub_category_id, '') = $3
		        or coalesce(m.section_id, sub.parent_id) = $3)
		   and ($5 = '' or coalesce(m.sub_category_id, '') = $5)
		   and public.is_item_available_ist(st.open_time, st.close_time, m.availability_slots)
		   and (coalesce(array_length($1::text[], 1), 0) = 0 or exists (
		         select 1 from unnest($1::text[]) as term(t)
		          where term.t <% `+dishVoiceText+`
		             or term.t <% lower(coalesce(m.cuisine, ''))
		             or lower(coalesce(sub.name, '')) like '%' || lower(term.t) || '%'
		             or lower(coalesce(sec.name, '')) like '%' || lower(term.t) || '%'
		             or exists (
		                  select 1 from directory.menu_addon_links l
		                    join directory.addons a on a.addon_id = l.addon_id
		                   where l.venue_id = m.venue_id and l.dish_id = m.dish_id and l.is_enabled
		                     and a.status = 'ACTIVE'::product_status
		                     and (term.t <% `+addonVoiceText+`
		                          or lower(coalesce(a.group_name, '')) like '%' || lower(term.t) || '%'))))
		 order by m.rating desc nulls last, m.name asc, m.dish_id asc
		 limit $4`, candidates, district, categoryID, limit, subCategoryID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []contracts.Product{}
	for rows.Next() {
		var (
			p                 contracts.Product
			price             int64
			mrp               *int64
			isVeg             *bool
			rating            *float64
			cuisine           string
			imageKey          string
			imageOld          string
			openTime          string
			closeTime         string
			slotsRaw          []byte
			manualOut         bool
			rushUntil         *time.Time
			live              bool
			approval          string
			openOverrideUntil *time.Time
			pausedUntil       *time.Time
			rushPrepMins      int
			timingOnly        bool
		)
		if err := rows.Scan(&p.ID, &p.StoreID, &p.Shop, &p.Name, &p.NameTA,
			&p.Desc, &p.DescTA,
			&price, &mrp, &isVeg, &rating, &cuisine,
			&imageKey, &imageOld,
			&openTime, &closeTime, &slotsRaw,
			&timingOnly, &manualOut, &rushUntil, &live, &approval,
			&openOverrideUntil, &pausedUntil, &rushPrepMins,
			&p.TaxonomyCategoryID, &p.SubCategoryName,
			&p.ParentCategoryID, &p.SectionName); err != nil {
			return nil, err
		}
		p.App = contracts.AppFood
		p.IsDish = true
		p.Price = price / 100
		if mrp != nil && *mrp > price {
			orig := *mrp / 100
			p.OriginalPrice = &orig
		}
		if rating != nil {
			p.Rating = *rating
		}
		p.Image = menuImageURL(imageKey, r.cdnBase)
		if p.Image == "" {
			p.Image = r2.RewriteAssetOrigin(r.cdnBase, imageOld)
		}
		// The veg mark travels in `attributes.dietary`, the field both dish card mappers already
		// read, so a searched dish and a rail dish grey/veg-mark the same way.
		if isVeg != nil {
			diet := "NON_VEG"
			if *isVeg {
				diet = "VEG"
			}
			p.Attributes = map[string]any{"dietary": diet}
		}
		p.ManualClosed = manualOut
		p.OpenTime, p.CloseTime = openTime, closeTime
		p.IsOpen = storeOrderable(live, approval, manualOut, pausedUntil, openOverrideUntil, openTime, closeTime)
		p.AvailabilitySlots, p.IsAvailableNow, p.NextAvailableAt = dishAvailability(openTime, closeTime, slotsRaw, manualOut, pausedUntil, openOverrideUntil, timingOnly)
		// The card names the dish's own family: the cuisine when the seller wrote one, else the
		// leaf sub-category, so a search row is never blank under the name.
		p.Category = strings.TrimSpace(cuisine)
		if p.Category == "" {
			p.Category = strings.TrimSpace(p.SubCategoryName)
		}
		out = append(out, p)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return out, nil
}

// menuImageURL resolves a dish's media-registry key against the media base. With no base the key is
// NOT returned as if it were a URL: an object key is not fetchable, and handing one to the phone shows
// a broken image. The caller falls back to the row's stored `image` text in that case, exactly as
// Menu() reads it, so both dish reads resolve an image the same way.
func menuImageURL(key, cdnBase string) string {
	if key == "" || cdnBase == "" {
		return ""
	}
	return cdnBase + "/" + key
}

func scanStores(rows pgx.Rows, cdnBase string) ([]contracts.Store, error) {
	out := []contracts.Store{}
	for rows.Next() {
		var (
			s              contracts.Store
			reviews        *int64
			offerTag       *string
			isVeg          *bool
			address        *string
			phone          *string
			hours          *string
			coverKey       *string
			lat, lng       *float64
			distance       *float64
			showSellerName bool
			showAddress    bool
			rating         float64
			manualClosed   bool
			rushUntil      *time.Time
			approvalStatus string
			// 0213: the temporary hours override (every vertical), the pause expiry and the
			// Food-only Kitchen Rush prep buffer.
			openOverrideUntil *time.Time
			pausedUntil       *time.Time
			rushPrepMins      int
		)
		if err := rows.Scan(
			&s.ID, &s.App, &s.Name, &s.Categories, &rating, &reviews,
			&s.DeliveryTime, &s.Distance, &s.CoverImage, &coverKey, &s.Emoji, &s.Desc,
			&offerTag, &isVeg, &address, &phone, &hours, &s.StateCode,
			&lat, &lng, &distance, &s.NameTA, &s.DescTA, &s.IsLive,
			&s.InstantDelivery, &s.AcceptsScheduledOrders, &s.ScheduleLeadTimeMinutes, &s.ScheduleSlots,
			&s.OpenTime, &s.CloseTime, &s.FSSAINumber, &s.DrugLicenseNumber,
			&showSellerName, &showAddress,
			&manualClosed, &rushUntil, &approvalStatus,
			&s.SellerSubCategoryIDs, &s.DietaryMode,
			&openOverrideUntil, &pausedUntil, &rushPrepMins,
		); err != nil {
			return nil, err
		}
		s.ManualClosed = manualClosed
		s.IsOpen = storeOrderable(s.IsLive, approvalStatus, manualClosed, pausedUntil, openOverrideUntil, s.OpenTime, s.CloseTime)
		s.PausedUntil = isoField(pausedUntil)
		s.OpenOverrideUntil = isoField(openOverrideUntil)
		// The rush end is clamped to the day's shutter, so a card never advertises a window the
		// shop cannot actually run.
		if end := storehours.RushEnd(rushUntil, s.OpenTime, s.CloseTime, openOverrideUntil, time.Now()); end != nil {
			s.RushUntil = isoField(end)
			if strings.EqualFold(s.App, "FOOD") {
				s.RushPrepBufferMins = storehours.PrepBufferMins(s.App, rushPrepMins, rushUntil,
					s.OpenTime, s.CloseTime, openOverrideUntil, time.Now())
			}
		}
		// The registry key wins when it resolves; otherwise the stored cover text is used, moved onto
		// the current media base if it is a legacy `/assets/{key}` reference.
		if coverKey != nil && *coverKey != "" && cdnBase != "" {
			s.CoverImage = cdnBase + "/" + *coverKey
		} else {
			s.CoverImage = r2.RewriteAssetOrigin(cdnBase, s.CoverImage)
		}
		s.ShowSellerName = showSellerName
		s.ShowAddress = showAddress
		s.RatingRaw = rating
		s.Rating = math.Round(rating*10) / 10
		s.ReviewsCount = reviews
		s.OfferTag = derefStr(offerTag)
		s.IsVeg = isVeg
		s.Address = derefStr(address)
		s.Phone = derefStr(phone)
		s.Hours = derefStr(hours)
		s.Latitude = lat
		s.Longitude = lng
		s.DistanceKm = distance
		out = append(out, s)
	}
	return out, rows.Err()
}

func derefStr(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

// applyCustomerStoreView enforces the Super Admin customer-visibility setting on a store row that is
// about to be served to the customer app. It is called from the public directory handlers and the
// SDUI store join (never on the internal dispatch read, which needs the real pickup identity).
func applyCustomerStoreView(s *contracts.Store) {
	if !s.ShowSellerName {
		s.Name = "Faazio store"
		s.NameTA = ""
	}
	if !s.ShowAddress {
		s.Address = ""
	}
}

// applyCustomerStoreViews applies the visibility setting to a whole list read before it is returned
// or cached, so every cached projection already obeys the Super Admin toggle.
func applyCustomerStoreViews(stores []contracts.Store) {
	for i := range stores {
		applyCustomerStoreView(&stores[i])
	}
}

// SellerStore is the portal-facing store-management projection (includes seller scope + live flag).
type SellerStore struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Tamil display copy (0108). Empty means "not translated" → the app falls back to English.
	NameTA       string `json:"nameTa,omitempty"`
	DescTA       string `json:"descTa,omitempty"`
	App          string `json:"app"`
	SellerID     string `json:"sellerId,omitempty"`
	StateCode    string `json:"stateCode,omitempty"`
	Address      string `json:"address,omitempty"`
	Phone        string `json:"phone,omitempty"`
	Hours        string `json:"hours,omitempty"`
	DeliveryTime string `json:"deliveryTime,omitempty"`
	// Advance-order availability (0142), set once on the store profile.
	InstantDelivery         bool     `json:"instantDelivery"`
	AcceptsScheduledOrders  bool     `json:"acceptsScheduledOrders"`
	ScheduleLeadTimeMinutes int      `json:"scheduleLeadTimeMinutes"`
	ScheduleSlots           []string `json:"scheduleSlots"`
	IsVeg                   bool     `json:"isVeg"`
	IsLive                  bool     `json:"isLive"`
	ShowSellerName          bool     `json:"showSellerName"`
	ShowAddress             bool     `json:"showAddress"`
	Rating                  float64  `json:"rating"`
	UpdatedAt               string   `json:"updatedAt"`
	// Per-vendor commercial identity (0069): the fee is a property of the shop, not the account.
	PlatformFeePct   int    `json:"platformFeePct"`
	SellerCategoryID string `json:"sellerCategoryId,omitempty"`
	// The Mart binding a shop sells under (0182/0192): the root category plus the leaf picked at
	// registration. Names are resolved on read; the catalog refuses products outside this root.
	SellerSubCategoryID   string `json:"sellerSubCategoryId,omitempty"`
	SellerCategoryName    string `json:"sellerCategoryName,omitempty"`
	SellerSubCategoryName string `json:"sellerSubCategoryName,omitempty"`
	// 0211: every leaf the shop registered under, with seller_subcategory_id kept as the first
	// element so the catalogue binding and the older console reads are unchanged. DietaryMode is the
	// Food shop's own diet (VEG / NON_VEG / BOTH) — BOTH for every other vertical.
	SellerSubCategoryIDs []string `json:"sellerSubCategoryIds,omitempty"`
	DietaryMode          string   `json:"dietaryMode,omitempty"`
	// AcceptsCOD is the shop's cash-on-delivery switch (0212). It is written only through an
	// approved seller change request, so the console reads it here and files a request to move it.
	AcceptsCOD bool `json:"acceptsCod"`
	// ApprovalStatus is the per-shop review verdict (0192): a shop added by an approved seller waits
	// as PENDING_REVIEW while that seller's live shops keep selling.
	ApprovalStatus   string `json:"approvalStatus,omitempty"`
	FSSAINumber      string `json:"fssaiNumber,omitempty"`
	FSSAICertKey     string `json:"fssaiCertKey,omitempty"`
	FSSAICertAssetID string `json:"fssaiCertAssetId,omitempty"`
	// PHARMA drug-selling licence (0076): mirrors FSSAI — the licence belongs to the shop, not the
	// account. Opt-in: a pharmacy may go live before the licence is attached.
	DrugLicenseNumber      string `json:"drugLicenseNumber,omitempty"`
	DrugLicenseCertKey     string `json:"drugLicenseCertKey,omitempty"`
	DrugLicenseCertAssetID string `json:"drugLicenseCertAssetId,omitempty"`
	// Public shop pin (0041). Null when the shop has never been pinned — a portal-created vendor
	// before the seller drops a pin. Delivery-fee quoting and auto-dispatch both need it, so the
	// portal reads it back to show whether the shop is actually routable.
	Latitude  *float64 `json:"latitude,omitempty"`
	Longitude *float64 `json:"longitude,omitempty"`
	// Active hours (0155): the local clock window the store accepts orders in. MART / FOOD / PHARMA
	// reject an order outside it, and the customer app greys the store's cards. Hours is the display
	// copy the gateway derives from the window; it is not the authority.
	OpenTime  string `json:"openTime"`
	CloseTime string `json:"closeTime"`
	// IsOpen is computed from the window at read time (IST). The portal shows it under the live
	// toggle so a seller can see whether customers can actually order right now.
	IsOpen bool `json:"isOpen"`
	// Manual open/close + rush hour (0199). The seller's manual switch outranks the scheduled
	// window: a manually closed shop is closed everywhere (directory cards, cart, checkout), and
	// an active rush window keeps it orderable outside its scheduled hours.
	ManualClosed      bool   `json:"manualClosed"`
	ManualCloseReason string `json:"manualCloseReason,omitempty"`
	// RushUntil is FOOD-only Kitchen Rush Mode (0213): the window during which new orders take the
	// extra prep minutes below. PausedUntil is when a manual pause lifts itself (empty = indefinite),
	// and OpenOverrideUntil is the temporary hours override every sector may set.
	RushUntil          string `json:"rushUntil,omitempty"`
	PausedUntil        string `json:"pausedUntil,omitempty"`
	OpenOverrideUntil  string `json:"openOverrideUntil,omitempty"`
	RushPrepBufferMins int    `json:"rushPrepBufferMins,omitempty"`
}

// rushActive reports whether the seller's rush window (0199) is still running at now.
func (s SellerStore) rushActive(now time.Time) bool {
	if s.RushUntil == "" {
		return false
	}
	t, err := time.Parse(time.RFC3339, s.RushUntil)
	return err == nil && t.After(now)
}

// MenuOrVenueSeller resolves the seller that owns a menu row's venue. Ownership derives through the
// vendor store (0070 dropped directory.menus.seller_id): a menu belongs to whoever owns the store it
// is served from. ok=false means the venue has no owning store — a dining venue, which is
// restaurant-only and not seller-bound, so it is SUPER_ADMIN-only.
func (r *Repo) MenuOrVenueSeller(ctx context.Context, venueID, dishID string) (string, bool, error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("directory: database not configured")
	}
	var sellerID *string
	err := r.pool.QueryRow(ctx, `
		select seller_id from directory.stores where id = $1`, venueID).Scan(&sellerID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", false, nil
		}
		return "", false, err
	}
	if sellerID == nil || *sellerID == "" {
		return "", false, nil
	}
	return *sellerID, true, nil
}

// SellerInDistrict reports whether a seller belongs to the given district (strict).
func (r *Repo) SellerInDistrict(ctx context.Context, sellerID, district string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("directory: database not configured")
	}
	var ok bool
	err := r.pool.QueryRow(ctx, `
		select exists (
			select 1 from sellers.sellers
			 where seller_id = $1 and district_code = $2)`, sellerID, district).Scan(&ok)
	return ok, err
}

// SellerStores lists stores scoped to a seller or district. A district admin passes district
// (strict: the store's seller must belong to it); a seller passes sellerID; a super admin passes
// neither and sees every store.
func (r *Repo) SellerStores(ctx context.Context, sellerID, district string) ([]SellerStore, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select `+sellerStoreColumns+`,
		       coalesce(s.seller_subcategory_id,''), coalesce(pc.name,''), coalesce(sc.name,'')
		  from directory.stores s
		  left join taxonomy.categories pc on pc.id = s.seller_category_id
		  left join taxonomy.categories sc on sc.id = s.seller_subcategory_id
		 where ($1 = '' or s.seller_id = $1)
		   and ($2 = '' or exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = s.seller_id and se.district_code = $2))
		 order by s.name asc`, sellerID, district)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SellerStore{}
	for rows.Next() {
		var (
			s                 SellerStore
			updatedAt         time.Time
			rushUntil         *time.Time
			pausedUntil       *time.Time
			openOverrideUntil *time.Time
		)
		if err := rows.Scan(&s.ID, &s.Name, &s.App, &s.SellerID, &s.StateCode, &s.Address, &s.Phone, &s.Hours, &s.DeliveryTime,
			&s.IsVeg, &s.IsLive, &s.Rating, &updatedAt, &s.PlatformFeePct, &s.SellerCategoryID,
			&s.FSSAINumber, &s.FSSAICertKey, &s.FSSAICertAssetID,
			&s.DrugLicenseNumber, &s.DrugLicenseCertKey, &s.DrugLicenseCertAssetID,
			&s.NameTA, &s.DescTA, &s.Latitude, &s.Longitude,
			&s.OpenTime, &s.CloseTime,
			&s.InstantDelivery, &s.AcceptsScheduledOrders, &s.ScheduleLeadTimeMinutes, &s.ScheduleSlots,
			&s.ShowSellerName, &s.ShowAddress,
			&s.ManualClosed, &s.ManualCloseReason, &rushUntil,
			&s.SellerSubCategoryIDs, &s.DietaryMode, &s.AcceptsCOD, &s.ApprovalStatus,
			&openOverrideUntil, &pausedUntil, &s.RushPrepBufferMins,
			&s.SellerSubCategoryID, &s.SellerCategoryName, &s.SellerSubCategoryName); err != nil {
			return nil, err
		}
		s.Rating = math.Round(s.Rating*10) / 10
		s.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
		s.Hours = s.OpenTime + " – " + s.CloseTime
		s.PausedUntil = isoField(pausedUntil)
		s.OpenOverrideUntil = isoField(openOverrideUntil)
		if end := storehours.RushEnd(rushUntil, s.OpenTime, s.CloseTime, openOverrideUntil, time.Now()); end != nil {
			s.RushUntil = isoField(end)
			s.RushPrepBufferMins = storehours.PrepBufferMins(s.App, s.RushPrepBufferMins, rushUntil,
				s.OpenTime, s.CloseTime, openOverrideUntil, time.Now())
		}
		s.IsOpen = storeOrderable(s.IsLive, s.ApprovalStatus, s.ManualClosed, pausedUntil, openOverrideUntil, s.OpenTime, s.CloseTime)
		out = append(out, s)
	}
	return out, rows.Err()
}

// SetStoreLive flips a store's live flag, scoped to the caller's seller_id or district (strict).
func (r *Repo) SetStoreLive(ctx context.Context, id, sellerID, district string, live bool) (SellerStore, bool, error) {
	if r.pool == nil {
		return SellerStore{}, false, fmt.Errorf("directory: database not configured")
	}
	var (
		s         SellerStore
		updatedAt time.Time
	)
	err := r.pool.QueryRow(ctx, `
		update directory.stores s
		   set is_live = $3, updated_at = now()
		 where s.id = $1 and (
		       ($2 <> '' and s.seller_id = $2) or
		       ($4 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = s.seller_id and se.district_code = $4)) or
		       ($2 = '' and $4 = ''))
		 returning s.id, s.name, s.app::text, coalesce(s.seller_id,''), coalesce(s.state_code,''), s.is_live, s.rating, s.updated_at,
		           s.latitude, s.longitude`,
		id, sellerID, live, district).
		Scan(&s.ID, &s.Name, &s.App, &s.SellerID, &s.StateCode, &s.IsLive, &s.Rating, &updatedAt, &s.Latitude, &s.Longitude)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SellerStore{}, false, nil
		}
		return SellerStore{}, false, err
	}
	s.Rating = math.Round(s.Rating*10) / 10
	s.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return s, true, nil
}

// StoreStatus is the public pause projection (0199/0213): the flags a customer screen needs to know
// whether a shop is taking orders, without the PII and commercial fields a full store row carries.
type StoreStatus struct {
	StoreID      string `json:"storeId"`
	IsLive       bool   `json:"isLive"`
	ManualClosed bool   `json:"manualClosed"`
	IsOpen       bool   `json:"isOpen"`
	Reason       string `json:"reason,omitempty"`
	// PausedUntil is when a pause lifts itself; OpenOverrideUntil is the temporary hours override
	// (every sector). Both let the app say "back at 4:10 PM" / "open till 11:00 PM" exactly.
	PausedUntil       string `json:"pausedUntil,omitempty"`
	OpenOverrideUntil string `json:"openOverrideUntil,omitempty"`
	// RushUntil + RushPrepBufferMins are FOOD-only Kitchen Rush Mode, already clamped server-side.
	RushUntil          string `json:"rushUntil,omitempty"`
	RushPrepBufferMins int    `json:"rushPrepBufferMins,omitempty"`
}

// StoreStatus reads one store's pause state for the public status endpoint. It is deliberately
// UNSCOPED — a shopper must be able to ask about the shop in their cart without owning it — and it
// returns display flags only, never the address/phone columns.
func (r *Repo) StoreStatus(ctx context.Context, id string) (StoreStatus, bool, error) {
	if r.pool == nil {
		return StoreStatus{}, false, fmt.Errorf("directory: database not configured")
	}
	var (
		s                 StoreStatus
		app               string
		approval          string
		openTime          string
		closeTime         string
		rushUntil         *time.Time
		openOverrideUntil *time.Time
		pausedUntil       *time.Time
		rushPrepMins      int
	)
	err := r.pool.QueryRow(ctx, `
		select id, is_live, coalesce(manual_closed, false), coalesce(manual_close_reason, ''),
		       coalesce(open_time::text, '09:00'), coalesce(close_time::text, '21:00'),
		       rush_until, approval_status::text, app::text,
		       open_override_until, paused_until, coalesce(rush_prep_buffer_mins, 0)
		  from directory.stores where id = $1`, id).
		Scan(&s.StoreID, &s.IsLive, &s.ManualClosed, &s.Reason, &openTime, &closeTime, &rushUntil, &approval,
			&app, &openOverrideUntil, &pausedUntil, &rushPrepMins)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return StoreStatus{}, false, nil
		}
		return StoreStatus{}, false, err
	}
	s.IsOpen = storeOrderable(s.IsLive, approval, s.ManualClosed, pausedUntil, openOverrideUntil, openTime, closeTime)
	s.PausedUntil = isoField(pausedUntil)
	s.OpenOverrideUntil = isoField(openOverrideUntil)
	if end := storehours.RushEnd(rushUntil, openTime, closeTime, openOverrideUntil, time.Now()); end != nil {
		s.RushUntil = isoField(end)
		s.RushPrepBufferMins = storehours.PrepBufferMins(app, rushPrepMins, rushUntil, openTime, closeTime, openOverrideUntil, time.Now())
	}
	return s, true, nil
}

// AvailabilityInput is the discriminated availability write (0213). The three seller statements are
// separate fields, never one overloaded minute count, so a pause can never clear a running hours
// override and a rush can never silently unpause a shop:
//
//   - ManualClosed + Reason + PauseMinutes — the pause, and when it lifts itself (0 = until the
//     seller reopens). Opening never touches the hours override.
//   - OverrideMinutes — the temporary hours override of MART / FOOD / PHARMA: -1 keeps it, 0 clears
//     it, 1..240 sets or extends it by that many minutes from max(now, the running override), capped
//     at 240 minutes from now. It never alters manualClosed.
//   - RushMinutes + RushPrepBufferMins — FOOD-only Kitchen Rush Mode: -1 keeps it, 0 clears the
//     window and the buffer, 15..120 starts or extends it with a 5..30 minute prep buffer.
type AvailabilityInput struct {
	ManualClosed bool
	Reason       string
	PauseMinutes int

	OverrideMinutes    int
	RushMinutes        int
	RushPrepBufferMins int
}

// StoreOpenState is the availability input a validated write needs: the shop's app brand plus the
// flags and window that decide whether a Kitchen Rush window may start at all. Scoped to the caller.
type StoreOpenState struct {
	App               string
	IsLive            bool
	ApprovalStatus    string
	ManualClosed      bool
	PausedUntil       *time.Time
	OpenOverrideUntil *time.Time
	RushUntil         *time.Time
	OpenTime          string
	CloseTime         string
}

// OpenNow evaluates the one open rule on a stored state, so the handler decides a rush start with the
// same rule the cards, the cart and checkout use.
func (s StoreOpenState) OpenNow(now time.Time) bool {
	if !s.IsLive || s.ApprovalStatus != "ACTIVE" {
		return false
	}
	return storehours.IsOpen(s.ManualClosed, s.PausedUntil, s.OpenOverrideUntil, s.OpenTime, s.CloseTime, now)
}

// StoreOpenState reads the flags a Kitchen Rush start has to validate against, scoped to the caller's
// seller_id or district (strict). ok=false means the store is not in the caller's scope.
func (r *Repo) StoreOpenState(ctx context.Context, id, sellerID, district string) (StoreOpenState, bool, error) {
	if r.pool == nil {
		return StoreOpenState{}, false, fmt.Errorf("directory: database not configured")
	}
	var s StoreOpenState
	err := r.pool.QueryRow(ctx, `
		select s.app::text, coalesce(s.is_live, false), coalesce(s.approval_status::text, ''),
		       coalesce(s.manual_closed, false), s.paused_until, s.open_override_until, s.rush_until,
		       coalesce(s.open_time::text, '09:00'), coalesce(s.close_time::text, '21:00')
		  from directory.stores s
		 where s.id = $1 and (
		       ($2 <> '' and s.seller_id = $2) or
		       ($3 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = s.seller_id and se.district_code = $3)) or
		       ($2 = '' and $3 = ''))`, id, sellerID, district).
		Scan(&s.App, &s.IsLive, &s.ApprovalStatus, &s.ManualClosed, &s.PausedUntil,
			&s.OpenOverrideUntil, &s.RushUntil, &s.OpenTime, &s.CloseTime)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return StoreOpenState{}, false, nil
		}
		return StoreOpenState{}, false, err
	}
	return s, true, nil
}

// SetStoreAvailability writes the seller's pause, its temporary hours override and its Food-only
// Kitchen Rush window (0199/0213), scoped to the caller's seller_id or district (strict). Each
// statement is its own CASE on its own column, so one write can never cross-contaminate the others;
// closed writes both the flag and the reason, opening clears the reason and the pause expiry.
func (r *Repo) SetStoreAvailability(ctx context.Context, id, sellerID, district string, in AvailabilityInput) (SellerStore, bool, error) {
	if r.pool == nil {
		return SellerStore{}, false, fmt.Errorf("directory: database not configured")
	}
	reason := in.Reason
	if len(reason) > 500 {
		reason = reason[:500]
	}
	if in.ManualClosed && reason == "" {
		reason = "Closed by the seller"
	}
	if !in.ManualClosed {
		reason = ""
	}
	overrideMinutes := in.OverrideMinutes
	if overrideMinutes < -1 {
		overrideMinutes = -1
	}
	rushMinutes := in.RushMinutes
	if rushMinutes < -1 {
		rushMinutes = -1
	}
	rushPrep := in.RushPrepBufferMins
	if rushPrep < 0 {
		rushPrep = 0
	}
	// The written row is mapped by the SAME `scanSellerStore` as `SellerStores`, so the flag the
	// console mirrors after this write is the flag the next list read reports: a shop that is paused,
	// unapproved or outside its hours answers `isOpen: false` here too, never a temporary `true`.
	s, err := scanSellerStore(r.pool.QueryRow(ctx, `
		update directory.stores s
		   set manual_closed = $3,
		       manual_close_reason = $4,
		       paused_until = case when $3 and $5 > 0 then now() + make_interval(mins => $5) end,
		       open_override_until = case
		           when $7 = -1 then s.open_override_until
		           when $7 = 0 then null
		           else least(
		               greatest(now(), coalesce(s.open_override_until, now())) + make_interval(mins => $7),
		               now() + make_interval(mins => 240))
		       end,
		       rush_until = case
		           when $8 = -1 then s.rush_until
		           when $8 = 0 then null
		           else now() + make_interval(mins => $8)
		       end,
		       rush_prep_buffer_mins = case
		           when $8 = -1 then s.rush_prep_buffer_mins
		           when $8 = 0 then 0
		           else $9
		       end,
		       updated_at = now()
		 where s.id = $1 and (
		       ($2 <> '' and s.seller_id = $2) or
		       ($6 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = s.seller_id and se.district_code = $6)) or
		       ($2 = '' and $6 = ''))
		 returning `+sellerStoreColumns,
		id, sellerID, in.ManualClosed, reason, in.PauseMinutes, district,
		overrideMinutes, rushMinutes, rushPrep))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SellerStore{}, false, nil
		}
		return SellerStore{}, false, err
	}
	return s, true, nil
}

// SetStoreCover links a confirmed media asset as the store cover, scoped to the caller's seller_id
// or district (strict). key/assetID may be empty to clear the cover.
func (r *Repo) SetStoreCover(ctx context.Context, id, sellerID, district, key, assetID string) (SellerStore, bool, error) {
	if r.pool == nil {
		return SellerStore{}, false, fmt.Errorf("directory: database not configured")
	}
	var (
		s         SellerStore
		updatedAt time.Time
	)
	err := r.pool.QueryRow(ctx, `
		update directory.stores s
		   set cover_image_key = $3, cover_image_asset_id = $4, updated_at = now()
		 where s.id = $1 and (
		       ($2 <> '' and s.seller_id = $2) or
		       ($5 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = s.seller_id and se.district_code = $5)) or
		       ($2 = '' and $5 = ''))
		 returning s.id, s.name, s.app::text, coalesce(s.seller_id,''), coalesce(s.state_code,''), s.is_live, s.rating, s.updated_at,
		           s.latitude, s.longitude`,
		id, sellerID, nullIfEmpty(key), nullIfEmpty(assetID), district).
		Scan(&s.ID, &s.Name, &s.App, &s.SellerID, &s.StateCode, &s.IsLive, &s.Rating, &updatedAt, &s.Latitude, &s.Longitude)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SellerStore{}, false, nil
		}
		return SellerStore{}, false, err
	}
	s.Rating = math.Round(s.Rating*10) / 10
	s.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return s, true, nil
}

// sellerStoreColumns is the shared projection for vendor writes (CreateStore/UpdateStore/SetStoreFee).
// The pin is included so the portal can tell whether a shop is routable and pre-fill its picker.
// StoreOpenNow reports whether a store is inside its active hours (migration 0155). The rule lives in
// platform/storehours so checkout enforces exactly what the store cards render.
func StoreOpenNow(open, close string, now time.Time) bool {
	return storehours.OpenNow(open, close, now)
}

// storeOrderable is the ONE place a customer-facing "can I order right now?" flag is built for a
// directory row: the shop must be published (is_live), approved, not paused by its seller (0199, with
// the 0213 pause expiry), and either inside a running temporary hours override or inside its active
// hours. Kitchen Rush Mode is deliberately absent — it adds prep time to an open kitchen, it never opens
// a closed one. Every store and product projection in this package calls it, so the flag a card greys on
// is the flag checkout refuses on.
func storeOrderable(live bool, approval string, manualClosed bool, pausedUntil, openOverrideUntil *time.Time, open, close string) bool {
	if !live || approval != "ACTIVE" {
		return false
	}
	return storehours.IsOpen(manualClosed, pausedUntil, openOverrideUntil, open, close, time.Now())
}

const sellerStoreColumns = `s.id, s.name, s.app::text, coalesce(s.seller_id,''), coalesce(s.state_code,''),
	coalesce(s.address,''), coalesce(s.phone,''), coalesce(s.hours,''), coalesce(s.delivery_time,''),
	coalesce(s.is_veg,false), s.is_live, s.rating, s.updated_at, s.platform_fee_pct, coalesce(s.seller_category_id,''),
	coalesce(s.fssai_number,''), coalesce(s.fssai_cert_key,''), coalesce(s.fssai_cert_asset_id,''),
	coalesce(s.drug_license_number,''), coalesce(s.drug_license_cert_key,''), coalesce(s.drug_license_cert_asset_id,''),
	coalesce(s.name_ta,''), coalesce(s.desc_text_ta,''), s.latitude, s.longitude,
	coalesce(s.open_time,'09:00'), coalesce(s.close_time,'21:00'),
	s.instant_delivery, s.accepts_scheduled_orders, s.schedule_lead_time_minutes, s.schedule_slots,
	s.show_seller_name, s.show_address,
	s.manual_closed, coalesce(s.manual_close_reason,''), s.rush_until,
	coalesce(s.seller_subcategory_ids,'{}'::text[]), coalesce(s.dietary_mode,'BOTH'),
	s.accepts_cod, s.approval_status::text,
	s.open_override_until, s.paused_until, coalesce(s.rush_prep_buffer_mins, 0)`

func scanSellerStore(row pgx.Row) (SellerStore, error) {
	var (
		s                 SellerStore
		updatedAt         time.Time
		rushUntil         *time.Time
		pausedUntil       *time.Time
		openOverrideUntil *time.Time
	)
	if err := row.Scan(&s.ID, &s.Name, &s.App, &s.SellerID, &s.StateCode, &s.Address, &s.Phone, &s.Hours, &s.DeliveryTime,
		&s.IsVeg, &s.IsLive, &s.Rating, &updatedAt, &s.PlatformFeePct, &s.SellerCategoryID,
		&s.FSSAINumber, &s.FSSAICertKey, &s.FSSAICertAssetID,
		&s.DrugLicenseNumber, &s.DrugLicenseCertKey, &s.DrugLicenseCertAssetID,
		&s.NameTA, &s.DescTA, &s.Latitude, &s.Longitude,
		&s.OpenTime, &s.CloseTime,
		&s.InstantDelivery, &s.AcceptsScheduledOrders, &s.ScheduleLeadTimeMinutes, &s.ScheduleSlots,
		&s.ShowSellerName, &s.ShowAddress,
		&s.ManualClosed, &s.ManualCloseReason, &rushUntil,
		&s.SellerSubCategoryIDs, &s.DietaryMode, &s.AcceptsCOD, &s.ApprovalStatus,
		&openOverrideUntil, &pausedUntil, &s.RushPrepBufferMins); err != nil {
		return SellerStore{}, err
	}
	s.Rating = math.Round(s.Rating*10) / 10
	s.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	s.Hours = s.OpenTime + " – " + s.CloseTime
	s.PausedUntil = isoField(pausedUntil)
	s.OpenOverrideUntil = isoField(openOverrideUntil)
	// The rush end is clamped to the day's shutter, so the console never offers "until 23:00" for a
	// kitchen that closes at 21:00.
	if end := storehours.RushEnd(rushUntil, s.OpenTime, s.CloseTime, openOverrideUntil, time.Now()); end != nil {
		s.RushUntil = isoField(end)
		s.RushPrepBufferMins = storehours.PrepBufferMins(s.App, s.RushPrepBufferMins, rushUntil,
			s.OpenTime, s.CloseTime, openOverrideUntil, time.Now())
	}
	// The ONE orderable rule: a read and a write answer with the same flag, so a paused, unapproved
	// or out-of-hours shop can never look open on one response and closed on the next.
	s.IsOpen = storeOrderable(s.IsLive, s.ApprovalStatus, s.ManualClosed, pausedUntil, openOverrideUntil, s.OpenTime, s.CloseTime)
	return s, nil
}

// VendorInput is the create/edit payload for a vendor (directory.stores). Commercial fields
// (platform fee, taxonomy category, FSSAI) belong to the shop, not the account.
type VendorInput struct {
	Name string
	// Tamil display copy (0108). Empty clears the column on update (seller unchecked the field).
	NameTA    *string
	DescTA    *string
	App       string
	StateCode string
	Address   string
	Phone     string
	Latitude  *float64
	Longitude *float64
	// PlatformFeePct 0 means "keep existing" on update; on create 0 falls back to the default.
	PlatformFeePct   int
	SellerCategoryID string
	// 0211: every taxonomy leaf the merchant picked under SellerCategoryID. A nil slice keeps the
	// stored set on update; a non-empty set becomes the whole binding, and the gateway/DB guard
	// keeps seller_subcategory_id synced to its first element so older reads keep working.
	SellerSubCategoryIDs []string
	// DietaryMode is the FOOD shop's diet (VEG / NON_VEG / BOTH). Empty keeps the stored value and
	// a new store starts at BOTH; every other vertical stays BOTH.
	DietaryMode      string
	FSSAINumber      string
	FSSAICertKey     string
	FSSAICertAssetID string
	// Drug licence (0076): PHARMA shops carry their drug-selling licence like FOOD shops carry FSSAI.
	// Optional — empty keeps the current value on update.
	DrugLicenseNumber      string
	DrugLicenseCertKey     string
	DrugLicenseCertAssetID string
	// IsVeg is the shop's pure-vegetarian flag. nil keeps the current value on update and defaults
	// to false on create.
	IsVeg  *bool
	IsLive *bool
	// Active hours (0155). Both nil keeps the stored window on update (create falls back to the
	// 09:00–21:00 schema default). `hours` is derived from them by the repo, never supplied.
	OpenTime  *string
	CloseTime *string
	// Advance-order availability (0142). nil booleans/lead time keep the stored value; a nil slots
	// slice keeps the stored slots, an empty slice clears them.
	InstantDelivery         *bool
	AcceptsScheduledOrders  *bool
	ScheduleLeadTimeMinutes *int
	ScheduleSlots           []string
	ShowSellerName          *bool
	ShowAddress             *bool
	// AcceptsCOD is the shop's cash-on-delivery switch (0212). nil keeps the stored value on update
	// and starts a new shop at true — the seller cannot move it directly, only by request.
	AcceptsCOD *bool
}

// ErrVendorExists reports a second vendor for an account. Faazio is one-account-one-vendor
// (0149): an account owns exactly one store, so a create attempt on an account that already has
// one is a conflict, not a failure to retry.
var ErrVendorExists = errors.New("directory: seller account already owns a vendor")

// CreateStore inserts a vendor owned by sellerID under the caller's scope. stateCode is the owning
// account's state (the shop inherits it); app is the vendor's brand. An account may own only one
// vendor; a second attempt returns ErrVendorExists (backed by stores_one_per_seller_uniq).
func (r *Repo) CreateStore(ctx context.Context, sellerID, stateCode string, in VendorInput) (SellerStore, error) {
	if r.pool == nil {
		return SellerStore{}, fmt.Errorf("directory: database not configured")
	}
	var owned bool
	if err := r.pool.QueryRow(ctx,
		`select exists (select 1 from directory.stores where seller_id = $1)`,
		sellerID,
	).Scan(&owned); err != nil {
		return SellerStore{}, err
	}
	if owned {
		return SellerStore{}, ErrVendorExists
	}
	fee := in.PlatformFeePct
	if fee == 0 {
		fee = 10
	}
	// A new store is born PENDING_REVIEW — approval is an admin verdict given later — and 0201's
	// stores_live_requires_active_approval refuses is_live without it, so a create is never live
	// whatever the caller asked for. IsLive stays meaningful on the update path only.
	live := false
	veg := false
	if in.IsVeg != nil {
		veg = *in.IsVeg
	}
	return scanSellerStore(r.pool.QueryRow(ctx, `
		insert into directory.stores
		  (id, app, name, seller_id, state_code, address, phone, hours, latitude, longitude,
		   platform_fee_pct, seller_category_id, fssai_number, fssai_cert_key, fssai_cert_asset_id,
		   drug_license_number, drug_license_cert_key, drug_license_cert_asset_id, is_veg, is_live,
		   name_ta, desc_text_ta, open_time, close_time,
		  instant_delivery, accepts_scheduled_orders, schedule_lead_time_minutes, schedule_slots,
		  show_seller_name, show_address, seller_subcategory_ids, dietary_mode, accepts_cod)
		values ($1, $2::app_brand, $3, $4, nullif($5,''), nullif($6,''), nullif($7,''),
		        coalesce($22,'09:00') || ' – ' || coalesce($23,'21:00'),
		        $8, $9, $10, nullif($11,''), $12, $13, $14, $15, $16, $17, $18, $19, $20, $21,
		        coalesce($22,'09:00'), coalesce($23,'21:00'),
		        coalesce($24, true), coalesce($25, false), coalesce($26, 60), coalesce($27, '{}'::text[]),
		        true, true, coalesce($28, '{}'::text[]), coalesce(nullif($29, ''), 'BOTH'),
		        coalesce($30, true))
		returning `+sellerStoreColumns,
		"store-"+storeID(), in.App, in.Name, sellerID, stateCode, in.Address, in.Phone,
		in.Latitude, in.Longitude, fee, in.SellerCategoryID, in.FSSAINumber, in.FSSAICertKey,
		in.FSSAICertAssetID, in.DrugLicenseNumber, in.DrugLicenseCertKey, in.DrugLicenseCertAssetID,
		veg, live, in.NameTA, in.DescTA, in.OpenTime, in.CloseTime,
		in.InstantDelivery, in.AcceptsScheduledOrders, in.ScheduleLeadTimeMinutes, in.ScheduleSlots,
		in.SellerSubCategoryIDs, in.DietaryMode, in.AcceptsCOD))
}

// UpdateStore edits a vendor, scoped to the caller's seller_id or district (strict) exactly like
// SetStoreLive. Empty optional fields keep their existing value; PlatformFeePct 0 keeps the current
// fee.
func (r *Repo) UpdateStore(ctx context.Context, id, sellerID, district string, in VendorInput) (SellerStore, bool, error) {
	if r.pool == nil {
		return SellerStore{}, false, fmt.Errorf("directory: database not configured")
	}
	s, err := scanSellerStore(r.pool.QueryRow(ctx, `
		update directory.stores s set
		  name = coalesce(nullif($3,''), s.name),
		  address = coalesce(nullif($4,''), s.address),
		  phone = coalesce(nullif($5,''), s.phone),
		  open_time = coalesce($6, s.open_time),
		  close_time = coalesce($22, s.close_time),
		  hours = coalesce($6, s.open_time) || ' – ' || coalesce($22, s.close_time),
		  latitude = coalesce($7, s.latitude),
		  longitude = coalesce($8, s.longitude),
		  platform_fee_pct = case when $9 = 0 then s.platform_fee_pct else $9 end,
		  seller_category_id = coalesce(nullif($10,''), s.seller_category_id),
		  fssai_number = coalesce(nullif($11,''), s.fssai_number),
		  fssai_cert_key = coalesce(nullif($12,''), s.fssai_cert_key),
		  fssai_cert_asset_id = coalesce(nullif($13,''), s.fssai_cert_asset_id),
		  drug_license_number = coalesce(nullif($14,''), s.drug_license_number),
		  drug_license_cert_key = coalesce(nullif($15,''), s.drug_license_cert_key),
		  drug_license_cert_asset_id = coalesce(nullif($16,''), s.drug_license_cert_asset_id),
		  is_live = coalesce($17, s.is_live),
		  is_veg = coalesce($21, s.is_veg),
		  name_ta = coalesce($19, s.name_ta),
		  desc_text_ta = coalesce($20, s.desc_text_ta),
		  instant_delivery = coalesce($23, s.instant_delivery),
		  accepts_scheduled_orders = coalesce($24, s.accepts_scheduled_orders),
		  schedule_lead_time_minutes = coalesce($25, s.schedule_lead_time_minutes),
		  schedule_slots = coalesce($26, s.schedule_slots),
		  show_seller_name = coalesce($27, s.show_seller_name),
		  show_address = coalesce($28, s.show_address),
		  seller_subcategory_ids = coalesce($29, s.seller_subcategory_ids),
		  dietary_mode = coalesce(nullif($30,''), s.dietary_mode),
		  accepts_cod = coalesce($31, s.accepts_cod),
		  updated_at = now()
		 where s.id = $1 and (
		       ($2 <> '' and s.seller_id = $2) or
		       ($18 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = s.seller_id and se.district_code = $18)) or
		       ($2 = '' and $18 = ''))
		 returning `+sellerStoreColumns,
		id, sellerID, in.Name, in.Address, in.Phone, in.OpenTime, in.Latitude, in.Longitude,
		in.PlatformFeePct, in.SellerCategoryID, in.FSSAINumber, in.FSSAICertKey, in.FSSAICertAssetID,
		in.DrugLicenseNumber, in.DrugLicenseCertKey, in.DrugLicenseCertAssetID, in.IsLive, district,
		in.NameTA, in.DescTA, in.IsVeg, in.CloseTime,
		in.InstantDelivery, in.AcceptsScheduledOrders, in.ScheduleLeadTimeMinutes, in.ScheduleSlots,
		in.ShowSellerName, in.ShowAddress, in.SellerSubCategoryIDs, in.DietaryMode, in.AcceptsCOD))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SellerStore{}, false, nil
		}
		return SellerStore{}, false, err
	}
	return s, true, nil
}

// SetCustomerVisibility applies the Super Admin's name/address visibility to EVERY shop the seller
// owning this store runs. One account may own shops in several apps (0071/0149), so a toggle written on
// the first shop alone left the others publishing a seller name the admin had just hidden — the multi-store
// toggle that "never moved". The id names the seller, the update covers all of its stores.
func (r *Repo) SetCustomerVisibility(ctx context.Context, id string, showSellerName, showAddress bool) (SellerStore, bool, error) {
	if r.pool == nil {
		return SellerStore{}, false, fmt.Errorf("directory: database not configured")
	}
	var sellerID *string
	if err := r.pool.QueryRow(ctx,
		`select seller_id from directory.stores where id = $1`, id).Scan(&sellerID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SellerStore{}, false, nil
		}
		return SellerStore{}, false, err
	}
	if sellerID != nil && *sellerID != "" {
		if _, err := r.pool.Exec(ctx, `
			update directory.stores
			   set show_seller_name = $2, show_address = $3, updated_at = now()
			 where seller_id = $1`, *sellerID, showSellerName, showAddress); err != nil {
			return SellerStore{}, false, err
		}
	}
	s, err := scanSellerStore(r.pool.QueryRow(ctx, `
		update directory.stores s
		   set show_seller_name = $2, show_address = $3, updated_at = now()
		 where s.id = $1
		 returning `+sellerStoreColumns, id, showSellerName, showAddress))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SellerStore{}, false, nil
		}
		return SellerStore{}, false, err
	}
	return s, true, nil
}

// ValidVendorSubCategories reports whether every id is an active taxonomy category that is a direct
// child of rootID (0211). A shop may bind several leaves, but they all belong to the one root it
// registered under — the same rule migration 0192's guard enforces in the database.
func (r *Repo) ValidVendorSubCategories(ctx context.Context, rootID string, ids []string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("directory: database not configured")
	}
	if len(ids) == 0 {
		return true, nil
	}
	var ok bool
	err := r.pool.QueryRow(ctx, `
		select count(*) = cardinality($2::text[])
		  from taxonomy.categories
		 where id = any($2::text[]) and parent_id = $1 and is_active`, rootID, ids).Scan(&ok)
	return ok, err
}

// ValidVendorCategory reports whether id is an active taxonomy category for the vendor's app.
func (r *Repo) ValidVendorCategory(ctx context.Context, app, id string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("directory: database not configured")
	}
	var exists bool
	err := r.pool.QueryRow(ctx, `
		select exists(select 1 from taxonomy.categories
		               where id = $1 and app::text = $2 and is_active)`, id, app).Scan(&exists)
	return exists, err
}

// StoreVendorMeta returns the store's app + current FSSAI fields under the caller's scope, so update
// validation can require a certificate only when the shop does not already hold one.
func (r *Repo) StoreVendorMeta(ctx context.Context, id, sellerID, district string) (app, fssaiNumber, fssaiKey string, ok bool, err error) {
	if r.pool == nil {
		return "", "", "", false, fmt.Errorf("directory: database not configured")
	}
	err = r.pool.QueryRow(ctx, `
		select s.app::text, coalesce(s.fssai_number,''), coalesce(s.fssai_cert_key,'')
		  from directory.stores s
		 where s.id = $1 and (
		       ($2 <> '' and s.seller_id = $2) or
		       ($3 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = s.seller_id and se.district_code = $3)) or
		       ($2 = '' and $3 = ''))`, id, sellerID, district).Scan(&app, &fssaiNumber, &fssaiKey)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", "", "", false, nil
		}
		return "", "", "", false, err
	}
	return app, fssaiNumber, fssaiKey, true, nil
}

// StorePin returns a store's current geo pin (nil when unpinned) under the caller's ownership scope.
// Used to flush the geo:nearby tiles a move vacates, not just the ones it lands in.
func (r *Repo) StorePin(ctx context.Context, id, sellerID, district string) (lat, lng *float64, ok bool, err error) {
	if r.pool == nil {
		return nil, nil, false, fmt.Errorf("directory: database not configured")
	}
	err = r.pool.QueryRow(ctx, `
		select s.latitude, s.longitude
		  from directory.stores s
		 where s.id = $1 and (
		       ($2 <> '' and s.seller_id = $2) or
		       ($3 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = s.seller_id and se.district_code = $3)) or
		       ($2 = '' and $3 = ''))`, id, sellerID, district).Scan(&lat, &lng)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil, false, nil
		}
		return nil, nil, false, err
	}
	return lat, lng, true, nil
}

// StoreApp returns a store's app brand under the caller's ownership scope, so fee validation can be
// keyed on the store's real app (not a client-supplied one).
func (r *Repo) StoreApp(ctx context.Context, id, sellerID, district string) (string, bool, error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("directory: database not configured")
	}
	var app string
	err := r.pool.QueryRow(ctx, `
		select s.app::text from directory.stores s
		 where s.id = $1 and (
		       ($2 <> '' and s.seller_id = $2) or
		       ($3 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = s.seller_id and se.district_code = $3)) or
		       ($2 = '' and $3 = ''))`, id, sellerID, district).Scan(&app)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", false, nil
		}
		return "", false, err
	}
	return app, true, nil
}

// StoreApprovalStatus returns the store's approval verdict ('PENDING_REVIEW', 'ACTIVE', ...) under
// the caller's ownership scope. It gates going live (0201): is_live is only legal on an ACTIVE row.
func (r *Repo) StoreApprovalStatus(ctx context.Context, id, sellerID, district string) (string, bool, error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("directory: database not configured")
	}
	var status string
	err := r.pool.QueryRow(ctx, `
		select s.approval_status::text from directory.stores s
		 where s.id = $1 and (
		       ($2 <> '' and s.seller_id = $2) or
		       ($3 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = s.seller_id and se.district_code = $3)) or
		       ($2 = '' and $3 = ''))`, id, sellerID, district).Scan(&status)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", false, nil
		}
		return "", false, err
	}
	return status, true, nil
}

// SetStoreFee sets a vendor's platform fee, scoped like SetStoreLive. The fee is per shop (0069).
func (r *Repo) SetStoreFee(ctx context.Context, id, sellerID, district string, pct int) (SellerStore, bool, error) {
	if r.pool == nil {
		return SellerStore{}, false, fmt.Errorf("directory: database not configured")
	}
	s, err := scanSellerStore(r.pool.QueryRow(ctx, `
		update directory.stores s set platform_fee_pct = $3, updated_at = now()
		 where s.id = $1 and (
		       ($2 <> '' and s.seller_id = $2) or
		       ($4 <> '' and exists (
		          select 1 from sellers.sellers se
		           where se.seller_id = s.seller_id and se.district_code = $4)) or
		       ($2 = '' and $4 = ''))
		 returning `+sellerStoreColumns))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SellerStore{}, false, nil
		}
		return SellerStore{}, false, err
	}
	return s, true, nil
}

func storeID() string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// SellerMenu is the portal-facing menu-management projection (includes seller scope + status).
type SellerMenu struct {
	VenueID       string `json:"venueId"`
	DishID        string `json:"dishId"`
	Name          string `json:"name"`
	NameTA        string `json:"nameTa,omitempty"`
	NameKn        string `json:"nameKn,omitempty"`
	NameHi        string `json:"nameHi,omitempty"`
	NameMl        string `json:"nameMl,omitempty"`
	DescriptionTA string `json:"descriptionTa,omitempty"`
	Description   string `json:"description,omitempty"`
	SectionID     string `json:"sectionId,omitempty"`
	SubCategoryID string `json:"subCategoryId,omitempty"`
	DietaryType   string `json:"dietaryType,omitempty"`
	// Display names resolved from the taxonomy tree, so the portal groups the list without a 2nd read.
	SectionName     string `json:"sectionName,omitempty"`
	SubCategoryName string `json:"subCategoryName,omitempty"`
	// StoreSectionID/Name is the seller-owned storefront section this dish sits under.
	StoreSectionID   string `json:"storeSectionId"`
	StoreSectionName string `json:"storeSectionName"`
	// VariantGroups / ModifierGroups persist in directory.dish_variant_groups and
	// directory.dish_modifier_groups. nil on a write leaves the stored groups unchanged.
	VariantGroups  []contracts.DishOptionGroup `json:"variantGroups"`
	ModifierGroups []contracts.DishOptionGroup `json:"modifierGroups"`
	Price          int64                       `json:"price"`         // rupees
	MRP            *int64                      `json:"mrp,omitempty"` // rupees; list price (strike), never below price
	IsVeg          *bool                       `json:"isVeg,omitempty"`
	Cuisine        string                      `json:"cuisine,omitempty"`
	Rating         *float64                    `json:"rating,omitempty"`
	Image          string                      `json:"image,omitempty"`
	ImageAssetID   string                      `json:"imageAssetId,omitempty"`
	ImageKey       string                      `json:"imageKey,omitempty"`
	SellerID       string                      `json:"sellerId,omitempty"`
	Status         string                      `json:"status"`
	// InStock is the seller's In stock / Out of stock toggle for this dish.
	InStock bool `json:"inStock"`
	// AvailabilitySlots are the dish's IST selling windows (0195). nil on a write means "leave
	// unchanged"; an empty slice falls back to the venue's open/close window.
	AvailabilitySlots []storehours.TimeSlot `json:"availabilitySlots"`
	// AttributeOptionIDs are the superadmin-defined facet options the seller applied to this dish
	// (Patty: Chicken, Bun: Brioche, …). Optional; nil on a write means "leave unchanged".
	AttributeOptionIDs []string `json:"attributeOptionIds"`
	// Translations are the dish's name/description per language (`ta` / `kn` / `hi` / `ml`), written
	// into directory.menus.translations so one save ships five languages. nil keeps the stored map,
	// and the 0214 trigger copies a language with no column back into its name_<lang> column.
	Translations map[string]map[string]string `json:"translations,omitempty"`
	// StoreName names the shop the dish belongs to (read-only, for the review queue row).
	StoreName string `json:"storeName,omitempty"`
	// ReviewReason is the admin's note on the last decision (REJECTED / CHANGES_REQUESTED /
	// DELISTED). Cleared by an approval or a resubmission, so a live dish carries none.
	ReviewReason string `json:"reviewReason,omitempty"`
	// SubmittedAt is when the dish entered PENDING_REVIEW (0240) — the queue's ordering column.
	SubmittedAt *time.Time `json:"submittedAt,omitempty"`
	// ApprovedAt is when an admin last set the dish ACTIVE (0191).
	ApprovedAt *time.Time `json:"approvedAt,omitempty"`
}

// translationsJSON marshals an authored language map for the jsonb column. nil means "leave the row's
// translations alone": a save that did not touch them must never erase what the row carries.
func translationsJSON(m map[string]map[string]string) []byte {
	if len(m) == 0 {
		return nil
	}
	out, err := json.Marshal(m)
	if err != nil {
		return nil
	}
	return out
}

// sellerMenuSelect projects a menu row with its owner derived through the vendor store, plus the
// taxonomy names so the portal can group the list by section → sub-category without a second read.
// A dining venue has no directory.stores row, so its dishes carry no owner (empty seller id).
const sellerMenuSelect = `
select m.venue_id, m.dish_id, m.name, coalesce(m.description, ''), coalesce(m.section_id, ''),
       coalesce(m.sub_category_id, ''), coalesce(m.dietary_type, ''),
       coalesce(sec.name, ''), coalesce(sub.name, ''),
       coalesce(m.store_section_id, ''), coalesce(ss.name, ''),
       m.price_paisa, m.mrp_paisa, m.is_veg, m.cuisine, m.rating,
       m.image, m.image_key, coalesce(st.seller_id,''), m.status::text,
       coalesce(m.name_ta, ''), coalesce(m.description_ta, ''),
       coalesce(m.name_kn, ''), coalesce(m.name_hi, ''), coalesce(m.name_ml, ''),
       coalesce(m.in_stock, true),
       coalesce((select array_agg(a.option_id order by a.option_id)
                   from directory.menu_item_attributes a
                  where a.venue_id = m.venue_id and a.dish_id = m.dish_id), '{}'::text[]),
       coalesce(st.name, ''), coalesce(m.review_reason, ''), m.submitted_at, m.approved_at
from directory.menus m
left join directory.stores st on st.id = m.venue_id
left join taxonomy.categories sub on sub.id = m.sub_category_id
left join taxonomy.categories sec on sec.id = coalesce(m.section_id, sub.parent_id)
left join directory.store_menu_sections ss on ss.section_id = m.store_section_id`

// TaxonomyLeafCategory reports whether a taxonomy.categories id is a selectable leaf for a dish:
// an active FOOD-app row that has a parent (a parent category is a section header, never selectable).
// The superadmin taxonomy is the single source of truth for menu sections/sub-categories.
func (r *Repo) TaxonomyLeafCategory(ctx context.Context, id string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("directory: database not configured")
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return false, nil
	}
	var leaf bool
	err := r.pool.QueryRow(ctx, `
		select coalesce(parent_id is not null and is_active and app::text = 'FOOD', false)
		  from taxonomy.categories
		 where id = $1`, id).Scan(&leaf)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	return leaf, nil
}

// SellerOwnsVenue reports whether a venue (directory.stores id) belongs to the given seller. Used to
// reject a seller writing a dish to a shop that is not theirs (the seller never types a venue id).
func (r *Repo) SellerOwnsVenue(ctx context.Context, sellerID, venueID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("directory: database not configured")
	}
	if strings.TrimSpace(sellerID) == "" || strings.TrimSpace(venueID) == "" {
		return false, nil
	}
	var ok bool
	err := r.pool.QueryRow(ctx, `
		select exists (
			select 1 from directory.stores
			 where id = $1 and seller_id = $2 and app::text = 'FOOD')`,
		venueID, sellerID).Scan(&ok)
	if err != nil {
		return false, err
	}
	return ok, nil
}

// scanSellerMenus projects sellerMenuSelect rows into SellerMenu records. The seller board and the
// Super Admin dish queue read the same projection, so they scan it the same way.
func scanSellerMenus(rows pgx.Rows, cdnBase string) ([]SellerMenu, error) {
	out := []SellerMenu{}
	for rows.Next() {
		var (
			m        SellerMenu
			mrp      *int64
			isVeg    *bool
			cuisine  *string
			rating   *float64
			imageKey *string
		)
		if err := rows.Scan(&m.VenueID, &m.DishID, &m.Name, &m.Description, &m.SectionID, &m.SubCategoryID,
			&m.DietaryType, &m.SectionName, &m.SubCategoryName,
			&m.StoreSectionID, &m.StoreSectionName,
			&m.Price, &mrp, &isVeg, &cuisine, &rating, &m.Image, &imageKey, &m.SellerID, &m.Status,
			&m.NameTA, &m.DescriptionTA, &m.NameKn, &m.NameHi, &m.NameMl, &m.InStock, &m.AttributeOptionIDs,
			&m.StoreName, &m.ReviewReason, &m.SubmittedAt, &m.ApprovedAt); err != nil {
			return nil, err
		}
		m.VariantGroups = []contracts.DishOptionGroup{}
		m.ModifierGroups = []contracts.DishOptionGroup{}
		if imageKey != nil {
			m.ImageKey = *imageKey
			if *imageKey != "" && cdnBase != "" {
				m.Image = cdnBase + "/" + *imageKey
			}
		}
		m.Price = m.Price / 100
		m.MRP = rupeesPtr(mrp)
		m.IsVeg = isVeg
		m.Rating = rating
		if cuisine != nil {
			m.Cuisine = *cuisine
		}
		out = append(out, m)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// SellerMenus lists menus scoped by seller, district and/or venue. A district admin passes
// district (strict); a seller passes sellerID; a super admin passes neither and sees all.
func (r *Repo) SellerMenus(ctx context.Context, sellerID, district, venueID string) ([]SellerMenu, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	rows, err := r.pool.Query(ctx, sellerMenuSelect+`
		where ($1 = '' or st.seller_id = $1)
		  and ($2 = '' or exists (
		         select 1 from sellers.sellers se
		          where se.seller_id = st.seller_id and se.district_code = $2))
		  and ($3 = '' or m.venue_id = $3)
		order by m.venue_id asc, coalesce(sec.sort_order, 0) asc, coalesce(sub.sort_order, 0) asc, m.name asc`, sellerID, district, venueID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out, err := scanSellerMenus(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	if err := r.attachSellerOptionGroups(ctx, out); err != nil {
		return nil, err
	}
	return out, nil
}

// AdminMenuQueue is the Super Admin Food dish review queue (GET /admin/menus/queue). Every dish is
// read newest submission first — `submitted_at` is stamped on the transition into PENDING_REVIEW
// (0240), so a resubmission re-enters at the top instead of hiding behind its original create.
// status "" reads every status (the queue's ALL tab); storeID narrows to one shop; q is a
// name/dish-id/store-name substring. district scopes a district admin to their own sellers (strict —
// a super admin passes none and sees every store).
func (r *Repo) AdminMenuQueue(ctx context.Context, status, storeID, q, district string, limit int) ([]SellerMenu, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	rows, err := r.pool.Query(ctx, sellerMenuSelect+`
		where ($1 = '' or m.status::text = $1)
		  and ($2 = '' or m.venue_id = $2)
		  and ($3 = '' or exists (
		         select 1 from sellers.sellers se
		          where se.seller_id = st.seller_id and se.district_code = $3))
		  and ($4 = '' or m.name ilike '%' || $4 || '%'
		       or coalesce(st.name, '') ilike '%' || $4 || '%'
		       or m.dish_id ilike '%' || $4 || '%')
		order by m.submitted_at desc nulls last, m.updated_at desc nulls last, m.dish_id asc
		limit $5`, status, storeID, district, strings.TrimSpace(q), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out, err := scanSellerMenus(rows, r.cdnBase)
	if err != nil {
		return nil, err
	}
	if err := r.attachSellerOptionGroups(ctx, out); err != nil {
		return nil, err
	}
	return out, nil
}

// UpsertMenu inserts (owner = sellerID) or updates a dish. A non-admin may only update their own
// row; all is the super-admin bypass. A district admin reaches this path with the venue's seller_id
// (resolved by the handler), so the write is still ownership-scoped.
//
// directory.menus is a FOOD-owned table: the ON CONFLICT guard additionally requires the venue store
// to be a FOOD shop. Without it a Mart/Pharmacy owner who guesses a venue id could write a dish into
// the food catalog (and it would leak into public food search/venue menus). The check is inside the
// statement so it is atomic — no extra round trip, no TOCTOU race.
//
// A dish is written as a DRAFT and a seller may build a menu before the shop is approved; going
// ACTIVE is the transition that needs a live, approved shop and is gated in SetMenuStatus (0201/0205).
func (r *Repo) UpsertMenu(ctx context.Context, m SellerMenu, sellerID string, all bool, inStock *bool) (SellerMenu, bool, error) {
	if r.pool == nil {
		return SellerMenu{}, false, fmt.Errorf("directory: database not configured")
	}
	// A non-super caller may only write a dish at a venue they own (store owner, or the owner of an
	// existing menu row for a dining venue). This also closes the insert path: the ON CONFLICT guard
	// alone only protects rows that already exist.
	if !all {
		owner, found, err := r.MenuOrVenueSeller(ctx, m.VenueID, m.DishID)
		if err != nil {
			return SellerMenu{}, false, err
		}
		if !found || owner != sellerID {
			return SellerMenu{}, false, nil
		}
	}
	var (
		out      SellerMenu
		mrp      *int64
		isVeg    *bool
		cuisine  *string
		rating   *float64
		imageKey *string
		slotsRaw []byte
	)
	slotsParam := slotParam(m.AvailabilitySlots)
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return SellerMenu{}, false, err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	// The `leaf` CTE resolves the picked sub-category once and the insert/update guards require it to
	// be an active FOOD-app category that has a parent. A dish can never be written onto a parent
	// category (a section header) — enforced here at the DB boundary, not only in the handler.
	// A seller may leave the Tamil dish name empty; fill it from the English name so
	// the menu card and Tamil voice search still work (same rule as /transliterate).
	nameTA := strings.TrimSpace(m.NameTA)
	if nameTA == "" {
		nameTA = translit.Tamil(m.Name)
	}
	err = tx.QueryRow(ctx, `
			with leaf as (
				select c.id from taxonomy.categories c
				 where c.id = $18 and c.parent_id is not null and c.is_active and c.app::text = 'FOOD')
			insert into directory.menus (venue_id, dish_id, name, name_ta, description_ta, description, section_id, sub_category_id, dietary_type, price_paisa, mrp_paisa, is_veg, cuisine, rating, image, image_key, image_asset_id, status, phonetic_aliases, in_stock, availability_slots, translations, store_section_id)
			select $1,$2,$3,$14,$15,$16,
			       -- A dish always sits under the real parent of the sub-category it was validated
			       -- against: the caller's sectionId is never trusted, so a dish can not be filed
			       -- under a sibling section. $17 stays the unreachable fallback (the row is only
			       -- written when the leaf CTE resolved), which keeps the bind list stable.
			       coalesce((select c.parent_id from taxonomy.categories c where c.id = (select id from leaf)), nullif($17,'')),
			       (select id from leaf),
			       nullif($19,''),
			       $4,$5,$6,$7,$8,$9,$10,$11,'DRAFT',$20, coalesce($21, true), coalesce($22, '[]'::jsonb), coalesce($23::jsonb, '{}'::jsonb), nullif($24, '')

		 where (select count(*) from leaf) = 1
		   and ($12 or exists (
		         select 1 from directory.stores st
		          where st.id = $1 and st.seller_id = $13 and st.app::text = 'FOOD'))
		   and ($24 = '' or exists (
		         select 1 from directory.store_menu_sections s
		          where s.section_id = $24 and s.store_id = $1))
on conflict (venue_id, dish_id) do update
   set store_section_id = excluded.store_section_id,
       name = excluded.name, name_ta = excluded.name_ta, description_ta = excluded.description_ta,
       description = excluded.description, section_id = excluded.section_id, sub_category_id = excluded.sub_category_id,
       dietary_type = excluded.dietary_type, price_paisa = excluded.price_paisa, mrp_paisa = excluded.mrp_paisa,
       is_veg = excluded.is_veg, cuisine = excluded.cuisine, rating = excluded.rating,
       image = excluded.image, image_key = excluded.image_key, image_asset_id = excluded.image_asset_id,
       phonetic_aliases = excluded.phonetic_aliases, in_stock = coalesce($21, directory.menus.in_stock),
		   availability_slots = coalesce($22, directory.menus.availability_slots),
		   translations = coalesce($23::jsonb, directory.menus.translations)
		 where $12 or exists (
		         select 1 from directory.stores st
		          where st.id = directory.menus.venue_id and st.seller_id = $13
		            and st.app::text = 'FOOD')
		returning venue_id, dish_id, name, coalesce(description, ''), coalesce(section_id, ''),
		          coalesce(sub_category_id, ''), coalesce(dietary_type, ''),
		          price_paisa, mrp_paisa, is_veg, cuisine, rating, image, image_key,
		          coalesce((select st.seller_id from directory.stores st where st.id = directory.menus.venue_id), ''),
		          status::text, coalesce(name_ta, ''), coalesce(description_ta, ''), coalesce(in_stock, true),
		          coalesce(availability_slots, '[]'::jsonb)`,
		m.VenueID, m.DishID, m.Name, m.Price*100, paisaPtr(m.MRP), m.IsVeg, nullIfEmpty(m.Cuisine), m.Rating, m.Image,
		nullIfEmpty(m.ImageKey), nullIfEmpty(m.ImageAssetID), all, sellerID,
		nameTA, strings.TrimSpace(m.DescriptionTA),
		strings.TrimSpace(m.Description), strings.TrimSpace(m.SectionID),
		strings.TrimSpace(m.SubCategoryID), strings.TrimSpace(m.DietaryType),
		translit.Aliases(m.Name, nameTA), inStock, slotsParam, translationsJSON(m.Translations), strings.TrimSpace(m.StoreSectionID)).
		Scan(&out.VenueID, &out.DishID, &out.Name, &out.Description, &out.SectionID, &out.SubCategoryID,
			&out.DietaryType, &out.Price, &mrp, &isVeg, &cuisine, &rating, &out.Image, &imageKey,
			&out.SellerID, &out.Status, &out.NameTA, &out.DescriptionTA, &out.InStock, &slotsRaw)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SellerMenu{}, false, nil
		}
		return SellerMenu{}, false, err
	}
	// Persist facet tags in the same transaction. A nil slice means "leave unchanged" (an edit that
	// did not touch facets); an explicit list (including empty) replaces the dish's tags.
	if m.AttributeOptionIDs != nil {
		if err := replaceMenuAttributes(ctx, tx, out.VenueID, out.DishID, out.SubCategoryID, m.AttributeOptionIDs); err != nil {
			return SellerMenu{}, false, err
		}
	}
	out.AttributeOptionIDs, err = menuAttributeIDs(ctx, tx, out.VenueID, out.DishID)
	if err != nil {
		return SellerMenu{}, false, err
	}
	if m.VariantGroups != nil {
		if err := replaceDishOptionGroups(ctx, tx, out.VenueID, out.DishID, "variant", m.VariantGroups); err != nil {
			return SellerMenu{}, false, err
		}
	}
	if m.ModifierGroups != nil {
		if err := replaceDishOptionGroups(ctx, tx, out.VenueID, out.DishID, "modifier", m.ModifierGroups); err != nil {
			return SellerMenu{}, false, err
		}
	}
	if err := fillSellerMenuOptions(ctx, tx, &out); err != nil {
		return SellerMenu{}, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return SellerMenu{}, false, err
	}
	if imageKey != nil {
		out.ImageKey = *imageKey
	}
	out.Price = out.Price / 100
	out.MRP = rupeesPtr(mrp)
	out.IsVeg = isVeg
	out.Rating = rating
	if cuisine != nil {
		out.Cuisine = *cuisine
	}
	if len(slotsRaw) > 0 {
		_ = json.Unmarshal(slotsRaw, &out.AvailabilitySlots)
	}
	return out, true, nil
}

// ErrInvalidMenuAttribute is returned when a dish is tagged with an option that is not defined for its
// own sub-category (e.g. a Patty option on a Dosa). The handler maps it to a 400.
var ErrInvalidMenuAttribute = errors.New("directory: attribute option not valid for this sub-category")

// ErrMenuNotPublishable is returned when a dish is asked to go ACTIVE on a shop that cannot sell: the
// venue store is not a live, approved FOOD shop. A dish is only orderable while its shop is (0201 +
// 0205), so publishing onto a shop that is still in review (or suspended) would leave a row that reads
// as ACTIVE in the console and is invisible to every customer. The handler maps it to a 409.
var ErrMenuNotPublishable = errors.New("directory: the shop is not live, so the dish cannot be published")

// replaceMenuAttributes rewrites one dish's facet tags. Every option must belong to a group whose
// sub-category is the dish's own sub-category — enforced in a single count query before the replace,
// inside the caller's transaction.
func replaceMenuAttributes(ctx context.Context, tx pgx.Tx, venueID, dishID, subCategoryID string, optionIDs []string) error {
	ids := uniqueNonEmpty(optionIDs)
	if len(ids) > 0 {
		var valid int
		if err := tx.QueryRow(ctx, `
			select count(*)
			  from taxonomy.attribute_options o
			  join taxonomy.subcategory_attribute_groups g on g.id = o.group_id
			 where o.id = any($1::text[]) and g.subcategory_id = $2`, ids, subCategoryID).Scan(&valid); err != nil {
			return err
		}
		if valid != len(ids) {
			return ErrInvalidMenuAttribute
		}
	}
	if _, err := tx.Exec(ctx,
		`delete from directory.menu_item_attributes where venue_id = $1 and dish_id = $2`,
		venueID, dishID); err != nil {
		return err
	}
	if len(ids) == 0 {
		return nil
	}
	_, err := tx.Exec(ctx, `
		insert into directory.menu_item_attributes (venue_id, dish_id, option_id)
		select $1, $2, unnest($3::text[])
		on conflict (venue_id, dish_id, option_id) do nothing`, venueID, dishID, ids)
	return err
}

// menuAttributeIDs returns the sorted option ids currently applied to a dish.
func menuAttributeIDs(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, venueID, dishID string) ([]string, error) {
	ids := []string{}
	if err := q.QueryRow(ctx, `
		select coalesce(array_agg(option_id order by option_id), '{}'::text[])
		  from directory.menu_item_attributes
		 where venue_id = $1 and dish_id = $2`, venueID, dishID).Scan(&ids); err != nil {
		return nil, err
	}
	return ids, nil
}

func uniqueNonEmpty(in []string) []string {
	out := make([]string, 0, len(in))
	seen := map[string]bool{}
	for _, raw := range in {
		v := strings.TrimSpace(raw)
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return out
}

// SetMenuStatus updates a dish's moderation status, scoped like UpsertMenu. Publishing (ACTIVE) also
// requires the venue store to be a live, approved FOOD shop: a dish is only orderable while its shop is
// (0201/0205), so a shop still in review — or suspended after approval — cannot hold ACTIVE dishes.
// The condition lives in the statement itself, so it is atomic; a refusal is reported as
// ErrMenuNotPublishable only when the dish really is the caller's own on a not-yet-live FOOD shop.
//
// The review trail moves with the status: a submission into PENDING_REVIEW stamps submitted_at
// (0240 — the column the Super Admin queue orders on) and clears the note the seller was asked to
// fix; an approval stamps approved_at (0191); a REJECTED / CHANGES_REQUESTED / DELISTED decision
// keeps the admin's reason so the seller is told why.
func (r *Repo) SetMenuStatus(ctx context.Context, venueID, dishID, sellerID, status, reason string, all bool, inStock *bool) (SellerMenu, bool, error) {
	if r.pool == nil {
		return SellerMenu{}, false, fmt.Errorf("directory: database not configured")
	}
	var (
		m        SellerMenu
		mrp      *int64
		isVeg    *bool
		cuisine  *string
		rating   *float64
		imageKey *string
	)
	err := r.pool.QueryRow(ctx, `
		update directory.menus set
		  status = coalesce(nullif($4,'')::product_status, status),
		  in_stock = coalesce($7, in_stock),
		  submitted_at = case when $4 = 'PENDING_REVIEW' then now() else submitted_at end,
		  approved_at = case when $4 = 'ACTIVE' then now() else approved_at end,
		  review_reason = case when $4 in ('REJECTED','CHANGES_REQUESTED','DELISTED') then nullif($5,'')
		                       when $4 in ('ACTIVE','PENDING_REVIEW','DRAFT') then null
		                       else review_reason end
		 where venue_id = $1 and dish_id = $2
		   and ($6 or exists (
		          select 1 from directory.stores st
		           where st.id = directory.menus.venue_id and st.seller_id = $3
		             and st.app::text = 'FOOD'))
		   and ($4 <> 'ACTIVE' or exists (
		          select 1 from directory.stores st
		           where st.id = directory.menus.venue_id and st.app::text = 'FOOD'
		             and st.is_live and st.approval_status = 'ACTIVE'))
		 returning venue_id, dish_id, name, coalesce(description, ''), coalesce(section_id, ''),
		           coalesce(sub_category_id, ''), coalesce(dietary_type, ''),
		           price_paisa, mrp_paisa, is_veg, cuisine, rating, image, image_key,
		           coalesce((select st.seller_id from directory.stores st where st.id = directory.menus.venue_id), ''),
		           status::text, coalesce(name_ta, ''), coalesce(description_ta, ''), coalesce(in_stock, true),
		           coalesce((select st.name from directory.stores st where st.id = directory.menus.venue_id), ''),
		           coalesce(review_reason, ''), submitted_at, approved_at`,
		venueID, dishID, sellerID, status, reason, all, inStock).
		Scan(&m.VenueID, &m.DishID, &m.Name, &m.Description, &m.SectionID, &m.SubCategoryID, &m.DietaryType,
			&m.Price, &mrp, &isVeg, &cuisine, &rating, &m.Image, &imageKey, &m.SellerID, &m.Status,
			&m.NameTA, &m.DescriptionTA, &m.InStock,
			&m.StoreName, &m.ReviewReason, &m.SubmittedAt, &m.ApprovedAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// A refused ACTIVE on the caller's own FOOD shop that is not live is its own answer: the
			// dish exists and is theirs, but the shop cannot sell yet. Every other no-row case (a
			// foreign dish, a Mart/Pharmacy shop) stays "no such dish here", exactly as before.
			if status == "ACTIVE" {
				var blocked bool
				if qerr := r.pool.QueryRow(ctx, `
					select exists (
						select 1
						  from directory.menus m
						  join directory.stores st on st.id = m.venue_id
						 where m.venue_id = $1 and m.dish_id = $2
						   and st.app::text = 'FOOD'
						   and st.seller_id = $3
						   and not (st.is_live and st.approval_status = 'ACTIVE'))`,
					venueID, dishID, sellerID).Scan(&blocked); qerr == nil && blocked {
					return SellerMenu{}, false, ErrMenuNotPublishable
				}
			}
			return SellerMenu{}, false, nil
		}
		return SellerMenu{}, false, err
	}
	if imageKey != nil {
		m.ImageKey = *imageKey
	}
	m.Price = m.Price / 100
	m.MRP = rupeesPtr(mrp)
	m.IsVeg = isVeg
	m.Rating = rating
	if cuisine != nil {
		m.Cuisine = *cuisine
	}
	return m, true, nil
}

// DeleteMenu removes a dish, scoped like UpsertMenu.
func (r *Repo) DeleteMenu(ctx context.Context, venueID, dishID, sellerID string, all bool) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("directory: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		delete from directory.menus
		 where venue_id = $1 and dish_id = $2
		   and ($3 or exists (
		          select 1 from directory.stores st
		           where st.id = directory.menus.venue_id and st.seller_id = $4
		             and st.app::text = 'FOOD'))`,
		venueID, dishID, all, sellerID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func nullIfEmpty(v string) any {
	if v == "" {
		return nil
	}
	return v
}

// slotParam renders selling windows for a write. nil (no body field) keeps the stored windows on
// update; a provided list is written through, an empty list falls back to venue hours.
func slotParam(slots []storehours.TimeSlot) []byte {
	if slots == nil {
		return nil
	}
	raw, err := json.Marshal(slots)
	if err != nil {
		return []byte("[]")
	}
	return raw
}

// dishAvailability stamps the read-time flags every customer surface renders (0195, 0213). A malformed
// payload reads as "inherit the venue window"; a paused venue, and a running hours override, are judged
// by the SAME `storehours.IsItemAvailable` the cart and checkout refuse on.
func dishAvailability(open, close string, raw []byte, manualClosed bool, pausedUntil, openOverrideUntil *time.Time, timingOnly bool) ([]storehours.TimeSlot, bool, string) {
	var slots []storehours.TimeSlot
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &slots)
	}
	ok, next := storehours.IsItemAvailableTimed(manualClosed, pausedUntil, openOverrideUntil, open, close, slots, timingOnly, time.Now())
	return slots, ok, next
}

// isoField formats an optional instant for the wire, so a DTO can omit it instead of publishing an
// empty string a client would parse as a date.
func isoField(at *time.Time) string {
	if at == nil {
		return ""
	}
	return at.UTC().Format(time.RFC3339)
}

// paisaPtr converts an optional rupees value (portal/text contract) to INT8 paisa for the DB.
// nil in → nil out, so an absent MRP stays NULL (no strike) rather than a zero-price.
func paisaPtr(rupees *int64) *int64 {
	if rupees == nil {
		return nil
	}
	v := *rupees * 100
	return &v
}

// rupeesPtr converts an optional INT8 paisa column back to whole rupees for the JSON projection.
func rupeesPtr(paisa *int64) *int64 {
	if paisa == nil {
		return nil
	}
	v := *paisa / 100
	return &v
}

// MenuAdminLock reports the Super Admin lock state (0224) of a directory.menus row so a seller's
// upsert/status/delete can refuse a locked dish. found=false when the dish is absent.
func (r *Repo) MenuAdminLock(ctx context.Context, venueID, dishID string) (locked bool, reason string, found bool, err error) {
	if r.pool == nil {
		return false, "", false, fmt.Errorf("directory: database not configured")
	}
	err = r.pool.QueryRow(ctx,
		`select admin_locked_disabled, coalesce(admin_lock_reason, '') from directory.menus where venue_id = $1 and dish_id = $2`,
		venueID, dishID).Scan(&locked, &reason)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, "", false, nil
	}
	if err != nil {
		return false, "", false, err
	}
	return locked, reason, true, nil
}

// SetMenuAdminOverride applies the Super Admin's dish override (0224). found=false when absent;
// the reason is cleared when the lock is lifted.
func (r *Repo) SetMenuAdminOverride(ctx context.Context, venueID, dishID string, disabled bool, reason string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("directory: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update directory.menus
		   set admin_locked_disabled = $3,
		       admin_lock_reason     = case when $3 then nullif($4, '') else null end
		 where venue_id = $1 and dish_id = $2`, venueID, dishID, disabled, reason)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// TimingOnlyModes returns the 0226 timing_only_mode flag for every id that is a catalog product or
// a directory dish. Product keys are the bare product id; dish keys are "venueId/dishId" — the same
// keying checkout's ItemSlots uses, so the two maps zip together at the call site.
func (r *Repo) TimingOnlyModes(ctx context.Context, productIDs, venueDishIDs []string) (map[string]bool, error) {
	out := map[string]bool{}
	if r.pool == nil || (len(productIDs) == 0 && len(venueDishIDs) == 0) {
		return out, nil
	}
	if len(productIDs) > 0 {
		rows, err := r.pool.Query(ctx,
			`select id, coalesce(timing_only_mode, false) from catalog.products where id = any($1)`, productIDs)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id string
			var on bool
			if err := rows.Scan(&id, &on); err != nil {
				rows.Close()
				return nil, err
			}
			out[id] = on
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}
	if len(venueDishIDs) > 0 {
		rows, err := r.pool.Query(ctx,
			`select venue_id || '/' || dish_id, coalesce(timing_only_mode, false) from directory.menus where venue_id || '/' || dish_id = any($1)`,
			venueDishIDs)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var key string
			var on bool
			if err := rows.Scan(&key, &on); err != nil {
				rows.Close()
				return nil, err
			}
			out[key] = on
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}
	return out, nil
}

// IsItemOrderable is the checkout-side availability check (0226): when timingOnly is set the item
// is orderable strictly inside its own availability_slots windows — the store's open/close hours
// and overrides stop mattering (a breakfast dish is not orderable at 3 PM even in an open shop).
// It is a thin exported wrapper over storehours.IsItemAvailableTimed so every caller (directory
// listing/detail here, checkout via the parent wiring) enforces the identical rule.
func IsItemOrderable(manualClosed bool, pausedUntil, openOverrideUntil *time.Time, open, close string, slots []storehours.TimeSlot, timingOnly bool, now time.Time) (bool, string) {
	return storehours.IsItemAvailableTimed(manualClosed, pausedUntil, openOverrideUntil, open, close, slots, timingOnly, now)
}

// ErrInvalidDishOption is returned when a variant/modifier payload breaks the group contract (empty
// name/label, no options, min > max or min above the option count). The handler maps it to a 400.
var ErrInvalidDishOption = errors.New("directory: invalid dish option group")

type rowQuerier interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

func (r *Repo) attachSellerOptionGroups(ctx context.Context, items []SellerMenu) error {
	if len(items) == 0 {
		return nil
	}
	byVenue := map[string]map[string][]contracts.DishOptionGroup{}
	_ = byVenue
	variants := map[string]map[string][]contracts.DishOptionGroup{}
	modifiers := map[string]map[string][]contracts.DishOptionGroup{}
	venues := map[string]struct{}{}
	for i := range items {
		items[i].VariantGroups = []contracts.DishOptionGroup{}
		items[i].ModifierGroups = []contracts.DishOptionGroup{}
		venues[items[i].VenueID] = struct{}{}
	}
	for venue := range venues {
		v, err := r.readOptionGroups(ctx, r.pool, venue, "variant")
		if err != nil {
			return err
		}
		m, err := r.readOptionGroups(ctx, r.pool, venue, "modifier")
		if err != nil {
			return err
		}
		variants[venue] = v
		modifiers[venue] = m
	}
	for i := range items {
		if g, ok := variants[items[i].VenueID][items[i].DishID]; ok {
			items[i].VariantGroups = g
		}
		if g, ok := modifiers[items[i].VenueID][items[i].DishID]; ok {
			items[i].ModifierGroups = g
		}
	}
	return nil
}

func fillSellerMenuOptions(ctx context.Context, q rowQuerier, m *SellerMenu) error {
	groups, err := readOptionGroupsFrom(ctx, q, m.VenueID, "variant")
	if err != nil {
		return err
	}
	mods, err := readOptionGroupsFrom(ctx, q, m.VenueID, "modifier")
	if err != nil {
		return err
	}
	m.VariantGroups = groups[m.DishID]
	if m.VariantGroups == nil {
		m.VariantGroups = []contracts.DishOptionGroup{}
	}
	m.ModifierGroups = mods[m.DishID]
	if m.ModifierGroups == nil {
		m.ModifierGroups = []contracts.DishOptionGroup{}
	}
	return q.QueryRow(ctx, `
		select coalesce(ss.name, '')
		  from directory.menus m
		  left join directory.store_menu_sections ss on ss.section_id = m.store_section_id
		 where m.venue_id = $1 and m.dish_id = $2`, m.VenueID, m.DishID).Scan(&m.StoreSectionName)
}

func (r *Repo) readOptionGroups(ctx context.Context, q rowQuerier, venueID, kind string) (map[string][]contracts.DishOptionGroup, error) {
	return readOptionGroupsFrom(ctx, q, venueID, kind)
}

// readOptionGroupsFrom reads every active group + option for a venue in one query and groups them by
// dish id, preserving group and option sort order.
func readOptionGroupsFrom(ctx context.Context, q rowQuerier, venueID, kind string) (map[string][]contracts.DishOptionGroup, error) {
	var rows pgx.Rows
	var err error
	if kind == "variant" {
		rows, err = q.Query(ctx, `
			select g.group_id, g.dish_id, g.name, g.min_select, g.max_select,
			       o.variant_id, o.label, ''::text, o.price_delta_paisa, true, o.is_default
			  from directory.dish_variant_groups g
			  left join directory.dish_variants o on o.group_id = g.group_id and o.is_active
			 where g.venue_id = $1 and g.is_active
			 order by g.dish_id, g.sort_order, g.created_at, o.sort_order, o.created_at`, venueID)
	} else {
		rows, err = q.Query(ctx, `
			select g.group_id, g.dish_id, g.name, g.min_select, g.max_select,
			       o.modifier_id, o.label, o.label_ta, o.price_delta_paisa, o.is_veg, false
			  from directory.dish_modifier_groups g
			  left join directory.dish_modifiers o on o.group_id = g.group_id and o.is_active
			 where g.venue_id = $1 and g.is_active
			 order by g.dish_id, g.sort_order, g.created_at, o.sort_order, o.created_at`, venueID)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string][]contracts.DishOptionGroup{}
	index := map[string]int{}
	for rows.Next() {
		var (
			gid, dishID, name string
			minSel, maxSel    int
			optID, label, lta *string
			delta             *int64
			isVeg, isDefault  *bool
		)
		if err := rows.Scan(&gid, &dishID, &name, &minSel, &maxSel, &optID, &label, &lta, &delta, &isVeg, &isDefault); err != nil {
			return nil, err
		}
		key := dishID + "|" + gid
		idx, ok := index[key]
		if !ok {
			out[dishID] = append(out[dishID], contracts.DishOptionGroup{
				ID: gid, Name: name, MinSelect: minSel, MaxSelect: maxSel, Required: minSel > 0,
				Options: []contracts.DishOption{},
			})
			idx = len(out[dishID]) - 1
			index[key] = idx
		}
		if optID != nil && label != nil {
			opt := contracts.DishOption{ID: *optID, Label: *label}
			if lta != nil {
				opt.LabelTa = *lta
			}
			if delta != nil {
				opt.PriceDelta = *delta
			}
			if isVeg != nil {
				opt.IsVeg = *isVeg
			}
			if isDefault != nil {
				opt.IsDefault = *isDefault
			}
			out[dishID][idx].Options = append(out[dishID][idx].Options, opt)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// replaceDishOptionGroups rewrites one dish's variant or modifier groups inside the caller's tx.
func replaceDishOptionGroups(ctx context.Context, tx pgx.Tx, venueID, dishID, kind string, groups []contracts.DishOptionGroup) error {
	groupTable := "directory.dish_modifier_groups"
	if kind == "variant" {
		groupTable = "directory.dish_variant_groups"
	}
	if _, err := tx.Exec(ctx, `delete from `+groupTable+` where venue_id = $1 and dish_id = $2`, venueID, dishID); err != nil {
		return err
	}
	for gi, g := range groups {
		name := strings.TrimSpace(g.Name)
		if octetLen(name) < 1 || octetLen(name) > 80 || len(g.Options) == 0 {
			return ErrInvalidDishOption
		}
		minSel, maxSel := g.MinSelect, g.MaxSelect
		if kind == "variant" {
			if minSel < 1 {
				minSel = 1
			}
		} else if minSel < 0 {
			minSel = 0
		}
		if maxSel < minSel {
			maxSel = minSel
		}
		if maxSel > len(g.Options) {
			maxSel = len(g.Options)
		}
		if minSel > len(g.Options) {
			return ErrInvalidDishOption
		}
		gid := "sg-" + storeID()
		if _, err := tx.Exec(ctx, `
			insert into `+groupTable+` (group_id, venue_id, dish_id, name, min_select, max_select, sort_order)
			values ($1,$2,$3,$4,$5,$6,$7)`, gid, venueID, dishID, name, minSel, maxSel, gi); err != nil {
			return err
		}
		for oi, o := range g.Options {
			label := strings.TrimSpace(o.Label)
			if octetLen(label) < 1 || octetLen(label) > 80 {
				return ErrInvalidDishOption
			}
			oid := "so-" + storeID()
			if kind == "variant" {
				_, err := tx.Exec(ctx, `
					insert into directory.dish_variants (variant_id, group_id, label, price_delta_paisa, is_default, sort_order)
					values ($1,$2,$3,$4,$5,$6)`, oid, gid, label, o.PriceDelta, o.IsDefault, oi)
				if err != nil {
					return err
				}
				continue
			}
			_, err := tx.Exec(ctx, `
				insert into directory.dish_modifiers (modifier_id, group_id, label, label_ta, price_delta_paisa, is_veg, sort_order)
				values ($1,$2,$3,$4,$5,$6,$7)`, oid, gid, label, strings.TrimSpace(o.LabelTa), o.PriceDelta, o.IsVeg, oi)
			if err != nil {
				return err
			}
		}
	}
	return nil
}

func octetLen(s string) int { return len([]byte(s)) }

// StoreMenuSections lists the seller-owned storefront sections of one venue (or the venues in scope).
func (r *Repo) StoreMenuSections(ctx context.Context, venueID string) ([]contracts.StoreMenuSection, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select section_id, store_id, name, name_ta, sort_order, is_active
		  from directory.store_menu_sections
		 where store_id = $1
		 order by sort_order asc, created_at asc`, venueID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []contracts.StoreMenuSection{}
	for rows.Next() {
		var s contracts.StoreMenuSection
		if err := rows.Scan(&s.SectionID, &s.StoreID, &s.Name, &s.NameTa, &s.SortOrder, &s.IsActive); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// UpsertStoreMenuSection creates (empty SectionID) or updates a store menu section.
func (r *Repo) UpsertStoreMenuSection(ctx context.Context, s contracts.StoreMenuSection) (contracts.StoreMenuSection, error) {
	if r.pool == nil {
		return contracts.StoreMenuSection{}, fmt.Errorf("directory: database not configured")
	}
	name := strings.TrimSpace(s.Name)
	if octetLen(name) < 1 || octetLen(name) > 80 {
		return contracts.StoreMenuSection{}, ErrInvalidStoreSection
	}
	if strings.TrimSpace(s.SectionID) == "" {
		s.SectionID = "sms-" + storeID()
	}
	if s.SortOrder < 0 {
		s.SortOrder = 0
	}
	err := r.pool.QueryRow(ctx, `
		insert into directory.store_menu_sections (section_id, store_id, name, name_ta, sort_order, is_active)
		values ($1,$2,$3,$4,$5,$6)
		on conflict (section_id) do update
		   set name = excluded.name, name_ta = excluded.name_ta, sort_order = excluded.sort_order,
		       is_active = excluded.is_active, updated_at = now()
		 where directory.store_menu_sections.store_id = excluded.store_id
		returning section_id, store_id, name, name_ta, sort_order, is_active`,
		s.SectionID, s.StoreID, name, strings.TrimSpace(s.NameTa), s.SortOrder, s.IsActive).
		Scan(&s.SectionID, &s.StoreID, &s.Name, &s.NameTa, &s.SortOrder, &s.IsActive)
	if errors.Is(err, pgx.ErrNoRows) {
		return contracts.StoreMenuSection{}, ErrInvalidStoreSection
	}
	return s, err
}

// DeleteStoreMenuSection removes a section owned by venueID; dishes keep existing with a null section.
func (r *Repo) DeleteStoreMenuSection(ctx context.Context, venueID, sectionID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("directory: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		delete from directory.store_menu_sections
		 where section_id = $1 and store_id = $2`, sectionID, venueID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// ErrInvalidStoreSection is returned for a bad section name or a section that is not the store's.
var ErrInvalidStoreSection = errors.New("directory: invalid store menu section")

// MenuPresets turns the seeded taxonomy facet groups (ag-* / ao-*) of one leaf dish type into
// reusable customisation presets: single_select groups become a single-choice variant preset,
// multi_select groups become an add-on modifier preset (all price deltas start at 0).
func (r *Repo) MenuPresets(ctx context.Context, subCategoryID string) ([]contracts.DishOptionGroup, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("directory: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select g.id, g.display_name, g.input_type,
		       o.id, o.label, o.display_order
		  from taxonomy.subcategory_attribute_groups g
		  left join taxonomy.attribute_options o on o.group_id = g.id
		 where g.subcategory_id = $1
		 order by g.display_order asc, g.id asc, o.display_order asc, o.id asc`, subCategoryID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []contracts.DishOptionGroup{}
	idx := map[string]int{}
	for rows.Next() {
		var gid, name, inputType string
		var oid, label *string
		var order *int
		if err := rows.Scan(&gid, &name, &inputType, &oid, &label, &order); err != nil {
			return nil, err
		}
		i, ok := idx[gid]
		if !ok {
			g := contracts.DishOptionGroup{ID: "preset-" + gid, Name: name, Options: []contracts.DishOption{}}
			if inputType == "single_select" {
				g.MinSelect, g.MaxSelect, g.Required = 1, 1, true
			} else {
				g.MinSelect, g.MaxSelect = 0, 5
			}
			out = append(out, g)
			i = len(out) - 1
			idx[gid] = i
		}
		if oid != nil && label != nil {
			out[i].Options = append(out[i].Options, contracts.DishOption{ID: "preset-" + *oid, Label: *label, IsVeg: true})
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		if out[i].MaxSelect > len(out[i].Options) && len(out[i].Options) > 0 {
			out[i].MaxSelect = len(out[i].Options)
		}
	}
	return out, nil
}

// DishOptions returns the active public variant/modifier groups of one live dish.
func (r *Repo) DishOptions(ctx context.Context, venueID, dishID string) ([]contracts.DishOptionGroup, []contracts.DishOptionGroup, bool, error) {
	if r.pool == nil {
		return nil, nil, false, fmt.Errorf("directory: database not configured")
	}
	var exists bool
	if err := r.pool.QueryRow(ctx, `
		select exists (
			select 1 from directory.menus m
			  join directory.stores st on st.id = m.venue_id
			 where m.venue_id = $1 and m.dish_id = $2
			   and m.status = 'ACTIVE'::product_status and st.is_live
			   and not m.admin_locked_disabled
			   and st.approval_status = 'ACTIVE' and st.app = 'FOOD'::app_brand)`,
		venueID, dishID).Scan(&exists); err != nil {
		return nil, nil, false, err
	}
	if !exists {
		return nil, nil, false, nil
	}
	v, err := r.readOptionGroups(ctx, r.pool, venueID, "variant")
	if err != nil {
		return nil, nil, false, err
	}
	m, err := r.readOptionGroups(ctx, r.pool, venueID, "modifier")
	if err != nil {
		return nil, nil, false, err
	}
	variants, mods := v[dishID], m[dishID]
	if variants == nil {
		variants = []contracts.DishOptionGroup{}
	}
	if mods == nil {
		mods = []contracts.DishOptionGroup{}
	}
	return variants, mods, true, nil
}
