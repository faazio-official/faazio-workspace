package sdui

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	cache "github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/edgecache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/faazio/server/gateway/internal/platform/locale"
	"github.com/faazio/server/gateway/internal/platform/r2"
	"github.com/go-chi/chi/v5"
	"golang.org/x/sync/singleflight"
)

// ControlStore is the persistence surface the control-plane handler needs (implemented by *Store;
// faked in tests).
type ControlStore interface {
	Resolve(ctx context.Context, vertical, screen, district string) (LiveLayout, error)
	Epoch(ctx context.Context, vertical, screen, district string) (int64, error)
	Pointers(ctx context.Context, vertical, screen string) ([]PointerRow, error)
	Versions(ctx context.Context, vertical, screen, district string, limit int) ([]VersionRow, error)
	Publish(ctx context.Context, in PublishInput) (VersionRow, error)
	Rollback(ctx context.Context, vertical, screen, district, versionID, actor string) (PointerRow, error)
	Districts(ctx context.Context) ([]District, error)
}

// EdgePurger drops absolute URLs from the Cloudflare zone (implemented by *cloudflare.Purger).
type EdgePurger interface {
	Enabled() bool
	PurgeURLs(ctx context.Context, urls []string) error
}

// ControlOptions carries the edge-cache wiring. The zero value means origin-only: a publish flushes
// Valkey and the edge converges on its own short TTL.
type ControlOptions struct {
	// PublicBaseURL is the gateway's own public origin (e.g. https://gateway.faazio.com). The edge
	// URLs a publish purges are built from it, so it must match what clients request.
	PublicBaseURL string
	// Edge purges those URLs on publish. Nil disables purging (local dev, no CF credentials).
	Edge EdgePurger
}

// ControlHandler is the SDUI layout control plane: a public compiled-layout read for the apps and a
// SUPER_ADMIN surface for publishing, rollback, history and R2 upload signing.
type ControlHandler struct {
	store  ControlStore
	cache  *cache.Cache
	signer *r2.Signer
	audit  contracts.AuditWriter
	opts   ControlOptions
	// inflight collapses concurrent cold-key reads into one origin compile (see compiledLayout).
	inflight singleflight.Group
}

// NewControlHandler builds the control-plane handler. cache/signer/audit may be nil.
func NewControlHandler(store ControlStore, c *cache.Cache, signer *r2.Signer, audit contracts.AuditWriter, opts ControlOptions) *ControlHandler {
	return &ControlHandler{store: store, cache: c, signer: signer, audit: audit, opts: opts}
}

// Register mounts the SDUI control-plane routes.
func (h *ControlHandler) Register(r chi.Router) {
	// Public: the apps fetch a compiled layout before/without login (same as app-config). The epoch is
	// the kill-switch probe beside it: a client that already holds a layout asks only for the number.
	r.Get("/sdui/layout", h.publicLayout)
	r.Get("/sdui/epoch", h.publicEpoch)
	r.Group(func(g chi.Router) {
		g.Use(noStoreAdmin)
		g.Use(auth.RequireRole(auth.RoleSuperAdmin))
		// The Studio's read-back is the authoring document itself (header theme, widgets and every
		// section, hidden ones included), so it sits behind the super-admin gate like the writes it
		// verifies. It is deliberately not the public read: the section plane names district
		// targeting, dayparting and hidden rails, which the public feed withholds.
		g.Get("/admin/sdui/layout", h.adminSections)
		g.Get("/admin/sdui/layouts", h.pointers)
		g.Get("/admin/sdui/versions", h.versions)
		g.Get("/admin/sdui/districts", h.districts)
		g.Post("/admin/sdui/layouts/publish", h.publish)
		g.Post("/admin/sdui/layouts/reset", h.reset)
		g.Post("/admin/sdui/layouts/rollback", h.rollback)
		g.Post("/admin/sdui/media/upload-url", h.presign)
		g.Post("/admin/sdui/media", h.uploadPoster)
	})
}

// Compiled is the cacheable part of a layout: everything except the server clock/time envelope.
type Compiled struct {
	SchemaVersion string      `json:"schema_version"`
	HeaderTheme   HeaderTheme `json:"header_theme"`
	Widgets       []Widget    `json:"widgets"`
	VersionNum    int         `json:"version_num"`
	SduiEpoch     int64       `json:"sdui_version_epoch"`
	DistrictID    string      `json:"district_id"`
}

// LayoutResponse is the wire contract the React Native SDUI renderer consumes.
type LayoutResponse struct {
	Compiled
	ServerTimestampUTC string `json:"server_timestamp_utc"`
	TTLSeconds         int    `json:"ttl_seconds"`
	// Sections is the stored feed plane of this exact version, served only to the admin read
	// (GET /admin/sdui/layout). It is ID-only (the compile pass hydrates products and stores), so
	// the Studio compares what it published with what the gateway holds without a second endpoint.
	Sections []contracts.SduiSection `json:"sections,omitempty"`
	// SectionsPublished is false when no layout is published for the scope and the shipped sections
	// are being served. The Studio says so instead of implying the read is an admin document.
	SectionsPublished bool `json:"sections_published"`
	// SectionsInherited is true when a district read answered the nationwide document because that
	// district has no layout of its own: the sections belong to another scope, and publishing here
	// is what gives the district one.
	SectionsInherited bool `json:"sections_inherited"`
}

