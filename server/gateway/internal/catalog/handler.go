package catalog

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/faazio/server/gateway/internal/platform/locale"
	"github.com/faazio/server/gateway/internal/platform/storehours"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

const (
	defaultStoreProductLimit = 40
	maxStoreProductLimit     = 100
)

// Handler serves product detail + batch endpoints and seller product management.
type Handler struct {
	repo     *Repo
	cache    *cache.Cache
	audit    contracts.AuditWriter
	media    contracts.MediaReader
	notifier contracts.Notifier
	// readiness computes the seller's "Set up your shop" state (0232). When set, a seller whose shop
	// is not set up cannot create a product — the gate is the server's, not the form's.
	readiness contracts.SellerReadinessReader
}

// NewHandler builds the catalog HTTP handler. media (optional) resolves a linked image asset id to its
// registry row so the seller edit can store the object key without importing the media context.
// notifier (optional) tells the seller portal when a listing is approved or rejected.
func NewHandler(repo *Repo, c *cache.Cache, audit contracts.AuditWriter, media contracts.MediaReader, notifier contracts.Notifier) *Handler {
	return &Handler{repo: repo, cache: c, audit: audit, media: media, notifier: notifier}
}

// WithReadiness wires the seller setup-readiness reader the product creation gate consults.
func (h *Handler) WithReadiness(r contracts.SellerReadinessReader) *Handler {
	h.readiness = r
	return h
}

// requireSetupComplete refuses a seller's product write until the phone is verified and the legal
// agreements are signed (0232): a missing GSTIN, licence or document is a reminder on the seller's
// Notifications page, never a block on a listing. Admins writing on a seller's behalf are never gated
// (they are the reviewers). It answers 403 setup_incomplete with the readiness payload, and returns
// false when the handler must stop.
func (h *Handler) requireSetupComplete(w http.ResponseWriter, r *http.Request, sellerID string) bool {
	if h.readiness == nil || sellerID == "" || auth.Role(r.Context()) != auth.RoleSeller {
		return true
	}
	readiness, err := h.readiness.Readiness(r.Context(), sellerID)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return false
	}
	if readiness.CreationReady {
		return true
	}
	const message = "verify your phone and sign the legal agreements before adding products"
	httpx.JSON(w, http.StatusForbidden, map[string]any{
		"error":     map[string]string{"code": "setup_incomplete", "message": message},
		"code":      "setup_incomplete",
		"message":   message,
		"readiness": readiness,
	})
	return false
}

// Register mounts the catalog endpoints onto the shared router.
func (h *Handler) Register(r chi.Router) {
	r.Get("/product/{id}", h.getProduct)
	// Customer-app view telemetry (seller + superadmin view-vs-order reporting, 0151).
	r.Post("/product/{id}/view", h.recordView)
	r.Get("/products/nearby", h.nearby)
	// Distance-bounded "View all >" category listing (customer app rail drill-in).
	r.Get("/categories/{id}/products", h.categoryProducts)
	r.Post("/products/batch", h.batch)
	r.Get("/stores/{id}/products", h.storeProducts)
	// Dish add-ons (extras) are published only once an admin approves the add-on (ACTIVE).
	r.Get("/venues/{venueId}/menu/{dishId}/addons", h.dishAddons)
	// Product add-ons (Mart/Pharmacy, and Food packaged SKUs) — same ACTIVE-only rule.
	r.Get("/venues/{venueId}/products/{productId}/addons", h.productAddons)
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSeller, auth.RoleDistrictAdmin, auth.RoleSuperAdmin))
		g.Post("/seller/products", h.createProduct)
		g.Get("/seller/products", h.sellerProducts)
		g.Get("/seller/products/trash", h.sellerTrash)
		// Whole-product delete: every live option of a variant group moves to the trash together.
		g.Delete("/seller/products/group/{variantGroupId}", h.deleteProductGroup)
		g.Get("/seller/products/{id}", h.getSellerProduct)
		g.Delete("/seller/products/{id}", h.deleteProduct)
		g.Delete("/seller/products/{id}/permanent", h.permanentDeleteProduct)
		g.Post("/seller/products/{id}/restore", h.restoreProduct)
		g.Put("/seller/products/{id}/status", h.setProductStatus)
		g.Put("/seller/products/{id}", h.updateProduct)
		g.Get("/seller/products/{id}/batches", h.listProductBatches)
		g.Post("/seller/products/{id}/batches", h.upsertProductBatch)
		g.Put("/seller/products/{id}/batches/{batchId}", h.updateProductBatch)
		g.Delete("/seller/products/{id}/batches/{batchId}", h.deleteProductBatch)
		// One-click availability from the seller catalog list: body {inStock: bool}.
		g.Patch("/seller/products/{productId}/stock", h.setSellerStock)
		// Inventory + pricing are first-class seller surfaces over the same catalog/stock row.
		g.Get("/seller/inventory", h.sellerInventory)
		g.Put("/seller/inventory/{productId}", h.setSellerInventory)
		// PATCH aliases: the seller portal sends a partial stock write; both verbs reach the same
		// handler so no toggle dead-ends on a 404/405.
		g.Patch("/seller/inventory/{productId}", h.setSellerInventory)
		// One switch for every option of a product (variant group): all packs in or out of stock.
		g.Put("/seller/inventory/group/{groupID}", h.setGroupStock)
		g.Patch("/seller/inventory/group/{groupID}", h.setGroupStock)
		g.Get("/seller/pricing", h.sellerPricing)
		g.Put("/seller/pricing/{productId}", h.setSellerPricing)
		// Super Admin listing lock (0224): /admin/items/product/{id}/override.
		g.Group(func(a chi.Router) {
			a.Use(auth.RequireRole(auth.RoleSuperAdmin))
			a.Patch("/admin/items/product/{id}/override", h.adminProductOverride)
			a.Get("/admin/combos", h.adminCombos)
		})
		// Seller combos (0223/0224): a priced bundle of the seller's own items.
		g.Get("/seller/combos", h.sellerCombos)
		g.Post("/seller/combos", h.upsertCombo)
		g.Put("/seller/combos/{comboId}", h.upsertCombo)
		g.Delete("/seller/combos/{comboId}", h.deleteCombo)
		// Add-on catalogue + dish links (DRAFT → PENDING_REVIEW → ACTIVE moderation).
		g.Get("/seller/addons", h.listAddons)
		g.Post("/seller/addons", h.createAddon)
		g.Get("/seller/addons/{addonId}", h.getAddon)
		g.Put("/seller/addons/{addonId}", h.updateAddon)
		g.Delete("/seller/addons/{addonId}", h.deleteAddon)
		g.Post("/seller/addons/{addonId}/submit-for-review", h.submitAddon)
		g.Post("/seller/addons/{addonId}/approve", h.approveAddon)
		g.Post("/seller/addons/{addonId}/reject", h.rejectAddon)
		g.Post("/seller/addons/{addonId}/request-changes", h.requestAddonChanges)
		g.Get("/seller/menu-addons", h.listMenuAddons)
		g.Post("/seller/menu-addons", h.linkAddon)
		g.Delete("/seller/menu-addons/{venueId}/{dishId}/{addonId}", h.unlinkAddon)
		// Product add-on links (every sector) — the retail add-ons tab and the product editor.
		g.Get("/seller/product-addons", h.listProductAddons)
		g.Post("/seller/product-addons", h.linkProductAddon)
		g.Delete("/seller/product-addons/{venueId}/{productId}/{addonId}", h.unlinkProductAddon)
	})
}

// nearby serves ACTIVE products sold by live stores, nearest to the caller's foreground fix.
// The cache is stale-while-revalidate (same as GET /stores/nearby): a lapsed TTL serves the
// previous list and refreshes in the background instead of blanking the grid.
// categoryProducts is the distance-bounded "View all >" listing behind
// GET /categories/{id}/products?lat&lng&radiusKm. The id may be a root category (its active leaves are
// included) or a leaf sub-category. Only ACTIVE, in-stock rows from a store whose own coordinates are
// within radiusKm of the shopper are returned, so the screen shows exactly the rail's threshold and an
// honest empty state when nothing is in range.
func (h *Handler) categoryProducts(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	if id == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "category id is required")
		return
	}
	lat, lng, ok := parseNearbyLatLng(r)
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "lat and lng are required")
		return
	}
	radius := 25.0
	if raw := strings.TrimSpace(r.URL.Query().Get("radiusKm")); raw != "" {
		v, err := strconv.ParseFloat(raw, 64)
		if err != nil || v <= 0 || v > 100 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "radiusKm must be between 0 and 100")
			return
		}
		radius = v
	}
	app := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("app")))
	if app != "" && app != "MART" && app != "FOOD" && app != "PHARMA" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "app must be MART, FOOD or PHARMA")
		return
	}
	limit := httpx.LimitParam(r, 40, maxStoreProductLimit)
	products, err := h.repo.BrowseByCategoryNear(r.Context(), app, id, "", httpx.DistrictParam(r), lat, lng, radius, limit)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if products == nil {
		products = []contracts.Product{}
	}
	httpx.JSON(w, http.StatusOK, products)
}

