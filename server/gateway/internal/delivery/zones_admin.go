package delivery

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/geo"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/uber/h3-go/v4"
)

// AdminZone is the admin projection of one delivery.zones row. H3Cells is populated for the
// inspector and the z11+ map; the list response trims it at lower zooms.
type AdminZone struct {
	ZoneID                 string          `json:"zoneId"`
	ZoneCode               string          `json:"zoneCode"`
	ZoneName               string          `json:"zoneName"`
	DistrictCode           string          `json:"districtCode"`
	DistrictName           string          `json:"districtName"`
	StateCode              string          `json:"stateCode"`
	StateName              string          `json:"stateName"`
	Status                 string          `json:"status"`
	Resolution             int             `json:"resolution"`
	BoundaryVersion        int             `json:"boundaryVersion"`
	IsActive               bool            `json:"isActive"`
	VerticalFoodLive       bool            `json:"verticalFoodLive"`
	VerticalMartLive       bool            `json:"verticalMartLive"`
	VerticalPharmaLive     bool            `json:"verticalPharmaLive"`
	ZoneCashHeadID         string          `json:"zoneCashHeadId,omitempty"`
	ZoneCashHeadName       string          `json:"zoneCashHeadName,omitempty"`
	ZoneCashHeadPhone      string          `json:"zoneCashHeadPhone,omitempty"`
	ZoneCashHeadUPI        string          `json:"zoneCashHeadUpi,omitempty"`
	MaxCodCashPaisa        *int64          `json:"maxCodCashPaisa,omitempty"`
	SlotCapacity           *int            `json:"slotCapacity,omitempty"`
	PricingOverride        json.RawMessage `json:"pricingOverride,omitempty"`
	ManualSurgeAmountPaisa int             `json:"manualSurgeAmountPaisa"`
	ManualSurgeExpiresAt   string          `json:"manualSurgeExpiresAt,omitempty"`
	SpilloverEnabled       bool            `json:"spilloverEnabled"`
	SpilloverWaitSeconds   int             `json:"spilloverWaitSeconds"`
	NeighborZoneIDs        []string        `json:"neighborZoneIds"`
	SoftLaunchPhones       []string        `json:"softLaunchPhones"`
	CentroidLat            *float64        `json:"centroidLat,omitempty"`
	CentroidLng            *float64        `json:"centroidLng,omitempty"`
	AreaSqKm               *float64        `json:"areaSqKm,omitempty"`
	H3Cells                []string        `json:"h3Cells"`
	H3CellCount            int             `json:"h3CellCount"`
	/** Outer ring as [lat,lng] pairs — the map draws this without a second API call. */
	Polygon [][2]float64 `json:"polygon,omitempty"`
	/** Full multipolygon as [polygon][loop][lat,lng] — inner holes and islands kept. */
	MultiPolygon [][][][2]float64 `json:"multiPolygon,omitempty"`
	LiveOrders             int             `json:"liveOrders"`
	FreeRiders             int             `json:"freeRiders"`
	/** Rolling 60-minute orders placed in this zone (cancelled excluded) — the orders/hr rate. */
	OrdersPerHour int `json:"ordersPerHour"`
	/** Riders online in this zone (status ACTIVE). */
	RidersOnline int `json:"ridersOnline"`
	CreatedAt              string          `json:"createdAt"`
	UpdatedAt              string          `json:"updatedAt"`
}

type AdminZoneList struct {
	Zoom       int         `json:"zoom"`
	Mode       string      `json:"mode"`
	Zones      []AdminZone `json:"zones"`
	Aggregates []ZoneAgg   `json:"aggregates,omitempty"`
}

type ZoneAgg struct {
	DistrictCode string `json:"districtCode"`
	DistrictName string `json:"districtName"`
	StateCode    string `json:"stateCode"`
	ZoneCount    int    `json:"zoneCount"`
	LiveOrders   int    `json:"liveOrders"`
}

// adminZoneScope reads the district/state filter. A Super Admin sees every district and
// narrows with ?districtCode=&stateCode=; a District Admin is pinned to their own scope.
func (h *Handler) adminZoneScope(r *http.Request) (district, state string, all bool) {
	if auth.Role(r.Context()) == auth.RoleSuperAdmin {
		return strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("districtCode"))),
			strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("stateCode"))), true
	}
	return auth.DistrictCode(r.Context()), auth.StateCode(r.Context()), false
}

// parseZoneBBox parses the optional ?bbox=minLng,minLat,maxLng,maxLat viewport filter. An
// empty value means "no filter" (nil); a malformed value is an error, never silently ignored.
func parseZoneBBox(raw string) ([]float64, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, true
	}
	parts := strings.Split(raw, ",")
	if len(parts) != 4 {
		return nil, false
	}
	out := make([]float64, 0, 4)
	for _, p := range parts {
		v, err := strconv.ParseFloat(strings.TrimSpace(p), 64)
		if err != nil || math.IsNaN(v) {
			return nil, false
		}
		out = append(out, v)
	}
	if out[0] > out[2] || out[1] > out[3] {
		return nil, false
	}
	return out, true
}

// adminZones handles GET /admin/zones. The response is zoom-adaptive: z4–z8 returns district
// aggregates, z9–z11 returns zones with their outer polygon rings, z11+ returns raw H3 cells.
// ?bbox=minLng,minLat,maxLng,maxLat narrows the list to the zones overlapping the viewport.
func (h *Handler) adminZones(w http.ResponseWriter, r *http.Request) {
	district, state, all := h.adminZoneScope(r)
	zoom, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("zoom")))
	if zoom <= 0 {
		zoom = 7
	}
	vertical := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("vertical")))
	if all && auth.Role(r.Context()) != auth.RoleSuperAdmin {
		district, state = auth.DistrictCode(r.Context()), auth.StateCode(r.Context())
	}
	bbox, ok := parseZoneBBox(r.URL.Query().Get("bbox"))
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "bbox must be minLng,minLat,maxLng,maxLat")
		return
	}
	zones, err := h.repo.AdminZones(r.Context(), district, state, zoom, bbox)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	out := AdminZoneList{Zoom: zoom, Mode: "polygon", Zones: zones}
	if zoom <= 8 {
		out.Mode = "district"
		out.Aggregates = aggregateZones(zones)
		out.Zones = nil
	} else if zoom >= 12 {
		out.Mode = "cells"
	}
	if vertical == "FOOD" || vertical == "MART" || vertical == "PHARMA" {
		filtered := make([]AdminZone, 0, len(zones))
		for _, z := range zones {
			switch vertical {
			case "FOOD":
				if !z.VerticalFoodLive {
					continue
				}
			case "MART":
				if !z.VerticalMartLive {
					continue
				}
			case "PHARMA":
				if !z.VerticalPharmaLive {
					continue
				}
			}
			filtered = append(filtered, z)
		}
		out.Zones = filtered
	}
	httpx.JSON(w, http.StatusOK, out)
}

func aggregateZones(zones []AdminZone) []ZoneAgg {
	by := map[string]*ZoneAgg{}
	for _, z := range zones {
		key := z.DistrictCode
		agg := by[key]
		if agg == nil {
			agg = &ZoneAgg{DistrictCode: z.DistrictCode, DistrictName: z.DistrictName, StateCode: z.StateCode}
			by[key] = agg
		}
		agg.ZoneCount++
		agg.LiveOrders += z.LiveOrders
	}
	out := make([]ZoneAgg, 0, len(by))
	for _, a := range by {
		out = append(out, *a)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].DistrictCode < out[j].DistrictCode })
	return out
}

// adminZone handles GET /admin/zones/{zoneId}.
func (h *Handler) adminZone(w http.ResponseWriter, r *http.Request) {
	zone, err := h.repo.AdminZoneByID(r.Context(), chi.URLParam(r, "zoneId"))
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "zone not found")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !auth.CanActForDistrict(r.Context(), zone.DistrictCode, zone.StateCode) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "zone is outside your district")
		return
	}
	h.expireManualSurge(&zone)
	httpx.JSON(w, http.StatusOK, zone)
}

// auditZoneEvent writes one zone edit to admins.audit_logs under the delivery.zones entity (the
// shared auditEvent stamps every delivery row as delivery.delivery_boys, which made a zone row
// unreadable from the zone inspector's history). zoneID is the entity id the history reads back.
func (h *Handler) auditZoneEvent(ctx context.Context, action, zoneID string, before, after any) {
	if h.audit == nil {
		return
	}
	b, _ := json.Marshal(before)
	a, _ := json.Marshal(after)
	_ = h.audit.Audit(ctx, contracts.AuditEntry{
		ActorID:   auth.UserID(ctx),
		ActorRole: auth.Role(ctx),
		Action:    action,
		Entity:    "delivery.zones",
		EntityID:  zoneID,
		Before:    b,
		After:     a,
	})
}

// invalidateZoneCache drops every cached H3-cell -> zone lookup and zone snapshot after any
// zone write (create, boundary, split, merge, status, controls, auto-generate), so the next GPS
// fix or serviceability check re-reads the edited boundary instead of serving the old one.
func (h *Handler) invalidateZoneCache(ctx context.Context) {
	if h == nil || h.cache == nil || !h.cache.Enabled() {
		return
	}
	h.cache.DelPrefix(ctx, cache.DeliveryZoneLookupPrefix())
	h.cache.DelPrefix(ctx, cache.DeliveryZoneSnapshotPrefix())
	h.cache.DelPrefix(ctx, cache.DeliveryZonePricingPrefix())
}

