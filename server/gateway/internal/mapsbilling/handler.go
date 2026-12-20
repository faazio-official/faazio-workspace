package mapsbilling

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// Handler serves the Super Admin Maps Usage & Cost dashboard and the authenticated client
// telemetry beacon. Every pricing number comes from ops.maps_sku_pricing and the pricing math
// helper — never a hardcoded rupee figure in the response.
type Handler struct {
	repo      *Repo
	cache     *cache.Cache
	tracker   *Tracker
	ownership contracts.OrderOwnership
	now       func() time.Time
}

// NewHandler builds the maps billing handler. tracker/ownership may be nil in tests.
func NewHandler(repo *Repo, c *cache.Cache, tracker *Tracker, ownership contracts.OrderOwnership) *Handler {
	return &Handler{repo: repo, cache: c, tracker: tracker, ownership: ownership, now: time.Now}
}

// Register mounts the dashboard routes (Super Admin only) and the client telemetry beacon.
func (h *Handler) Register(r chi.Router) {
	// Client-side beacons: authenticated app users (customer map loads, rider navigation taps
	// and Navigation SDK callbacks). Pricing is never accepted from the client.
	r.With(auth.Require).Post("/api/v1/telemetry/maps-usage", h.beacon)
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSuperAdmin))
		g.Get("/admin/costs/maps", h.summary)
		g.Put("/admin/costs/maps/settings", h.saveSettings)
		g.Patch("/admin/costs/maps/sku/{skuKey}", h.updateSku)
		g.Get("/admin/costs/maps/events.csv", h.exportCSV)
	})
}

// SkuSummary is one SKU row of the dashboard table, priced with Price().
type SkuSummary struct {
	SkuPricing
	Events             int64   `json:"events"`
	BilledUnits        int64   `json:"billedUnits"`
	FailedEvents       int64   `json:"failedEvents"`
	CacheHits          int64   `json:"cacheHits"`
	ExternalLinks      int64   `json:"externalLinks"`
	Fallbacks          int64   `json:"fallbacks"`
	FreeCapUsedPercent float64 `json:"freeCapUsedPercent"`
	Cost               Cost    `json:"cost"`
	ProjectedUSD       float64 `json:"projectedUsd"`
	ProjectedINR       float64 `json:"projectedInrWithGst"`
	Alert              bool    `json:"alert"`
	AlertText          string  `json:"alertText,omitempty"`
}

// Totals is the KPI strip, computed from the priced SKU rows.
type Totals struct {
	AccruedUSD     float64 `json:"accruedUsd"`
	AccruedINR     float64 `json:"accruedInr"`
	AccruedINRGST  float64 `json:"accruedInrWithGst"`
	ProjectedUSD   float64 `json:"projectedUsd"`
	ProjectedINR   float64 `json:"projectedInrWithGst"`
	BillableEvents int64   `json:"billableEvents"`
	BillableUnits  int64   `json:"billableUnits"`
	FailedEvents   int64   `json:"failedEvents"`
	SavedINR       float64 `json:"savedInr"`
	CacheHits      int64   `json:"cacheHits"`
	ExternalLinks  int64   `json:"externalLinks"`
	FreeCapAlerts  int    `json:"freeCapAlerts"`
}

// Summary is GET /admin/costs/maps.
type Summary struct {
	Month       string         `json:"month"`
	PeriodLabel string         `json:"periodLabel"`
	ResetAt     string         `json:"resetAt"`
	Settings    Settings       `json:"settings"`
	Totals      Totals         `json:"totals"`
	Skus        []SkuSummary   `json:"skus"`
	Features    []FeatureRow   `json:"features"`
	Zones       []ZoneUsageRow `json:"zones"`
	Daily       []DailyRow     `json:"daily"`
	TopOrders   []TopOrderRow  `json:"topOrders"`
	Alerts      []string       `json:"alerts"`
}

// parseMonth validates ?month=YYYY-MM, defaulting to the current billing month in US Pacific.
func (h *Handler) parseMonth(raw string) (string, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return BillingMonth(h.now()), true
	}
	if _, err := time.Parse("2006-01", raw); err != nil {
		return "", false
	}
	return raw, true
}

func (h *Handler) summary(w http.ResponseWriter, r *http.Request) {
	month, ok := h.parseMonth(r.URL.Query().Get("month"))
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "month must be YYYY-MM")
		return
	}
	sum, err := h.buildSummary(r, month)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "maps_billing_unavailable", err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, sum)
}