func (h *Handler) nearby(w http.ResponseWriter, r *http.Request) {
	lat, lng, ok := parseNearbyLatLng(r)
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "lat and lng are required")
		return
	}
	app := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("app")))
	radius := 25.0
	if raw := strings.TrimSpace(r.URL.Query().Get("radius")); raw != "" {
		if v, err := strconv.ParseFloat(raw, 64); err == nil && v > 0 && v <= 100 {
			radius = v
		}
	}
	limit := httpx.LimitParam(r, 40, maxStoreProductLimit)
	district := httpx.DistrictParam(r)
	latKey := strconv.FormatFloat(lat, 'f', 3, 64)
	lngKey := strconv.FormatFloat(lng, 'f', 3, 64)
	key := cache.NearbyProducts(latKey, lngKey, int(math.Ceil(radius)), app, district)
	var products []contracts.Product
	err := h.cache.ReadStale(r.Context(), key, &products, cache.TTLNearby, cache.TTLNearbyStale,
		func(ctx context.Context) (any, error) {
			// Cache one canonical size (the max) so a tile key serves every `limit` variant — the
			// first requester's limit never poisons the shared list. The response is sliced to the
			// caller's limit below (order is nearest-first, so the head is correct).
			p, err := h.repo.Nearby(ctx, app, district, lat, lng, radius, maxStoreProductLimit)
			if err != nil {
				return nil, err
			}
			if p == nil {
				p = []contracts.Product{}
			}
			return p, nil
		})
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if len(products) > limit {
		products = products[:limit]
	}
	httpx.JSON(w, http.StatusOK, products)
}

func parseNearbyLatLng(r *http.Request) (float64, float64, bool) {
	lat, err1 := strconv.ParseFloat(strings.TrimSpace(r.URL.Query().Get("lat")), 64)
	lng, err2 := strconv.ParseFloat(strings.TrimSpace(r.URL.Query().Get("lng")), 64)
	if err1 != nil || err2 != nil || math.IsNaN(lat) || math.IsNaN(lng) ||
		math.IsInf(lat, 0) || math.IsInf(lng, 0) ||
		lat < -90 || lat > 90 || lng < -180 || lng > 180 {
		return 0, 0, false
	}
	return lat, lng, true
}

// purgeNearbyProductTiles flushes the geo:nearby:products tiles around a store's pin so a product
// edit/status change lands in nearby reads immediately for co-located shoppers. A missing pin is a
// no-op; readers beyond the 3×3 tile block stay bounded by TTLNearby + SWR.
func (h *Handler) purgeNearbyProductTiles(r *http.Request, storeID string) {
	if storeID == "" {
		return
	}
	lat, lng, err := h.repo.StorePin(r.Context(), storeID)
	if err != nil || (lat == 0 && lng == 0) {
		return
	}
	for _, p := range cache.NearbyProductsTilePrefixes(lat, lng) {
		h.cache.DelPrefix(r.Context(), p)
	}
}