func (h *Handler) expireManualSurge(zone *AdminZone) {
	if zone.ManualSurgeExpiresAt == "" {
		if zone.ManualSurgeAmountPaisa > 0 {
			zone.ManualSurgeAmountPaisa = 0
		}
		return
	}
	if t, err := time.Parse(time.RFC3339, zone.ManualSurgeExpiresAt); err == nil && !t.After(time.Now()) {
		zone.ManualSurgeAmountPaisa = 0
	}
}

type zoneCreateRequest struct {
	ZoneCode       string   `json:"zoneCode"`
	ZoneName       string   `json:"zoneName"`
	DistrictCode   string   `json:"districtCode"`
	StateCode      string   `json:"stateCode"`
	H3Cells        []string `json:"h3Cells"`
	CloneFromZone  string   `json:"cloneFromZoneId"`
	Resolution     int      `json:"resolution"`
	SoftLaunchOnly bool     `json:"softLaunchOnly"`
	Reason         string   `json:"reason"`
}

// adminCreateZone handles POST /admin/zones, including cloning fees, slot caps, surge caps and
// app switches from an existing zone template.
func (h *Handler) adminCreateZone(w http.ResponseWriter, r *http.Request) {
	var req zoneCreateRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid zone body")
		return
	}
	req.ZoneName = strings.TrimSpace(req.ZoneName)
	req.DistrictCode = strings.ToUpper(strings.TrimSpace(req.DistrictCode))
	req.StateCode = strings.ToUpper(strings.TrimSpace(req.StateCode))
	if len(req.ZoneName) < 2 || len(req.ZoneName) > 80 || req.DistrictCode == "" || len(req.StateCode) != 2 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "zoneName, districtCode and a 2-letter stateCode are required")
		return
	}
	if !auth.CanActForDistrict(r.Context(), req.DistrictCode, req.StateCode) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "district is outside your scope")
		return
	}
	if req.Resolution == 0 {
		req.Resolution = 7
	}
	if req.Resolution != 7 && req.Resolution != 8 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "resolution must be 7 or 8")
		return
	}
	if req.ZoneCode == "" {
		req.ZoneCode = "zn_" + shortID()
	}
	zone, err := h.repo.CreateZone(r.Context(), req)
	if errors.Is(err, ErrConflict) {
		httpx.Fail(w, http.StatusConflict, "duplicate_zone", "zone code or H3 cell already belongs to another zone")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditZoneEvent(r.Context(), "DELIVERY_ZONE_CREATE", zone.ZoneID, nil,
		map[string]any{"zoneCode": zone.ZoneCode, "districtCode": zone.DistrictCode, "cells": len(zone.H3Cells)})
	h.invalidateZoneCache(r.Context())
	httpx.JSON(w, http.StatusCreated, zone)
}

type boundaryUpdateRequest struct {
	Cells              []string `json:"cells"`
	H3Cells            []string `json:"h3Cells"`
	ExpectedVersion    int      `json:"expectedVersion"`
	AllowDisconnected  bool     `json:"allowDisconnected"`
	Reason             string   `json:"reason"`
}

// adminUpdateZoneBoundary handles PUT /admin/zones/{zoneId}/boundary. It is one transaction:
// optimistic version check, overlap check, BFS connected-island check, history append.
func (h *Handler) adminUpdateZoneBoundary(w http.ResponseWriter, r *http.Request) {
	zoneID := chi.URLParam(r, "zoneId")
	var req boundaryUpdateRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid boundary body")
		return
	}
	cells := req.Cells
	if len(cells) == 0 {
		cells = req.H3Cells
	}
	cells = normalizeCells(cells)
	if len(cells) == 0 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "boundary needs at least one H3 cell")
		return
	}
	zone, err := h.repo.AdminZoneByID(r.Context(), zoneID)
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "zone not found")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !auth.CanActForDistrict(r.Context(), zone.DistrictCode, zone.StateCode) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "zone is outside your district")
		return
	}
	if req.ExpectedVersion != 0 && req.ExpectedVersion != zone.BoundaryVersion {
		httpx.JSON(w, http.StatusConflict, httpx.Error{
			Error: "boundary changed since you opened it", Message: "boundary changed since you opened it",
			Code: "stale_version", Details: map[string]string{"currentVersion": strconv.Itoa(zone.BoundaryVersion)},
		})
		return
	}
	updated, err := h.repo.UpdateZoneBoundary(r.Context(), zone, cells, req.AllowDisconnected, req.Reason)
	if errors.Is(err, ErrConflict) {
		httpx.JSON(w, http.StatusConflict, httpx.Error{
			Error: "H3 cell already belongs to another zone", Message: "H3 cell already belongs to another zone",
			Code: "cell_conflict", Details: map[string]string{"zoneId": zone.ZoneID},
		})
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditZoneEvent(r.Context(), "DELIVERY_ZONE_BOUNDARY", zone.ZoneID,
		map[string]any{"version": zone.BoundaryVersion}, map[string]any{"version": updated.BoundaryVersion, "cells": len(updated.H3Cells)})
	h.invalidateZoneCache(r.Context())
	httpx.JSON(w, http.StatusOK, updated)
}

type zoneSplitRequest struct {
	ZoneID      string   `json:"zoneId"`
	Cells       []string `json:"cells"`
	ZoneName    string   `json:"zoneName"`
	ZoneCode    string   `json:"zoneCode"`
	Reason      string   `json:"reason"`
}

// adminSplitZone handles POST /admin/zones/{zoneId}/split.
func (h *Handler) adminSplitZone(w http.ResponseWriter, r *http.Request) {
	zoneID := chi.URLParam(r, "zoneId")
	var req zoneSplitRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid split body")
		return
	}
	req.Cells = normalizeCells(req.Cells)
	if len(req.Cells) == 0 || strings.TrimSpace(req.ZoneName) == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "cells and zoneName are required")
		return
	}
	zone, err := h.repo.AdminZoneByID(r.Context(), zoneID)
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "zone not found")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !auth.CanActForDistrict(r.Context(), zone.DistrictCode, zone.StateCode) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "zone is outside your district")
		return
	}
	created, source, err := h.repo.SplitZone(r.Context(), zone, req)
	if errors.Is(err, ErrConflict) {
		httpx.Fail(w, http.StatusConflict, "split_rejected", "cells must belong to the source zone and leave at least one cell")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.invalidateZoneCache(r.Context())
	httpx.JSON(w, http.StatusOK, map[string]any{"source": source, "zone": created})
}

type zoneMergeRequest struct {
	FromZoneID string `json:"fromZoneId"`
	ToZoneID   string `json:"toZoneId"`
	Reason     string `json:"reason"`
}

// adminMergeZones handles POST /admin/zones/merge. Both zones must be in the caller's scope and
// the source must be drained (no live order or booked shift).
func (h *Handler) adminMergeZones(w http.ResponseWriter, r *http.Request) {
	var req zoneMergeRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid merge body")
		return
	}
	from, err := h.repo.AdminZoneByID(r.Context(), req.FromZoneID)
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "source zone not found")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	to, err := h.repo.AdminZoneByID(r.Context(), req.ToZoneID)
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "target zone not found")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !auth.CanActForDistrict(r.Context(), from.DistrictCode, from.StateCode) ||
		!auth.CanActForDistrict(r.Context(), to.DistrictCode, to.StateCode) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "zone is outside your district")
		return
	}
	if from.ZoneID == to.ZoneID {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "source and target must differ")
		return
	}
	merged, err := h.repo.MergeZones(r.Context(), from, to, req.Reason)
	if errors.Is(err, ErrConflict) {
		httpx.Fail(w, http.StatusConflict, "merge_blocked", "source zone still has live orders or booked shifts")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.invalidateZoneCache(r.Context())
	httpx.JSON(w, http.StatusOK, merged)
}

// adminRollbackZone handles POST /admin/zones/{zoneId}/rollback/{version}.
func (h *Handler) adminRollbackZone(w http.ResponseWriter, r *http.Request) {
	zoneID := chi.URLParam(r, "zoneId")
	version, err := strconv.Atoi(chi.URLParam(r, "version"))
	if err != nil || version < 1 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "version must be a positive number")
		return
	}
	zone, err := h.repo.AdminZoneByID(r.Context(), zoneID)
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "zone not found")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !auth.CanActForDistrict(r.Context(), zone.DistrictCode, zone.StateCode) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "zone is outside your district")
		return
	}
	cells, err := h.repo.ZoneBoundaryVersion(r.Context(), zone.ZoneID, version)
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "version_not_found", "boundary version not found")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	updated, err := h.repo.UpdateZoneBoundary(r.Context(), zone, cells, false, fmt.Sprintf("Restore v%d", version))
	if errors.Is(err, ErrConflict) {
		httpx.Fail(w, http.StatusConflict, "rollback_conflict", "restored boundary overlaps another zone")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, updated)
}

type zoneStatusRequest struct {
	Status string `json:"status"`
	Reason string `json:"reason"`
}