// controlLayoutAllPrefix is the whole compiled-layout namespace (every vertical, screen and
// district). A publish recompiles one surface, but a district read falls back to PAN_INDIA and a
// global publish reorders every district's projection, so the origin purge is never scoped to the
// key the admin happened to edit.
const controlLayoutAllPrefix = "sdui:screen:"

func layoutCacheKey(vertical, screen, district string) string {
	district = contracts.CanonicalDistrict(district)
	if district == "" {
		district = "PAN_INDIA"
	}
	return fmt.Sprintf("sdui:screen:%s:%s:%s", vertical, screen, district)
}

func scopeParams(r *http.Request) (vertical, screen, district string, ok bool) {
	vertical = strings.ToLower(strings.TrimSpace(r.URL.Query().Get("vertical")))
	screen = strings.ToLower(strings.TrimSpace(r.URL.Query().Get("screen")))
	district = contracts.CanonicalDistrict(r.URL.Query().Get("district_id"))
	if screen == "" {
		screen = "home"
	}
	if !contains(Verticals, vertical) || !contains(Screens, screen) || !districtLookupOK(district) {
		return "", "", "", false
	}
	return vertical, screen, district, true
}

var districtRe = regexp.MustCompile(`^[A-Z]{2}[A-Z0-9]$`)

func districtLookupOK(d string) bool { return d == "" || districtRe.MatchString(d) }

// publicLayout serves the compiled layout for one screen + district, PAN_INDIA as fallback.
//
// Three tiers, one source of truth. Valkey holds the compiled layout (the origin copy), the device
// holds a body it revalidates by ETag, and Cloudflare holds a short edge copy that a publish purges.
// `Cache-Control: no-cache` keeps the device honest (its poll becomes a bodyless 304) while
// `Cloudflare-CDN-Cache-Control` lets the edge answer that poll without waking the gateway — so a
// 30 s poll from every app is not a Valkey+Postgres round trip per device.
//
// The 304 deliberately forbids edge storage: a cold client with no ETag must never receive a cached
// 304, which would leave it with an empty layout and a blank hero.
func (h *ControlHandler) publicLayout(w http.ResponseWriter, r *http.Request) {
	vertical, screen, district, ok := scopeParams(r)
	if !ok {
		edgecache.NoStore(w)
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "vertical, screen or district_id is invalid")
		return
	}
	// The section plane is the authoring document, not the compiled feed: it carries hidden rails,
	// district targeting and the dayparting windows the phone must never see. It is read through
	// GET /admin/sdui/layout, behind the super-admin gate; a public caller asking for it here is
	// refused rather than quietly answered with something else.
	if r.URL.Query().Get("include") == "sections" {
		edgecache.NoStore(w)
		httpx.Fail(w, http.StatusForbidden, "forbidden", "the section plane is a super-admin read")
		return
	}
	compiled, err := h.compiledLayout(r.Context(), vertical, screen, district)
	if errors.Is(err, ErrVersionNotFound) {
		edgecache.NoStore(w)
		httpx.Fail(w, http.StatusNotFound, "sdui_layout_missing", "no layout is published for this screen")
		return
	}
	if err != nil {
		edgecache.NoStore(w)
		if errors.Is(err, errPayloadUnreadable) {
			httpx.Fail(w, http.StatusServiceUnavailable, "sdui_payload_invalid", "stored layout is not readable")
			return
		}
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "layout unavailable")
		return
	}
	// One published layout serves all five languages: the header theme's `*_i18n` maps are resolved
	// here, per request, so the cached compile stays language-neutral and an `en` read is unchanged.
	lang := httpx.LocaleParam(r)
	compiled.HeaderTheme = localizedTheme(compiled.HeaderTheme, lang)
	districtLabel := district
	if districtLabel == "" {
		districtLabel = "PAN_INDIA"
	}
	etag := fmt.Sprintf(`"sdui-%s-%s-%s-v%d-e%d%s"`, vertical, screen, districtLabel,
		compiled.VersionNum, compiled.SduiEpoch, localeTag(lang))
	w.Header().Set("ETag", etag)
	if ifNoneMatch(r.Header.Get("If-None-Match"), etag) {
		edgecache.NotModified(w)
		w.WriteHeader(http.StatusNotModified)
		return
	}
	edgecache.Public(w, EdgeLayoutTTL, EdgeLayoutStaleWhileRevalidate)
	compiled.Widgets = h.normalizeWidgetMedia(compiled.Widgets)
	httpx.JSON(w, http.StatusOK, LayoutResponse{
		Compiled:           compiled,
		ServerTimestampUTC: time.Now().UTC().Format(time.RFC3339),
		TTLSeconds:         LayoutTTLSeconds,
	})
}