// updateProduct edits price/stock/image (seller-scoped). Body: {price?, inStock?
// (In stock toggle), available?, imageAssetId?, imageKey?}. A confirmed PUBLIC media asset (by id
// or object key) is resolved to its canonical key here and linked into catalog.products.
func (h *Handler) updateProduct(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body struct {
		Price              *int64    `json:"price"`
		InStock            *bool     `json:"inStock"`
		Available          *bool     `json:"available"`
		ImageAssetID       *string   `json:"imageAssetId"`
		ImageKey           *string   `json:"imageKey"`
		Name               *string   `json:"name"`
		Description        *string   `json:"description"`
		NameTA             *string   `json:"nameTa"`
		// Translations are the same name/description in Tamil, Kannada, Hindi and Malayalam. A seller
		// form fills all four from the English name by default; nil leaves the row's own map alone.
		Translations map[string]map[string]string `json:"translations"`
		DescriptionTA      *string   `json:"descriptionTa"`
		Category           *string   `json:"category"`
		TaxonomyCategoryID *string   `json:"taxonomyCategoryId"`
		IsVeg              *bool     `json:"isVeg"`
		IsPrescription     *bool     `json:"isPrescription"`
		DrugSchedule       *string   `json:"drugSchedule"`
		HSNCode            *string   `json:"hsnCode"`
		Mrp                *int64    `json:"mrp"`
		PackType           *string   `json:"packType"`
		NetQty             *float64  `json:"netQty"`
		NetUnit            *string   `json:"netUnit"`
		GalleryKeys        *[]string `json:"galleryKeys"`
		VariantGroupID     *string   `json:"variantGroupId"`
		VariantLabel       *string   `json:"variantLabel"`
		VariantOrder       *int      `json:"variantOrder"`
		// AvailabilitySlots replaces the item's IST selling windows (0195). Independent of Resubmit:
		// an ACTIVE listing changes its window immediately, without a review.
		AvailabilitySlots *[]storehours.TimeSlot `json:"availabilitySlots"`
		// Options replaces the whole pack group when present: rows carrying an id are updated,
		// rows without one are inserted under the same variant_group_id, and dropped siblings are
		// soft deleted — all inside the same transaction as the field edits above.
		Options *[]struct {
			ID           string   `json:"id"`
			SellingPrice int64    `json:"sellingPrice"`
			Price        int64    `json:"price"`
			Mrp          *int64   `json:"mrp"`
			PackType     string   `json:"packType"`
			NetQty       *float64 `json:"netQty"`
			NetUnit      string   `json:"netUnit"`
			VariantLabel string   `json:"variantLabel"`
			InStock      *bool    `json:"inStock"`
		} `json:"options"`
		// Resubmit asks the gateway to move a CHANGES_REQUESTED/REJECTED listing back into
		// PENDING_REVIEW in the same transaction. Sellers are also auto-resubmitted when they edit a
		// returned listing without sending the flag; an admin save keeps the review status.
		Resubmit bool `json:"resubmit"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	slots, slotsErr := NormalizeSlots(body.AvailabilitySlots)
	if slotsErr != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", slotsErr.Error())
		return
	}
	if body.Price != nil && (*body.Price < 0 || *body.Price > 10_000_000) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid price")
		return
	}
	if body.Mrp != nil {
		if *body.Mrp < 0 || *body.Mrp > 10_000_000 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid mrp")
			return
		}
		if body.Price != nil && *body.Mrp < *body.Price {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "mrp must be greater than or equal to the selling price")
			return
		}
	}
	if body.PackType != nil {
		packType := strings.TrimSpace(*body.PackType)
		if packType != "" && !ValidPackType(packType) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid pack type")
			return
		}
		body.PackType = &packType
	}
	if body.NetUnit != nil {
		netUnit := strings.TrimSpace(*body.NetUnit)
		if netUnit != "" && !ValidNetUnit(netUnit) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid net unit")
			return
		}
		body.NetUnit = &netUnit
	}
	if body.PackType != nil && *body.PackType != "" {
		if lock, ok := packUnitLocks(*body.PackType); ok {
			if body.NetUnit != nil && *body.NetUnit != "" && *body.NetUnit != lock {
				httpx.Fail(w, http.StatusBadRequest, "invalid_pack_unit", "pack type fixes its net unit")
				return
			}
			lockCopy := lock
			body.NetUnit = &lockCopy
		}
	}
	if body.VariantGroupID != nil {
		v := strings.TrimSpace(*body.VariantGroupID)
		body.VariantGroupID = &v
	}
	if body.VariantLabel != nil {
		v := strings.TrimSpace(*body.VariantLabel)
		if len(v) > 60 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "variant label is too long")
			return
		}
		body.VariantLabel = &v
	}
	if body.Name != nil {
		name := strings.TrimSpace(*body.Name)
		if len(name) < 3 || len(name) > 200 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "name must be 3-200 characters")
			return
		}
		body.Name = &name
	}
	if body.Description != nil {
		desc := strings.TrimSpace(*body.Description)
		if len(desc) > 4000 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "description is too long")
			return
		}
		body.Description = &desc
	}
	if body.Category != nil {
		category := strings.TrimSpace(*body.Category)
		if category == "" || len(category) > 120 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid category")
			return
		}
		body.Category = &category
	}
	if body.NameTA != nil {
		nameTA := strings.TrimSpace(*body.NameTA)
		if !locale.IsValidLocalizedText("ta", nameTA) || len([]rune(nameTA)) > 200 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "Tamil name accepts Tamil letters only")
			return
		}
		body.NameTA = &nameTA
	}
	if body.DescriptionTA != nil {
		descTA := strings.TrimSpace(*body.DescriptionTA)
		if !locale.IsValidLocalizedText("ta", descTA) || len([]rune(descTA)) > 4000 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "Tamil description accepts Tamil letters only")
			return
		}
		body.DescriptionTA = &descTA
	}
	if body.TaxonomyCategoryID != nil {
		taxonomyCategoryID := strings.TrimSpace(*body.TaxonomyCategoryID)
		body.TaxonomyCategoryID = &taxonomyCategoryID
	}
	sellerID, district, scopeOK := managementScope(r)
	if !scopeOK {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no product scope on this account")
		return
	}
	imageKey, imageAssetID, ok := h.resolveImageLink(w, r, body.ImageAssetID, body.ImageKey, auth.IsAdmin(r.Context()))
	if !ok {
		return // resolveImageLink already wrote the error
	}
	if body.GalleryKeys != nil {
		galleryKeys, galleryOK := h.resolveGalleryKeys(w, r, *body.GalleryKeys, auth.IsAdmin(r.Context()))
		if !galleryOK {
			return
		}
		body.GalleryKeys = &galleryKeys
	}
	var options *[]ProductOption
	if body.Options != nil {
		opts := make([]ProductOption, 0, len(*body.Options))
		for _, o := range *body.Options {
			price := o.SellingPrice
			if price == 0 {
				price = o.Price
			}
			if price <= 0 || price > 10_000_000 {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid pack price")
				return
			}
			if o.Mrp != nil && (*o.Mrp < price || *o.Mrp > 10_000_000) {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "mrp must be greater than or equal to the selling price")
				return
			}
			packType := strings.TrimSpace(o.PackType)
			if packType != "" && !ValidPackType(packType) {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid pack type")
				return
			}
			opts = append(opts, ProductOption{
				ID: strings.TrimSpace(o.ID), PackType: packType, NetQty: o.NetQty,
				NetUnit: strings.TrimSpace(o.NetUnit), VariantLabel: strings.TrimSpace(o.VariantLabel),
				Price: price, Mrp: o.Mrp, InStock: o.InStock,
			})
		}
		if len(opts) == 0 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "keep at least one pack option")
			return
		}
		options = &opts
	}
	// Only a seller edit resubmits (the repo only flips DRAFT/CHANGES_REQUESTED/REJECTED back into the
	// queue). A Super Admin or district admin save keeps the current review status intact so the
	// approve / request-changes decision stays a deliberate action.
	resubmit := !auth.IsAdmin(r.Context())
	translations, translationsOK := locale.CleanTranslations(body.Translations, 200, 4000)
	if !translationsOK {
		httpx.Fail(w, http.StatusBadRequest, "bad_request",
			"translations must name a shipped language and hold that language's own script")
		return
	}
	p, found, err := h.repo.UpdateProduct(r.Context(), id, sellerID, district, ProductEdit{
		Price: body.Price, InStock: body.InStock, Available: body.Available,
		ImageKey: imageKey, ImageAssetID: imageAssetID,
		Name: body.Name, Description: body.Description, Category: body.Category,
		NameTA: body.NameTA, DescriptionTA: body.DescriptionTA,
		Translations:       translations,
		TaxonomyCategoryID: body.TaxonomyCategoryID,
		IsVeg:              body.IsVeg, IsPrescription: body.IsPrescription, DrugSchedule: body.DrugSchedule, HSNCode: body.HSNCode,
		Mrp: body.Mrp, PackType: body.PackType, NetQty: body.NetQty,
		NetUnit: body.NetUnit, GalleryKeys: body.GalleryKeys,
		VariantGroupID: body.VariantGroupID, VariantLabel: body.VariantLabel, VariantOrder: body.VariantOrder,
		Options: options, Resubmit: resubmit,
		AvailabilitySlots: slots,
	})
	if err != nil {
		if failDuplicateVariantLabel(w, err) {
			return
		}
		if failCatalogCategory(w, err) {
			return
		}
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	h.purgeProductCaches(r.Context(), p)
	h.purgeNearbyProductTiles(r, p.StoreID)
	h.log(r, "PRODUCT_EDIT", id, map[string]any{"price": p.Price})
	if p.Resubmitted {
		h.log(r, "PRODUCT_RESUBMITTED", id, map[string]string{"status": p.Status})
		h.notifySuperAdmins(r, p, "PRODUCT_RESUBMITTED", "Product updated & resubmitted: "+p.Name)
	}
	httpx.JSON(w, http.StatusOK, p)
}

// deleteProduct soft-deletes a listing (DELETE /seller/products/{id}?reason=...). The row moves to
// the trash and is restorable for 7 days; shopper reads stop seeing it immediately. A hard failure to
// scope the row returns 404 so a seller cannot probe another seller's ids.
func (h *Handler) deleteProduct(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	reason := strings.TrimSpace(r.URL.Query().Get("reason"))
	if len(reason) > 500 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "delete reason is too long")
		return
	}
	if h.rejectAdminLocked(w, r, id) {
		return
	}
	sellerID, district, scopeOK := managementScope(r)
	if !scopeOK {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no product scope on this account")
		return
	}
	p, found, err := h.repo.SoftDeleteProduct(r.Context(), id, sellerID, district, reason)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	h.purgeProductCaches(r.Context(), p)
	h.purgeNearbyProductTiles(r, p.StoreID)
	h.log(r, "PRODUCT_DELETE", id, map[string]any{"reason": reason})
	httpx.JSON(w, http.StatusOK, p)
}

// deleteProductGroup soft-deletes every live option of one variant group
// (DELETE /seller/products/group/{variantGroupId}?reason=...). The seller console shows one card per
// product, so the card's delete must remove the whole group in one request. Zero rows means the
// group is absent, already trashed, or outside the caller's scope, and reads as 404.
func (h *Handler) deleteProductGroup(w http.ResponseWriter, r *http.Request) {
	groupID := strings.TrimSpace(chi.URLParam(r, "variantGroupId"))
	reason := strings.TrimSpace(r.URL.Query().Get("reason"))
	if groupID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "variant group is required")
		return
	}
	if len(reason) > 500 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "delete reason is too long")
		return
	}
	sellerID, district, scopeOK := managementScope(r)
	if !scopeOK {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no product scope on this account")
		return
	}
	deleted, err := h.repo.DeleteProductGroup(r.Context(), sellerID, district, groupID, reason)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if len(deleted) == 0 {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product group not found")
		return
	}
	for _, p := range deleted {
		h.purgeProductCaches(r.Context(), p)
		h.purgeNearbyProductTiles(r, p.StoreID)
	}
	h.log(r, "PRODUCT_GROUP_DELETE", groupID, map[string]any{"reason": reason, "options": len(deleted)})
	httpx.JSON(w, http.StatusOK, map[string]any{"variantGroupId": groupID, "deleted": len(deleted)})
}

// sellerTrash lists the caller-scoped soft-deleted listings (GET /seller/products/trash). It runs the
// expiry purge first so an expired row never appears as restorable.
func (h *Handler) sellerTrash(w http.ResponseWriter, r *http.Request) {
	sellerID, district, ok := managementScope(r)
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no product scope on this account")
		return
	}
	if auth.Role(r.Context()) != auth.RoleSeller {
		sellerID = strings.TrimSpace(r.URL.Query().Get("sellerId"))
	}
	_, _ = h.repo.PurgeDeletedProducts(r.Context(), productTrashWindow)
	items, err := h.repo.DeletedProducts(r.Context(), sellerID, district)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	httpx.JSON(w, http.StatusOK, items)
}

// restoreProduct brings a trashed listing back (POST /seller/products/{id}/restore).
func (h *Handler) restoreProduct(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	sellerID, district, scopeOK := managementScope(r)
	if !scopeOK {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no product scope on this account")
		return
	}
	p, found, err := h.repo.RestoreProduct(r.Context(), id, sellerID, district)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found in trash")
		return
	}
	h.purgeProductCaches(r.Context(), p)
	h.purgeNearbyProductTiles(r, p.StoreID)
	h.log(r, "PRODUCT_RESTORE", id, nil)
	httpx.JSON(w, http.StatusOK, p)
}

// permanentDeleteProduct hard-deletes one trashed listing now (DELETE
// /seller/products/{id}/permanent). Scope matches the soft delete. A live row is 404 so the console's
// "delete forever" can only ever remove something already in the trash.
func (h *Handler) permanentDeleteProduct(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if h.rejectAdminLocked(w, r, id) {
		return
	}
	sellerID, district, scopeOK := managementScope(r)
	if !scopeOK {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no product scope on this account")
		return
	}
	storeID, found, err := h.repo.PurgeProduct(r.Context(), id, sellerID, district)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found in trash")
		return
	}
	h.cache.Del(r.Context(), cache.Product(id), cache.Stock(id), cache.StoreProducts(storeID))
	h.purgeNearbyProductTiles(r, storeID)
	h.log(r, "PRODUCT_PURGE", id, nil)
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true, "deleted": id})
}

// resolveImageLink turns optional imageAssetId/imageKey body fields into (key, assetID) pointers for
// the repo. Both absent → image unchanged; present but empty → clear; otherwise the asset must exist by
// id (preferred) or key, be an ACTIVE PUBLIC asset, and be created by the caller (or the caller is an
// admin). On failure it writes the HTTP error and returns ok=false.
func (h *Handler) resolveImageLink(w http.ResponseWriter, r *http.Request, assetID, imageKey *string, admin bool) (*string, *string, bool) {
	if assetID == nil && imageKey == nil {
		return nil, nil, true
	}
	rawID, rawKey := "", ""
	if assetID != nil {
		rawID = strings.TrimSpace(*assetID)
	}
	if imageKey != nil {
		rawKey = strings.TrimPrefix(strings.TrimSpace(*imageKey), "r2:")
	}
	if rawID == "" && rawKey == "" {
		empty := ""
		return &empty, &empty, true
	}
	if h.media == nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "media_unavailable", "media registry not configured")
		return nil, nil, false
	}
	var (
		asset contracts.MediaAsset
		found bool
		err   error
	)
	if rawID != "" {
		asset, found, err = h.media.ByID(r.Context(), rawID)
	} else {
		asset, found, err = h.media.ByKey(r.Context(), rawKey)
	}
	if err != nil {
		httpx.FailServer(w, r, "media_unavailable", "media unavailable", err)
		return nil, nil, false
	}
	actor := auth.UserID(r.Context())
	if actor == "" {
		actor = auth.SellerID(r.Context())
	}
	if !found || asset.Kind != "PUBLIC" || asset.Status != "ACTIVE" || (!admin && asset.CreatedBy != actor) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid or unowned image asset")
		return nil, nil, false
	}
	key, id := asset.Key, asset.ID
	return &key, &id, true
}

// resolveGalleryKeys validates every extra image key against the media registry (PUBLIC, ACTIVE,
// owned by the caller) so a seller cannot hotlink another seller's asset. Caps at 5 and de-dupes.
func (h *Handler) resolveGalleryKeys(w http.ResponseWriter, r *http.Request, keys []string, admin bool) ([]string, bool) {
	if len(keys) == 0 {
		return nil, true
	}
	if h.media == nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "media_unavailable", "media registry not configured")
		return nil, false
	}
	actor := auth.UserID(r.Context())
	if actor == "" {
		actor = auth.SellerID(r.Context())
	}
	out := make([]string, 0, len(keys))
	seen := make(map[string]struct{}, len(keys))
	for _, raw := range keys {
		key := strings.TrimPrefix(strings.TrimSpace(raw), "r2:")
		if key == "" {
			continue
		}
		if _, ok := seen[key]; ok {
			continue
		}
		asset, found, err := h.media.ByKey(r.Context(), key)
		if err != nil {
			httpx.FailServer(w, r, "media_unavailable", "media unavailable", err)
			return nil, false
		}
		if !found || asset.Kind != "PUBLIC" || asset.Status != "ACTIVE" || (!admin && asset.CreatedBy != actor) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid or unowned gallery image")
			return nil, false
		}
		seen[key] = struct{}{}
		out = append(out, asset.Key)
		if len(out) == 5 {
			break
		}
	}
	return out, true
}

// recordView counts one customer-app product visit. Best-effort and idempotent per signed-in
// customer per IST day; a missing/trashed product or an unavailable database returns an error the
// app ignores rather than blocking the product screen.
func (h *Handler) recordView(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	recorded, err := h.repo.RecordView(r.Context(), id, auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "catalog_unavailable", "catalog unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"recorded": recorded})
}

func (h *Handler) getProduct(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var cached contracts.Product
	if h.cache.GetJSON(r.Context(), cache.Product(id), &cached) {
		httpx.JSON(w, http.StatusOK, map[string]any{"product": cached})
		return
	}
	p, ok, err := h.repo.ByID(r.Context(), id)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	h.cache.SetJSON(r.Context(), cache.Product(id), p, cache.TTLProduct)
	httpx.JSON(w, http.StatusOK, map[string]any{"product": p})
}

func (h *Handler) batch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDs []string `json:"ids"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	if len(body.IDs) > 200 {
		body.IDs = body.IDs[:200]
	}
	products, err := h.repo.ByIDs(r.Context(), body.IDs)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	httpx.JSON(w, http.StatusOK, products)
}

// storeProducts serves a store's ACTIVE catalog rows (vendor drill-in) with keyset pagination.
// Anonymous/public: the projection is PII-free product data, so the first page is edge-cacheable.
func (h *Handler) storeProducts(w http.ResponseWriter, r *http.Request) {
	storeID := strings.TrimSpace(chi.URLParam(r, "id"))
	if storeID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "store id is required")
		return
	}
	limit := httpx.LimitParam(r, defaultStoreProductLimit, maxStoreProductLimit)

	var (
		cursorRating float64
		cursorID     string
		hasCursor    bool
	)
	if parts, ok := httpx.DecodeCursor(r.URL.Query().Get("cursor"), 2); ok {
		if rating, err := strconv.ParseFloat(parts[0], 64); err == nil {
			cursorRating, cursorID, hasCursor = rating, parts[1], true
		}
	}

	// Only the first (cursor-free) page is cached; later pages are cheap and stay fresh.
	if !hasCursor {
		var cached []contracts.Product
		if h.cache.GetJSON(r.Context(), cache.StoreProducts(storeID), &cached) {
			httpx.JSON(w, http.StatusOK, cached)
			return
		}
	}

	products, err := h.repo.ByStorePage(r.Context(), storeID, limit+1, cursorRating, cursorID, hasCursor)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if len(products) > limit {
		products = products[:limit]
		last := products[len(products)-1]
		// Cursor carries the unrounded column value: `rating` is `real`, so the keyset tie check
		// `rating = $3` only matches the exact stored float. The JSON rating is rounded separately.
		httpx.SetNextCursor(w, httpx.EncodeCursor(strconv.FormatFloat(last.RatingRaw, 'f', -1, 64), last.ID))
	}
	if products == nil {
		products = []contracts.Product{}
	}
	if !hasCursor {
		h.cache.SetJSON(r.Context(), cache.StoreProducts(storeID), products, cache.TTLStoreProducts)
	}
	httpx.JSON(w, http.StatusOK, products)
}