// adminZonesStatus handles PATCH /admin/zones/{zoneId}/status with the Go-Live checklist and
// concrete blockers for delete/ARCHIVED.
func (h *Handler) adminZonesStatus(w http.ResponseWriter, r *http.Request) {
	zoneID := chi.URLParam(r, "zoneId")
	var req zoneStatusRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid status body")
		return
	}
	req.Status = strings.ToUpper(strings.TrimSpace(req.Status))
	switch req.Status {
	case "DRAFT", "SOFT_LAUNCH", "LIVE", "PAUSED", "ARCHIVED":
	default:
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "status must be DRAFT, SOFT_LAUNCH, LIVE, PAUSED or ARCHIVED")
		return
	}
	zone, err := h.repo.AdminZoneByID(r.Context(), zoneID)
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "zone not found")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !auth.CanActForDistrict(r.Context(), zone.DistrictCode, zone.StateCode) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "zone is outside your district")
		return
	}
	if req.Status == "LIVE" {
		blockers := []string{}
		if len(zone.H3Cells) == 0 {
			blockers = append(blockers, "add at least one H3 cell")
		}
		if strings.TrimSpace(zone.ZoneCashHeadName) == "" && strings.TrimSpace(zone.ZoneCashHeadID) == "" {
			blockers = append(blockers, "assign a Zone Cash Head")
		}
		if zone.PricingOverride == nil && !h.repo.DistrictPricingExists(r.Context(), zone.DistrictCode) {
			blockers = append(blockers, "attach pricing rules or inherit District defaults")
		}
		if len(blockers) > 0 {
			httpx.JSON(w, http.StatusConflict, httpx.Error{
				Error: "Go-Live checklist is incomplete", Message: "Go-Live checklist is incomplete",
				Code: "go_live_blocked", Details: map[string]string{"blockers": strings.Join(blockers, "; ")},
			})
			return
		}
	}
	if req.Status == "ARCHIVED" {
		blockers, err := h.repo.ZoneArchiveBlockers(r.Context(), zone.ZoneID)
		if err != nil {
			h.writeErr(w, err)
			return
		}
		if len(blockers) > 0 {
			httpx.JSON(w, http.StatusConflict, httpx.Error{
				Error: "Zone still has live work", Message: "Zone still has live work",
				Code: "archive_blocked", Details: map[string]string{"blockers": strings.Join(blockers, "; ")},
			})
			return
		}
	}
	updated, err := h.repo.SetZoneStatus(r.Context(), zone, req.Status, req.Reason)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditZoneEvent(r.Context(), "DELIVERY_ZONE_STATUS", zone.ZoneID, map[string]any{"status": zone.Status}, map[string]any{"status": req.Status})
	h.invalidateZoneCache(r.Context())
	httpx.JSON(w, http.StatusOK, updated)
}

type zoneControlsRequest struct {
	VerticalFoodLive       *bool   `json:"verticalFoodLive"`
	VerticalMartLive       *bool   `json:"verticalMartLive"`
	SlotCapacity           *int    `json:"slotCapacity"`
	VerticalPharmaLive     *bool   `json:"verticalPharmaLive"`
	ManualSurgeAmountPaisa *int    `json:"manualSurgeAmountPaisa"`
	AutoRevertMinutes      *int    `json:"autoRevertMinutes"`
	SpilloverEnabled       *bool   `json:"spilloverEnabled"`
	SpilloverWaitSeconds   *int    `json:"spilloverWaitSeconds"`
	ZoneCashHeadID         *string `json:"zoneCashHeadId"`
	ZoneCashHeadName       *string `json:"zoneCashHeadName"`
	ZoneCashHeadPhone      *string `json:"zoneCashHeadPhone"`
	ZoneCashHeadUPI        *string `json:"zoneCashHeadUpi"`
	MaxCodCashPaisa        *int64  `json:"maxCodCashPaisa"`
}

// adminZoneControls handles PATCH /admin/zones/{zoneId}/controls: independent app switches,
// manual surge with a mandatory auto-off timer, spillover, and the Zone Cash Head editor.
func (h *Handler) adminZoneControls(w http.ResponseWriter, r *http.Request) {
	zoneID := chi.URLParam(r, "zoneId")
	var req zoneControlsRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid controls body")
		return
	}
	zone, err := h.repo.AdminZoneByID(r.Context(), zoneID)
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "zone not found")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !auth.CanActForDistrict(r.Context(), zone.DistrictCode, zone.StateCode) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "zone is outside your district")
		return
	}
	if req.ManualSurgeAmountPaisa != nil && (*req.ManualSurgeAmountPaisa < 0 || *req.ManualSurgeAmountPaisa > 50000) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "manualSurgeAmountPaisa must be between 0 and 50000 (₹0–₹500)")
		return
	}
	if req.ManualSurgeAmountPaisa != nil && *req.ManualSurgeAmountPaisa > 0 {
		if req.AutoRevertMinutes == nil {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "autoRevertMinutes is required when manual surge is set")
			return
		}
		switch *req.AutoRevertMinutes {
		case 60, 120, 180, 1440:
		default:
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "autoRevertMinutes must be 60, 120, 180 or 1440 (midnight)")
			return
		}
	}
	if req.SpilloverWaitSeconds != nil && (*req.SpilloverWaitSeconds < 0 || *req.SpilloverWaitSeconds > 900) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "spilloverWaitSeconds must be between 0 and 900")
		return
	}
	if req.MaxCodCashPaisa != nil && *req.MaxCodCashPaisa < 0 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "maxCodCashPaisa cannot be negative")
		return
	}
	updated, err := h.repo.UpdateZoneControls(r.Context(), zone, req)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	// Surge and the app switches are zone levers, so they belong in the zone's history next to
	// the status and boundary edits (the inspector's Health & History tab reads them back).
	h.auditZoneEvent(r.Context(), "DELIVERY_ZONE_CONTROLS", zone.ZoneID,
		map[string]any{
			"verticalFoodLive": zone.VerticalFoodLive, "verticalMartLive": zone.VerticalMartLive,
			"verticalPharmaLive": zone.VerticalPharmaLive,
			"manualSurgeAmountPaisa": zone.ManualSurgeAmountPaisa,
			"manualSurgeExpiresAt":   zone.ManualSurgeExpiresAt,
			"spilloverEnabled":       zone.SpilloverEnabled,
		},
		map[string]any{
			"verticalFoodLive": updated.VerticalFoodLive, "verticalMartLive": updated.VerticalMartLive,
			"verticalPharmaLive": updated.VerticalPharmaLive,
			"manualSurgeAmountPaisa": updated.ManualSurgeAmountPaisa,
			"manualSurgeExpiresAt":   updated.ManualSurgeExpiresAt,
			"spilloverEnabled":       updated.SpilloverEnabled,
		})
	h.expireManualSurge(&updated)
	h.invalidateZoneCache(r.Context())
	httpx.JSON(w, http.StatusOK, updated)
}

// adminUnservedHotspots handles GET /admin/zones/unserved-hotspots?bbox=.
func (h *Handler) adminUnservedHotspots(w http.ResponseWriter, r *http.Request) {
	minLat, maxLat, minLng, maxLng := -90.0, 90.0, -180.0, 180.0
	if raw := strings.TrimSpace(r.URL.Query().Get("bbox")); raw != "" {
		parts := strings.Split(raw, ",")
		if len(parts) == 4 {
			for i, p := range parts {
				v, err := strconv.ParseFloat(strings.TrimSpace(p), 64)
				if err != nil {
					httpx.Fail(w, http.StatusBadRequest, "bad_request", "bbox must be minLng,minLat,maxLng,maxLat")
					return
				}
				switch i {
				case 0:
					minLng = v
				case 1:
					minLat = v
				case 2:
					maxLng = v
				case 3:
					maxLat = v
				}
			}
		}
	}
	rows, err := h.repo.UnservedHotspots(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		lat, lng, ok := geo.GeoCellCenter(row.H3Cell)
		if !ok {
			continue
		}
		if lat < minLat || lat > maxLat || lng < minLng || lng > maxLng {
			continue
		}
		out = append(out, map[string]any{
			"h3Cell": row.H3Cell, "hitCount": row.HitCount, "lastSeenAt": row.LastSeenAt,
			"latitude": lat, "longitude": lng,
		})
	}
	httpx.JSON(w, http.StatusOK, out)
}

func normalizeCells(cells []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(cells))
	for _, raw := range cells {
		cell := strings.TrimSpace(raw)
		if cell == "" || seen[cell] {
			continue
		}
		seen[cell] = true
		out = append(out, cell)
	}
	sort.Strings(out)
	return out
}

func validCells(cells []string) bool {
	for _, raw := range cells {
		var cell h3.Cell
		if err := cell.UnmarshalText([]byte(raw)); err != nil {
			return false
		}
	}
	return true
}

// connectedCells reports whether every cell is reachable from the first through 1-ring neighbours.
func connectedCells(cells []string) bool {
	if len(cells) <= 1 {
		return true
	}
	set := map[string]bool{}
	for _, c := range cells {
		set[c] = true
	}
	start := cells[0]
	seen := map[string]bool{start: true}
	queue := []string{start}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		var cell h3.Cell
		if err := cell.UnmarshalText([]byte(cur)); err != nil {
			return false
		}
		ring, err := h3.GridDisk(cell, 1)
		if err != nil {
			continue
		}
		for _, n := range ring {
			id := n.String()
			if set[id] && !seen[id] {
				seen[id] = true
				queue = append(queue, id)
			}
		}
	}
	return len(seen) == len(set)
}

func zoneCentroidArea(cells []string, resolution int) (lat, lng, area float64, ok bool) {
	if len(cells) == 0 {
		return 0, 0, 0, false
	}
	var sumLat, sumLng float64
	count := 0
	for _, raw := range cells {
		cLat, cLng, ok := geo.GeoCellCenter(raw)
		if !ok {
			continue
		}
		sumLat += cLat
		sumLng += cLng
		count++
	}
	if count == 0 {
		return 0, 0, 0, false
	}
	areaPerCell := 5.16
	if resolution == 8 {
		areaPerCell = 0.737
	}
	return sumLat / float64(count), sumLng / float64(count), math.Round(float64(len(cells))*areaPerCell*100) / 100, true
}

