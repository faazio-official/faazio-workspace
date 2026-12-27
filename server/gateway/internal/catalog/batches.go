package catalog

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// ProductBatch is one FEFO stock lot for a product (inventory.product_batches, 0265).
type ProductBatch struct {
	BatchID      string `json:"batchId"`
	ProductID    string `json:"productId"`
	BatchNo      string `json:"batchNo"`
	ExpiryDate   string `json:"expiryDate"`
	QtyAvailable int64  `json:"qtyAvailable"`
	MRPPaisa     int64  `json:"mrpPaisa"`
}

// BatchInput is the seller-supplied lot payload.
type BatchInput struct {
	BatchNo      string `json:"batchNo"`
	ExpiryDate   string `json:"expiryDate"`
	QtyAvailable int64  `json:"qtyAvailable"`
	MRPPaisa     int64  `json:"mrpPaisa"`
}

var (
	ErrInvalidBatch       = errors.New("catalog: invalid batch")
	ErrBatchNotFound      = errors.New("catalog: batch not found")
	ErrBatchExpired       = errors.New("catalog: batch expiry is in the past")
	ErrBatchBatchNoEmpty  = errors.New("catalog: batch number is required")
	ErrBatchQtyOrMRPNeg   = errors.New("catalog: batch quantity and MRP must be non-negative")
	errBatchExpiryBadDate = errors.New("catalog: batch expiry must be YYYY-MM-DD")
)

func validateBatch(in BatchInput, now time.Time) (time.Time, error) {
	no := strings.TrimSpace(in.BatchNo)
	if no == "" || len(no) > 64 {
		return time.Time{}, ErrBatchBatchNoEmpty
	}
	if in.QtyAvailable < 0 || in.MRPPaisa < 0 {
		return time.Time{}, ErrBatchQtyOrMRPNeg
	}
	exp, err := time.ParseInLocation("2006-01-02", strings.TrimSpace(in.ExpiryDate), time.UTC)
	if err != nil {
		return time.Time{}, errBatchExpiryBadDate
	}
	today := time.Date(now.UTC().Year(), now.UTC().Month(), now.UTC().Day(), 0, 0, 0, 0, time.UTC)
	if exp.Before(today) {
		return time.Time{}, ErrBatchExpired
	}
	return exp, nil
}

func newBatchID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("batch_%d", time.Now().UnixNano())
	}
	return "batch_" + hex.EncodeToString(b[:])
}

// ListProductBatches returns the product's unexpired lots in FEFO order.
func (r *Repo) ListProductBatches(ctx context.Context, productID string) ([]ProductBatch, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("catalog: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select batch_id, product_id, batch_no, expiry_date::text, qty_available, mrp_paisa
		  from inventory.product_batches
		 where product_id = $1 and expiry_date >= current_date
		 order by expiry_date asc, batch_no asc`, productID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]ProductBatch, 0)
	for rows.Next() {
		var b ProductBatch
		if err := rows.Scan(&b.BatchID, &b.ProductID, &b.BatchNo, &b.ExpiryDate, &b.QtyAvailable, &b.MRPPaisa); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

// UpsertProductBatch creates or updates the lot keyed by (product, batch_no, expiry_date).
func (r *Repo) UpsertProductBatch(ctx context.Context, productID string, in BatchInput) (ProductBatch, error) {
	if r.pool == nil {
		return ProductBatch{}, fmt.Errorf("catalog: database not configured")
	}
	exp, err := validateBatch(in, time.Now())
	if err != nil {
		return ProductBatch{}, err
	}
	var b ProductBatch
	err = r.pool.QueryRow(ctx, `
		insert into inventory.product_batches
		  (batch_id, product_id, batch_no, expiry_date, qty_available, mrp_paisa)
		values ($1, $2, $3, $4::date, $5, $6)
		on conflict (product_id, batch_no, expiry_date) do update
		  set qty_available = excluded.qty_available,
		      mrp_paisa = excluded.mrp_paisa,
		      updated_at = now()
		returning batch_id, product_id, batch_no, expiry_date::text, qty_available, mrp_paisa`,
		newBatchID(), productID, strings.TrimSpace(in.BatchNo), exp.Format("2006-01-02"), in.QtyAvailable, in.MRPPaisa).
		Scan(&b.BatchID, &b.ProductID, &b.BatchNo, &b.ExpiryDate, &b.QtyAvailable, &b.MRPPaisa)
	if err != nil {
		return ProductBatch{}, err
	}
	return b, nil
}

// UpdateProductBatch updates quantity/MRP of an existing lot belonging to productID.
func (r *Repo) UpdateProductBatch(ctx context.Context, productID, batchID string, qty, mrp int64) (ProductBatch, error) {
	if r.pool == nil {
		return ProductBatch{}, fmt.Errorf("catalog: database not configured")
	}
	if qty < 0 || mrp < 0 {
		return ProductBatch{}, ErrBatchQtyOrMRPNeg
	}
	var b ProductBatch
	err := r.pool.QueryRow(ctx, `
		update inventory.product_batches
		   set qty_available = $3, mrp_paisa = $4, updated_at = now()
		 where batch_id = $1 and product_id = $2
		returning batch_id, product_id, batch_no, expiry_date::text, qty_available, mrp_paisa`,
		batchID, productID, qty, mrp).
		Scan(&b.BatchID, &b.ProductID, &b.BatchNo, &b.ExpiryDate, &b.QtyAvailable, &b.MRPPaisa)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ProductBatch{}, ErrBatchNotFound
		}
		return ProductBatch{}, err
	}
	return b, nil
}

// DeleteProductBatch removes a lot from a product.
func (r *Repo) DeleteProductBatch(ctx context.Context, productID, batchID string) error {
	if r.pool == nil {
		return fmt.Errorf("catalog: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		delete from inventory.product_batches
		 where batch_id = $1 and product_id = $2`, batchID, productID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrBatchNotFound
	}
	return nil
}