// createProduct creates a seller listing under one of the caller's stores. Body:
// {storeId, name, category, description (or desc), price, unit?, emoji?, imageUrl?,
// imageKey?, imageAssetId?, isVeg?, isPrescription?, attributes?}. Money is whole rupees. A seller
// may only target a live store they own; admins keep their district/super scope. The listing opens
// as PENDING_REVIEW and both catalog.products + inventory.stock are written in one transaction.
func (h *Handler) createProduct(w http.ResponseWriter, r *http.Request) {
	var body struct {
		StoreID            string         `json:"storeId"`
		Name               string         `json:"name"`
		Category           string         `json:"category"`
		TaxonomyCategoryID string         `json:"taxonomyCategoryId"`
		Desc               string         `json:"desc"`
		Description        string         `json:"description"`
		NameTA             string         `json:"nameTa"`
		// Translations are the same name/description in Tamil, Kannada, Hindi and Malayalam; the
		// create form fills all four from the English name by default (0214).
		Translations map[string]map[string]string `json:"translations"`
		DescTA             string         `json:"descTa"`
		DescriptionTA      string         `json:"descriptionTa"`
		Price              int64          `json:"price"`
		Mrp                *int64         `json:"mrp"`
		PackType           string         `json:"packType"`
		NetQty             *float64       `json:"netQty"`
		NetUnit            string         `json:"netUnit"`
		GalleryKeys        []string       `json:"galleryKeys"`
		VariantGroupID     string         `json:"variantGroupId"`
		VariantLabel       string         `json:"variantLabel"`
		VariantOrder       int            `json:"variantOrder"`
		Unit               string         `json:"unit"`
		Emoji              string         `json:"emoji"`
		ImageURL           string         `json:"imageUrl"`
		ImageKey           *string        `json:"imageKey"`
		ImageAssetID       *string        `json:"imageAssetId"`
		IsVeg              *bool          `json:"isVeg"`
		IsPrescription     bool           `json:"isPrescription"`
		DrugSchedule       string         `json:"drugSchedule"`
		HSNCode            string         `json:"hsnCode"`
		Attributes         map[string]any `json:"attributes"`
		// Options is the inline multi-pack builder: one row per pack/option. Empty keeps the
		// single-item legacy shape (the top-level pack/price/mrp/stock fields apply).
		Options []struct {
			PackType     string   `json:"packType"`
			NetQty       *float64 `json:"netQty"`
			NetUnit      string   `json:"netUnit"`
			VariantLabel string   `json:"variantLabel"`
			SellingPrice int64    `json:"sellingPrice"`
			Price        int64    `json:"price"`
			Mrp          *int64   `json:"mrp"`
			// InStock is the per-option In stock toggle (nil = true).
			InStock *bool `json:"inStock"`
		} `json:"options"`
		// VariantOf names the source product of a ?variantOf=<id> creation (see CreateProduct).
		VariantOf string `json:"variantOf"`
		// AvailabilitySlots is the item's IST selling windows (0195); omitted inherits store hours.
		AvailabilitySlots *[]storehours.TimeSlot `json:"availabilitySlots"`
		// InStock is the single-item path's In stock toggle (nil = true).
		InStock *bool `json:"inStock"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	if body.Price < 0 || body.Price > 10_000_000 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid price")
		return
	}
	createSlotsPtr, slotsErr := NormalizeSlots(body.AvailabilitySlots)
	if slotsErr != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", slotsErr.Error())
		return
	}
	var createSlots []storehours.TimeSlot
	if createSlotsPtr != nil {
		createSlots = *createSlotsPtr
	}
	if body.Mrp != nil && (*body.Mrp < 0 || *body.Mrp > 10_000_000 || *body.Mrp < body.Price) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "mrp must be greater than or equal to the selling price")
		return
	}
	body.PackType = strings.TrimSpace(body.PackType)
	body.NetUnit = strings.TrimSpace(body.NetUnit)
	if body.PackType != "" {
		if !ValidPackType(body.PackType) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid pack type")
			return
		}
		if lock, ok := packUnitLocks(body.PackType); ok {
			if body.NetUnit != "" && body.NetUnit != lock {
				httpx.Fail(w, http.StatusBadRequest, "invalid_pack_unit", "pack type fixes its net unit")
				return
			}
			body.NetUnit = lock
		} else {
			if body.NetUnit == "" {
				body.NetUnit = "piece"
			}
			if !ValidNetUnit(body.NetUnit) {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid net unit")
				return
			}
		}
		if body.NetQty == nil || *body.NetQty <= 0 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "net quantity is required for a pack size")
			return
		}
	}
	body.VariantGroupID = strings.TrimSpace(body.VariantGroupID)
	body.VariantLabel = strings.TrimSpace(body.VariantLabel)
	if len(body.VariantLabel) > 60 || len(body.VariantGroupID) > 120 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "variant fields are too long")
		return
	}
	storeID := strings.TrimSpace(body.StoreID)
	name := strings.TrimSpace(body.Name)
	category := strings.TrimSpace(body.Category)
	taxonomyCategoryID := strings.TrimSpace(body.TaxonomyCategoryID)
	desc := strings.TrimSpace(body.Desc)
	if desc == "" {
		desc = strings.TrimSpace(body.Description)
	}
	if storeID == "" || name == "" || (category == "" && taxonomyCategoryID == "") {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "storeId, name and category are required")
		return
	}
	if len(name) > 200 || len(category) > 120 || len(desc) > 4000 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "name, category or description too long")
		return
	}
	nameTA := strings.TrimSpace(body.NameTA)
	descTA := strings.TrimSpace(body.DescTA)
	if descTA == "" {
		descTA = strings.TrimSpace(body.DescriptionTA)
	}
	if !locale.IsValidLocalizedText("ta", nameTA) || len([]rune(nameTA)) > 200 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "Tamil name accepts Tamil letters only")
		return
	}
	if !locale.IsValidLocalizedText("ta", descTA) || len([]rune(descTA)) > 4000 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "Tamil description accepts Tamil letters only")
		return
	}
	sellerID, district, scopeOK := managementScope(r)
	if !scopeOK {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no product scope on this account")
		return
	}
	// 0232: hard gate — an unverified phone or an unsigned agreement blocks a product write;
	// a missing GSTIN, bank detail or document does not.
	if !h.requireSetupComplete(w, r, sellerID) {
		return
	}
	// A portal upload stores an `r2:<key>` reference in imageUrl; treat it as the media key so the
	// registry ownership check runs. Only https legacy URLs may be stored verbatim.
	imageKey, imageAssetID := body.ImageKey, body.ImageAssetID
	imageURL := strings.TrimSpace(body.ImageURL)
	if imageKey == nil && imageAssetID == nil && strings.HasPrefix(imageURL, "r2:") {
		key := strings.TrimPrefix(imageURL, "r2:")
		imageKey = &key
		imageURL = ""
	}
	if imageURL != "" && !strings.HasPrefix(imageURL, "https://") && !strings.HasPrefix(imageURL, "http://") {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "imageUrl must be an http(s) URL")
		return
	}
	imageKey, imageAssetID, ok := h.resolveImageLink(w, r, imageAssetID, imageKey, auth.IsAdmin(r.Context()))
	if !ok {
		return // resolveImageLink already wrote the error
	}
	if imageKey != nil && *imageKey != "" {
		imageURL = ""
	}
	galleryKeys, galleryOK := h.resolveGalleryKeys(w, r, body.GalleryKeys, auth.IsAdmin(r.Context()))
	if !galleryOK {
		return
	}
	body.GalleryKeys = galleryKeys
	options := make([]ProductOption, 0, len(body.Options))
	for _, o := range body.Options {
		price := o.SellingPrice
		if price == 0 {
			price = o.Price
		}
		options = append(options, ProductOption{
			PackType: strings.TrimSpace(o.PackType), NetQty: o.NetQty,
			NetUnit: strings.TrimSpace(o.NetUnit), VariantLabel: strings.TrimSpace(o.VariantLabel),
			Price: price, Mrp: o.Mrp, InStock: o.InStock,
		})
	}
	translations, translationsOK := locale.CleanTranslations(body.Translations, 200, 4000)
	if !translationsOK {
		httpx.Fail(w, http.StatusBadRequest, "bad_request",
			"translations must name a shipped language and hold that language's own script")
		return
	}
	p, found, err := h.repo.CreateProduct(r.Context(), sellerID, district, ProductCreateInput{
		Translations: translations,
		StoreID: storeID, Name: name, Category: category, TaxonomyCategoryID: taxonomyCategoryID, Desc: desc,
		NameTA: nameTA, DescTA: descTA,
		Price: body.Price, Mrp: body.Mrp,
		PackType: body.PackType, NetQty: body.NetQty, NetUnit: body.NetUnit,
		GalleryKeys:    body.GalleryKeys,
		VariantGroupID: body.VariantGroupID, VariantLabel: body.VariantLabel, VariantOrder: body.VariantOrder,
		Unit: body.Unit, Emoji: body.Emoji,
		ImageURL: imageURL, ImageKey: imageKey, ImageAssetID: imageAssetID,
		IsVeg: body.IsVeg, IsPrescription: body.IsPrescription, DrugSchedule: body.DrugSchedule, HSNCode: body.HSNCode, Attributes: body.Attributes,
		InStock: body.InStock, Options: options, VariantOf: strings.TrimSpace(body.VariantOf),
		AvailabilitySlots: createSlots,
	})
	if err != nil {
		if errors.Is(err, ErrInvalidDrugSchedule) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "drugSchedule must be OTC, H, H1 or X")
			return
		}
		if errors.Is(err, ErrInvalidHSNCode) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "hsnCode must be 4 to 8 digits")
			return
		}
		if failDuplicateVariantLabel(w, err) {
			return
		}
		if failCatalogCategory(w, err) {
			return
		}
		// A Food shop's items are `directory.menus` dishes: the portal sends the seller to its menu
		// builder instead of writing a catalogue row no Food screen can read.
		if errors.Is(err, ErrFoodStoreUsesMenu) {
			httpx.Fail(w, http.StatusConflict, "food_shop_uses_menu",
				"a Food shop lists dishes in its menu — add this item from Menu")
			return
		}
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found or not owned")
		return
	}
	h.purgeProductCaches(r.Context(), p)
	h.purgeNearbyProductTiles(r, p.StoreID)
	h.log(r, "PRODUCT_CREATE", p.ID, map[string]any{
		"storeId": p.StoreID, "status": p.Status, "price": p.Price,
	})
	h.notifySuperAdmins(r, p, "PRODUCT_SUBMITTED", "New product submitted: "+p.Name)
	// The portal needs every created option's id (not just the first) to apply its per-pack ETA and to
	// show the submission as one product with N packs.
	if options, found, err := h.repo.ProductWithSiblings(r.Context(), p.ID, sellerID, district); err == nil && found {
		httpx.JSON(w, http.StatusCreated, struct {
			SellerProduct
			Options []SellerProduct `json:"options"`
		}{SellerProduct: p, Options: options})
		return
	}
	httpx.JSON(w, http.StatusCreated, p)
}

func (h *Handler) sellerProducts(w http.ResponseWriter, r *http.Request) {
	sellerID, district, ok := managementScope(r)
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no product scope on this account")
		return
	}
	if auth.Role(r.Context()) != auth.RoleSeller {
		sellerID = strings.TrimSpace(r.URL.Query().Get("sellerId"))
	}
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	// GET /seller/products, /seller/inventory and /seller/pricing all read this one projection,
	// and it is the widest list read in the gateway (jsonb attributes, gallery keys, availability
	// slots plus three taxonomy sub-queries per row). It is therefore cached per scope+filter and
	// revalidated by ETag; a product/stock/pricing write purges the subtree.
	key := cache.SellerProducts(cache.QueryKey(sellerID, district, status))
	httpx.ServeCachedJSONCode(w, r, h.cache, key, cache.TTLSellerProducts,
		"catalog_unavailable", "catalog unavailable",
		func(ctx context.Context) (any, error) {
			items, err := h.repo.SellerProducts(ctx, sellerID, district, status)
			if err != nil {
				return nil, err
			}
			if items == nil {
				items = []SellerProduct{}
			}
			return items, nil
		})
}

// sellerInventory lists the caller's product stock rows (GET /seller/inventory). The projection is
// the shared seller-product shape; inStockQty/available/eta are the inventory facts the console edits.
func (h *Handler) sellerInventory(w http.ResponseWriter, r *http.Request) {
	h.sellerProducts(w, r)
}

// setSellerInventory updates one listing's availability and ETA (PUT /seller/inventory/{productId}).
// Body: {inStock? (In stock toggle), etaMinutes?}. Seller-scoped; writes catalog+inventory in one
// transaction.
// setGroupStock flips every live option of one product at once (PUT /seller/inventory/group/{groupID}).
// Body {inStock: bool}. The per-option endpoint below stays the way to move a single pack.
func (h *Handler) setGroupStock(w http.ResponseWriter, r *http.Request) {
	groupID := strings.TrimSpace(chi.URLParam(r, "groupID"))
	if groupID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "variant group is required")
		return
	}
	sellerID, district, ok := managementScope(r)
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no product scope on this account")
		return
	}
	var body struct {
		InStock *bool `json:"inStock"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	if body.InStock == nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "nothing to update")
		return
	}
	moved, storeID, err := h.repo.SetGroupStock(r.Context(), groupID, sellerID, district, *body.InStock)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if moved == 0 {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	h.purgeGroupCaches(r.Context(), groupID, storeID)
	h.purgeNearbyProductTiles(r, storeID)
	h.log(r, "PRODUCT_GROUP_STOCK", groupID, map[string]any{"inStock": *body.InStock, "options": moved})
	httpx.JSON(w, http.StatusOK, struct {
		VariantGroupID string `json:"variantGroupId"`
		InStock        bool   `json:"inStock"`
		OptionsUpdated int    `json:"optionsUpdated"`
	}{VariantGroupID: groupID, InStock: *body.InStock, OptionsUpdated: moved})
}