// applyZoneGeometry fills the zone's Polygon (the largest polygon's outer ring, kept for the
// existing wire contract) and its MultiPolygon (every polygon ring, inner holes and disjoint
// islands included) from the zone's H3 cells. A zone with no cells keeps both omitted, never
// an invented shape.
func applyZoneGeometry(z *AdminZone) {
	mp := geo.ZoneBoundaryMultiPolygon(z.H3Cells)
	if len(mp) == 0 {
		return
	}
	z.MultiPolygon = mp
	if len(mp[0]) > 0 {
		z.Polygon = mp[0][0]
	}
}

// zoneIntersectsBBox reports whether a zone's real H3 multipolygon overlaps the requested
// bbox [minLng, minLat, maxLng, maxLat]. A zone with no polygon yet falls back to its own
// stored centroid (z.centroid_lat/lng); a zone with neither is kept rather than silently
// dropped from the console.
func zoneIntersectsBBox(z *AdminZone, mp [][][][2]float64, bbox []float64) bool {
	minLatZ, maxLatZ, minLngZ, maxLngZ, ok := geo.MultiPolygonBounds(mp)
	if !ok {
		if z.CentroidLat == nil || z.CentroidLng == nil {
			return true
		}
		minLatZ, maxLatZ = *z.CentroidLat, *z.CentroidLat
		minLngZ, maxLngZ = *z.CentroidLng, *z.CentroidLng
	}
	return maxLatZ >= bbox[1] && minLatZ <= bbox[3] &&
		maxLngZ >= bbox[0] && minLngZ <= bbox[2]
}

// ------------------------------------------------------------------ repo methods

const zoneColumns = `z.zone_id, z.zone_code, z.zone_name, z.district_code, dm.district_name,
	z.state_code::text, coalesce(s.name, ''), z.status, z.resolution, z.boundary_version,
	z.is_active, z.vertical_food_live, z.vertical_mart_live, z.vertical_pharma_live,
	coalesce(z.zone_cash_head_id, ''), coalesce(z.zone_cash_head_name, ''),
	coalesce(z.zone_cash_head_phone, ''), coalesce(z.zone_cash_head_upi, ''),
	z.max_cod_cash_paisa,
	z.slot_capacity,
	z.pricing_override_json,
	case when z.manual_surge_expires_at is not null and z.manual_surge_expires_at <= now()
	     then 0 else z.manual_surge_amount_paisa end,
	z.manual_surge_expires_at, z.spillover_enabled, z.spillover_wait_seconds,
	z.neighbor_zone_ids, z.soft_launch_phones,
	coalesce(z.centroid_lat, dm.latitude) as centroid_lat,
	coalesce(z.centroid_lng, dm.longitude) as centroid_lng,
	z.area_sq_km, z.created_at, z.updated_at`

// scanAdminZoneFields scans the zoneColumns projection (plus any trailing extra columns the
// caller selected) into z and formats the timestamps and optional pricing JSON. The detail read
// and the batched list read share it so both select exactly the same zone shape.
func scanAdminZoneFields(z *AdminZone, scan func(...any) error, extra ...any) error {
	var surgeAt *time.Time
	var pricing []byte
	var createdAt, updatedAt time.Time
	dest := []any{
		&z.ZoneID, &z.ZoneCode, &z.ZoneName, &z.DistrictCode, &z.DistrictName,
		&z.StateCode, &z.StateName, &z.Status, &z.Resolution, &z.BoundaryVersion,
		&z.IsActive, &z.VerticalFoodLive, &z.VerticalMartLive, &z.VerticalPharmaLive,
		&z.ZoneCashHeadID, &z.ZoneCashHeadName, &z.ZoneCashHeadPhone, &z.ZoneCashHeadUPI,
		&z.MaxCodCashPaisa, &z.SlotCapacity,
		&pricing, &z.ManualSurgeAmountPaisa, &surgeAt, &z.SpilloverEnabled, &z.SpilloverWaitSeconds,
		&z.NeighborZoneIDs, &z.SoftLaunchPhones, &z.CentroidLat, &z.CentroidLng,
		&z.AreaSqKm, &createdAt, &updatedAt,
	}
	dest = append(dest, extra...)
	if err := scan(dest...); err != nil {
		return err
	}
	if len(pricing) > 0 {
		z.PricingOverride = json.RawMessage(pricing)
	}
	if surgeAt != nil {
		z.ManualSurgeExpiresAt = surgeAt.UTC().Format(time.RFC3339)
	}
	if !createdAt.IsZero() {
		z.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	}
	if !updatedAt.IsZero() {
		z.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	}
	return nil
}

func scanAdminZone(row pgx.Row) (AdminZone, error) {
	var z AdminZone
	if err := scanAdminZoneFields(&z, row.Scan); err != nil {
		return AdminZone{}, err
	}
	return z, nil
}

// scanAdminZoneList scans one list row: the zoneColumns shape plus the zone's cell count from
// delivery.zone_h3_cells and its legacy h3_cells array cardinality (the pre-0246 fallback).
func scanAdminZoneList(row pgx.Row) (AdminZone, int, int, error) {
	var z AdminZone
	var cellCount, legacyCount int
	if err := scanAdminZoneFields(&z, row.Scan, &cellCount, &legacyCount); err != nil {
		return AdminZone{}, 0, 0, err
	}
	return z, cellCount, legacyCount, nil
}

func (r *Repo) loadZoneCells(ctx context.Context, zoneID string, fallback []string) []string {
	if r.pool == nil {
		return fallback
	}
	rows, err := r.pool.Query(ctx,
		`select h3_cell from delivery.zone_h3_cells where zone_id = $1 order by h3_cell`, zoneID)
	if err != nil {
		return fallback
	}
	defer rows.Close()
	out := make([]string, 0)
	for rows.Next() {
		var cell string
		if rows.Scan(&cell) == nil {
			out = append(out, cell)
		}
	}
	if len(out) == 0 {
		return fallback
	}
	return out
}