// adminSections answers the Studio's read-back: the whole stored screen — header theme, widgets and
// the section plane — for one scope, straight from Postgres. It never touches the Valkey compile
// cache or the edge, so a publish followed by this read can never show a pre-publish document.
//
// A scope with no published version answers the shipped sections with sections_published=false and
// version 0: the Studio edits exactly what the app is being served and publishes over it, instead of
// the read failing and the page inventing a blank canvas. A district with no document of its own
// answers the nationwide one and says so (sections_inherited), so the Studio never presents a global
// document as if the operator had authored it for that district.
func (h *ControlHandler) adminSections(w http.ResponseWriter, r *http.Request) {
	vertical, screen, district, ok := adminScope(r)
	if !ok {
		edgecache.NoStore(w)
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "vertical, screen or district_id is invalid")
		return
	}
	edgecache.NoStore(w)
	live, err := h.store.Resolve(r.Context(), vertical, screen, district)
	if errors.Is(err, ErrVersionNotFound) {
		httpx.JSON(w, http.StatusOK, LayoutResponse{
			Compiled: Compiled{
				SchemaVersion: SchemaVersion,
				DistrictID:    district,
				VersionNum:    0,
			},
			ServerTimestampUTC: time.Now().UTC().Format(time.RFC3339),
			TTLSeconds:         LayoutTTLSeconds,
			Sections:           shippedSectionsOrEmpty(vertical),
			SectionsPublished:  false,
		})
		return
	}
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "layout unavailable")
		return
	}
	var payload Payload
	if err := json.Unmarshal(live.Payload, &payload); err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_payload_invalid", "stored layout is not readable")
		return
	}
	sections := payload.Sections
	published := sections != nil
	if !published {
		sections = shippedSectionsOrEmpty(vertical)
	}
	if payload.SchemaVersion == "" {
		payload.SchemaVersion = SchemaVersion
	}
	httpx.JSON(w, http.StatusOK, LayoutResponse{
		Compiled: Compiled{
			SchemaVersion: payload.SchemaVersion,
			HeaderTheme:   payload.HeaderTheme,
			Widgets:       h.normalizeWidgetMedia(payload.Widgets),
			VersionNum:    live.VersionNum,
			SduiEpoch:     live.Epoch,
			DistrictID:    live.DistrictID,
		},
		ServerTimestampUTC: time.Now().UTC().Format(time.RFC3339),
		TTLSeconds:         LayoutTTLSeconds,
		Sections:           sections,
		SectionsPublished:  published,
		// A district read that landed on the nationwide document is not this scope's own layout:
		// saying so is what stops a global document reading as a district's.
		SectionsInherited: district != "" && !live.DistrictSet,
	})
}

// normalizeWidgetMedia rewrites stored legacy /assets URLs onto the CDN origin per response, so a
// hero published before the CDN custom domain existed still renders after a reload. The cached
// compile keeps the stored value and the slices are copied, never mutated in place.
func (h *ControlHandler) normalizeWidgetMedia(widgets []Widget) []Widget {
	if h.signer == nil || len(widgets) == 0 {
		return widgets
	}
	out := make([]Widget, len(widgets))
	for i, w := range widgets {
		if w.Media != nil {
			media := *w.Media
			media.URL = h.signer.NormalizePublicURL(media.URL)
			media.FallbackImageURL = h.signer.NormalizePublicURL(media.FallbackImageURL)
			w.Media = &media
		}
		out[i] = w
	}
	return out
}

// errPayloadUnreadable marks a stored layout that will not decode (a data fault, not an outage).
var errPayloadUnreadable = errors.New("sdui: stored layout is not readable")

// compiledLayout reads the compiled layout through Valkey, compiling from Postgres on a miss.
//
// A miss under load (publish flush, deploy, cache restart) is exactly when every device polls at
// once; singleflight makes the burst compile once instead of once per device. The flight runs on a
// cancellation-detached context so the first client hanging up cannot fail the waiters behind it.
func (h *ControlHandler) compiledLayout(ctx context.Context, vertical, screen, district string) (Compiled, error) {
	key := layoutCacheKey(vertical, screen, district)
	if h.cache != nil {
		var cached Compiled
		if h.cache.GetJSON(ctx, key, &cached) {
			return cached, nil
		}
	}
	res, err, _ := h.inflight.Do(key, func() (any, error) {
		flightCtx := context.WithoutCancel(ctx)
		if h.cache != nil {
			// A waiter may have filled the key between our miss and joining the flight.
			var fresh Compiled
			if h.cache.GetJSON(flightCtx, key, &fresh) {
				return fresh, nil
			}
		}
		loaded, err := h.loadCompiled(flightCtx, vertical, screen, district)
		if err != nil {
			return Compiled{}, err
		}
		if h.cache != nil {
			h.cache.SetJSON(flightCtx, key, loaded, layoutCacheTTL())
		}
		return loaded, nil
	})
	if err != nil {
		return Compiled{}, err
	}
	return res.(Compiled), nil
}