// purgeGroupCaches drops every cached read that a group-wide stock change can stale: the store product
// page and each option's product + stock entry.
func (h *Handler) purgeGroupCaches(ctx context.Context, groupID, storeID string) {
	// The console's own product/inventory/pricing boards carry every option of the group, so one
	// group-wide stock change moves the whole cached read (a write is rare, this is one SCAN).
	h.cache.DelPrefix(ctx, cache.SellerProductsPrefix())
	if storeID != "" {
		h.cache.Del(ctx, cache.StoreProducts(storeID))
	}
	ids, err := h.repo.VariantGroupIDs(ctx, groupID)
	if err != nil {
		return
	}
	for _, id := range ids {
		h.cache.Del(ctx, cache.Product(id), cache.Stock(id))
	}
}

func (h *Handler) setSellerInventory(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "productId")
	var body struct {
		InStock    *bool  `json:"inStock"`
		EtaMinutes *int64 `json:"etaMinutes"`
		// Batch/expiry (0123). A present empty string clears the lot; an absent field leaves it.
		BatchNo    *string `json:"batchNo"`
		ExpiryDate *string `json:"expiryDate"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	if body.InStock == nil && body.EtaMinutes == nil && body.BatchNo == nil && body.ExpiryDate == nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "nothing to update")
		return
	}
	if body.BatchNo != nil && len(strings.TrimSpace(*body.BatchNo)) > 40 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid batch number")
		return
	}
	if body.ExpiryDate != nil {
		v := strings.TrimSpace(*body.ExpiryDate)
		if v != "" {
			// YYYY-MM-DD only; a parsed date is normalised so "2027-1-5" cannot reach the column.
			d, perr := time.Parse("2006-01-02", v)
			if perr != nil {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid expiry date")
				return
			}
			v = d.Format("2006-01-02")
		}
		body.ExpiryDate = &v
	}
	var eta *string
	if body.EtaMinutes != nil {
		if *body.EtaMinutes < 0 || *body.EtaMinutes > 600 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid eta")
			return
		}
		v := strconv.FormatInt(*body.EtaMinutes, 10)
		eta = &v
	}
	h.applyProductEdit(w, r, id, ProductEdit{
		InStock: body.InStock, Eta: eta, BatchNo: body.BatchNo, ExpiryDate: body.ExpiryDate,
	}, "INVENTORY_UPDATE",
		map[string]any{"inStock": body.InStock, "etaMinutes": body.EtaMinutes,
			"batchNo": body.BatchNo, "expiryDate": body.ExpiryDate})
}

// optionalCount records whether a JSON count field was present, so an explicit null clears the
// stored limit instead of being mistaken for an omitted field.
type optionalCount struct {
	Set   bool
	Value *int64
}

func (o *optionalCount) UnmarshalJSON(b []byte) error {
	o.Set = true
	if string(b) == "null" {
		o.Value = nil
		return nil
	}
	var v int64
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	o.Value = &v
	return nil
}

// setSellerStock flips one listing's In stock toggle (PATCH /seller/products/{productId}/stock).
// Body: {inStock: true|false} or any of {stockQty, lowStockThreshold, minQty, maxQty} where null
// clears the limit. One-click Out of stock / In stock from the seller catalog list.
func (h *Handler) setSellerStock(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "productId")
	var body struct {
		InStock           *bool         `json:"inStock"`
		StockQty          optionalCount `json:"stockQty"`
		LowStockThreshold optionalCount `json:"lowStockThreshold"`
		MinQty            optionalCount `json:"minQty"`
		MaxQty            optionalCount `json:"maxQty"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	hasCounts := body.StockQty.Set || body.LowStockThreshold.Set || body.MinQty.Set || body.MaxQty.Set
	if body.InStock == nil && !hasCounts {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "inStock or a stock count field is required")
		return
	}
	for _, c := range []optionalCount{body.StockQty, body.LowStockThreshold, body.MinQty, body.MaxQty} {
		if c.Set && c.Value != nil && *c.Value < 0 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "stock counts must be non-negative")
			return
		}
	}
	for _, c := range []optionalCount{body.MinQty, body.MaxQty} {
		if c.Set && c.Value != nil && *c.Value < 1 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "minQty and maxQty must be at least 1")
			return
		}
	}
	if body.MinQty.Value != nil && body.MaxQty.Value != nil && *body.MinQty.Value > *body.MaxQty.Value {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "minQty must be less than or equal to maxQty")
		return
	}
	if body.InStock == nil {
		sellerID, _, scopeOK := managementScope(r)
		if !scopeOK || sellerID == "" {
			httpx.Fail(w, http.StatusForbidden, "forbidden", "no product scope on this account")
			return
		}
		if h.rejectAdminLocked(w, r, id) {
			return
		}
		if err := h.repo.SetSellerStockCounts(r.Context(), id, sellerID, SellerStockCounts{
			StockQty:          OptionalCount{Set: body.StockQty.Set, Value: body.StockQty.Value},
			LowStockThreshold: OptionalCount{Set: body.LowStockThreshold.Set, Value: body.LowStockThreshold.Value},
			MinQty:            OptionalCount{Set: body.MinQty.Set, Value: body.MinQty.Value},
			MaxQty:            OptionalCount{Set: body.MaxQty.Set, Value: body.MaxQty.Value},
		}); err != nil {
			httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
			return
		}
		h.log(r, "STOCK_COUNT_UPDATE", id, map[string]any{
			"stockQty": body.StockQty.Value, "lowStockThreshold": body.LowStockThreshold.Value,
			"minQty": body.MinQty.Value, "maxQty": body.MaxQty.Value,
		})
		httpx.JSON(w, http.StatusOK, map[string]any{"productId": id, "updated": true})
		return
	}
	h.applyProductEdit(w, r, id, ProductEdit{InStock: body.InStock}, "IN_STOCK_TOGGLE",
		map[string]any{"inStock": *body.InStock})
}

