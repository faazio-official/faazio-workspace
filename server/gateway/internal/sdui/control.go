package sdui

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/locale"
	"github.com/faazio/server/gateway/internal/platform/storehours"
)

// SDUI layout control plane (schema 1.2).
//
// A layout is the versioned, district-targeted payload a screen renders: one header theme, an
// ordered widget list with explicit schedules, and the screen's feed sections. It is validated here
// — strictly — before it is stored, because a malformed payload crashes the bare React Native
// renderer. The Go check is the source of truth; the portal's Zod schema mirrors these rules for
// inline feedback only.

// SchemaVersion is the only payload contract this build accepts.
const SchemaVersion = "1.2"

// LayoutTTLSeconds is the Valkey/cache TTL for a compiled screen layout.
const LayoutTTLSeconds = 60

// EdgeLayoutTTL is how long Cloudflare may answer GET /sdui/layout without the gateway, and
// EdgeLayoutStaleWhileRevalidate how long past that it may keep serving the copy while refreshing
// in the background. Both are safety nets, not the invalidation mechanism: a publish purges the
// edge. Worst case with a missed purge is TTL+SWR (60 s) of a stale poster, never a blank one.
const (
	EdgeLayoutTTL                  = 30 * time.Second
	EdgeLayoutStaleWhileRevalidate = 30 * time.Second
)

// MaxPayloadBytes caps a stored payload (jsonb).
const MaxPayloadBytes = 256 * 1024

// Verticals are the customer surfaces a layout can target. `grocery` was folded into Mart and
// never had a renderer, so it is not a publishable scope.
var Verticals = []string{"home", "mart", "food", "pharma"}

// Screens are the SDUI screens a layout can target. Only `home` has a client renderer; a
// `category_landing` layout would be stored and never shown, so it is not accepted.
var Screens = []string{"home"}

// Slots are the fixed slots a widget may occupy on a screen. A banner layout uses `hero_banner`.
var Slots = []string{"hero_banner"}

// WidgetTypes are the renderer-registered widget types. Only the promo hero has a renderer (see
// components/sdui/SduiHeroCard.tsx); rail/pill/strip types were never implemented on the client.
var WidgetTypes = []string{"HERO_PROMO_BANNER"}

var (
	hexColorRe   = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)
	widgetIDRe   = regexp.MustCompile(`^[a-z0-9][a-z0-9_]{2,63}$`)
	couponRe     = regexp.MustCompile(`^[A-Z0-9]{3,24}$`)
	mediaKinds   = map[string]bool{"image": true} // lottie/video had no client player
	expireActs   = map[string]bool{"SWAP_TO_FALLBACK": true, "LOCK_OVERLAY": true}
	actionTypes  = map[string]bool{"DEEP_LINK": true, "NONE": true}
	statusStyles = map[string]bool{"light": true, "dark": true}
)

// HeroAspectRatio is the single hero frame. The portal's poster cropper locks every upload to this
// shape and publishes it as such; the app draws it for Home, Mart, Food and Pharma alike, so a
// stored layout cannot give one surface's banner a different height.
const HeroAspectRatio = "7:2"

// HeaderTheme tints the native top area (status bar, header surface, search bar) to match the hero.
// SearchPlaceholders rotate in the search bar ("Search for milk", "Search for biryani", …); empty
// means the app shows its built-in hint. SectorTiles are the app-switcher chips under the search bar.
//
// SearchPlaceholdersI18n / SectorTilesI18n are the five-language authoring maps (0214): the hints per
// language and the localized label/subtitle per sector tile id. One published theme therefore serves
// all five languages — `GET /sdui/layout?locale=` resolves them and falls back to English when a
// language is blank. The maps are additive: a theme authored before them keeps compiling.
type HeaderTheme struct {
	BackgroundHex          string                        `json:"background_hex"`
	SearchBarBgHex         string                        `json:"search_bar_bg_hex"`
	StatusBarStyle         string                        `json:"status_bar_style"`
	SearchPlaceholders     []string                      `json:"search_placeholders,omitempty"`
	SectorTiles            []SectorTile                  `json:"sector_tiles,omitempty"`
	SearchPlaceholdersI18n map[string][]string           `json:"search_placeholders_i18n,omitempty"`
	SectorTilesI18n        map[string]map[string]TileCopy `json:"sector_tiles_i18n,omitempty"`
}

