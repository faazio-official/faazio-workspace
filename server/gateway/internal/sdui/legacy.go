package sdui

import (
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
)

// LegacySectionKinds maps a pre-`kind` layout document's section id to the canonical widget kind it
// renders as. Mongo still holds documents written before the Studio added `kind`; the compile pass
// normalizes them here so `/sdui/home` always ships an explicit kind and the portal/phone never have
// to guess. Keep this table identical to LEGACY_SECTION_KIND in client/web/platform/src/lib/sdui/
// studio.ts and LEGACY_KIND in client/mobile/src/features/home/HomeView.tsx.
var LegacySectionKinds = map[string]string{
	"adBanner":             "heroCarousel",
	"diningSpecials":       "productRail",
	"hotBrandDeals":        "adShelves",
	"coinsPromo":           "promoPair",
	"dealsOfDay":           "productRail",
	"sponsoredRail":        "adRail",
	"mostRatedDining":      "storeRail",
	"recentlyViewedMart":   "recentRail",
	"recentlyViewedFood":   "recentRail",
	"recentlyViewedPharma": "recentRail",
	"nearbyOffers":         "geoRail",
	"mens":                 "audienceGrid",
	"womens":               "audienceGrid",
	"childrens":            "audienceGrid",
	"hairSkinCare":         "audienceGrid",
	"filterFeed":           "chipGrid",
	"feedLoading":          "feedLoading",
	// The Mart/Food/Pharma sub-app rails. They were never part of the shipped MAIN_HOME document, so a
	// Studio-published copy of them carries no kind at all; without an entry here the phone received
	// sections whose `kind` was absent (NormalizeKinds had nothing to fall back to) and silently
	// rendered nothing. Keep these in lockstep with sectionKinds and with the realm-specific leaves in
	// default_layout.json.
	"martHero":         "heroCarousel",
	"martDeals":        "productRail",
	"martEssentials":   "productRail",
	"foodHero":         "heroCarousel",
	"foodSpecials":     "dishRail",
	"mostRatedVenues":  "storeRail",
	"pharmaHero":       "heroCarousel",
	"pharmaPopular":    "productRail",
	"pharmaEssentials": "productRail",
}

// KindOf resolves the kind a stored section renders as: its explicit kind when it is a known preset,
// else the legacy id map, else the raw stored kind (which publish validation already accepted).
//
// `foodSpecials` is the one doc that kept its id while its card shape changed: it was a
// `productRail` (catalog products) and is now a `dishRail` (directory.menus dishes), because a Food
// shop has no catalogue row at all. A document published before that change still carries the old
// kind, so the id wins here — otherwise the rail would keep serving the legacy product rows forever.
func KindOf(section contracts.SduiSection) string {
	if section.ID == "foodSpecials" {
		return "dishRail"
	}
	if section.Kind != "" && sectionKinds[section.Kind] {
		return section.Kind
	}
	if kind, ok := LegacySectionKinds[section.ID]; ok {
		return kind
	}
	return section.Kind
}

// NormalizeKinds returns the sections with every legacy row carrying its canonical kind. It is a
// copy: the caller's slice (a cached layout document) is never mutated. A row that leaves Kind empty
// — every document written before the Studio had a kind field — is stamped from
// LegacySectionKinds. An authored kind always wins, except on `foodSpecials`: that id changed card
// shape (product rows → menu dishes), so a document that still says `productRail` is corrected here.
// Accepting or rejecting any other kind is publish validation's job (control.go Validate), not the
// read path's.
func NormalizeKinds(sections []contracts.SduiSection) []contracts.SduiSection {
	out := make([]contracts.SduiSection, len(sections))
	for i, section := range sections {
		if section.ID == "foodSpecials" {
			section.Kind = "dishRail"
		} else if section.Kind == "" {
			if legacy, ok := LegacySectionKinds[section.ID]; ok {
				section.Kind = legacy
			}
		}
		out[i] = section
	}
	return out
}

// istZone is India Standard Time. Dayparting windows are authored in IST ("HH:MM"), so the compile
// pass compares against the same clock the shopper reads on their phone.
var istZone = time.FixedZone("IST", 5*60*60+30*60)

// parseClock reads a 24-hour "HH:MM" clock (a leading zero is optional). ok=false for an empty or
// malformed value: the fields must be numeric, exactly two of them, and in range.
func parseClock(value string) (minutes int, ok bool) {
	hourText, minuteText, found := strings.Cut(strings.TrimSpace(value), ":")
	if !found || strings.Contains(minuteText, ":") {
		return 0, false
	}
	hour, err := strconv.Atoi(strings.TrimSpace(hourText))
	if err != nil {
		return 0, false
	}
	minute, err := strconv.Atoi(strings.TrimSpace(minuteText))
	if err != nil {
		return 0, false
	}
	if hour < 0 || hour > 23 || minute < 0 || minute > 59 {
		return 0, false
	}
	return hour*60 + minute, true
}