func (h *Handler) buildSummary(r *http.Request, month string) (Summary, error) {
	ctx := r.Context()
	settings := DefaultSettings()
	if h.cache != nil && h.cache.GetJSON(ctx, cache.MapsBillingSettings(), &settings) {
		// served from Valkey
	} else if s, err := h.repo.LoadSettings(ctx); err == nil {
		settings = s
		if h.cache != nil {
			h.cache.SetJSON(ctx, cache.MapsBillingSettings(), settings, cache.TTLMapsBilling)
		}
	} else {
		return Summary{}, err
	}
	pricing, err := h.repo.ListPricing(ctx)
	if err != nil {
		return Summary{}, err
	}
	buckets, err := h.repo.UsageBuckets(ctx, month)
	if err != nil {
		return Summary{}, err
	}
	features, err := h.repo.FeatureUsage(ctx, month)
	if err != nil {
		return Summary{}, err
	}
	zones, err := h.repo.ZoneUsage(ctx, month, 20)
	if err != nil {
		return Summary{}, err
	}
	daily, err := h.repo.DailyUsage(ctx, month)
	if err != nil {
		return Summary{}, err
	}
	topOrders, err := h.repo.TopOrders(ctx, month, 20)
	if err != nil {
		return Summary{}, err
	}

	// Sum each SKU's outcomes across surfaces/zones.
	type agg struct {
		events, units, failed, cacheHits, external, fallbacks int64
	}
	bySku := map[string]*agg{}
	for _, b := range buckets {
		a := bySku[b.SkuKey]
		if a == nil {
			a = &agg{}
			bySku[b.SkuKey] = a
		}
		switch b.Outcome {
		case OutcomeBilled:
			a.events += b.Events
			a.units += b.Units
		case OutcomeFailedUnbilled:
			a.failed += b.Events
		case OutcomeCacheHit:
			a.cacheHits += b.Events
		case OutcomeExternalDeepLink:
			a.external += b.Events
		case OutcomeFallback:
			a.fallbacks += b.Events
		}
	}

	now := h.now()
	currentMonth := BillingMonth(now)
	factor := projectionFactor(now, month)
	resetAt := NextBillingMonthReset(now).Format(time.RFC3339)

	sum := Summary{
		Month:       month,
		PeriodLabel: "US Pacific (America/Los_Angeles) — free caps reset on the 1st at midnight PT (~12:30–13:30 IST)",
		ResetAt:     resetAt,
		Settings:    settings,
		Skus:        make([]SkuSummary, 0, len(pricing)),
		Features:    features,
		Zones:       zones,
		Daily:       daily,
		TopOrders:   topOrders,
		Alerts:      []string{},
	}
	var savedUSD float64
	// Tier-1 fallback reference price for one avoided call (₹0 events don't carry a SKU price).
	var referenceRequestUSD float64
	for _, p := range pricing {
		if p.SkuKey == SkuRoutesEssentialsIndia {
			referenceRequestUSD = p.Tier1USDPer1K / 1000.0
		}
	}
	for _, p := range pricing {
		a := bySku[p.SkuKey]
		if a == nil {
			a = &agg{}
		}
		cost := Price(p, settings, a.units)
		row := SkuSummary{
			SkuPricing: p, Events: a.events, BilledUnits: a.units, FailedEvents: a.failed,
			CacheHits: a.cacheHits, ExternalLinks: a.external, Fallbacks: a.fallbacks,
			Cost: cost, ProjectedUSD: roundUSD(cost.CostUSD * factor),
			ProjectedINR: round2(cost.CostINRWithGST * factor),
		}
		if p.FreeCap > 0 {
			row.FreeCapUsedPercent = math.Round((float64(a.units)/float64(p.FreeCap))*1000) / 10
		}
		switch {
		case p.FreeCap > 0 && a.units >= p.FreeCap:
			row.Alert = true
			row.AlertText = "Free cap exhausted — billable from the next call"
		case p.FreeCap > 0 && float64(a.units) >= float64(p.FreeCap)*0.75:
			row.Alert = true
			row.AlertText = "75%+ of the monthly free cap used"
		}
		// Enterprise on a two-wheeler fleet is the usual surprise: call it out explicitly.
		if p.SkuKey == SkuRoutesEnterpriseIndia || p.SkuKey == SkuRouteMatrixEnterpriseIndia {
			if a.units > 0 {
				row.Alert = true
				if row.AlertText == "" {
					row.AlertText = "Enterprise tier is being billed (TWO_WHEELER / tolls / large vehicle)"
				}
			}
		}
		if row.Alert && row.AlertText != "" {
			sum.Alerts = append(sum.Alerts, p.DisplayName+": "+row.AlertText)
		}
		if p.FreeCap > 0 && a.units > p.FreeCap {
			sum.Totals.FreeCapAlerts++
		}
		sum.Totals.AccruedUSD += cost.CostUSD
		sum.Totals.AccruedINR += cost.CostINRPreTax
		sum.Totals.AccruedINRGST += cost.CostINRWithGST
		sum.Totals.ProjectedUSD += row.ProjectedUSD
		sum.Totals.ProjectedINR += row.ProjectedINR
		sum.Totals.BillableEvents += a.events
		sum.Totals.BillableUnits += cost.BillableUnits
		sum.Totals.FailedEvents += a.failed
		sum.Totals.CacheHits += a.cacheHits
		sum.Totals.ExternalLinks += a.external
		savedUSD += float64(a.cacheHits+a.fallbacks+a.external) * referenceRequestUSD
		sum.Skus = append(sum.Skus, row)
	}
	sum.Totals.AccruedUSD = roundUSD(sum.Totals.AccruedUSD)
	sum.Totals.AccruedINR = round2(sum.Totals.AccruedINR)
	sum.Totals.AccruedINRGST = round2(sum.Totals.AccruedINRGST)
	sum.Totals.ProjectedUSD = roundUSD(sum.Totals.ProjectedUSD)
	sum.Totals.ProjectedINR = round2(sum.Totals.ProjectedINR)
	rate := settings.USDToINR
	if rate <= 0 {
		rate = DefaultSettings().USDToINR
	}
	sum.Totals.SavedINR = round2(savedUSD * rate)
	// Daily chart USD estimate: use the reference tier rate scaled to actual SKU tiers is not
	// stored per day; render daily units only and let the chart multiply by the blended rate.
	blendedUSDPerUnit := 0.0
	if sum.Totals.BillableUnits > 0 {
		blendedUSDPerUnit = sum.Totals.AccruedUSD / float64(sum.Totals.BillableUnits)
	}
	for i := range sum.Daily {
		sum.Daily[i].USD = roundUSD(float64(sum.Daily[i].Units) * blendedUSDPerUnit)
	}
	if settings.MonthlyBudgetAlertINR > 0 && sum.Totals.ProjectedINR >= settings.MonthlyBudgetAlertINR {
		sum.Alerts = append(sum.Alerts, fmt.Sprintf(
			"Projected month-end spend ₹%.0f is at or over the alert budget ₹%.0f",
			sum.Totals.ProjectedINR, settings.MonthlyBudgetAlertINR))
	}
	_ = currentMonth
	return sum, nil
}