// TileCopy is one sector tile's localized chip copy, keyed by tile id inside SectorTilesI18n:
// {"kn": {"mart_tile": {"label": "ಮಾರ್ಟ್", "subtitle": "20 ನಿಮಿಷ"}}}. The badge is deliberately
// absent — it is a delivery-time token that reads the same in every language.
type TileCopy struct {
	Label    string `json:"label,omitempty"`
	Subtitle string `json:"subtitle,omitempty"`
}

// SectorApps are the three sub-apps a sector tile may switch to. A tile names one app, not a route
// inside another: cross-sub-app access only ever happens through Home.
var SectorApps = []string{"mart", "food", "pharma"}

// SectorTile is one app-switcher chip on Home's header (Mart / Food / Pharma). Empty tiles mean the
// app renders its own default three.
//
// ImageURL is the optional authored tile artwork (a CDN URL or an `r2:` media key). The app draws
// it when present and falls back to its own sector art for that app otherwise, so a tile is never
// blank.
type SectorTile struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	Subtitle  string `json:"subtitle,omitempty"`
	Badge     string `json:"badge,omitempty"`
	AccentHex string `json:"accent_hex"`
	App       string `json:"app"`
	Route     string `json:"route,omitempty"`
	ImageURL  string `json:"image_url,omitempty"`
	Enabled   bool   `json:"enabled"`
}

// WidgetMedia is the optional banner asset. `url` is an immutable CDN URL; `fallback_image_url`
// is shown when a Lottie/video asset fails to load.
type WidgetMedia struct {
	Kind             string `json:"kind"`
	URL              string `json:"url"`
	FallbackImageURL string `json:"fallback_image_url,omitempty"`
	AspectRatio      string `json:"aspect_ratio"`
}

// WidgetSchedule is the exact-second window. `on_expire_action` runs on the client the moment the
// server-adjusted clock passes `expires_at_utc`.
type WidgetSchedule struct {
	StartsAtUTC      string `json:"starts_at_utc"`
	ExpiresAtUTC     string `json:"expires_at_utc"`
	OnExpireAction   string `json:"on_expire_action"`
	FallbackWidgetID string `json:"fallback_widget_id,omitempty"`
}

// WidgetAction is what a tap does. `auto_apply_coupon` is still re-checked server-side at checkout.
type WidgetAction struct {
	Type            string `json:"type"`
	Route           string `json:"route,omitempty"`
	AutoApplyCoupon string `json:"auto_apply_coupon,omitempty"`
}

// WidgetCopy is the typographic content for a code-rendered banner (no media required).
type WidgetCopy struct {
	Eyebrow        string `json:"eyebrow,omitempty"`
	Headline       string `json:"headline,omitempty"`
	AccentHeadline string `json:"accent_headline,omitempty"`
	Body           string `json:"body,omitempty"`
	CodeLabel      string `json:"code_label,omitempty"`
	Code           string `json:"code,omitempty"`
	CTA            string `json:"cta,omitempty"`
}