// sellerPricing lists the caller's price rows (GET /seller/pricing). Same projection as inventory;
// price is the field the pricing console edits.
func (h *Handler) sellerPricing(w http.ResponseWriter, r *http.Request) {
	h.sellerProducts(w, r)
}

// setSellerPricing updates one listing's shelf price (PUT /seller/pricing/{productId}).
// Body: {price} in whole rupees.
func (h *Handler) setSellerPricing(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "productId")
	var body struct {
		Price *int64 `json:"price"`
		Mrp   *int64 `json:"mrp"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	if body.Price == nil && body.Mrp == nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "nothing to update")
		return
	}
	if body.Price != nil && (*body.Price < 0 || *body.Price > 10_000_000) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid price")
		return
	}
	if body.Mrp != nil {
		if *body.Mrp < 0 || *body.Mrp > 10_000_000 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid mrp")
			return
		}
		if body.Price != nil && *body.Mrp < *body.Price {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "mrp must be greater than or equal to the selling price")
			return
		}
	}
	h.applyProductEdit(w, r, id, ProductEdit{Price: body.Price, Mrp: body.Mrp}, "PRICE_UPDATE",
		map[string]any{"price": body.Price, "mrp": body.Mrp})
}

// purgeProductCaches drops the detail/stock/store rows for a product and every sibling in its
// variant group. The product detail read embeds variants, so editing one size must refresh them all.
func (h *Handler) purgeProductCaches(ctx context.Context, p SellerProduct) {
	// The console boards (/seller/products, /seller/inventory, /seller/pricing) share one cached
	// projection that carries every row, so an edit moves all of them: one prefix purge, not one
	// key per board variant.
	h.cache.DelPrefix(ctx, cache.SellerProductsPrefix())
	h.cache.Del(ctx, cache.Product(p.ID), cache.Stock(p.ID), cache.StoreProducts(p.StoreID))
	if p.VariantGroupID == "" {
		return
	}
	ids, err := h.repo.VariantGroupIDs(ctx, p.VariantGroupID)
	if err != nil {
		return
	}
	for _, id := range ids {
		h.cache.Del(ctx, cache.Product(id), cache.Stock(id))
	}
}

// applyProductEdit runs a scoped catalog/inventory edit, invalidates the product/stock/store caches
// (plus nearby tiles) and writes an audit row. Shared by the inventory and pricing PUT endpoints.
func (h *Handler) applyProductEdit(w http.ResponseWriter, r *http.Request, id string, edit ProductEdit, action string, after any) {
	sellerID, district, scopeOK := managementScope(r)
	if !scopeOK {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no product scope on this account")
		return
	}
	if h.rejectAdminLocked(w, r, id) {
		return
	}
	p, found, err := h.repo.UpdateProduct(r.Context(), id, sellerID, district, edit)
	if err != nil {
		if errors.Is(err, ErrInvalidDrugSchedule) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "drugSchedule must be OTC, H, H1 or X")
			return
		}
		if errors.Is(err, ErrInvalidHSNCode) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "hsnCode must be 4 to 8 digits")
			return
		}
		if failDuplicateVariantLabel(w, err) {
			return
		}
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	h.purgeProductCaches(r.Context(), p)
	h.purgeNearbyProductTiles(r, p.StoreID)
	h.log(r, action, id, after)
	httpx.JSON(w, http.StatusOK, p)
}

func (h *Handler) setProductStatus(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if h.rejectAdminLocked(w, r, id) {
		return
	}
	var body struct {
		Status string `json:"status"`
		Reason string `json:"reason"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	status := strings.ToUpper(strings.TrimSpace(body.Status))
	reason := strings.TrimSpace(body.Reason)
	if !allowedProductStatus(status, auth.IsAdmin(r.Context())) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "status not permitted for this role")
		return
	}
	if len(reason) > 500 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "review reason is too long")
		return
	}
	// A rejection or a change request must carry a message so the seller learns what to fix.
	if (status == "REJECTED" || status == "CHANGES_REQUESTED") && reason == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a review reason is required")
		return
	}
	sellerID, district, scopeOK := managementScope(r)
	if !scopeOK {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no product scope on this account")
		return
	}
	// Vertical scope (0130): a district admin granted only some verticals may not moderate a listing
	// outside them. Checked against the stored row before any write; same 404 as a foreign product.
	if app, found, appErr := h.repo.ProductApp(r.Context(), id); appErr != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", appErr)
		return
	} else if found && !auth.CanAccessVertical(r.Context(), app) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	p, optionsUpdated, err := h.repo.SetProductStatus(r.Context(), id, sellerID, district, status, reason)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if optionsUpdated == 0 {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	h.purgeProductCaches(r.Context(), p)
	h.purgeNearbyProductTiles(r, p.StoreID)
	after := map[string]string{"status": status}
	// The note is part of the audit trail for both blocking decisions, not only rejections — the
	// seller row keeps only the latest, and review history has to survive a later resubmission.
	if status == "REJECTED" || status == "CHANGES_REQUESTED" || status == "DELISTED" {
		after["reason"] = reason
	}
	h.log(r, "PRODUCT_"+status, id, after)
	h.notifyModeration(r, p, status, reason)
	httpx.JSON(w, http.StatusOK, struct {
		SellerProduct
		// OptionsUpdated is how many option rows the decision moved (the whole variant group).
		OptionsUpdated int `json:"optionsUpdated"`
	}{SellerProduct: p, OptionsUpdated: optionsUpdated})
}