// AdminZones lists the zones in scope. bbox, when non-nil ([minLng, minLat, maxLng, maxLat]),
// keeps only the zones whose real H3 geometry overlaps the operator's viewport, so panning a
// large console stays fast.
//
// The list runs a fixed number of set-based queries instead of one round trip per zone (the
// 1,540 sequential queries the old loop paid across 308 zones): the zones + cell counts in one
// query, the three counter sets grouped by zone_id, and — only when the response needs
// geometry (a bbox filter or zoom >= 9) — the zones' H3 cells in one grouped query. The
// default z7 district aggregate never reads the 169,944 zone_h3_cells rows.
func (r *Repo) AdminZones(ctx context.Context, district, state string, zoom int, bbox []float64) ([]AdminZone, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		select `+zoneColumns+`,
		       (select count(*) from delivery.zone_h3_cells c where c.zone_id = z.zone_id),
		       coalesce(cardinality(z.h3_cells), 0)
		  from delivery.zones z
		  join admins.district_master dm on dm.district_code = z.district_code
		  left join admins.states s on s.state_code = z.state_code
		 where ($1 = '' or z.district_code = $1)
		   and ($2 = '' or upper(z.state_code::text) = upper($2))
		 order by z.zone_name, z.zone_code
		 limit 500`, district, state)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	zones := make([]AdminZone, 0)
	for rows.Next() {
		z, cellCount, legacyCount, err := scanAdminZoneList(rows)
		if err != nil {
			return nil, err
		}
		if cellCount == 0 && legacyCount > 0 {
			slog.Warn("delivery: zone has legacy h3_cells but no delivery.zone_h3_cells rows",
				"zoneId", z.ZoneID, "legacyCells", legacyCount)
		}
		if cellCount == 0 {
			cellCount = legacyCount
		}
		z.H3CellCount = cellCount
		zones = append(zones, z)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(zones) == 0 {
		return zones, nil
	}

	zoneIDs := make([]string, 0, len(zones))
	for i := range zones {
		zoneIDs = append(zoneIDs, zones[i].ZoneID)
	}
	liveOrders, err := r.zoneListLiveOrders(ctx, zoneIDs)
	if err != nil {
		return nil, err
	}
	freeRiders, ridersOnline, err := r.zoneListRiderCounts(ctx, zoneIDs)
	if err != nil {
		return nil, err
	}
	ordersPerHour, err := r.zoneListOrdersPerHour(ctx, zoneIDs)
	if err != nil {
		return nil, err
	}

	needGeometry := len(bbox) == 4 || zoom >= 9
	var cellsByZone map[string][]string
	if needGeometry {
		cellsByZone, err = r.zoneCellsByZone(ctx, zoneIDs)
		if err != nil {
			return nil, err
		}
	}

	out := make([]AdminZone, 0, len(zones))
	for _, z := range zones {
		z.LiveOrders = liveOrders[z.ZoneID]
		z.FreeRiders = freeRiders[z.ZoneID]
		z.RidersOnline = ridersOnline[z.ZoneID]
		z.OrdersPerHour = ordersPerHour[z.ZoneID]
		if needGeometry {
			cells := cellsByZone[z.ZoneID]
			// The full multipolygon is computed once per zone and reused for both the
			// bbox filter and the response.
			mp := geo.ZoneBoundaryMultiPolygon(cells)
			if len(bbox) == 4 && !zoneIntersectsBBox(&z, mp, bbox) {
				continue
			}
			if zoom >= 9 && len(mp) > 0 {
				z.MultiPolygon = mp
				if len(mp[0]) > 0 {
					z.Polygon = mp[0][0]
				}
			}
			if zoom >= 9 {
				z.H3Cells = cells
			}
		}
		if zoom <= 8 {
			z.H3Cells = nil
		}
		out = append(out, z)
	}
	return out, nil
}

// zoneListLiveOrders returns each listed zone's live delivery job count in one grouped query
// over delivery.delivery_orders (indexed by zone_id), replacing the per-zone round trip.
func (r *Repo) zoneListLiveOrders(ctx context.Context, zoneIDs []string) (map[string]int, error) {
	out := make(map[string]int, len(zoneIDs))
	rows, err := r.pool.Query(ctx, `
		select d.zone_id, count(*)
		  from delivery.delivery_orders d
		 where d.zone_id = any($1)
		   and `+openJobFilter+`
		 group by d.zone_id`, zoneIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var zoneID string
		var n int
		if err := rows.Scan(&zoneID, &n); err != nil {
			return nil, err
		}
		out[zoneID] = n
	}
	return out, rows.Err()
}

// zoneListRiderCounts returns each listed zone's free and ACTIVE rider counts in one grouped
// query over delivery.delivery_boys (indexed by zone_id), replacing two per-zone round trips.
func (r *Repo) zoneListRiderCounts(ctx context.Context, zoneIDs []string) (free, online map[string]int, err error) {
	free = make(map[string]int, len(zoneIDs))
	online = make(map[string]int, len(zoneIDs))
	rows, err := r.pool.Query(ctx, `
		select b.zone_id,
		       count(*) filter (where b.is_available and b.current_load = 0),
		       count(*)
		  from delivery.delivery_boys b
		 where b.zone_id = any($1) and b.status = 'ACTIVE'
		 group by b.zone_id`, zoneIDs)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var zoneID string
		var freeCount, onlineCount int
		if err := rows.Scan(&zoneID, &freeCount, &onlineCount); err != nil {
			return nil, nil, err
		}
		free[zoneID] = freeCount
		online[zoneID] = onlineCount
	}
	return free, online, rows.Err()
}

// zoneListOrdersPerHour returns each listed zone's rolling 60-minute order rate in one
// set-based query. The zone scope matches zoneOrdersCTE: an order whose priced H3 cell belongs
// to the zone (delivery.zone_h3_cells, primary key h3_cell) or whose delivery job is stamped
// with the zone, deduplicated per zone by the union. Cancelled orders are excluded and only
// orders placed inside the window are scanned (checkout.orders placed_at index).
func (r *Repo) zoneListOrdersPerHour(ctx context.Context, zoneIDs []string) (map[string]int, error) {
	out := make(map[string]int, len(zoneIDs))
	since := time.Now().UTC().Add(-time.Duration(zoneOrdersPerHourWindowMinutes) * time.Minute)
	rows, err := r.pool.Query(ctx, `
		with recent_orders as (
		  select co.order_id, co.delivery_zone_id
		    from checkout.orders co
		   where co.placed_at >= $2::timestamptz
		     and co.status::text <> 'Cancelled'
		),
		zone_orders as (
		  select c.zone_id, r.order_id
		    from recent_orders r
		    join delivery.zone_h3_cells c on c.h3_cell = r.delivery_zone_id
		   where c.zone_id = any($1)
		  union
		  select d.zone_id, r.order_id
		    from recent_orders r
		    join delivery.delivery_orders d on d.customer_order_id = r.order_id
		   where d.zone_id = any($1)
		)
		select zone_id, count(*) from zone_orders group by zone_id`, zoneIDs, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var zoneID string
		var n int
		if err := rows.Scan(&zoneID, &n); err != nil {
			return nil, err
		}
		out[zoneID] = n
	}
	return out, rows.Err()
}

// zoneCellsByZone loads the H3 cells of every listed zone in one grouped query. Only called
// when the list needs geometry (a bbox filter or zoom >= 9). A zone with no cell rows falls
// back to the pre-0246 h3_cells array, fetched for those zones only — never the whole array
// for every zone.
func (r *Repo) zoneCellsByZone(ctx context.Context, zoneIDs []string) (map[string][]string, error) {
	out := make(map[string][]string, len(zoneIDs))
	rows, err := r.pool.Query(ctx, `
		select zone_id, array_agg(h3_cell order by h3_cell)
		  from delivery.zone_h3_cells
		 where zone_id = any($1)
		 group by zone_id`, zoneIDs)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var zoneID string
		var cells []string
		if err := rows.Scan(&zoneID, &cells); err != nil {
			rows.Close()
			return nil, err
		}
		out[zoneID] = cells
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	legacy, err := r.pool.Query(ctx, `
		select z.zone_id, z.h3_cells
		  from delivery.zones z
		 where z.zone_id = any($1)
		   and coalesce(cardinality(z.h3_cells), 0) > 0
		   and not exists (
		     select 1 from delivery.zone_h3_cells c where c.zone_id = z.zone_id)`, zoneIDs)
	if err != nil {
		return nil, err
	}
	defer legacy.Close()
	for legacy.Next() {
		var zoneID string
		var cells []string
		if err := legacy.Scan(&zoneID, &cells); err != nil {
			return nil, err
		}
		out[zoneID] = cells
	}
	return out, legacy.Err()
}

func (r *Repo) loadZoneArray(ctx context.Context, zoneID string) []string {
	var cells []string
	_ = r.pool.QueryRow(ctx, `select h3_cells from delivery.zones where zone_id = $1`, zoneID).Scan(&cells)
	return cells
}

// legacyZoneArray reads the pre-0246 h3_cells array on delivery.zones, which is the fallback for a
// zone whose delivery.zone_h3_cells rows are missing. It logs when the array still carries cells
// while the cell table has none, so dual-source drift is visible instead of silently papered over.
//
// TODO(0247): once delivery.zone_h3_cells is confirmed authoritative in every environment (and
// UpdateZoneBoundary stops dual-writing the array), drop this fallback.
func (r *Repo) legacyZoneArray(ctx context.Context, zoneID string) []string {
	cells := r.loadZoneArray(ctx, zoneID)
	if len(cells) > 0 {
		slog.Warn("delivery: zone has legacy h3_cells but no delivery.zone_h3_cells rows",
			"zoneId", zoneID, "legacyCells", len(cells))
	}
	return cells
}

func (r *Repo) AdminZoneByID(ctx context.Context, zoneID string) (AdminZone, error) {
	if err := r.ready(); err != nil {
		return AdminZone{}, err
	}
	z, err := scanAdminZone(r.pool.QueryRow(ctx, `
		select `+zoneColumns+`
		  from delivery.zones z
		  join admins.district_master dm on dm.district_code = z.district_code
		  left join admins.states s on s.state_code = z.state_code
		 where z.zone_id = $1 or z.zone_code = $1
		 limit 1`, zoneID))
	if errors.Is(err, pgx.ErrNoRows) {
		return AdminZone{}, ErrNotFound
	}
	if err != nil {
		return AdminZone{}, err
	}
	z.H3Cells = r.loadZoneCells(ctx, z.ZoneID, nil)
	if len(z.H3Cells) == 0 {
		z.H3Cells = r.legacyZoneArray(ctx, z.ZoneID)
	}
	z.H3CellCount = len(z.H3Cells)
	applyZoneGeometry(&z)
	z.LiveOrders, _ = r.zoneLiveOrders(ctx, z.ZoneID)
	z.FreeRiders = r.zoneFreeRiders(ctx, z.ZoneID)
	ordersPerHour, err := r.zoneOrdersPerHour(ctx, z.ZoneID)
	if err != nil {
		return AdminZone{}, err
	}
	z.OrdersPerHour = ordersPerHour
	z.RidersOnline = r.zoneOnlineRiders(ctx, z.ZoneID)
	return z, nil
}

func (r *Repo) zoneLiveOrders(ctx context.Context, zoneID string) (int, error) {
	if r.pool == nil || zoneID == "" {
		return 0, nil
	}
	var n int
	// `not in ('DELIVERED', …)` cannot be cast to delivery_order_status (the enum has no
	// DELIVERED value), so the count silently read 0; the closing values are the ones to drop.
	err := r.pool.QueryRow(ctx, `
		select count(*) from delivery.delivery_orders d
		 where d.zone_id = $1 and `+openJobFilter, zoneID).Scan(&n)
	return n, err
}

func (r *Repo) zoneFreeRiders(ctx context.Context, zoneID string) int {
	if r.pool == nil || zoneID == "" {
		return 0
	}
	var n int
	_ = r.pool.QueryRow(ctx, `
		select count(*) from delivery.delivery_boys
		 where zone_id = $1 and status = 'ACTIVE' and is_available and current_load = 0`, zoneID).Scan(&n)
	return n
}

// zoneOnlineRiders is every ACTIVE rider parked in the zone, free or carrying a job — the
// "online" half of the free / online pair the map tooltip shows next to the free count.
func (r *Repo) zoneOnlineRiders(ctx context.Context, zoneID string) int {
	if r.pool == nil || zoneID == "" {
		return 0
	}
	var n int
	_ = r.pool.QueryRow(ctx, `
		select count(*) from delivery.delivery_boys
		 where zone_id = $1 and status = 'ACTIVE'`, zoneID).Scan(&n)
	return n
}

func (r *Repo) DistrictPricingExists(ctx context.Context, districtCode string) bool {
	if r.pool == nil {
		return false
	}
	var ok bool
	_ = r.pool.QueryRow(ctx, `
		select exists (select 1 from delivery.payout_settings where district_code = $1)`,
		districtCode).Scan(&ok)
	return ok
}

func (r *Repo) CreateZone(ctx context.Context, req zoneCreateRequest) (AdminZone, error) {
	if err := r.ready(); err != nil {
		return AdminZone{}, err
	}
	cells := normalizeCells(req.H3Cells)
	if len(cells) > 0 && !validCells(cells) {
		return AdminZone{}, fmt.Errorf("%w: invalid H3 cell", ErrConflict)
	}
	zoneID := req.ZoneCode
	if zoneID == "" {
		zoneID = "zn_" + shortID()
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return AdminZone{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// A clone copies fee/surge/slot/app settings; the caller supplies the new name and code.
	_, err = tx.Exec(ctx, `
		insert into delivery.zones
		  (zone_id, zone_code, zone_name, district_code, state_code, h3_cells, is_active,
		   status, resolution, boundary_version, pricing_override_json,
		   spillover_enabled, spillover_wait_seconds, vertical_food_live,
		   vertical_mart_live, vertical_pharma_live, soft_launch_phones)
		select $1, $2, $3, $4, $5, $6, false, $7, $8, 1,
		       case when $9 <> '' and t.zone_id is not null then t.pricing_override_json else null end,
		       case when $9 <> '' and t.zone_id is not null then t.spillover_enabled else false end,
		       case when $9 <> '' and t.zone_id is not null then t.spillover_wait_seconds else 90 end,
		       case when $9 <> '' and t.zone_id is not null then t.vertical_food_live else true end,
		       case when $9 <> '' and t.zone_id is not null then t.vertical_mart_live else true end,
		       case when $9 <> '' and t.zone_id is not null then t.vertical_pharma_live else true end,
		       case when $9 <> '' and t.zone_id is not null then t.soft_launch_phones else '{}'::text[] end
		  from (select 1) one
		  left join delivery.zones t on t.zone_id = $9
		 limit 1`,
		zoneID, req.ZoneCode, req.ZoneName, req.DistrictCode, req.StateCode, cells,
		zoneStatus(req.SoftLaunchOnly), req.Resolution, req.CloneFromZone)
	if err != nil {
		return AdminZone{}, fmt.Errorf("%w: %v", ErrConflict, err)
	}
	for _, cell := range cells {
		if _, err := tx.Exec(ctx, `
			insert into delivery.zone_h3_cells (h3_cell, zone_id, resolution, assigned_by)
			values ($1, $2, $3, $4)`, cell, zoneID, req.Resolution, "admin"); err != nil {
			return AdminZone{}, ErrConflict
		}
	}
	if len(cells) > 0 {
		lat, lng, area, ok := zoneCentroidArea(cells, req.Resolution)
		if ok {
			_, _ = tx.Exec(ctx, `update delivery.zones set centroid_lat=$2, centroid_lng=$3, area_sq_km=$4 where zone_id=$1`,
				zoneID, lat, lng, area)
		}
	}
	_, _ = tx.Exec(ctx, `
		insert into delivery.zone_boundary_history
		  (history_id, zone_id, boundary_version, h3_cells, changed_by, reason)
		values ($1, $2, 1, $3, $4, $5)`,
		"zbh_"+zoneID+"_1", zoneID, cells, "admin", req.Reason)
	if err := tx.Commit(ctx); err != nil {
		return AdminZone{}, err
	}
	return r.AdminZoneByID(ctx, zoneID)
}

func zoneStatus(soft bool) string {
	if soft {
		return "SOFT_LAUNCH"
	}
	return "DRAFT"
}

func (r *Repo) UpdateZoneBoundary(ctx context.Context, zone AdminZone, cells []string, allowDisconnected bool, reason string) (AdminZone, error) {
	if err := r.ready(); err != nil {
		return AdminZone{}, err
	}
	if !validCells(cells) {
		return AdminZone{}, ErrConflict
	}
	if !allowDisconnected && !connectedCells(cells) {
		return AdminZone{}, fmt.Errorf("%w: disconnected cells", ErrConflict)
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return AdminZone{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Overlap check: any cell already owned by another zone is a 409.
	var conflictCell, owningZone string
	err = tx.QueryRow(ctx, `
		select h3_cell, zone_id from delivery.zone_h3_cells
		 where h3_cell = any($1) and zone_id <> $2
		 order by h3_cell limit 1`, cells, zone.ZoneID).Scan(&conflictCell, &owningZone)
	if err == nil {
		return AdminZone{}, fmt.Errorf("%w: %s owned by %s", ErrConflict, conflictCell, owningZone)
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return AdminZone{}, err
	}

	newVersion := zone.BoundaryVersion + 1
	lat, lng, area, ok := zoneCentroidArea(cells, zone.Resolution)
	_, err = tx.Exec(ctx, `
		update delivery.zones
		   set h3_cells = $2, boundary_version = $3, updated_at = now(),
		       centroid_lat = case when $4 then $5 else centroid_lat end,
		       centroid_lng = case when $4 then $6 else centroid_lng end,
		       area_sq_km = case when $4 then $7 else area_sq_km end
		 where zone_id = $1`, zone.ZoneID, cells, newVersion, ok, lat, lng, area)
	if err != nil {
		return AdminZone{}, err
	}
	if _, err := tx.Exec(ctx, `delete from delivery.zone_h3_cells where zone_id = $1`, zone.ZoneID); err != nil {
		return AdminZone{}, err
	}
	for _, cell := range cells {
		if _, err := tx.Exec(ctx, `
			insert into delivery.zone_h3_cells (h3_cell, zone_id, resolution, assigned_by)
			values ($1, $2, $3, $4)`, cell, zone.ZoneID, zone.Resolution, "admin"); err != nil {
			return AdminZone{}, ErrConflict
		}
	}
	_, _ = tx.Exec(ctx, `
		insert into delivery.zone_boundary_history
		  (history_id, zone_id, boundary_version, h3_cells, changed_by, reason)
		values ($1, $2, $3, $4, $5, $6)
		on conflict (zone_id, boundary_version) do nothing`,
		fmt.Sprintf("zbh_%s_%d", zone.ZoneID, newVersion), zone.ZoneID, newVersion, cells, "admin", reason)
	if err := tx.Commit(ctx); err != nil {
		return AdminZone{}, err
	}
	return r.AdminZoneByID(ctx, zone.ZoneID)
}

func (r *Repo) ZoneBoundaryVersion(ctx context.Context, zoneID string, version int) ([]string, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	var cells []string
	err := r.pool.QueryRow(ctx, `
		select h3_cells from delivery.zone_boundary_history
		 where zone_id = $1 and boundary_version = $2`, zoneID, version).Scan(&cells)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	return cells, err
}

func (r *Repo) SplitZone(ctx context.Context, zone AdminZone, req zoneSplitRequest) (AdminZone, AdminZone, error) {
	if err := r.ready(); err != nil {
		return AdminZone{}, AdminZone{}, err
	}
	selected := map[string]bool{}
	for _, c := range req.Cells {
		selected[c] = true
	}
	remaining := make([]string, 0)
	moved := make([]string, 0)
	for _, c := range zone.H3Cells {
		if selected[c] {
			moved = append(moved, c)
		} else {
			remaining = append(remaining, c)
		}
	}
	if len(moved) == 0 || len(remaining) == 0 {
		return AdminZone{}, AdminZone{}, ErrConflict
	}
	newCode := req.ZoneCode
	if newCode == "" {
		newCode = "zn_" + shortID()
	}
	created, err := r.CreateZone(ctx, zoneCreateRequest{
		ZoneCode: newCode, ZoneName: req.ZoneName, DistrictCode: zone.DistrictCode,
		StateCode: zone.StateCode, H3Cells: moved, Resolution: zone.Resolution,
		SoftLaunchOnly: true, Reason: req.Reason,
	})
	if err != nil {
		return AdminZone{}, AdminZone{}, err
	}
	source, err := r.UpdateZoneBoundary(ctx, zone, remaining, false, "Split: "+req.Reason)
	if err != nil {
		return AdminZone{}, AdminZone{}, err
	}
	return created, source, nil
}

func (r *Repo) MergeZones(ctx context.Context, from, to AdminZone, reason string) (AdminZone, error) {
	if err := r.ready(); err != nil {
		return AdminZone{}, err
	}
	blockers, err := r.ZoneArchiveBlockers(ctx, from.ZoneID)
	if err != nil {
		return AdminZone{}, err
	}
	if len(blockers) > 0 {
		return AdminZone{}, fmt.Errorf("%w: %s", ErrConflict, strings.Join(blockers, "; "))
	}
	cells := append([]string{}, to.H3Cells...)
	for _, c := range from.H3Cells {
		if !containsString(cells, c) {
			cells = append(cells, c)
		}
	}
	cells = normalizeCells(cells)
	merged, err := r.UpdateZoneBoundary(ctx, to, cells, false, "Merge from "+from.ZoneCode+": "+reason)
	if err != nil {
		return AdminZone{}, err
	}
	_, _ = r.pool.Exec(ctx, `update delivery.zones set status = 'ARCHIVED', is_active = false where zone_id = $1`, from.ZoneID)
	_, _ = r.pool.Exec(ctx, `delete from delivery.zone_h3_cells where zone_id = $1`, from.ZoneID)
	return merged, nil
}

func containsString(list []string, needle string) bool {
	for _, item := range list {
		if item == needle {
			return true
		}
	}
	return false
}

func (r *Repo) ZoneArchiveBlockers(ctx context.Context, zoneID string) ([]string, error) {
	if r.pool == nil {
		return nil, nil
	}
	blockers := []string{}
	var liveOrders, shifts int
	_ = r.pool.QueryRow(ctx, `
		select count(*) from delivery.delivery_orders d
		 where d.zone_id = $1 and `+openJobFilter, zoneID).Scan(&liveOrders)
	if liveOrders > 0 {
		blockers = append(blockers, fmt.Sprintf("%d live orders", liveOrders))
	}
	_ = r.pool.QueryRow(ctx, `
		select count(*) from delivery.rider_slot_bookings
		 where zone_id = $1 and status = 'BOOKED' and slot_date >= current_date`, zoneID).Scan(&shifts)
	if shifts > 0 {
		blockers = append(blockers, fmt.Sprintf("%d booked shifts", shifts))
	}
	var riders int
	_ = r.pool.QueryRow(ctx, `
		select count(*) from delivery.delivery_boys
		 where zone_id = $1 and status = 'ACTIVE'`, zoneID).Scan(&riders)
	if riders > 0 {
		blockers = append(blockers, fmt.Sprintf("%d active riders", riders))
	}
	return blockers, nil
}

func (r *Repo) SetZoneStatus(ctx context.Context, zone AdminZone, status, reason string) (AdminZone, error) {
	if err := r.ready(); err != nil {
		return AdminZone{}, err
	}
	_, err := r.pool.Exec(ctx, `
		update delivery.zones
		   set status = $2, is_active = ($2 in ('LIVE', 'SOFT_LAUNCH')), updated_at = now()
		 where zone_id = $1`, zone.ZoneID, status)
	if err != nil {
		return AdminZone{}, err
	}
	return r.AdminZoneByID(ctx, zone.ZoneID)
}

func (r *Repo) UpdateZoneControls(ctx context.Context, zone AdminZone, req zoneControlsRequest) (AdminZone, error) {
	if err := r.ready(); err != nil {
		return AdminZone{}, err
	}
	// Build the update dynamically so an omitted field keeps the stored value.
	sets := []string{"updated_at = now()"}
	args := []any{zone.ZoneID}
	add := func(col string, val any) {
		args = append(args, val)
		sets = append(sets, fmt.Sprintf("%s = $%d", col, len(args)))
	}
	if req.VerticalFoodLive != nil {
		add("vertical_food_live", *req.VerticalFoodLive)
	}
	if req.SlotCapacity != nil {
		if *req.SlotCapacity == 0 {
			add("slot_capacity", nil)
		} else if *req.SlotCapacity < 1 || *req.SlotCapacity > 500 {
			return AdminZone{}, fmt.Errorf("%w: slotCapacity must be 1..500 or 0 to clear", ErrConflict)
		} else {
			add("slot_capacity", *req.SlotCapacity)
		}
	}
	if req.VerticalMartLive != nil {
		add("vertical_mart_live", *req.VerticalMartLive)
	}
	if req.VerticalPharmaLive != nil {
		add("vertical_pharma_live", *req.VerticalPharmaLive)
	}
	if req.ManualSurgeAmountPaisa != nil {
		add("manual_surge_amount_paisa", *req.ManualSurgeAmountPaisa)
		if *req.ManualSurgeAmountPaisa > 0 && req.AutoRevertMinutes != nil {
			minutes := *req.AutoRevertMinutes
			expires := time.Now().Add(time.Duration(minutes) * time.Minute)
			add("manual_surge_expires_at", expires)
		} else if *req.ManualSurgeAmountPaisa == 0 {
			add("manual_surge_expires_at", nil)
		}
	}
	if req.SpilloverEnabled != nil {
		add("spillover_enabled", *req.SpilloverEnabled)
	}
	if req.SpilloverWaitSeconds != nil {
		add("spillover_wait_seconds", *req.SpilloverWaitSeconds)
	}
	if req.ZoneCashHeadID != nil {
		add("zone_cash_head_id", strings.TrimSpace(*req.ZoneCashHeadID))
	}
	if req.ZoneCashHeadName != nil {
		add("zone_cash_head_name", strings.TrimSpace(*req.ZoneCashHeadName))
	}
	if req.ZoneCashHeadPhone != nil {
		add("zone_cash_head_phone", strings.TrimSpace(*req.ZoneCashHeadPhone))
	}
	if req.ZoneCashHeadUPI != nil {
		add("zone_cash_head_upi", strings.TrimSpace(*req.ZoneCashHeadUPI))
	}
	if req.MaxCodCashPaisa != nil {
		add("max_cod_cash_paisa", *req.MaxCodCashPaisa)
	}
	_, err := r.pool.Exec(ctx,
		`update delivery.zones set `+strings.Join(sets, ", ")+` where zone_id = $1`, args...)
	if err != nil {
		return AdminZone{}, err
	}
	return r.AdminZoneByID(ctx, zone.ZoneID)
}

type UnservedHotspot struct {
	H3Cell     string
	HitCount   int
	LastSeenAt string
}

func (r *Repo) UnservedHotspots(ctx context.Context) ([]UnservedHotspot, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		select h3_cell, hit_count, last_seen_at
		  from delivery.unserved_h3_demand
		 order by hit_count desc, last_seen_at desc
		 limit 200`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]UnservedHotspot, 0)
	for rows.Next() {
		var h UnservedHotspot
		var seen time.Time
		if err := rows.Scan(&h.H3Cell, &h.HitCount, &seen); err != nil {
			return nil, err
		}
		h.LastSeenAt = seen.UTC().Format(time.RFC3339)
		out = append(out, h)
	}
	return out, rows.Err()
}

