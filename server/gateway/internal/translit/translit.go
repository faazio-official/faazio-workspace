// Package translit turns an English word (brand, dish or pharma name) into its
// Tamil spelling for the seller-facing name_ta column and the /transliterate
// typeahead. Known words come from the Aksharantar dictionary the voice package
// already embeds; everything else falls back to a deterministic syllable rule so
// a new brand name still gets a stable Tamil spelling.
//
// The rule table is the usual Tamil input-tool convention: a bare consonant
// carries the inherent vowel, a virama closes a syllable, a vowel that starts a
// syllable takes its independent letter, and the sounds Tamil borrows use grantha
// letters (ஜ ஷ ஸ ஹ). It is a spelling aid, not a dictionary — "biryani" cannot be
// known to be பிரியாணி rather than பிரியானி, which is why the field stays editable.
package translit

import (
	"strings"
	"unicode"

	"github.com/faazio/server/gateway/internal/voice"
)

// MaxQueryRunes caps one /transliterate query. A product name is far shorter.
const MaxQueryRunes = 200

// maxCandidates caps the per-word alternatives handed to the portal pills.
const maxCandidates = 3

// maxAliasBytes mirrors the cap voice.Enrich applies to phonetic_aliases.
const maxAliasBytes = 1600

// Word is one source word of the query with its Tamil spelling and the
// alternative spellings the seller can pick instead.
type Word struct {
	Source     string   `json:"source"`
	Text       string   `json:"text"`
	Candidates []string `json:"candidates"`
}

// Result is the /transliterate response body.
type Result struct {
	Text       string   `json:"text"`
	Candidates []string `json:"candidates"`
	Words      []Word   `json:"words"`
}

type consonantRule struct{ latin, tamil string }

type vowelRule struct{ latin, independent, matra string }

const virama = "்"

// Longest forms first: greedy matching prefers "sh" over "s" and "aa" over "a".
var consonantRules = []consonantRule{
	{"chh", "ச"},
	{"zh", "ழ"},
	{"ng", "ங"},
	{"nj", "ஞ"},
	{"sh", "ஷ"},
	{"th", "த"},
	{"dh", "த"},
	{"kh", "க"},
	{"gh", "க"},
	{"ph", "ஃப"},
	{"bh", "ப"},
	{"ch", "ச"},
	{"ks", "க்ஸ"},
	{"k", "க"},
	{"g", "க"},
	{"c", "ச"},
	{"j", "ஜ"},
	{"t", "ட"},
	{"d", "ட"},
	{"n", "ந"},
	{"p", "ப"},
	{"b", "ப"},
	{"m", "ம"},
	{"y", "ய"},
	{"r", "ர"},
	{"l", "ல"},
	{"v", "வ"},
	{"w", "வ"},
	{"s", "ஸ"},
	{"h", "ஹ"},
	{"f", "ஃப"},
	{"z", "ஜ"},
	{"q", "க"},
	{"x", "க்ஸ"},
}

var vowelRules = []vowelRule{
	{"au", "ஔ", "ௌ"},
	{"ai", "ஐ", "ை"},
	{"aa", "ஆ", "ா"},
	{"ee", "ஈ", "ீ"},
	{"ii", "ஈ", "ீ"},
	{"oo", "ஊ", "ூ"},
	{"uu", "ஊ", "ூ"},
	{"a", "அ", ""},
	{"e", "எ", "ெ"},
	{"i", "இ", "ி"},
	{"o", "ஒ", "ொ"},
	{"u", "உ", "ு"},
}

// units stay Latin: "500mg" reads better than "500மிகி" and the catalogue
// displays the pack size verbatim.
var units = map[string]struct{}{
	"mg": {}, "g": {}, "gm": {}, "gms": {}, "kg": {}, "kgs": {},
	"ml": {}, "l": {}, "ltr": {}, "ltrs": {}, "lt": {},
	"nos": {}, "no": {}, "pcs": {}, "pc": {}, "pack": {}, "pk": {},
	"oz": {}, "mcg": {}, "iu": {}, "x": {},
}