// Widget is one ordered unit on a screen.
type Widget struct {
	WidgetID string          `json:"widget_id"`
	Type     string          `json:"type"`
	Slot     string          `json:"slot"`
	Priority int             `json:"priority"`
	Media    *WidgetMedia    `json:"media,omitempty"`
	Schedule *WidgetSchedule `json:"schedule,omitempty"`
	Action   *WidgetAction   `json:"action,omitempty"`
	Copy     *WidgetCopy     `json:"copy,omitempty"`
	// Section knobs mirrored from the feed plane (`contracts.SduiSection`) on the unit the section
	// publishes as. They are optional, carry no money, and are never evaluated by this plane: keeping
	// them here means a publish round-trips what the Studio authored instead of silently dropping it.
	ActiveWindows []storehours.TimeSlot `json:"activeWindows,omitempty"`
	MaxDistanceKm float64               `json:"maxDistanceKm,omitempty"`
	// InlineAds is the rail's inline sponsored-ads toggle (0208). nil means ON; there is no per-rail
	// count and no placement choice, so the old allowSponsored/maxAds pair is retired.
	InlineAds *bool  `json:"inlineAds,omitempty"`
	Vertical  string `json:"vertical,omitempty"`
	Screen    string `json:"screen,omitempty"`
	Hidden    bool   `json:"hidden,omitempty"`
}

// Payload is the stored/validated layout body (everything except server-injected envelope fields).
type Payload struct {
	SchemaVersion string      `json:"schema_version"`
	HeaderTheme   HeaderTheme `json:"header_theme"`
	Widgets       []Widget    `json:"widgets"`
	// Sections is the screen's feed plane. It lives in the same document as the header and the
	// widgets so one publish writes one row: a screen can never ship a new hero with an old section
	// list, or the reverse. Entries keep the section contract's camelCase keys (they are stored and
	// served back verbatim) while the envelope above stays snake_case.
	Sections []contracts.SduiSection `json:"sections,omitempty"`
}

// FieldError is one validation failure, addressed by a JSON path so the portal can point at a field.
type FieldError struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}

func (e FieldError) Error() string { return e.Path + ": " + e.Message }

// ValidationError carries every field error from one payload.
type ValidationError struct {
	Errors []FieldError `json:"errors"`
}

func (v *ValidationError) Error() string {
	if len(v.Errors) == 0 {
		return "sdui: invalid payload"
	}
	return fmt.Sprintf("sdui: %d validation error(s): %s", len(v.Errors), v.Errors[0].Error())
}