// loadCompiled resolves the published pointer and decodes the stored payload.
func (h *ControlHandler) loadCompiled(ctx context.Context, vertical, screen, district string) (Compiled, error) {
	live, err := h.store.Resolve(ctx, vertical, screen, district)
	if err != nil {
		return Compiled{}, err
	}
	var payload Payload
	if err := json.Unmarshal(live.Payload, &payload); err != nil {
		return Compiled{}, fmt.Errorf("%w: %w", errPayloadUnreadable, err)
	}
	// Every surface renders the one hero frame, so serve it as such: a layout published before the
	// 7:2 crop must not report a frame the app will not draw. Cached after this point, normalised.
	for i := range payload.Widgets {
		if payload.Widgets[i].Media != nil {
			payload.Widgets[i].Media.AspectRatio = HeroAspectRatio
		}
	}
	return Compiled{
		SchemaVersion: payload.SchemaVersion,
		HeaderTheme:   payload.HeaderTheme,
		Widgets:       payload.Widgets,
		VersionNum:    live.VersionNum,
		SduiEpoch:     live.Epoch,
		DistrictID:    live.DistrictID,
	}, nil
}

// layoutCacheTTL spreads Valkey expiries over a quarter of the base TTL. Without the spread every
// layout flushed by one publish would also expire together and the next poll wave would stampede
// Postgres for no reason.
func layoutCacheTTL() time.Duration {
	base := LayoutTTLSeconds * time.Second
	return base + rand.N(base/4)
}

// epochResponse is the kill-switch probe's answer: the published epoch of one scope, or 0 with
// published=false when nothing is published for it yet.
type epochResponse struct {
	Vertical   string `json:"vertical"`
	Screen     string `json:"screen"`
	DistrictID string `json:"district_id"`
	Epoch      int64  `json:"epoch"`
	Published  bool   `json:"published"`
}

// publicEpoch is the cheap kill-switch probe: a client that already holds a layout compares the
// epoch it was given with this one and refetches GET /sdui/layout only when it moved (a mid-session
// banner drop or takedown). It is one pointer lookup — no payload decode, no compile — and it is
// never cached, because being current is the whole point of a probe.
//
// A scope with no published document answers epoch 0 / published=false rather than a 404: "not
// published yet" is a state a poller must be able to read without treating it as a failure.
func (h *ControlHandler) publicEpoch(w http.ResponseWriter, r *http.Request) {
	vertical, screen, district, ok := scopeParams(r)
	if !ok {
		edgecache.NoStore(w)
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "vertical, screen or district_id is invalid")
		return
	}
	edgecache.NoStore(w)
	epoch, err := h.store.Epoch(r.Context(), vertical, screen, district)
	if errors.Is(err, ErrVersionNotFound) {
		httpx.JSON(w, http.StatusOK, epochResponse{
			Vertical: vertical, Screen: screen, DistrictID: district, Epoch: 0, Published: false,
		})
		return
	}
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "epoch unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, epochResponse{
		Vertical: vertical, Screen: screen, DistrictID: district, Epoch: epoch, Published: true,
	})
}

// adminScope is the query shape of the admin read endpoints.
func adminScope(r *http.Request) (vertical, screen, district string, ok bool) {
	vertical = strings.ToLower(strings.TrimSpace(r.URL.Query().Get("vertical")))
	screen = strings.ToLower(strings.TrimSpace(r.URL.Query().Get("screen")))
	district = contracts.CanonicalDistrict(r.URL.Query().Get("district_id"))
	if screen == "" {
		screen = "home"
	}
	if !contains(Verticals, vertical) || !contains(Screens, screen) || !districtLookupOK(district) {
		return "", "", "", false
	}
	return vertical, screen, district, true
}

func (h *ControlHandler) pointers(w http.ResponseWriter, r *http.Request) {
	vertical, screen, _, ok := adminScope(r)
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "vertical or screen is invalid")
		return
	}
	rows, err := h.store.Pointers(r.Context(), vertical, screen)
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "layout unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"pointers": rows})
}

func (h *ControlHandler) versions(w http.ResponseWriter, r *http.Request) {
	vertical, screen, district, ok := adminScope(r)
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "vertical, screen or district_id is invalid")
		return
	}
	rows, err := h.store.Versions(r.Context(), vertical, screen, district, 50)
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "layout history unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"vertical": vertical, "screen": screen, "district_id": district, "versions": rows,
	})
}