var _ = context.Background

// ------------------------------------------------------------------ H3 auto-generate

// ZoneAutoGenerateRequest is the optional body of the auto-generate endpoints: a boundary
// polygon (outer ring plus holes as [latitude, longitude] pairs) to polyfill, else the clean
// GridDisk patch around the district centroid; resolution 7 or 8 (0 keeps the target zone's
// own resolution) and the fallback disk radius k (0 defaults to 2 → 19 cells).
type ZoneAutoGenerateRequest struct {
	Polygon    *zonePolygonInput `json:"polygon"`
	Resolution int               `json:"resolution"`
	K          int               `json:"k"`
	Force      bool              `json:"force"`
}

type zonePolygonInput struct {
	OuterRing [][2]float64   `json:"outerRing"`
	Holes     [][][2]float64 `json:"holes"`
}

// ZoneAutoGenerateResult is one district's idempotent H3 fill: the target zone, how many
// cells were inserted and how many were skipped because another zone already owns the cell.
type ZoneAutoGenerateResult struct {
	DistrictCode     string `json:"districtCode"`
	ZoneID           string `json:"zoneId"`
	CellsCreated     int    `json:"cellsCreated"`
	SkippedConflicts int    `json:"skippedConflicts"`
	Resolution       int    `json:"resolution"`
}

