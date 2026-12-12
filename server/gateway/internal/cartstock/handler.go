package cartstock

import (
	"errors"
	"net/http"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// Handler serves cart + stock endpoints.
type Handler struct {
	repo  *Repo
	cache *cache.Cache
}

// NewHandler builds the cartstock handler.
func NewHandler(repo *Repo, c *cache.Cache) *Handler { return &Handler{repo: repo, cache: c} }

// Register mounts public stock + auth-scoped cart endpoints.
func (h *Handler) Register(r chi.Router) {
	r.Get("/stock/{productId}", h.getStock)
	r.Group(func(g chi.Router) {
		g.Use(auth.Require)
		g.Get("/cart", h.getCart)
		g.Post("/cart/items", h.addItem)
		g.Put("/cart/items", h.updateItem)
		g.Delete("/cart/items/{productId}", h.removeItem)
	})
}

func (h *Handler) getStock(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "productId")
	var cached contracts.Stock
	if h.cache.GetJSON(r.Context(), cache.Stock(id), &cached) {
		httpx.JSON(w, http.StatusOK, cached)
		return
	}
	stock, ok, err := h.repo.StockByProductID(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "stock_unavailable", "stock unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "stock not found")
		return
	}
	h.cache.SetJSON(r.Context(), cache.Stock(id), stock, cache.TTLStock)
	httpx.JSON(w, http.StatusOK, stock)
}

func (h *Handler) getCart(w http.ResponseWriter, r *http.Request) {
	items, err := h.repo.GetCart(r.Context(), auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "cart_unavailable", "cart unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) addItem(w http.ResponseWriter, r *http.Request) {
	h.mutate(w, r)
}

func (h *Handler) updateItem(w http.ResponseWriter, r *http.Request) {
	h.mutate(w, r)
}

func (h *Handler) removeItem(w http.ResponseWriter, r *http.Request) {
	items, err := h.repo.SetCartItem(r.Context(), auth.UserID(r.Context()), chi.URLParam(r, "productId"), 0, nil, 0, "")
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "cart_unavailable", "cart unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) mutate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ProductID    string   `json:"productId"`
		Qty          int64    `json:"qty"`
		AddonIDs     []string `json:"addonIds"`
		AddonPrice   int64    `json:"addonPrice"`
		AddonSummary string   `json:"addonSummary"`
	}
	if err := httpx.Decode(r, &body); err != nil || body.ProductID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "productId required")
		return
	}
	if body.Qty < 0 {
		body.Qty = 0
	}
	if body.Qty > 99 {
		body.Qty = 99
	}
	if body.AddonPrice < 0 {
		body.AddonPrice = 0
	}
	items, err := h.repo.SetCartItem(r.Context(), auth.UserID(r.Context()), body.ProductID, body.Qty,
		body.AddonIDs, body.AddonPrice, body.AddonSummary)
	if err != nil {
		if errors.Is(err, contracts.ErrSellerDeleting) {
			httpx.Fail(w, http.StatusConflict, "seller_deleting", "this seller is no longer available")
			return
		}
		// The shop paused or unlisted between the shopper opening the menu and tapping Add. Same
		// machine code checkout returns, so the app shows its existing "this store closed" copy.
		if errors.Is(err, ErrStorePaused) {
			httpx.Fail(w, http.StatusConflict, "store_closed", "this store is not taking orders right now")
			return
		}
		if errors.Is(err, ErrItemUnavailable) {
			httpx.FailDetails(w, http.StatusConflict, "item_unavailable",
				unavailableMessage(err), unavailableDetails(err))
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "cart_unavailable", "cart unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

// unavailableMessage writes copy that stands on its own: which line closed and when it reopens.
func unavailableMessage(err error) string {
	var win *ItemWindowError
	if !errors.As(err, &win) || win.Name == "" {
		return "this item is not available right now"
	}
	if win.NextAt == "" {
		return win.Name + " is not available right now"
	}
	return win.Name + " is not available right now — available " + win.NextAt
}

// unavailableDetails is the same information in machine form, for client copy.
func unavailableDetails(err error) map[string]string {
	var win *ItemWindowError
	if !errors.As(err, &win) {
		return nil
	}
	out := map[string]string{"productId": win.ProductID}
	if win.Name != "" {
		out["itemName"] = win.Name
	}
	if win.NextAt != "" {
		out["nextAvailableAt"] = win.NextAt
	}
	return out
}