func (h *ControlHandler) districts(w http.ResponseWriter, r *http.Request) {
	rows, err := h.store.Districts(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "districts unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"districts": rows})
}

type publishRequest struct {
	Vertical   string          `json:"vertical"`
	Screen     string          `json:"screen"`
	DistrictID string          `json:"district_id"`
	Payload    json.RawMessage `json:"payload"`
	Note       string          `json:"note"`
	// BaseVersionNum is the version the editor loaded this document from. A publish replaces the whole
	// section plane, so two admins on one scope would otherwise silently overwrite each other; the
	// store refuses the write when the live version moved (409). 0 is a real base ("nothing was
	// published when I loaded it"), so the field is a pointer: absent asks for no precondition.
	BaseVersionNum *int `json:"base_version_num,omitempty"`
}

// publish validates then appends a version and moves the live pointer. Cache is flushed before the
// response so the very next app request sees the new layout (contract: < 50ms flush).
func (h *ControlHandler) publish(w http.ResponseWriter, r *http.Request) {
	var req publishRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	vertical := strings.ToLower(strings.TrimSpace(req.Vertical))
	screen := strings.ToLower(strings.TrimSpace(req.Screen))
	district := contracts.CanonicalDistrict(req.DistrictID)
	if screen == "" {
		screen = "home"
	}
	if !contains(Verticals, vertical) || !contains(Screens, screen) || !districtLookupOK(district) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "vertical, screen or district_id is invalid")
		return
	}
	payload, verr := DecodePayload(req.Payload)
	if verr != nil {
		httpx.JSON(w, http.StatusUnprocessableEntity, map[string]any{
			"error":  "sdui_invalid_payload",
			"errors": verr.Errors,
		})
		return
	}
	note := strings.TrimSpace(req.Note)
	if len(note) > 240 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "note is too long")
		return
	}
	// One click, one version: the key the portal sends on the section save is the same key here, so a
	// replayed submission of that click cannot append a second version or move the pointer again.
	idem := strings.TrimSpace(r.Header.Get(IdempotencyHeader))
	scope := "publish:" + vertical + ":" + screen + ":" + district
	if !claimIdempotency(r.Context(), h.cache, scope, idem) {
		// Answer the row the first write created, not a bare acknowledgement: the Studio shows the
		// version it replayed, and an answer with no row made it report "vundefined".
		h.writeDuplicatePublish(w, r, vertical, screen, district)
		return
	}
	row, err := h.store.Publish(r.Context(), PublishInput{
		Vertical: vertical, Screen: screen, DistrictID: district,
		Payload: payload, Note: note, Actor: auth.UserID(r.Context()),
		BaseVersionNum: req.BaseVersionNum,
	})
	if err != nil {
		releaseIdempotency(r.Context(), h.cache, scope, idem)
		var conflict *VersionConflict
		if errors.As(err, &conflict) {
			// Someone published this scope after the editor loaded it. Refuse the overwrite and name
			// the live version: the page shows the reason and the operator reloads deliberately,
			// which is the only thing that may discard their own unsaved edit.
			message := fmt.Sprintf(
				"Another publish landed first (version %d), so this edit was not written. Reload the layout to see what is live.",
				conflict.Current)
			httpx.JSON(w, http.StatusConflict, httpx.Error{
				Error: message, Message: message, Code: "sdui_version_conflict",
				Details: map[string]string{"current_version_num": strconv.Itoa(conflict.Current)},
			})
			return
		}
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_publish_failed", "could not publish the layout")
		return
	}
	h.flush(r.Context(), vertical, screen, district)
	h.auditEvent(r.Context(), "SDUI_LAYOUT_PUBLISH", vertical+"/"+screen+"/"+scopeLabel(district),
		map[string]any{"versionNum": row.VersionNum, "schemaVersion": row.SchemaVersion})
	httpx.JSON(w, http.StatusCreated, row)
}

// duplicatePublish is the answer to a replayed click: the version the first click wrote, marked so
// the Studio can say "already published" instead of announcing a new version that never existed.
type duplicatePublish struct {
	VersionRow
	Duplicate bool `json:"duplicate"`
}

// writeDuplicatePublish answers a replayed publish with the scope's live version. When the pointer
// cannot be read the caller still gets the plain acknowledgement, because the click was accepted —
// only the row it carries is missing.
func (h *ControlHandler) writeDuplicatePublish(w http.ResponseWriter, r *http.Request, vertical, screen, district string) {
	rows, err := h.store.Versions(r.Context(), vertical, screen, district, 1)
	if err == nil && len(rows) > 0 {
		httpx.JSON(w, http.StatusOK, duplicatePublish{VersionRow: rows[0], Duplicate: true})
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"duplicate": true, "vertical": vertical, "screen": screen, "districtId": district,
	})
}

type resetRequest struct {
	Vertical   string `json:"vertical"`
	Screen     string `json:"screen"`
	DistrictID string `json:"district_id"`
}