// Transliterate renders a whole English phrase into Tamil, word by word.
func Transliterate(q string) Result {
	fields := strings.Fields(q)
	res := Result{Text: "", Candidates: []string{}, Words: make([]Word, 0, len(fields))}
	if len(fields) == 0 {
		return res
	}
	parts := make([]string, 0, len(fields))
	variants := make([]string, 0, len(fields))
	variantDiffers := false
	for _, f := range fields {
		w := TransliterateWord(f)
		res.Words = append(res.Words, w)
		parts = append(parts, w.Text)
		if len(w.Candidates) > 1 {
			variants = append(variants, w.Candidates[1])
			variantDiffers = true
		} else {
			variants = append(variants, w.Text)
		}
	}
	res.Text = strings.Join(parts, " ")
	res.Candidates = append(res.Candidates, res.Text)
	if variantDiffers {
		if alt := strings.Join(variants, " "); alt != res.Text {
			res.Candidates = append(res.Candidates, alt)
		}
	}
	return res
}

// TransliterateWord renders one English token. Tokens that hold a digit, a
// script that is already Tamil, or a known unit are kept verbatim so "500mg",
// "1kg", "250ml" and "650" never change.
func TransliterateWord(token string) Word {
	trimmed := strings.TrimSpace(token)
	if trimmed == "" {
		return Word{Source: token, Text: token, Candidates: []string{token}}
	}
	if keepVerbatim(trimmed) {
		return Word{Source: trimmed, Text: trimmed, Candidates: []string{trimmed}}
	}
	if canonical, ok := voice.Canonical(trimmed); ok {
		if entry, found := voice.EntryFor(canonical); found && len(entry.TA) > 0 {
			cands := dedupe(entry.TA, maxCandidates)
			return Word{Source: trimmed, Text: cands[0], Candidates: cands}
		}
	}
	primary := applyRules(trimmed, false)
	cands := []string{primary}
	if alt := applyRules(trimmed, true); alt != primary {
		cands = append(cands, alt)
	}
	return Word{Source: trimmed, Text: primary, Candidates: cands}
}

// Tamil is the one-line spelling used by the write paths when a seller leaves
// name_ta empty.
func Tamil(name string) string {
	return Transliterate(name).Text
}

// Aliases builds catalog.phonetic_aliases for a row: the Aksharantar spellings
// voice.Enrich already knows plus the Tamil transliteration of the name, so an
// unknown brand name still matches a Tamil voice search.
func Aliases(name, nameTA string) string {
	name = strings.TrimSpace(name)
	nameTA = strings.TrimSpace(nameTA)
	base := voice.Enrich(name + " " + nameTA)
	if name == "" {
		return truncate(base, maxAliasBytes)
	}
	extra := nameTA
	if extra == "" {
		extra = Tamil(name)
	}
	if extra == "" {
		return truncate(base, maxAliasBytes)
	}
	seen := make(map[string]struct{})
	var b strings.Builder
	add := func(s string) {
		s = strings.TrimSpace(s)
		if s == "" {
			return
		}
		if _, ok := seen[s]; ok {
			return
		}
		seen[s] = struct{}{}
		if b.Len() > 0 {
			b.WriteByte(' ')
		}
		b.WriteString(s)
	}
	for _, field := range strings.Fields(base) {
		add(field)
	}
	for _, field := range strings.Fields(extra) {
		add(field)
	}
	return truncate(b.String(), maxAliasBytes)
}

// keepVerbatim reports whether a token must not be transliterated: it carries a
// number, it is already in an Indian script, it is a known unit, or it has no
// Latin letters at all.
func keepVerbatim(token string) bool {
	hasLatin := false
	for _, r := range token {
		switch {
		case unicode.IsDigit(r):
			return true
		case r >= '\u0B80' && r <= '\u0BFF': // Tamil block
			return true
		case r > unicode.MaxASCII:
			// Any other non-Latin script (Devanagari, Malayalam, emoji) passes through.
			return true
		case unicode.IsLetter(r):
			hasLatin = true
		}
	}
	if !hasLatin {
		return true
	}
	_, unit := units[strings.ToLower(token)]
	return unit
}