// projectionFactor scales month-to-date cost to month end: full month for a closed/other month,
// otherwise days-in-month divided by elapsed days in the US Pacific billing calendar.
func projectionFactor(now time.Time, month string) float64 {
	local := now.In(Pacific)
	current := BillingMonth(now)
	if month != current {
		return 1
	}
	day := local.Day()
	secondsIntoDay := float64(local.Hour()*3600 + local.Minute()*60 + local.Second())
	elapsed := float64(day-1) + secondsIntoDay/86400.0
	if elapsed < 1 {
		elapsed = 1
	}
	daysInMonth := time.Date(local.Year(), local.Month()+1, 0, 0, 0, 0, 0, Pacific).Day()
	return float64(daysInMonth) / elapsed
}

type settingsRequest struct {
	USDToINR             *float64 `json:"usdToInrRate"`
	GSTPercent           *float64 `json:"gstPercent"`
	MonthlyBudgetAlertINR *float64 `json:"monthlyBudgetAlertInr"`
	HardCapEnabled       *bool    `json:"hardCapEnabled"`
	HardCapINR           *float64 `json:"hardCapInr"`
}

func (h *Handler) saveSettings(w http.ResponseWriter, r *http.Request) {
	var req settingsRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid settings body")
		return
	}
	settings, err := h.repo.LoadSettings(r.Context())
	if err != nil {
		settings = DefaultSettings()
	}
	if req.USDToINR != nil {
		if *req.USDToINR <= 0 || *req.USDToINR > 1000 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "usdToInrRate must be between 0 and 1000")
			return
		}
		settings.USDToINR = *req.USDToINR
	}
	if req.GSTPercent != nil {
		if *req.GSTPercent < 0 || *req.GSTPercent > 100 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "gstPercent must be between 0 and 100")
			return
		}
		settings.GSTPercent = *req.GSTPercent
	}
	if req.MonthlyBudgetAlertINR != nil {
		if *req.MonthlyBudgetAlertINR < 0 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "monthlyBudgetAlertInr must not be negative")
			return
		}
		settings.MonthlyBudgetAlertINR = *req.MonthlyBudgetAlertINR
	}
	if req.HardCapEnabled != nil {
		settings.HardCapEnabled = *req.HardCapEnabled
	}
	if req.HardCapINR != nil {
		if *req.HardCapINR < 0 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "hardCapInr must not be negative")
			return
		}
		settings.HardCapINR = *req.HardCapINR
	}
	if settings.HardCapEnabled && settings.HardCapINR <= 0 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a hard cap needs a positive hardCapInr")
		return
	}
	saved, err := h.repo.SaveSettings(r.Context(), settings, auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "settings_save_failed", err.Error())
		return
	}
	if h.cache != nil {
		h.cache.Del(r.Context(), cache.MapsBillingSettings())
		h.cache.DelPrefix(r.Context(), "faazio:v1:maps:billing:summary:")
	}
	httpx.JSON(w, http.StatusOK, saved)
}