// reset restores the shipped layout for one screen: the sections the apps ship with, over whatever
// header theme and widgets the screen has now. It is a publish, not a second write path — one
// transaction, one pointer move, the same purge — so a reset can never half-apply.
func (h *ControlHandler) reset(w http.ResponseWriter, r *http.Request) {
	var req resetRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	vertical := strings.ToLower(strings.TrimSpace(req.Vertical))
	screen := strings.ToLower(strings.TrimSpace(req.Screen))
	district := contracts.CanonicalDistrict(req.DistrictID)
	if screen == "" {
		screen = screenHome
	}
	if !contains(Verticals, vertical) || !contains(Screens, screen) || !districtLookupOK(district) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "vertical, screen or district_id is invalid")
		return
	}
	// A surface that ships no sections (Mart) resets to an empty document: that is a real reset the
	// Studio can then build on, not a missing default worth failing the request over.
	payload := Payload{SchemaVersion: SchemaVersion, Sections: shippedSectionsOrEmpty(vertical)}
	if live, err := h.store.Resolve(r.Context(), vertical, screen, district); err == nil {
		var current Payload
		if json.Unmarshal(live.Payload, &current) == nil {
			payload.HeaderTheme = current.HeaderTheme
			payload.Widgets = current.Widgets
		}
	} else if !errors.Is(err, ErrVersionNotFound) {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "could not read the current layout")
		return
	}
	idem := strings.TrimSpace(r.Header.Get(IdempotencyHeader))
	scope := "reset:" + vertical + ":" + screen + ":" + district
	if !claimIdempotency(r.Context(), h.cache, scope, idem) {
		httpx.JSON(w, http.StatusOK, map[string]any{
			"duplicate": true, "vertical": vertical, "screen": screen, "districtId": district,
		})
		return
	}
	row, err := h.store.Publish(r.Context(), PublishInput{
		Vertical: vertical, Screen: screen, DistrictID: district,
		Payload: &payload, Note: "reset to the shipped layout", Actor: auth.UserID(r.Context()),
	})
	if err != nil {
		releaseIdempotency(r.Context(), h.cache, scope, idem)
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_publish_failed", "could not reset the layout")
		return
	}
	h.flush(r.Context(), vertical, screen, district)
	h.auditEvent(r.Context(), "SDUI_LAYOUT_RESET", vertical+"/"+screen+"/"+scopeLabel(district),
		map[string]any{"versionNum": row.VersionNum})
	httpx.JSON(w, http.StatusCreated, row)
}

type rollbackRequest struct {
	Vertical   string `json:"vertical"`
	Screen     string `json:"screen"`
	DistrictID string `json:"district_id"`
	VersionID  string `json:"version_id"`
}

// rollback repoints the scope at an existing version (history is never rewritten).
func (h *ControlHandler) rollback(w http.ResponseWriter, r *http.Request) {
	var req rollbackRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	vertical := strings.ToLower(strings.TrimSpace(req.Vertical))
	screen := strings.ToLower(strings.TrimSpace(req.Screen))
	district := contracts.CanonicalDistrict(req.DistrictID)
	versionID := strings.TrimSpace(req.VersionID)
	if screen == "" {
		screen = "home"
	}
	if !contains(Verticals, vertical) || !contains(Screens, screen) || !districtLookupOK(district) || versionID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "vertical, screen, district_id or version_id is invalid")
		return
	}
	ptr, err := h.store.Rollback(r.Context(), vertical, screen, district, versionID, auth.UserID(r.Context()))
	if errors.Is(err, ErrVersionNotFound) {
		httpx.Fail(w, http.StatusNotFound, "sdui_version_not_found", "that version does not belong to this layout")
		return
	}
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_rollback_failed", "could not roll back the layout")
		return
	}
	h.flush(r.Context(), vertical, screen, district)
	h.auditEvent(r.Context(), "SDUI_LAYOUT_ROLLBACK", vertical+"/"+screen+"/"+scopeLabel(district),
		map[string]any{"versionId": versionID, "epoch": ptr.Epoch})
	httpx.JSON(w, http.StatusOK, ptr)
}

// controlSurfacePrefix is the compiled-layout subtree of one surface, every district included: a
// district read of it falls back to PAN_INDIA, which lives under the same prefix.
func controlSurfacePrefix(vertical, screen string) string {
	return controlLayoutAllPrefix + vertical + ":" + screen + ":"
}

// flushPrefixes are the cache subtrees one publish drops: the edited surface's compiled layouts
// (every district of it), that surface's compiled feed in every shipped language, and — for a Home
// publish — the campaign projection the Home document supplies. Named as one list so the scoping is
// testable and so a future surface cannot silently widen it.
func flushPrefixes(vertical, screen string) []string {
	prefixes := []string{controlSurfacePrefix(vertical, screen)}
	for _, lang := range locale.Languages {
		prefixes = append(prefixes, cache.SduiSurfacePrefix(lang, vertical))
	}
	if vertical == "home" && screen == "home" {
		prefixes = append(prefixes, cache.HomeCampaignsPrefix())
	}
	return prefixes
}