// applyRules runs the syllable fallback. alternate switches the sibilant to ச
// (the Tamil-native spelling) so the pills offer a second, equally plausible
// reading for words the dictionary does not know.
func applyRules(token string, alternate bool) string {
	lower := strings.ToLower(token)
	var b strings.Builder
	pendingConsonant := false
	flush := func() {
		if pendingConsonant {
			b.WriteString(virama)
			pendingConsonant = false
		}
	}
	for i := 0; i < len(lower); {
		if latin := consonantMatch(lower[i:], alternate); latin != "" {
			if pendingConsonant {
				flush()
			}
			tamil, _ := matchConsonant(lower[i:], alternate)
			// English loan words geminate a voiceless stop between two vowels
			// (Tata → டாட்டா, bakery → பேக்கரி); a voiced stop does not
			// (Vijay → விஜய்).
			if geminates(lower, i, latin) {
				b.WriteString(tamil + virama + tamil)
			} else {
				b.WriteString(tamil)
			}
			pendingConsonant = true
			i += len(latin)
			continue
		}
		if v, ok := matchVowel(lower[i:]); ok {
			matra := v.matra
			indep := v.independent
			// A word-final "a" is the long ஆ in Tamil loan spelling
			// (Tata → டாட்டா, Cola → கோலா); a closed syllable elsewhere is long too
			// (salt → ஸால்ட்), while a final consonant keeps it short (Vijay → விஜய்).
			if v.latin == "a" && (i+1 == len(lower) || closedSyllable(lower, i+1)) {
				matra, indep = "ா", "ஆ"
			}
			if pendingConsonant {
				b.WriteString(matra)
				pendingConsonant = false
			} else {
				b.WriteString(indep)
			}
			i += len(v.latin)
			continue
		}
		flush()
		// A rune that is not a Latin letter (punctuation, apostrophe-hyphen) is
		// copied through, keeping the token's shape.
		r := rune(lower[i])
		b.WriteRune(r)
		i++
	}
	flush()
	return b.String()
}

// geminates reports whether the consonant at pos should double: it sits between
// two vowels and is a voiceless stop.
func geminates(lower string, pos int, latin string) bool {
	switch latin {
	case "t", "k", "p", "c", "q", "x", "f":
	default:
		return false
	}
	if pos == 0 {
		return false
	}
	next := pos + len(latin)
	if next >= len(lower) {
		return false
	}
	return isVowelLetter(lower[pos-1]) && isVowelLetter(lower[next])
}

// closedSyllable reports whether the syllable starting at pos ends in a
// consonant (salt → ஸால்ட்) rather than running into another vowel (Tata → டாட்டா).
func closedSyllable(lower string, pos int) bool {
	if pos >= len(lower) {
		return false
	}
	if isVowelLetter(lower[pos]) {
		return false
	}
	rest := lower[pos:]
	for _, c := range consonantRules {
		if strings.HasPrefix(rest, c.latin) {
			after := pos + len(c.latin)
			// Only a consonant cluster closes the syllable (salt: a-l-t); a single
			// final consonant leaves the vowel short (Vijay → விஜய்).
			return after < len(lower) && !isVowelLetter(lower[after])
		}
	}
	return false
}

func isVowelLetter(b byte) bool {
	switch b {
	case 'a', 'e', 'i', 'o', 'u':
		return true
	}
	return false
}

func matchConsonant(rest string, alternate bool) (string, bool) {
	for _, c := range consonantRules {
		if strings.HasPrefix(rest, c.latin) {
			tamil := c.tamil
			if alternate && c.latin == "s" {
				tamil = "ச"
			}
			return tamil, true
		}
	}
	return "", false
}

func consonantMatch(rest string, alternate bool) string {
	for _, c := range consonantRules {
		if strings.HasPrefix(rest, c.latin) {
			return c.latin
		}
	}
	return ""
}

func matchVowel(rest string) (vowelRule, bool) {
	for _, v := range vowelRules {
		if strings.HasPrefix(rest, v.latin) {
			return v, true
		}
	}
	return vowelRule{}, false
}

func dedupe(in []string, limit int) []string {
	out := make([]string, 0, limit)
	seen := make(map[string]struct{}, len(in))
	for _, s := range in {
		s = strings.TrimSpace(s)
		if s == "" {
			continue
		}
		if _, ok := seen[s]; ok {
			continue
		}
		seen[s] = struct{}{}
		out = append(out, s)
		if len(out) == limit {
			break
		}
	}
	return out
}

func truncate(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	cut := 0
	for i := range s {
		if i > maxBytes {
			break
		}
		cut = i
	}
	if cut == 0 {
		return ""
	}
	return strings.TrimSpace(s[:cut])
}