// notifyModeration tells the owning seller portal about an admin accept/reject decision. It is
// best-effort: a notification failure must never fail the status write that already persisted.
// Only admin moderation transitions (ACTIVE/REJECTED/CHANGES_REQUESTED/DELISTED) notify —
// sellers self-serve the rest.
func (h *Handler) notifyModeration(r *http.Request, p SellerProduct, status, reason string) {
	if h.notifier == nil || p.StoreID == "" {
		return
	}
	var kind, title, body string
	switch status {
	case "ACTIVE":
		kind = "PRODUCT_APPROVED"
		title = "Product approved"
		body = p.Name + " is now live in the catalog."
	case "REJECTED":
		kind = "PRODUCT_REJECTED"
		title = "Product rejected"
		body = p.Name + " was rejected: " + reason
	case "CHANGES_REQUESTED":
		kind = "PRODUCT_CHANGES_REQUESTED"
		title = "Changes requested on " + p.Name
		body = p.Name + " needs changes: " + reason
	case "DELISTED":
		kind = "PRODUCT_DELISTED"
		title = "Product delisted"
		body = p.Name + " was taken off the catalog: " + reason
	default:
		return
	}
	if err := h.notifier.EnqueueSeller(r.Context(), []string{p.StoreID}, kind, title, body, map[string]any{
		"productId": p.ID,
		"storeId":   p.StoreID,
		"status":    status,
		"deepLink":  "/seller/products/" + p.ID + "/edit",
		"url":       "/seller/products/" + p.ID + "/edit",
	}); err != nil {
		// The status write already persisted, so this stays a warning — but a silent failure here
		// means the seller never learns about the review decision, so it must be visible in logs.
		slog.WarnContext(r.Context(), "catalog: seller moderation notification failed",
			"productId", p.ID, "storeId", p.StoreID, "kind", kind, "error", err)
	}
}

// adminAudience is the slice of the notifications repo the catalog handler needs to fan a review
// event out to every active Super Admin. It is asserted off the injected Notifier so the handler
// keeps working with a test double that only implements the base interface.
type adminAudience interface {
	ActiveSuperAdminIDs(ctx context.Context) ([]string, error)
}

// notifySuperAdmins puts one PENDING inbox row per active Super Admin when a seller submits a new
// listing or resubmits an edited one. Best effort: a failure here must never fail the seller's write,
// and the deep link opens the review modal for that product id.
func (h *Handler) notifySuperAdmins(r *http.Request, p SellerProduct, kind, title string) {
	if h.notifier == nil {
		return
	}
	aud, ok := h.notifier.(adminAudience)
	if !ok {
		return
	}
	ids, err := aud.ActiveSuperAdminIDs(r.Context())
	if err != nil || len(ids) == 0 {
		return
	}
	_ = h.notifier.EnqueueManyInbox(r.Context(), ids, kind, title,
		"Open the review queue to approve it or request changes.",
		map[string]any{
			"productId": p.ID,
			"storeId":   p.StoreID,
			"status":    p.Status,
			"deepLink":  "/admin/super/products?productId=" + p.ID,
			"url":       "/admin/super/products?productId=" + p.ID,
		})
}