// ZoneAutoGenerateFailure is one district the bulk fill could not complete: the district whose
// zone got no cells, and why (no centroid, a write error, a 10 s timeout). The batch keeps
// going past it, so the response tells the operator exactly which districts still need a
// manual polygon.
type ZoneAutoGenerateFailure struct {
	DistrictCode string `json:"districtCode"`
	Reason       string `json:"reason"`
}

// ZoneAutoGenerateAllResult is the one-click fill across every active district that still
// owns a zero-cell zone.
type ZoneAutoGenerateAllResult struct {
	DistrictsProcessed int                       `json:"districtsProcessed"`
	TotalCellsCreated  int                       `json:"totalCellsCreated"`
	SkippedConflicts   int                       `json:"skippedConflicts"`
	FailedCount        int                       `json:"failedCount"`
	FailedDistricts    []ZoneAutoGenerateFailure `json:"failedDistricts"`
}

// decodeZoneAutoGenerate reads the optional body and validates the options. An empty body
// is the default request (centroid fallback, zone resolution, k=2).
func decodeZoneAutoGenerate(r *http.Request) (ZoneAutoGenerateRequest, bool) {
	var req ZoneAutoGenerateRequest
	if err := httpx.Decode(r, &req); err != nil && !errors.Is(err, io.EOF) {
		return req, false
	}
	if req.Resolution != 0 && req.Resolution != 7 && req.Resolution != 8 {
		return req, false
	}
	if req.K < 0 || req.K > 3 {
		return req, false
	}
	if req.Polygon != nil && len(req.Polygon.OuterRing) < 3 {
		return req, false
	}
	return req, true
}

// adminAutoGenerateDistrictZones handles POST /admin/districts/{code}/zones/auto-generate:
// it fills the district's zero-cell zone from the optional boundary polygon, else the clean
// GridDisk patch around the district centroid. It never deletes a manually painted zone and
// never overwrites a zone that already has cells unless force is true.
func (h *Handler) adminAutoGenerateDistrictZones(w http.ResponseWriter, r *http.Request) {
	code := strings.ToUpper(strings.TrimSpace(chi.URLParam(r, "code")))
	if auth.Role(r.Context()) == auth.RoleDistrictAdmin &&
		!strings.EqualFold(auth.DistrictCode(r.Context()), code) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "district is outside your scope")
		return
	}
	req, ok := decodeZoneAutoGenerate(r)
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "bad_request",
			"resolution must be 7 or 8, k between 0 and 3, and polygon an outerRing of at least 3 points")
		return
	}
	res, err := h.repo.AutoGenerateDistrictZones(r.Context(), code, req)
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "district not found")
		return
	}
	if errors.Is(err, ErrConflict) {
		httpx.Fail(w, http.StatusConflict, "auto_generate_blocked",
			"the district has no centroid to generate from — pass a boundary polygon instead")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditZoneEvent(r.Context(), "DELIVERY_ZONE_AUTO_GENERATE", res.ZoneID, nil,
		map[string]any{"districtCode": res.DistrictCode, "cellsCreated": res.CellsCreated,
			"skippedConflicts": res.SkippedConflicts})
	httpx.JSON(w, http.StatusOK, res)
}

