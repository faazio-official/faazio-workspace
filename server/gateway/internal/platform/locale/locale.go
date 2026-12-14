// Package locale holds the small input rules for the translated (non-English) copy the seller
// portal and the super-admin console author. Kept server-side so a direct API call cannot store the
// wrong script in a translated column — the portal also validates, but the gateway is the authority.
//
// The platform ships five languages: en (English), ta (Tamil), kn (Kannada), hi (Hindi) and ml
// (Malayalam). A field in language X accepts only X's script plus the neutral characters every
// language needs — digits, whitespace, light punctuation, the rupee sign and a unit/dosage suffix such
// as "500g", "1kg", "100ml", "650mg" or "1L". An empty string is valid in every language: "not
// translated yet" falls back to English on read, so a blank field is never an error.
package locale

import (
	"strings"
	"unicode"
)

// English is the fallback language: a row with no translation of the selected language is served in
// English rather than left blank.
const English = "en"

// Tamil is the first translated language and the one the platform's own machinery (the
// transliteration, the `name_ta`/`titleTa` columns) was built for first. It is a named constant so
// a caller never writes the two-letter code beside a comment that has to keep it right.
const Tamil = "ta"

// Languages is the closed set the platform ships, in display order. A new language is added here, in
// the DB CHECK constraints (migration 0214) and in client/mobile/src/lib/languages.ts.
var Languages = []string{"en", "ta", "kn", "hi", "ml"}

// Translated holds the languages that must be authored; English is the source, not a translation.
var Translated = []string{"ta", "kn", "hi", "ml"}

// IsLanguage reports whether lang is one of the five shipped languages.
func IsLanguage(lang string) bool {
	for _, l := range Languages {
		if l == lang {
			return true
		}
	}
	return false
}

// IsTranslated reports whether lang is one of the four translated languages.
func IsTranslated(lang string) bool {
	for _, l := range Translated {
		if l == lang {
			return true
		}
	}
	return false
}

// scriptRange is the Unicode block a language is written in.
type scriptRange struct{ lo, hi rune }

var scripts = map[string]scriptRange{
	"ta": {'\u0B80', '\u0BFF'}, // Tamil
	"kn": {'\u0C80', '\u0CFF'}, // Kannada
	"hi": {'\u0900', '\u097F'}, // Devanagari (Hindi)
	"ml": {'\u0D00', '\u0D7F'}, // Malayalam
}

// neutralPunctuation is shared by every language: list separators, light punctuation and the rupee
// sign the price copy carries. A translated field legitimately holds "காய்கறி, பழங்கள் (₹50)".
const neutralPunctuation = ".,-–—/()&%!?'\"+:;₹|*"

// asciiLetters is the Latin alphabet a unit/dosage suffix may keep, so "Dolo 650mg" or
// "Aashirvaad Atta 5kg" never turns a pack size into a spelling the catalog cannot compare.
const asciiLetters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"

// IsValidLocalizedText reports whether s is plain text in lang's own script plus the neutral
// characters every language shares. An empty string is valid. An unknown language is not valid: a
// caller must name one of Languages rather than silently accept any script.
//
// A Latin run is accepted only inside a token that also holds a digit ("500g", "1L", "650mg"), so a
// price, weight or dosage suffix survives transliteration while English prose in a Tamil field does not.
func IsValidLocalizedText(lang, s string) bool {
	lang = strings.ToLower(strings.TrimSpace(lang))
	if !IsLanguage(lang) {
		return false
	}
	if s == "" {
		return true
	}
	// English is the source language: Latin letters, digits and the neutral set, nothing else.
	if lang == English {
		for _, r := range s {
			switch {
			case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z':
			case r >= '0' && r <= '9':
			case unicode.IsSpace(r):
			case strings.ContainsRune(neutralPunctuation, r):
			default:
				return false
			}
		}
		return true
	}
	block := scripts[lang]
	for _, token := range strings.Fields(s) {
		if !validToken(block, token) {
			return false
		}
	}
	return true
}

// IsTamilText keeps the named check the catalog/category write paths use for their Tamil copy; it is
// the ta case of IsValidLocalizedText.
func IsTamilText(s string) bool {
	return IsValidLocalizedText("ta", s)
}

// validToken checks one whitespace-delimited token. The whole token is scanned so an English word
// cannot hide next to a digit ("100g Milk"). A hyphenated or apostrophised label stays one token
// because a translated compound such as "ஃபாசியோ-மார்ட்" is a single name.
func validToken(block scriptRange, token string) bool {
	keepUnits := hasDigit(token)
	for _, r := range token {
		switch {
		case r >= block.lo && r <= block.hi:
		case r >= '0' && r <= '9':
		case unicode.IsSpace(r):
		case strings.ContainsRune(neutralPunctuation, r):
		case keepUnits && strings.ContainsRune(asciiLetters, r):
		default:
			return false
		}
	}
	return true
}

// CleanTranslations bounds the five-language map a seller form posts for one row: a shipped
// translated language only, each value in its own script and inside that field's budget. A blank
// entry is dropped rather than stored, so "not authored yet" never overwrites a saved spelling; nil
// (or an all-blank map) means "leave the row's translations alone".
func CleanTranslations(in map[string]map[string]string, maxName, maxDesc int) (map[string]map[string]string, bool) {
	if len(in) == 0 {
		return nil, true
	}
	out := make(map[string]map[string]string, len(in))
	for lang, entry := range in {
		lang = strings.ToLower(strings.TrimSpace(lang))
		if !IsTranslated(lang) {
			return nil, false
		}
		name := strings.TrimSpace(entry["name"])
		desc := strings.TrimSpace(entry["desc"])
		if len([]rune(name)) > maxName || len([]rune(desc)) > maxDesc {
			return nil, false
		}
		if !IsValidLocalizedText(lang, name) || !IsValidLocalizedText(lang, desc) {
			return nil, false
		}
		if name == "" && desc == "" {
			continue
		}
		clean := map[string]string{}
		if name != "" {
			clean["name"] = name
		}
		if desc != "" {
			clean["desc"] = desc
		}
		out[lang] = clean
	}
	if len(out) == 0 {
		return nil, true
	}
	return out, true
}

// hasDigit reports whether a token carries a number, which is what makes a Latin suffix a unit
// ("500g") rather than a word ("Milk").
func hasDigit(token string) bool {
	for _, r := range token {
		if r >= '0' && r <= '9' {
			return true
		}
	}
	return false
}
