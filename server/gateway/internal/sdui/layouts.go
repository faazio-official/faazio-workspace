package sdui

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"github.com/faazio/server/gateway/internal/contracts"
)

// Layouts is the SDUI section plane, served from the same Postgres control store that holds the
// header theme and the widgets (admins.sdui_layout_versions / admins.sdui_layout_pointers). There is
// no sidecar layout document any more: one publish writes one version row, so the sections a
// shopper sees and the widgets above them always come from the same publish. Sections are stored
// as authored (ids, not joined rows) and hydrated by the compile pass per request.
// layoutReader is the one read the section plane needs from the control store, so the compiler can be
// wired to any store implementation (Postgres in production, an in-memory fake in tests).
type layoutReader interface {
	Resolve(ctx context.Context, vertical, screen, district string) (LiveLayout, error)
}

type Layouts struct{ store layoutReader }

// The surface names every SDUI endpoint and document is keyed by. screenHome is the only screen the
// control plane ships today; the pointer table already keys on it for the next one.
const (
	verticalHome   = "home"
	verticalMart   = "mart"
	verticalFood   = "food"
	verticalPharma = "pharma"
	screenHome     = "home"
)

// NewLayouts reads the published section plane from the control store.
func NewLayouts(store layoutReader) *Layouts { return &Layouts{store: store} }

// Home returns one surface's sections for the PAN_INDIA scope, plus the layout version the ETag is
// built from.
func (l *Layouts) Home(ctx context.Context, vertical string) ([]contracts.SduiSection, int64, error) {
	sections, version, _, err := l.resolve(ctx, vertical, "")
	return sections, version, err
}

// HomeFor returns the sections of a district's own document. A district with no published document
// (or one whose document carries no sections yet) answers contracts.ErrLayoutNotFound, so the caller
// keeps serving PAN_INDIA instead of inventing an override.
func (l *Layouts) HomeFor(ctx context.Context, vertical, district string) ([]contracts.SduiSection, int64, error) {
	district = contracts.CanonicalDistrict(district)
	if district == "" {
		return l.Home(ctx, vertical)
	}
	sections, version, districtSet, err := l.resolve(ctx, vertical, district)
	if err != nil {
		return nil, 0, err
	}
	if !districtSet {
		return nil, 0, contracts.ErrLayoutNotFound
	}
	return sections, version, nil
}

// resolve reads the scope's published payload. A scope with no published version serves the shipped
// layout for its surface rather than an error — except Mart, which ships no sections: a Mart scope that
// was never published resolves to an empty section list, so the app can say "nothing is published here
// yet" instead of rendering demo rails nobody authored.
func (l *Layouts) resolve(ctx context.Context, vertical, district string) ([]contracts.SduiSection, int64, bool, error) {
	live, err := l.store.Resolve(ctx, vertical, screenHome, district)
	if errors.Is(err, ErrVersionNotFound) {
		slog.WarnContext(ctx, "sdui: no published layout for scope",
			"vertical", vertical, "district", district)
		if vertical == verticalMart {
			return []contracts.SduiSection{}, 0, false, nil
		}
		return defaultSectionsFor(vertical), 0, false, nil
	}
	if err != nil {
		return nil, 0, false, err
	}
	var payload Payload
	if err := json.Unmarshal(live.Payload, &payload); err != nil {
		return nil, 0, false, fmt.Errorf("%w: %w", errPayloadUnreadable, err)
	}
	if payload.Sections == nil {
		// A document published before the section plane moved into the payload: it carries a header
		// and widgets but no sections. Serving the widgets with no rail under them is a broken screen,
		// so the shipped sections keep the surface whole until the next publish writes sections too —
		// Mart, which ships no sections, stays honestly empty.
		slog.WarnContext(ctx, "sdui: published layout carries no sections",
			"vertical", vertical, "district", district, "version", live.VersionNum)
		if vertical == verticalMart {
			return []contracts.SduiSection{}, int64(live.VersionNum), live.DistrictSet, nil
		}
		return defaultSectionsFor(vertical), int64(live.VersionNum), live.DistrictSet, nil
	}
	return payload.Sections, int64(live.VersionNum), live.DistrictSet, nil
}


// shippedSectionsOrEmpty is the shipped layout of a surface, or an empty list for a surface that
// ships no sections (Mart). The Studio then edits an empty document and says "nothing is published
// here yet", instead of showing demo rails the app will never draw.
func shippedSectionsOrEmpty(vertical string) []contracts.SduiSection {
	if vertical == verticalMart {
		return []contracts.SduiSection{}
	}
	return defaultSectionsFor(vertical)
}

// defaultSectionsFor splits the shipped layout by surface. The document predates the Studio's
// vertical field on every section, so ownership is decided the way the feeds always decided it: the
// explicit vertical when present, else the feed allowlist, else the id prefix.
func defaultSectionsFor(vertical string) []contracts.SduiSection {
	all, err := defaultHomeSections()
	if err != nil {
		slog.Error("sdui: shipped layout is invalid", "err", err)
		return nil
	}
	out := make([]contracts.SduiSection, 0, len(all))
	for _, section := range all {
		if surfaceOf(section) == vertical {
			out = append(out, section)
		}
	}
	return out
}

// surfaceOf names the surface a stored section belongs to. `vertical` is authoritative when the
// Studio authored it; a document that predates the field keeps the id-based ownership the feeds
// were built around.
func surfaceOf(section contracts.SduiSection) string {
	if v := strings.ToLower(strings.TrimSpace(section.Vertical)); v != "" {
		return v
	}
	switch {
	case inSet(foodSectionIDs, section.ID):
		return verticalFood
	case inSet(pharmaSectionIDs, section.ID):
		return verticalPharma
	case strings.HasPrefix(section.ID, verticalMart):
		return verticalMart
	case strings.HasPrefix(section.ID, verticalFood):
		return verticalFood
	case strings.HasPrefix(section.ID, verticalPharma):
		return verticalPharma
	}
	return verticalHome
}

func inSet(set map[string]struct{}, id string) bool {
	_, ok := set[id]
	return ok
}