// getSellerProduct returns one listing with every sibling pack of its variant group
// (GET /seller/products/{id}). It exists so the seller edit page and the Super Admin review modal can
// open a product straight from a notification deep link without relying on the hydrated list, and so
// a multi-pack product is always edited as one grouped item.
func (h *Handler) getSellerProduct(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	sellerID, district, ok := managementScope(r)
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no product scope on this account")
		return
	}
	items, found, err := h.repo.ProductWithSiblings(r.Context(), id, sellerID, district)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if !found || len(items) == 0 {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	if app := items[0].App; !auth.CanAccessVertical(r.Context(), app) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"product": items[0], "siblings": items})
}

// managementScope resolves the row filter for product management. A seller is scoped to their own
// seller_id; a district admin to their district (strict — no state fallback); a super admin sees all.
func managementScope(r *http.Request) (sellerID, district string, ok bool) {
	if auth.Role(r.Context()) == auth.RoleSeller {
		sellerID = auth.SellerID(r.Context())
		return sellerID, "", sellerID != ""
	}
	district, super, ok := auth.AdminScope(r.Context())
	if !ok || super {
		return "", "", ok
	}
	return "", district, true
}

// allowedProductStatus separates seller self-service transitions from admin moderation.
func allowedProductStatus(status string, admin bool) bool {
	if admin {
		switch status {
		// CHANGES_REQUESTED is the soft rejection: the listing stays the seller's to edit and
		// resubmit, instead of the terminal REJECTED that forces a fresh draft.
		case "ACTIVE", "REJECTED", "CHANGES_REQUESTED", "DELISTED":
			return true
		}
		return false
	}
	switch status {
	case "DRAFT", "PENDING_REVIEW", "DELISTED":
		return true
	}
	return false
}

func (h *Handler) log(r *http.Request, action, entityID string, after any) {
	if h.audit == nil {
		return
	}
	actorID := auth.UserID(r.Context())
	if actorID == "" {
		actorID = auth.SellerID(r.Context())
	}
	if actorID == "" {
		actorID = "anonymous"
	}
	role := auth.Role(r.Context())
	if role == "" {
		role = auth.RoleSeller
	}
	var raw json.RawMessage
	if b, err := json.Marshal(after); err == nil {
		raw = b
	}
	_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
		ActorID: actorID, ActorRole: role, Action: action,
		Entity: "catalog.products", EntityID: entityID, After: raw,
	})
}

// isVariantLabelConflict reports the duplicate pack label both the repo detects up front
// (ErrDuplicateVariantLabel) and the one products_variant_group_label_uidx raises as SQLSTATE 23505.
func isVariantLabelConflict(err error) bool {
	if errors.Is(err, ErrDuplicateVariantLabel) {
		return true
	}
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" &&
		pgErr.ConstraintName == "products_variant_group_label_uidx"
}

// failDuplicateVariantLabel maps a duplicate pack label to 409 instead of the generic 500. It reports
// whether it handled the error so callers can fall through to their own mapping.
func failDuplicateVariantLabel(w http.ResponseWriter, err error) bool {
	if !isVariantLabelConflict(err) {
		return false
	}
	httpx.Fail(w, http.StatusConflict, "duplicate_variant_label",
		"Each option must have a unique pack size or label.")
	return true
}

// failCatalogCategory maps the Mart category-binding errors to their contracts (0192): an unknown or
// inactive leaf is a 400, a leaf outside the shop's registered root is a 403 naming that root, and a
// legacy shop with no binding is a 400 pointing at a fresh "Sell with us" registration. It reports
// whether it handled the error so callers can fall through to their own mapping.
func failCatalogCategory(w http.ResponseWriter, err error) bool {
	var notAllowed *CategoryNotAllowedError
	switch {
	case errors.As(err, &notAllowed):
		httpx.Fail(w, http.StatusForbidden, "category_not_allowed",
			"Your store is registered only for "+notAllowed.BoundCategory+
				". Submit a new Sell with us registration to list products in another category.")
	case errors.Is(err, ErrStoreCategoryUnbound):
		httpx.Fail(w, http.StatusBadRequest, "store_category_unbound",
			"This store has no registered Mart category — submit a Sell with us registration to pick one.")
	case errors.Is(err, ErrInvalidTaxonomy):
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "taxonomy category is invalid for this product")
	default:
		return false
	}
	return true
}

// NormalizeSlots validates the seller's IST selling windows (migration 0195). A nil input means
// "leave the stored windows alone" on an edit; an empty slice clears them back to store hours.
func NormalizeSlots(in *[]storehours.TimeSlot) (*[]storehours.TimeSlot, error) {
	return storehours.NormalizeSlots(in)
}

// rejectAdminLocked writes the 409 and reports whether the listing carries the Super Admin lock
// (0224): a seller cannot edit, delete, re-status or restock a locked listing — only the Super
// Admin override endpoint can lift or reapply the lock.
func (h *Handler) rejectAdminLocked(w http.ResponseWriter, r *http.Request, id string) bool {
	locked, reason, found, err := h.repo.ProductAdminLock(r.Context(), id)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return true
	}
	if found && locked {
		detail := "listing is locked by platform admin"
		if reason != "" {
			detail = detail + ": " + reason
		}
		httpx.Fail(w, http.StatusConflict, "admin_locked", detail)
		return true
	}
	return false
}

// adminProductOverride handles PATCH /admin/items/product/{id}/override (SUPER_ADMIN, 0224):
// body {disabled: bool, reason?: string} — sets admin_locked_disabled + admin_lock_reason.
func (h *Handler) adminProductOverride(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body struct {
		Disabled *bool  `json:"disabled"`
		Reason   string `json:"reason"`
	}
	if err := httpx.Decode(r, &body); err != nil || body.Disabled == nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "disabled (boolean) is required")
		return
	}
	reason := strings.TrimSpace(body.Reason)
	if len(reason) > 500 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "reason is too long")
		return
	}
	found, err := h.repo.SetAdminOverride(r.Context(), id, *body.Disabled, reason)
	if err != nil {
		httpx.FailServer(w, r, "catalog_unavailable", "catalog unavailable", err)
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"id":       id,
		"disabled": *body.Disabled,
		"reason":   reason,
	})
}

type comboBody struct {
	StoreID         string                       `json:"storeId"`
	Name            string                       `json:"name"`
	Translations    map[string]map[string]string `json:"translations"`
	ItemIDs         []string                     `json:"itemIds"`
	Price           int64                        `json:"price"`
	ComboPricePaisa int64                        `json:"comboPricePaisa"`
	Active          *bool                        `json:"active"`
}

// sellerCombos lists the caller's own combos (GET /seller/combos).
func (h *Handler) sellerCombos(w http.ResponseWriter, r *http.Request) {
	sellerID, district, ok := managementScope(r)
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no combo scope on this account")
		return
	}
	combos, err := h.repo.SellerCombos(r.Context(), sellerID, district)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "catalog_unavailable", "catalog unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"combos": combos})
}

// adminCombos lists every seller combo with its conversion rate (GET /admin/combos).
func (h *Handler) adminCombos(w http.ResponseWriter, r *http.Request) {
	district := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("district")))
	state := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("state")))
	combos, err := h.repo.AdminCombos(r.Context(), district, state, httpx.LimitParam(r, 100, 200))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "catalog_unavailable", "catalog unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"combos": combos})
}

// upsertCombo creates or edits a seller combo (POST /seller/combos, PUT /seller/combos/{comboId}).
func (h *Handler) upsertCombo(w http.ResponseWriter, r *http.Request) {
	sellerID, district, ok := managementScope(r)
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no combo scope on this account")
		return
	}
	var body comboBody
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	price := body.ComboPricePaisa
	if price <= 0 {
		price = body.Price * 100
	}
	active := true
	if body.Active != nil {
		active = *body.Active
	}
	combo, found, err := h.repo.UpsertCombo(r.Context(), sellerID, district,
		chi.URLParam(r, "comboId"), body.StoreID, strings.TrimSpace(body.Name),
		body.Translations, body.ItemIDs, price, active)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "combo_invalid", err.Error())
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "combo not found in your scope")
		return
	}
	status := http.StatusOK
	if chi.URLParam(r, "comboId") == "" {
		status = http.StatusCreated
	}
	httpx.JSON(w, status, combo)
}

// deleteCombo removes one of the caller's combos (DELETE /seller/combos/{comboId}).
func (h *Handler) deleteCombo(w http.ResponseWriter, r *http.Request) {
	sellerID, district, ok := managementScope(r)
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no combo scope on this account")
		return
	}
	deleted, err := h.repo.DeleteCombo(r.Context(), sellerID, district, chi.URLParam(r, "comboId"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "catalog_unavailable", "catalog unavailable")
		return
	}
	if !deleted {
		httpx.Fail(w, http.StatusNotFound, "not_found", "combo not found in your scope")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]bool{"ok": true})
}