// adminAutoGenerateActiveZones handles POST /admin/zones/auto-generate-active: the one
// Super Admin click that fills every active, non-deleted district's zero-cell zone.
func (h *Handler) adminAutoGenerateActiveZones(w http.ResponseWriter, r *http.Request) {
	if auth.Role(r.Context()) != auth.RoleSuperAdmin {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "only a Super Admin can auto-generate every district")
		return
	}
	req, ok := decodeZoneAutoGenerate(r)
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "bad_request",
			"resolution must be 7 or 8, k between 0 and 3, and polygon an outerRing of at least 3 points")
		return
	}
	res, err := h.repo.AutoGenerateActiveZones(r.Context(), req)
	// The bulk audit is written even when the fill failed part-way: one district's error never
	// drops the DELIVERY_ZONE_AUTO_GENERATE_ALL row. The detached context keeps the write alive
	// when the client disconnects mid-run.
	h.auditEvent(context.WithoutCancel(r.Context()), "DELIVERY_ZONE_AUTO_GENERATE_ALL", "", nil,
		map[string]any{"districtsProcessed": res.DistrictsProcessed,
			"totalCellsCreated": res.TotalCellsCreated,
			"skippedConflicts":  res.SkippedConflicts,
			"failedCount":       res.FailedCount})
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, res)
}

// AutoGenerateDistrictZones is the idempotent H3 fill for one district: it finds the
// district's zero-cell zone (preferring the district-coded seed shell), converts the
// optional boundary polygon — else the district centroid GridDisk (k, default 2) — into
// cells, inserts only cells no other zone owns (ON CONFLICT (h3_cell) DO NOTHING) and
// mirrors the zone's owned cells back into delivery.zones.h3_cells for compatibility.
// delivery.zone_h3_cells stays the single source of truth. A zone that already has cells is
// never touched unless req.Force is set, and another zone's cells are never deleted.
// Returns ErrNotFound when the district has no active, non-deleted row and ErrConflict when
// the centroid fallback is needed but the district has no centroid.
func (r *Repo) AutoGenerateDistrictZones(ctx context.Context, districtCode string, req ZoneAutoGenerateRequest) (ZoneAutoGenerateResult, error) {
	res := ZoneAutoGenerateResult{DistrictCode: strings.ToUpper(strings.TrimSpace(districtCode))}
	if err := r.ready(); err != nil {
		return res, err
	}
	if res.DistrictCode == "" {
		return res, ErrNotFound
	}
	var stateCode string
	var lat, lng *float64
	err := r.pool.QueryRow(ctx, `
		select state_code::text, latitude, longitude
		  from admins.district_master
		 where district_code = $1 and deleted_at is null and is_active`, res.DistrictCode).
		Scan(&stateCode, &lat, &lng)
	if errors.Is(err, pgx.ErrNoRows) {
		return res, ErrNotFound
	}
	if err != nil {
		return res, err
	}

	var zoneID string
	var zoneResolution int
	zoneQuery := `
		select z.zone_id, z.resolution
		  from delivery.zones z
		 where z.district_code = $1`
	if !req.Force {
		zoneQuery += ` and not exists (
			select 1 from delivery.zone_h3_cells c where c.zone_id = z.zone_id)`
	}
	zoneQuery += ` order by (z.zone_code = $1) desc, z.created_at asc limit 1`
	err = r.pool.QueryRow(ctx, zoneQuery, res.DistrictCode).Scan(&zoneID, &zoneResolution)
	if errors.Is(err, pgx.ErrNoRows) {
		// Every zone already owns cells (or the district has no zone yet): nothing to fill.
		return res, nil
	}
	if err != nil {
		return res, err
	}
	res.ZoneID = zoneID
	res.Resolution = req.Resolution
	if res.Resolution == 0 {
		res.Resolution = zoneResolution
	}
	if res.Resolution != 7 && res.Resolution != 8 {
		res.Resolution = 7
	}

	var cells []string
	if req.Polygon != nil && len(req.Polygon.OuterRing) >= 3 {
		cells = geo.CellsForPolygon(req.Polygon.OuterRing, req.Polygon.Holes, res.Resolution)
	}
	if len(cells) == 0 {
		if lat == nil || lng == nil {
			empty := ZoneAutoGenerateResult{DistrictCode: res.DistrictCode, ZoneID: res.ZoneID, Resolution: res.Resolution}
			return empty, fmt.Errorf("%w: district has no centroid to generate from", ErrConflict)
		}
		cells = geo.FallbackCellsForCentroid(*lat, *lng, res.Resolution, req.K)
	}
	if len(cells) == 0 {
		return res, nil
	}

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return res, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if req.Force {
		if _, err := tx.Exec(ctx, `delete from delivery.zone_h3_cells where zone_id = $1`, zoneID); err != nil {
			return res, err
		}
	}
	for _, cell := range cells {
		tag, err := tx.Exec(ctx, `
			insert into delivery.zone_h3_cells (h3_cell, zone_id, resolution, assigned_by)
			values ($1, $2, $3, $4)
			on conflict (h3_cell) do nothing`, cell, zoneID, res.Resolution, "auto_generate")
		if err != nil {
			return res, err
		}
		res.CellsCreated += int(tag.RowsAffected())
	}
	res.SkippedConflicts = len(cells) - res.CellsCreated

	// Mirror the zone's owned cells into the pre-0246 array copy. Another zone's cells are
	// never touched; the cell table stays the single source of truth.
	var owned []string
	if err := tx.QueryRow(ctx, `
		select coalesce(array_agg(h3_cell order by h3_cell), '{}'::text[])
		  from delivery.zone_h3_cells
		 where zone_id = $1`, zoneID).Scan(&owned); err != nil {
		return res, err
	}
	cLat, cLng, area, haveCentroid := zoneCentroidArea(owned, res.Resolution)
	_, err = tx.Exec(ctx, `
		update delivery.zones
		   set h3_cells = $2, updated_at = now(),
		       centroid_lat = case when $3 then $4 else centroid_lat end,
		       centroid_lng = case when $3 then $5 else centroid_lng end,
		       area_sq_km = case when $3 then $6 else area_sq_km end
		 where zone_id = $1`, zoneID, owned, haveCentroid, cLat, cLng, area)
	if err != nil {
		return res, err
	}
	if err := tx.Commit(ctx); err != nil {
		return res, err
	}
	return res, nil
}

// autoGenerateDistrictTimeout caps one district's fill inside the bulk run, so a slow or wedged
// district is recorded as failed instead of holding the remaining districts for the request.
const autoGenerateDistrictTimeout = 10 * time.Second

// autoGenerateEach fills every district code with fill, one district at a time. A district that
// fails (missing centroid, a DB error, a timeout) is recorded in FailedDistricts and the loop
// carries on, so one bad district never aborts the other districts' cells. Each fill runs on a
// context detached from the caller's cancellation (a dropped request must not half-finish the
// bulk fill) but capped by autoGenerateDistrictTimeout. A district with no zero-cell zone
// (res.ZoneID empty) is skipped without counting as processed.
func autoGenerateEach(
	ctx context.Context,
	codes []string,
	fill func(ctx context.Context, code string) (ZoneAutoGenerateResult, error),
) ZoneAutoGenerateAllResult {
	out := ZoneAutoGenerateAllResult{FailedDistricts: []ZoneAutoGenerateFailure{}}
	for _, code := range codes {
		districtCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), autoGenerateDistrictTimeout)
		res, err := fill(districtCtx, code)
		cancel()
		if err != nil {
			reason := err.Error()
			if errors.Is(err, ErrConflict) {
				reason = "district has no centroid to generate from"
			}
			slog.Warn("delivery: district auto-generate failed",
				"districtCode", code, "district_code", code, "err", err)
			out.FailedDistricts = append(out.FailedDistricts,
				ZoneAutoGenerateFailure{DistrictCode: code, Reason: reason})
			out.FailedCount = len(out.FailedDistricts)
			continue
		}
		if res.ZoneID == "" {
			continue
		}
		out.DistrictsProcessed++
		out.TotalCellsCreated += res.CellsCreated
		out.SkippedConflicts += res.SkippedConflicts
	}
	return out
}

// AutoGenerateActiveZones is the one-click bulk fill: every active, non-deleted district
// that still owns a zero-cell zone gets the same idempotent centroid fill. A district whose
// zone(s) already own cells is skipped. One district failing (no centroid, a DB error or the
// 10 s per-district cap) is recorded in FailedDistricts and never aborts the loop — the
// remaining districts still get their cells and the response lists every failure. req.Polygon is
// ignored in the bulk call (one polygon cannot describe every district); resolution 0 keeps each
// zone's own resolution.
func (r *Repo) AutoGenerateActiveZones(ctx context.Context, req ZoneAutoGenerateRequest) (ZoneAutoGenerateAllResult, error) {
	out := ZoneAutoGenerateAllResult{FailedDistricts: []ZoneAutoGenerateFailure{}}
	if err := r.ready(); err != nil {
		return out, err
	}
	rows, err := r.pool.Query(ctx, `
		select dm.district_code
		  from admins.district_master dm
		 where dm.is_active
		   and dm.deleted_at is null
		   and exists (
		     select 1 from delivery.zones z
		      where z.district_code = dm.district_code
		        and not exists (
		          select 1 from delivery.zone_h3_cells c where c.zone_id = z.zone_id))
		 order by dm.district_code`)
	if err != nil {
		return out, err
	}
	codes := make([]string, 0)
	for rows.Next() {
		var code string
		if err := rows.Scan(&code); err != nil {
			rows.Close()
			return out, err
		}
		codes = append(codes, code)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return out, err
	}
	return autoGenerateEach(ctx, codes, func(ctx context.Context, code string) (ZoneAutoGenerateResult, error) {
		return r.AutoGenerateDistrictZones(ctx, code,
			ZoneAutoGenerateRequest{Resolution: req.Resolution, K: req.K})
	}), nil
}