// scopeOwnsProduct enforces seller/district ownership before batch edits.
func (h *Handler) scopeOwnsProduct(r *http.Request, productID string) bool {
	sellerID, district, ok := managementScope(r)
	if !ok {
		return false
	}
	_, found, err := h.repo.ProductWithSiblings(r.Context(), productID, sellerID, district)
	return err == nil && found
}

func failBatch(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrInvalidBatch), errors.Is(err, ErrBatchBatchNoEmpty),
		errors.Is(err, ErrBatchQtyOrMRPNeg), errors.Is(err, ErrBatchExpired),
		errors.Is(err, errBatchExpiryBadDate):
		httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
	case errors.Is(err, ErrBatchNotFound):
		httpx.Fail(w, http.StatusNotFound, "not_found", "batch not found")
	default:
		httpx.Fail(w, http.StatusInternalServerError, "catalog_unavailable", "catalog unavailable")
	}
}

func (h *Handler) listProductBatches(w http.ResponseWriter, r *http.Request) {
	productID := chi.URLParam(r, "id")
	if !h.scopeOwnsProduct(r, productID) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	items, err := h.repo.ListProductBatches(r.Context(), productID)
	if err != nil {
		failBatch(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"batches": items})
}

func (h *Handler) upsertProductBatch(w http.ResponseWriter, r *http.Request) {
	productID := chi.URLParam(r, "id")
	if !h.scopeOwnsProduct(r, productID) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	var in BatchInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	b, err := h.repo.UpsertProductBatch(r.Context(), productID, in)
	if err != nil {
		failBatch(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, b)
}

func (h *Handler) updateProductBatch(w http.ResponseWriter, r *http.Request) {
	productID := chi.URLParam(r, "id")
	batchID := chi.URLParam(r, "batchId")
	if !h.scopeOwnsProduct(r, productID) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	var in struct {
		QtyAvailable int64 `json:"qtyAvailable"`
		MRPPaisa     int64 `json:"mrpPaisa"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	b, err := h.repo.UpdateProductBatch(r.Context(), productID, batchID, in.QtyAvailable, in.MRPPaisa)
	if err != nil {
		failBatch(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, b)
}

func (h *Handler) deleteProductBatch(w http.ResponseWriter, r *http.Request) {
	productID := chi.URLParam(r, "id")
	batchID := chi.URLParam(r, "batchId")
	if !h.scopeOwnsProduct(r, productID) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	if err := h.repo.DeleteProductBatch(r.Context(), productID, batchID); err != nil {
		failBatch(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"deleted": true})
}