func (h *Handler) updateSku(w http.ResponseWriter, r *http.Request) {
	skuKey := strings.TrimSpace(chi.URLParam(r, "skuKey"))
	var body struct {
		GoogleSkuID string `json:"googleSkuId"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid SKU body")
		return
	}
	if err := h.repo.UpdateSkuGoogleID(r.Context(), skuKey, body.GoogleSkuID); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "sku_update_failed", err.Error())
		return
	}
	if h.cache != nil {
		h.cache.Del(r.Context(), cache.MapsBillingPricing())
	}
	pricing, err := h.repo.ListPricing(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "maps_billing_unavailable", err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, pricing)
}

// exportCSV reconciles the month's audit log against the Google Cloud invoice.
func (h *Handler) exportCSV(w http.ResponseWriter, r *http.Request) {
	month, ok := h.parseMonth(r.URL.Query().Get("month"))
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "month must be YYYY-MM")
		return
	}
	rows, err := h.repo.ListEvents(r.Context(), month, 20000)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "maps_billing_unavailable", err.Error())
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition",
		fmt.Sprintf("attachment; filename=maps-usage-%s.csv", month))
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"billing_month", "sku_key", "event_type", "app_surface", "order_id",
		"rider_id", "zone_id", "billable_units", "outcome", "http_status_or_route_status",
		"is_two_wheeler_enterprise", "latency_ms", "created_at"})
	for _, e := range rows {
		_ = cw.Write([]string{e.BillingMonth, e.SKUKey, e.EventType, e.AppSurface, e.OrderID,
			e.RiderID, e.ZoneID, strconv.FormatInt(e.BillableUnits, 10), e.Outcome,
			e.HTTPStatus, strconv.FormatBool(e.IsTwoWheelerEnterprise),
			strconv.Itoa(e.LatencyMS), e.CreatedAt})
	}
	cw.Flush()
}

// clientSKUs are the only SKUs a client app may report. The server owns the price list; a client
// can never invent a sku_key or a dollar value.
var clientSKUs = map[string]bool{
	SkuNavRequestIndia:   true,
	SkuDynamicMapsIndia:  true,
	SkuGeocodingIndia:    true,
	SkuAutocompleteIndia: true,
	SkuExternalDeepLinkNav: true,
}

type beaconEvent struct {
	EventType     string `json:"eventType"`
	SKUKey        string `json:"skuKey"`
	AppSurface    string `json:"appSurface"`
	OrderID       string `json:"orderId"`
	BillableUnits int    `json:"billableUnits"`
	Destinations  int    `json:"destinations"`
	RouteStatus   string `json:"routeStatus"`
	LatencyMS     int    `json:"latencyMs"`
	OccurredAt    string `json:"occurredAt"`
}

type beaconRequest struct {
	Events []beaconEvent `json:"events"`
}

// beacon accepts a small batch of client-side Google Maps events (external deep-link taps, embedded
// Navigation SDK route callbacks, Dynamic Maps loads, mobile Places calls). Server-side calls use
// Tracker directly, never this endpoint.
func (h *Handler) beacon(w http.ResponseWriter, r *http.Request) {
	var req beaconRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid telemetry body")
		return
	}
	if len(req.Events) == 0 || len(req.Events) > 50 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "send between 1 and 50 events")
		return
	}
	userID := auth.UserID(r.Context())
	prepared := make([]Event, 0, len(req.Events))
	for _, ev := range req.Events {
		sku := strings.TrimSpace(ev.SKUKey)
		if !clientSKUs[sku] {
			httpx.Fail(w, http.StatusBadRequest, "unknown_sku", "unknown client SKU")
			return
		}
		eventType := strings.TrimSpace(ev.EventType)
		if eventType == "" || len(eventType) > 64 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "eventType is required")
			return
		}
		surface := strings.TrimSpace(ev.AppSurface)
		if surface != SurfaceCustomerApp && surface != SurfaceRiderApp {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "appSurface must be customer_app or rider_app")
			return
		}
		units := ev.BillableUnits
		if ev.Destinations > 0 {
			units = ev.Destinations
		}
		if units < 0 || units > 50 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "billableUnits out of bounds")
			return
		}
		if sku != SkuExternalDeepLinkNav && units == 0 {
			units = 1
		}
		orderID := strings.TrimSpace(ev.OrderID)
		if orderID != "" {
			ok, err := h.clientOrderOwned(r, userID, surface, orderID)
			if err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "ownership_check_failed", err.Error())
				return
			}
			if !ok {
				httpx.Fail(w, http.StatusForbidden, "not_order_owner", "order is not yours")
				return
			}
		}
		outcome := OutcomeBilled
		if sku == SkuExternalDeepLinkNav {
			outcome = OutcomeExternalDeepLink
			units = 0
		}
		if strings.EqualFold(ev.RouteStatus, "failed") {
			outcome = OutcomeFailedUnbilled
			units = 0
		}
		prepared = append(prepared, Event{
			SKUKey: sku, EventType: eventType, AppSurface: surface,
			OrderID: orderID, BillableUnits: int64(units), Outcome: outcome,
			HTTPStatus: ev.RouteStatus, LatencyMS: ev.LatencyMS,
		})
	}
	// All events are validated (including ownership) before any is recorded, so a rejected batch
	// records nothing.
	if h.tracker != nil {
		for _, event := range prepared {
			h.tracker.Record(r.Context(), event)
		}
	}
	httpx.JSON(w, http.StatusAccepted, map[string]any{"accepted": len(prepared)})
}

// clientOrderOwned validates order ownership server-side: customer_app beacons must own the
// checkout order; rider_app beacons must belong to the rider assigned to that delivery job.
func (h *Handler) clientOrderOwned(r *http.Request, userID, surface, orderID string) (bool, error) {
	if surface == SurfaceRiderApp {
		if h.repo == nil || h.repo.pool == nil {
			return true, nil
		}
		return h.repo.RiderAssignedToOrder(r.Context(), orderID, userID)
	}
	if h.ownership == nil {
		return true, nil
	}
	return h.ownership.OrderOwnedBy(r.Context(), orderID, userID)
}

// RiderAssignedToOrder reports whether the authenticated rider user is assigned the delivery job
// or one of its stops. Rider app beacons send either the delivery job id (dlv-…) or the checkout
// order id.
func (r *Repo) RiderAssignedToOrder(ctx context.Context, orderID, userID string) (bool, error) {
	if r == nil || r.pool == nil {
		return true, nil
	}
	var ok bool
	err := r.pool.QueryRow(ctx, `
		select exists (
		  select 1
		    from delivery.delivery_orders d
		    join delivery.delivery_boys b on b.rider_id = d.rider_id
		   where (d.order_id = $1 or d.customer_order_id = $1)
		     and b.user_id = $2)`, strings.TrimSpace(orderID), strings.TrimSpace(userID)).Scan(&ok)
	return ok, err
}

// DecodeEventList is shared by tests that post a JSON body to the beacon.
func DecodeEventList(body []byte) ([]beaconEvent, error) {
	var req beaconRequest
	if err := json.Unmarshal(body, &req); err != nil {
		return nil, err
	}
	return req.Events, nil
}

var errUnknownSKU = errors.New("mapsbilling: unknown sku")