// LiveInWindow reports whether an IST dayparting window ("HH:MM"–"HH:MM") contains now. Both ends
// empty means always live; one end set means open-ended on the other side; from > to wraps midnight
// (18:00–02:00). A malformed bound is treated as unset rather than hiding the section.
func LiveInWindow(from, to string, now time.Time) bool {
	start, hasStart := parseClock(from)
	end, hasEnd := parseClock(to)
	if !hasStart && !hasEnd {
		return true
	}
	local := now.In(istZone)
	at := local.Hour()*60 + local.Minute()
	switch {
	case hasStart && hasEnd && start <= end:
		return at >= start && at < end
	case hasStart && hasEnd:
		// Wraps midnight.
		return at >= start || at < end
	case hasStart:
		return at >= start
	default:
		return at < end
	}
}

// SectionLive reports whether a section is renderable now: its IST window contains now and, when it
// names districts, the shopper's district is one of them. A district-scoped section is omitted while
// the shopper's district is unresolved — the feed never guesses a location.
func SectionLive(section contracts.SduiSection, district string, now time.Time) bool {
	if !sectionWindowLive(section, now) {
		return false
	}
	if len(section.DistrictIDs) == 0 {
		return true
	}
	district = strings.ToUpper(strings.TrimSpace(district))
	for _, id := range section.DistrictIDs {
		if strings.EqualFold(strings.TrimSpace(id), district) {
			return true
		}
	}
	return false
}

// sectionWindowLive decides the section's IST liveness. ActiveWindows, when authored, replaces the
// single ActiveFrom/ActiveTo pair: the section is live inside ANY one of them, each with the same
// wrap-midnight and open-ended rules as a daypart. Empty means all day, never "off".
func sectionWindowLive(section contracts.SduiSection, now time.Time) bool {
	if len(section.ActiveWindows) == 0 {
		return LiveInWindow(section.ActiveFrom, section.ActiveTo, now)
	}
	for _, window := range section.ActiveWindows {
		if LiveInWindow(window.Start, window.End, now) {
			return true
		}
	}
	return false
}

// haversineKm is the great-circle distance between two coordinates in kilometres. Distance thresholds
// are straight-line, matching distanceKm on the nearby read: a road-network radius is not available
// offline, and inventing one would silently exclude shoppers the author never meant to exclude.
func haversineKm(lat1, lng1, lat2, lng2 float64) float64 {
	const earthRadiusKm = 6371.0088
	rad := func(deg float64) float64 { return deg * 3.141592653589793 / 180 }
	dLat := rad(lat2 - lat1)
	dLng := rad(lng2 - lng1)
	a := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(rad(lat1))*math.Cos(rad(lat2))*math.Sin(dLng/2)*math.Sin(dLng/2)
	return 2 * earthRadiusKm * math.Asin(math.Sqrt(a))
}

// liveBanners drops the slides outside their IST window, preserving the authored order.
func liveBanners(banners []contracts.SduiBanner, now time.Time) []contracts.SduiBanner {
	if len(banners) == 0 {
		return banners
	}
	out := make([]contracts.SduiBanner, 0, len(banners))
	for _, banner := range banners {
		if LiveInWindow(banner.ActiveFrom, banner.ActiveTo, now) {
			out = append(out, banner)
		}
	}
	return out
}

// SortModes are the accepted row orders for a section. "most_bought" ranks by recent paid-order unit
// volume (ProductSalesRanker); it is applied by the compile pass, which has the ranker.
var SortModes = []string{"newest", "discount", "top_rated", "price_asc", "most_bought"}

// discountPercent is the card's discount, derived only from an authored MRP above the price.
func discountPercent(p contracts.Product) int64 {
	if p.OriginalPrice == nil || *p.OriginalPrice <= p.Price || *p.OriginalPrice == 0 {
		return 0
	}
	return (*p.OriginalPrice - p.Price) * 100 / *p.OriginalPrice
}

// SortProducts orders the resolved rows of one rail deterministically. "newest" keeps the feeder's
// newest-first order; every other mode is a stable sort with the id as the final tiebreak so two
// equal rows never swap between requests.
func SortProducts(rows []contracts.Product, order string) {
	switch order {
	case "discount":
		sort.SliceStable(rows, func(i, j int) bool {
			di, dj := discountPercent(rows[i]), discountPercent(rows[j])
			if di != dj {
				return di > dj
			}
			return rows[i].ID < rows[j].ID
		})
	case "top_rated":
		sort.SliceStable(rows, func(i, j int) bool {
			if rows[i].Rating != rows[j].Rating {
				return rows[i].Rating > rows[j].Rating
			}
			return rows[i].ID < rows[j].ID
		})
	case "price_asc":
		sort.SliceStable(rows, func(i, j int) bool {
			if rows[i].Price != rows[j].Price {
				return rows[i].Price < rows[j].Price
			}
			return rows[i].ID < rows[j].ID
		})
	}
}

// SortStores orders a store rail's rows: "top_rated" by rating, "newest" (and the zero value) keeps
// the directory's order, anything else is left alone.
func SortStores(rows []contracts.Store, order string) {
	if order != "top_rated" {
		return
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].Rating != rows[j].Rating {
			return rows[i].Rating > rows[j].Rating
		}
		return rows[i].ID < rows[j].ID
	})
}