// DecodePayload parses a raw layout body with unknown fields rejected (strict contract) and returns
// the decoded payload plus any field errors. A syntax error is reported as a FieldError on `$`.
func DecodePayload(raw []byte) (*Payload, *ValidationError) {
	if len(raw) == 0 {
		return nil, &ValidationError{Errors: []FieldError{{Path: "$", Message: "payload is empty"}}}
	}
	if len(raw) > MaxPayloadBytes {
		return nil, &ValidationError{Errors: []FieldError{{Path: "$", Message: "payload exceeds 256 KiB"}}}
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	var p Payload
	if err := dec.Decode(&p); err != nil {
		return nil, &ValidationError{Errors: []FieldError{{Path: "$", Message: "malformed JSON: " + err.Error()}}}
	}
	if dec.More() {
		return nil, &ValidationError{Errors: []FieldError{{Path: "$", Message: "trailing data after the layout object"}}}
	}
	if verr := p.Validate(); verr != nil {
		return &p, verr
	}
	return &p, nil
}

// Validate enforces the complete schema-1.2 contract.
func (p *Payload) Validate() *ValidationError {
	var errs []FieldError
	add := func(path, msg string) { errs = append(errs, FieldError{Path: path, Message: msg}) }

	if p.SchemaVersion != SchemaVersion {
		add("schema_version", "must be "+SchemaVersion)
	}
	if !hexColorRe.MatchString(p.HeaderTheme.BackgroundHex) {
		add("header_theme.background_hex", "must be a #RRGGBB hex colour")
	}
	if !hexColorRe.MatchString(p.HeaderTheme.SearchBarBgHex) {
		add("header_theme.search_bar_bg_hex", "must be a #RRGGBB hex colour")
	}
	if !statusStyles[p.HeaderTheme.StatusBarStyle] {
		add("header_theme.status_bar_style", "must be light or dark")
	}
	if len(p.HeaderTheme.SearchPlaceholders) > 6 {
		add("header_theme.search_placeholders", "at most 6 rotating placeholders")
	}
	for i, hint := range p.HeaderTheme.SearchPlaceholders {
		if strings.TrimSpace(hint) == "" || len(hint) > 48 {
			add(fmt.Sprintf("header_theme.search_placeholders[%d]", i), "must be 1-48 characters")
		}
	}
	// The five-language maps are authored copy, so they carry the same bounds as the English fields
	// and one entry per shipped language. A hint list must match the English length exactly: the phone
	// rotates the hints in place, so a shorter list would drop a hint mid-cycle.
	for lang, hints := range p.HeaderTheme.SearchPlaceholdersI18n {
		base := fmt.Sprintf("header_theme.search_placeholders_i18n.%s", lang)
		if !locale.IsTranslated(lang) {
			add(base, "must be one of ta, kn, hi or ml")
			continue
		}
		if len(hints) != len(p.HeaderTheme.SearchPlaceholders) {
			add(base, "must carry the same number of hints as search_placeholders")
		}
		for i, hint := range hints {
			if strings.TrimSpace(hint) == "" || len(hint) > 48 {
				add(fmt.Sprintf("%s[%d]", base, i), "must be 1-48 characters")
			}
		}
	}
	knownTiles := make(map[string]struct{}, len(p.HeaderTheme.SectorTiles))
	for _, tile := range p.HeaderTheme.SectorTiles {
		knownTiles[tile.ID] = struct{}{}
	}
	for lang, copies := range p.HeaderTheme.SectorTilesI18n {
		base := fmt.Sprintf("header_theme.sector_tiles_i18n.%s", lang)
		if !locale.IsTranslated(lang) {
			add(base, "must be one of ta, kn, hi or ml")
			continue
		}
		for id, copy := range copies {
			if _, known := knownTiles[id]; !known {
				add(base+"."+id, "names no sector tile in this theme")
				continue
			}
			if len([]rune(copy.Label)) > 24 {
				add(base+"."+id+".label", "at most 24 characters")
			}
			if len([]rune(copy.Subtitle)) > 40 {
				add(base+"."+id+".subtitle", "at most 40 characters")
			}
		}
	}
	if len(p.HeaderTheme.SectorTiles) > 6 {
		add("header_theme.sector_tiles", "at most 6 sector tiles")
	}
	tileIDs := make(map[string]int, len(p.HeaderTheme.SectorTiles))
	for i, tile := range p.HeaderTheme.SectorTiles {
		base := fmt.Sprintf("header_theme.sector_tiles[%d]", i)
		if !widgetIDRe.MatchString(tile.ID) {
			add(base+".id", "must be lower-case letters, digits or underscores (3-64 chars)")
		} else if prev, dup := tileIDs[tile.ID]; dup {
			add(base+".id", fmt.Sprintf("duplicate of header_theme.sector_tiles[%d].id", prev))
		} else {
			tileIDs[tile.ID] = i
		}
		if strings.TrimSpace(tile.Label) == "" || len(tile.Label) > 24 {
			add(base+".label", "must be 1-24 characters")
		}
		if len(tile.Subtitle) > 40 {
			add(base+".subtitle", "at most 40 characters")
		}
		if len(tile.Badge) > 12 {
			add(base+".badge", "at most 12 characters")
		}
		if !hexColorRe.MatchString(tile.AccentHex) {
			add(base+".accent_hex", "must be a #RRGGBB hex colour")
		}
		if !contains(SectorApps, tile.App) {
			add(base+".app", "must be mart, food or pharma")
		}
		if tile.Route != "" && !strings.HasPrefix(tile.Route, "faazio://") {
			add(base+".route", "must start with faazio://")
		}
		// Optional tile artwork: an absolute image URL or a registry media key. The app resolves it
		// and falls back to its own sector art, so an unusable value is a validation error, not art.
		if img := strings.TrimSpace(tile.ImageURL); img != "" {
			if len(img) > 512 || !validTileImage(img) {
				add(base+".image_url", "must be an https image URL or a media key")
			}
		}
	}

	// A layout may ship its header theme before any hero widget exists: an empty widget list is valid.
	if len(p.Widgets) > 30 {
		add("widgets", "at most 30 widgets per layout")
	}

	ids := make(map[string]int, len(p.Widgets))
	priorities := make(map[int]string, len(p.Widgets))
	for i, w := range p.Widgets {
		base := fmt.Sprintf("widgets[%d]", i)
		if !widgetIDRe.MatchString(w.WidgetID) {
			add(base+".widget_id", "must be lower-case letters, digits or underscores (3-64 chars)")
		} else if prev, dup := ids[w.WidgetID]; dup {
			add(base+".widget_id", fmt.Sprintf("duplicate of %s", fmt.Sprintf("widgets[%d].widget_id", prev)))
		} else {
			ids[w.WidgetID] = i
		}
		if !contains(WidgetTypes, w.Type) {
			add(base+".type", "unknown widget type "+w.Type)
		}
		if !contains(Slots, w.Slot) {
			add(base+".slot", "unknown slot "+w.Slot)
		}
		if w.Priority < 1 {
			add(base+".priority", "must be 1 or greater")
		} else if prev, dup := priorities[w.Priority]; dup {
			add(base+".priority", fmt.Sprintf("duplicate of %s", prev))
		} else {
			priorities[w.Priority] = base + ".priority"
		}

		if w.Media != nil {
			if !mediaKinds[w.Media.Kind] {
				add(base+".media.kind", "must be image, lottie or video")
			}
			if w.Media.URL != "" && !strings.HasPrefix(w.Media.URL, "https://") {
				add(base+".media.url", "must be an https:// CDN URL")
			}
			if w.Media.FallbackImageURL != "" && !strings.HasPrefix(w.Media.FallbackImageURL, "https://") {
				add(base+".media.fallback_image_url", "must be an https:// CDN URL")
			}
			if w.Media.AspectRatio != "" && w.Media.AspectRatio != HeroAspectRatio {
				add(base+".media.aspect_ratio", "must be "+HeroAspectRatio+" — the app hero is a fixed "+HeroAspectRatio+" frame")
			}
		}

		if w.Schedule != nil {
			start, serr := time.Parse(time.RFC3339, w.Schedule.StartsAtUTC)
			if serr != nil {
				add(base+".schedule.starts_at_utc", "must be an RFC3339 UTC timestamp")
			}
			exp, eerr := time.Parse(time.RFC3339, w.Schedule.ExpiresAtUTC)
			if eerr != nil {
				add(base+".schedule.expires_at_utc", "must be an RFC3339 UTC timestamp")
			}
			if serr == nil && eerr == nil && !exp.After(start) {
				add(base+".schedule.expires_at_utc", "must be after starts_at_utc")
			}
			if !expireActs[w.Schedule.OnExpireAction] {
				add(base+".schedule.on_expire_action", "must be SWAP_TO_FALLBACK or LOCK_OVERLAY")
			}
			if w.Schedule.OnExpireAction == "SWAP_TO_FALLBACK" && strings.TrimSpace(w.Schedule.FallbackWidgetID) == "" {
				add(base+".schedule.fallback_widget_id", "required when on_expire_action is SWAP_TO_FALLBACK")
			}
		}

		if w.Action != nil {
			if !actionTypes[w.Action.Type] {
				add(base+".action.type", "must be DEEP_LINK or NONE")
			}
			if w.Action.Type == "DEEP_LINK" && !strings.HasPrefix(w.Action.Route, "faazio://") {
				add(base+".action.route", "must start with faazio://")
			}
			if w.Action.AutoApplyCoupon != "" && !couponRe.MatchString(w.Action.AutoApplyCoupon) {
				add(base+".action.auto_apply_coupon", "must be 3-24 upper-case letters or digits")
			}
		}

		if w.Copy != nil {
			caps := map[string]int{
				"eyebrow": 32, "headline": 60, "accent_headline": 12,
				"body": 120, "code_label": 12, "code": 24, "cta": 28,
			}
			vals := map[string]string{
				"eyebrow": w.Copy.Eyebrow, "headline": w.Copy.Headline, "accent_headline": w.Copy.AccentHeadline,
				"body": w.Copy.Body, "code_label": w.Copy.CodeLabel, "code": w.Copy.Code, "cta": w.Copy.CTA,
			}
			for field, limit := range caps {
				if len(vals[field]) > limit {
					add(base+".copy."+field, fmt.Sprintf("must be %d characters or fewer", limit))
				}
			}
		}
		// A hero is authored as a single poster image (copy/CTA/coupon optional, carried by the
		// artwork). Legacy code-only heroes with copy and no media are still accepted, but an empty
		// widget with neither has nothing to render.
		if w.Type == "HERO_PROMO_BANNER" && (w.Media == nil || w.Media.URL == "") && w.Copy == nil {
			add(base+".media", "HERO_PROMO_BANNER needs a poster image or copy")
		}
		// Same bounds the portal's schema enforces, so the widget plane never stores a knob the app
		// would have to clamp at render time.
		if w.MaxDistanceKm < 0 || w.MaxDistanceKm > 100 {
			add(base+".maxDistanceKm", "must be between 0 and 100")
		}
		if _, err := storehours.NormalizeSlots(&w.ActiveWindows); err != nil {
			add(base+".activeWindows", err.Error())
		}
	}

	// Fallback ids are resolved only after every widget id is known.
	for i, w := range p.Widgets {
		if w.Schedule == nil || w.Schedule.OnExpireAction != "SWAP_TO_FALLBACK" {
			continue
		}
		fb := strings.TrimSpace(w.Schedule.FallbackWidgetID)
		if fb == "" {
			continue
		}
		if fb == w.WidgetID {
			add(fmt.Sprintf("widgets[%d].schedule.fallback_widget_id", i), "cannot point at itself")
		} else if _, ok := ids[fb]; !ok {
			add(fmt.Sprintf("widgets[%d].schedule.fallback_widget_id", i), "fallback widget "+fb+" is not in this layout")
		}
	}

	errs = append(errs, validatePayloadSections(p.Sections)...)
	// The field loop above reports the bounds it can address by path; validSections holds the full
	// reference schema (per-ref id lengths, chips, campaigns). Any section set it rejects is
	// refused here too, so the publish path bounds a stored document exactly as the Studio's editor does.
	if len(errs) == 0 && len(p.Sections) > 0 && !validSections(p.Sections) {
		add("sections", "one or more sections exceed the documented bounds")
	}

	if len(errs) > 0 {
		return &ValidationError{Errors: errs}
	}
	return nil
}

// validatePayloadSections bounds the feed plane stored beside the header and widgets. Every id is a
// bounded reference the compile pass resolves, so a published layout can never grow the stored
// document — or the compile — without limit. Vertical and screen, when present, must name a real
// surface: a section filed under a typo would silently never reach the app.
func validatePayloadSections(sections []contracts.SduiSection) []FieldError {
	var errs []FieldError
	add := func(path, msg string) { errs = append(errs, FieldError{Path: path, Message: msg}) }

	if len(sections) > maxSections {
		add("sections", fmt.Sprintf("at most %d sections per screen", maxSections))
	}
	seen := make(map[string]int, len(sections))
	for i, section := range sections {
		base := fmt.Sprintf("sections[%d]", i)
		id := strings.TrimSpace(section.ID)
		if id == "" || len(id) > maxSectionIDLen {
			add(base+".id", fmt.Sprintf("must be 1-%d characters", maxSectionIDLen))
		} else if prev, dup := seen[id]; dup {
			add(base+".id", fmt.Sprintf("duplicate of sections[%d].id", prev))
		} else {
			seen[id] = i
		}
		if len(section.Title) > maxTitleLen {
			add(base+".title", fmt.Sprintf("must be %d characters or fewer", maxTitleLen))
		}
		if strings.EqualFold(strings.TrimSpace(section.Kind), "heroCarousel") ||
			isLegacyHeroSectionID(section.ID) {
			add(base+".kind", "heroCarousel is retired — publish the hero banner on the widget plane")
		}
		if len(section.Subtitle) > maxSubtitleLen {
			add(base+".subtitle", fmt.Sprintf("must be %d characters or fewer", maxSubtitleLen))
		}
		if v := strings.ToLower(strings.TrimSpace(section.Vertical)); v != "" && !contains(Verticals, v) {
			add(base+".vertical", "must be mart, food or pharma")
		}
		if s := strings.ToLower(strings.TrimSpace(section.Screen)); s != "" && !contains(Screens, s) {
			add(base+".screen", "unknown screen "+section.Screen)
		}
		if len(section.ProductIDs) > maxRefs {
			add(base+".productIds", fmt.Sprintf("at most %d pinned products", maxRefs))
		}
		if len(section.StoreIDs) > maxRefs {
			add(base+".storeIds", fmt.Sprintf("at most %d pinned stores", maxRefs))
		}
		if section.MaxDistanceKm < 0 || section.MaxDistanceKm > 100 {
			add(base+".maxDistanceKm", "must be between 0 and 100")
		}
		if _, err := storehours.NormalizeSlots(&section.ActiveWindows); err != nil {
			add(base+".activeWindows", err.Error())
		}
	}
	return errs
}

// validatePreviewSections validates an unsaved section draft exactly as the publish path bounds a
// stored document, so a draft that cannot publish cannot be previewed either: a duplicate id, an
// unknown vertical or a field past its budget is a 422 here, not a document that only fails at
// publish time.
//
// An empty draft is valid. Every rail can be deleted, and `sections: []` is a document the publish
// plane accepts (a screen that ships its header theme and widgets only), so the canvas compiles it to
// nothing instead of answering a 400 the Studio can do nothing with.
func validatePreviewSections(sections []contracts.SduiSection) *ValidationError {
	errs := validatePayloadSections(sections)
	if len(errs) == 0 && len(sections) > 0 && !validSections(sections) {
		errs = append(errs, FieldError{Path: "sections", Message: "one or more sections exceed the documented bounds"})
	}
	if len(errs) > 0 {
		return &ValidationError{Errors: errs}
	}
	return nil
}

// AsValidationError reports whether err is a payload validation failure.
func AsValidationError(err error) (*ValidationError, bool) {
	var ve *ValidationError
	if errors.As(err, &ve) {
		return ve, true
	}
	return nil, false
}

// tileImagePrefixes are the accepted shapes of an authored sector-tile image: an https CDN URL or a
// media registry key that the client resolves through its media base.
var tileImagePrefixes = []string{"https://", "http://", "r2:", "/"}

// validTileImage reports whether a published sector-tile image can be resolved by the client.
func validTileImage(raw string) bool {
	for _, prefix := range tileImagePrefixes {
		if strings.HasPrefix(raw, prefix) && len(raw) > len(prefix) {
			return true
		}
	}
	return false
}

// isLegacyHeroSectionID reports the retired section-plane hero ids. The hero banner lives only on
// the widget plane (`HERO_PROMO_BANNER`), so a publish carrying one of these is refused.
func isLegacyHeroSectionID(id string) bool {
	switch strings.TrimSpace(id) {
	case "adBanner", "martHero", "foodHero", "pharmaHero":
		return true
	}
	return false
}

func contains(list []string, v string) bool {
	for _, s := range list {
		if s == v {
			return true
		}
	}
	return false
}