// flush recompiles exactly what one publish can move.
//
// The compiled layout is per (vertical, screen, district) and the compiled feed is per
// (locale, surface, district), and each surface compiles from its own document — a Mart publish can
// never change what Home, Food or Pharma render. Dropping the whole namespace therefore only made
// every surface recompile for nothing: one Mart rail edit cost every district of every surface its
// cached feed. What is dropped here is what flushPrefixes names, and the edge copies of the same
// URLs go with them.
func (h *ControlHandler) flush(ctx context.Context, vertical, screen, district string) {
	if h.cache != nil {
		for _, prefix := range flushPrefixes(vertical, screen) {
			h.cache.DelPrefix(ctx, prefix)
		}
	}
	h.purgeEdge(ctx, vertical, screen, district)
}

// purgeEdge drops the edge copies one publish invalidates: that surface's layout (the PAN_INDIA
// fallback every district read can land on, plus every active district, because the edge key
// includes district_id) and that surface's feed. Other surfaces are not purged, for the same reason
// their Valkey copies are not: they compile from their own documents.
//
// It runs detached with its own deadline: the publish contract is a <50 ms Valkey flush, so the
// Cloudflare API round trip must not hold the admin response. A missed purge still converges within
// EdgeLayoutTTL + EdgeLayoutStaleWhileRevalidate, and the origin copy is already correct.
func (h *ControlHandler) purgeEdge(ctx context.Context, vertical, screen, district string) {
	if h.opts.Edge == nil || !h.opts.Edge.Enabled() || h.opts.PublicBaseURL == "" {
		return
	}
	base := context.WithoutCancel(ctx)
	go func() {
		ctx, cancel := context.WithTimeout(base, 10*time.Second)
		defer cancel()
		urls := h.edgeLayoutURLs(ctx, vertical, screen, district)
		if err := h.opts.Edge.PurgeURLs(ctx, urls); err != nil {
			slog.WarnContext(ctx, "sdui: edge purge failed",
				"vertical", vertical, "screen", screen, "district", district, "urls", len(urls), "err", err)
		}
	}()
}

// edgeLayoutURLs is the exact set of URLs a publish must purge: the layout of the edited surface
// and that surface's feed, for PAN_INDIA (the fallback every district read can land on) and for
// every active district. The layout query order matches what the client requests (vertical, screen,
// district_id) so the purge hits the cached entry.
func (h *ControlHandler) edgeLayoutURLs(ctx context.Context, vertical, screen, district string) []string {
	codes := []string{""}
	if district != "" && district != "PAN_INDIA" {
		codes = append(codes, district)
	}
	if rows, err := h.store.Districts(ctx); err == nil {
		for _, d := range rows {
			codes = append(codes, d.Code)
		}
	} else {
		slog.WarnContext(ctx, "sdui: edge purge district list unavailable", "vertical", vertical, "screen", screen, "err", err)
	}
	seen := make(map[string]struct{}, len(codes)*2)
	urls := make([]string, 0, len(codes)*2)
	add := func(u string) {
		if _, dup := seen[u]; dup {
			return
		}
		seen[u] = struct{}{}
		urls = append(urls, u)
	}
	feed := fmt.Sprintf("%s/sdui/%s", strings.TrimSuffix(h.opts.PublicBaseURL, "/"), vertical)
	for _, code := range codes {
		add(h.edgeLayoutURL(vertical, screen, code))
		if code == "" {
			add(feed)
			continue
		}
		add(feed + "?district=" + url.QueryEscape(code))
	}
	return urls
}

func (h *ControlHandler) edgeLayoutURL(vertical, screen, district string) string {
	u := fmt.Sprintf("%s/sdui/layout?vertical=%s&screen=%s",
		strings.TrimSuffix(h.opts.PublicBaseURL, "/"), url.QueryEscape(vertical), url.QueryEscape(screen))
	if district != "" {
		u += "&district_id=" + url.QueryEscape(district)
	}
	return u
}

type presignRequest struct {
	Filename    string `json:"filename"`
	ContentType string `json:"content_type"`
	Kind        string `json:"kind"`
}

var (
	safeMediaName = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)
	allowedCT     = map[string]bool{
		"image/webp": true, "image/jpeg": true, "image/png": true,
		"application/json": true, // Lottie
		"video/mp4":        true,
	}
)

