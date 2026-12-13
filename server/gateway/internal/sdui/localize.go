package sdui

import (
	"strings"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/locale"
)

// One published layout serves all five languages. The Studio authors the localized copy as
// `*_i18n` maps on the section, its chips and its banners (0214); this file resolves them into the
// plain `title` / `subtitle` / `seeAllLabel` / `label` fields the phone already renders, for the
// language the request asked for. English is the source, so an `en` request is answered as-is and a
// blank translation falls back instead of leaving a blank label on the screen. The layout document
// itself is never mutated: every slice is copied before a value is replaced, exactly as
// NormalizeKinds promises.

// pickLocalized resolves one translated value: the language's own `*_i18n` entry first, then the
// legacy Tamil column (`titleTa`, 0107), then English. A blank entry means "not authored yet".
func pickLocalized(values map[string]string, lang, legacyTa, fallback string) string {
	if lang == locale.English {
		return fallback
	}
	if v := strings.TrimSpace(values[lang]); v != "" {
		return v
	}
	if lang == locale.Tamil {
		if v := strings.TrimSpace(legacyTa); v != "" {
			return v
		}
	}
	return fallback
}

// localizedSections returns the document's sections with every authored copy resolved for lang. An
// English request (or an unknown language) is returned untouched, and so is a section that carries
// no `*_i18n` map at all — a payload published before 0214 compiles exactly as it did.
func localizedSections(sections []contracts.SduiSection, lang string) []contracts.SduiSection {
	if len(sections) == 0 || lang == "" || lang == locale.English {
		return sections
	}
	out := make([]contracts.SduiSection, len(sections))
	for i, section := range sections {
		if len(section.TitleI18n) > 0 {
			section.Title = pickLocalized(section.TitleI18n, lang, section.TitleTa, section.Title)
		} else if v := pickLocalized(nil, lang, section.TitleTa, section.Title); v != section.Title {
			section.Title = v
		}
		section.Subtitle = pickLocalized(section.SubtitleI18n, lang, "", section.Subtitle)
		section.SeeAllLabel = pickLocalized(section.SeeAllLabelI18n, lang, "", section.SeeAllLabel)
		if len(section.Chips) > 0 {
			chips := make([]contracts.SduiChip, len(section.Chips))
			copy(chips, section.Chips)
			for j := range chips {
				chips[j].Label = pickLocalized(chips[j].LabelI18n, lang, "", chips[j].Label)
			}
			section.Chips = chips
		}
		if len(section.Banners) > 0 {
			banners := make([]contracts.SduiBanner, len(section.Banners))
			copy(banners, section.Banners)
			for j := range banners {
				banners[j].Title = pickLocalized(banners[j].TitleI18n, lang, "", banners[j].Title)
				banners[j].Subtitle = pickLocalized(banners[j].SubtitleI18n, lang, "", banners[j].Subtitle)
			}
			section.Banners = banners
		}
		out[i] = section
	}
	return out
}

// validI18nValues bounds one authored five-language map: at most one entry per shipped language
// and each value inside the field's own character budget. English is allowed alongside the four
// translations because the Studio posts the source next to them; nil is a legacy payload.
func validI18nValues(values map[string]string, maxRunes int) bool {
	if values == nil {
		return true
	}
	if len(values) > len(locale.Languages) {
		return false
	}
	for lang, value := range values {
		if !locale.IsLanguage(lang) {
			return false
		}
		if len([]rune(value)) > maxRunes {
			return false
		}
	}
	return true
}

// localizedTheme resolves the header theme's rotating search hints and sector-tile copy for lang. The
// hints are positional (the phone rotates them in order), so a language either carries the same count
// or falls back to the English list as a whole — a half-translated rotation would switch languages
// mid-cycle. A tile is matched by id so a translation can never move a chip to another app.
func localizedTheme(theme HeaderTheme, lang string) HeaderTheme {
	if lang == "" || lang == locale.English {
		return theme
	}
	if hints := theme.SearchPlaceholdersI18n[lang]; len(hints) == len(theme.SearchPlaceholders) && len(hints) > 0 {
		theme.SearchPlaceholders = append([]string(nil), hints...)
	}
	if len(theme.SectorTiles) == 0 || len(theme.SectorTilesI18n[lang]) == 0 {
		return theme
	}
	tiles := make([]SectorTile, len(theme.SectorTiles))
	copy(tiles, theme.SectorTiles)
	for i := range tiles {
		entry, ok := theme.SectorTilesI18n[lang][tiles[i].ID]
		if !ok {
			continue
		}
		if v := strings.TrimSpace(entry.Label); v != "" {
			tiles[i].Label = v
		}
		if v := strings.TrimSpace(entry.Subtitle); v != "" {
			tiles[i].Subtitle = v
		}
	}
	theme.SectorTiles = tiles
	return theme
}