// presign issues a short-lived R2 PUT URL. The portal uploads straight to R2, then stores the
// immutable public URL in the widget — bytes never proxy through the gateway.
func (h *ControlHandler) presign(w http.ResponseWriter, r *http.Request) {
	if h.signer == nil || !h.signer.Enabled() {
		httpx.Fail(w, http.StatusServiceUnavailable, "media_disabled", "R2 media is not configured")
		return
	}
	var req presignRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	kind := strings.ToLower(strings.TrimSpace(req.Kind))
	ct := strings.ToLower(strings.TrimSpace(req.ContentType))
	name := strings.ToLower(strings.TrimSpace(req.Filename))
	if !mediaKinds[kind] {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "kind must be image, lottie or video")
		return
	}
	if !allowedCT[ct] {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "unsupported content type")
		return
	}
	ext := path.Ext(safeMediaName.ReplaceAllString(name, "-"))
	if len(ext) > 8 {
		ext = ""
	}
	key := fmt.Sprintf("sdui/%s/%d-%s%s", kind, time.Now().UTC().UnixNano(), strings.TrimSuffix(path.Base(safeMediaName.ReplaceAllString(name, "-")), path.Ext(name)), ext)
	upload, err := h.signer.PresignPut(r.Context(), h.signer.PublicBucket(), key, 10*time.Minute)
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "media_disabled", "could not sign the upload")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"upload_url": upload,
		"public_url": h.signer.PublicURL(key),
		"key":        key,
		"expires_in": 600,
	})
}

// maxPosterBytes caps a server-side poster upload body (the browser sends the already-cropped WebP).
const maxPosterBytes = 8 << 20

var posterExt = map[string]string{"image/webp": ".webp", "image/jpeg": ".jpg", "image/png": ".png"}

// uploadPoster accepts raw image bytes and writes them to R2 from the server. The portal uploads
// here (same-origin through /api/gateway) instead of PUTting to the R2 S3 endpoint directly, because
// a browser PUT needs a bucket CORS rule that the object-scoped token cannot create. The response is
// the immutable public URL stored in the widget.
func (h *ControlHandler) uploadPoster(w http.ResponseWriter, r *http.Request) {
	if h.signer == nil || !h.signer.Enabled() {
		httpx.Fail(w, http.StatusServiceUnavailable, "media_disabled", "R2 media is not configured")
		return
	}
	ct := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))
	ext, ok := posterExt[ct]
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "poster must be a WebP, JPEG or PNG image")
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxPosterBytes))
	if err != nil {
		httpx.Fail(w, http.StatusRequestEntityTooLarge, "payload_too_large", "poster exceeds 8 MiB")
		return
	}
	if len(body) == 0 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "poster is empty")
		return
	}
	// folder=categories writes category rail art under its own prefix instead of the hero-poster one,
	// so R2 lifecycle rules, cache purges and audits can target one surface. Anything else is rejected
	// rather than silently landing in sdui/image/ — a mis-typed folder must not split an asset set.
	prefix := "sdui/image/"
	if folder := strings.TrimSpace(r.URL.Query().Get("folder")); folder != "" {
		if folder != "categories" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "folder must be categories")
			return
		}
		prefix = "categories/image/"
	}
	key := fmt.Sprintf("%s%d-poster%s", prefix, time.Now().UTC().UnixNano(), ext)
	if err := h.signer.PutObject(r.Context(), h.signer.PublicBucket(), key, ct, body); err != nil {
		// Never swallow the storage rejection: the operator needs the upstream status (401/403 = the
		// R2 token or bucket is wrong, 404 = the bucket is gone, 0 = transport/DNS) and the admin
		// needs the reason in the toast. Only the status code travels to the client — never the URL,
		// the credential or the bucket internals.
		status := 0
		var putErr *r2.PutError
		if errors.As(err, &putErr) {
			status = putErr.Status
		}
		slog.ErrorContext(r.Context(), "sdui poster store failed",
			"path", r.URL.Path, "key", key, "contentType", ct, "bytes", len(body),
			"upstreamStatus", status, "err", err)
		switch status {
		case http.StatusUnauthorized, http.StatusForbidden:
			httpx.Fail(w, http.StatusBadGateway, "media_store_denied",
				fmt.Sprintf("R2 rejected the poster upload (HTTP %d) — the media token lacks write access to the bucket", status))
		case http.StatusNotFound:
			httpx.Fail(w, http.StatusBadGateway, "media_store_denied",
				"R2 rejected the poster upload (HTTP 404) — the media bucket does not exist")
		case 0:
			httpx.Fail(w, http.StatusBadGateway, "media_store_unreachable",
				"R2 could not be reached to store the poster")
		default:
			httpx.Fail(w, http.StatusBadGateway, "media_store_failed",
				fmt.Sprintf("R2 could not store the poster (HTTP %d)", status))
		}
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"url": h.signer.PublicURL(key),
		"key": key,
	})
}

func scopeLabel(district string) string {
	if district == "" {
		return "PAN_INDIA"
	}
	return district
}

func (h *ControlHandler) auditEvent(ctx context.Context, action, entityID string, after any) {
	if h.audit == nil {
		return
	}
	body, err := json.Marshal(after)
	if err != nil {
		return
	}
	_ = h.audit.Audit(ctx, contracts.AuditEntry{
		ActorID:   auth.UserID(ctx),
		ActorRole: auth.Role(ctx),
		Action:    action,
		Entity:    "admins.sdui_layout_versions",
		EntityID:  entityID,
		After:     body,
	})
}
