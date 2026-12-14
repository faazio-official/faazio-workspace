package voice

import (
	"strings"
	"unicode"
)

// Kannada is the fourth spoken language the platform ships, and the one the Aksharantar build
// cannot supply on its own: the embedded dictionary carries Dakshina/Aksharantar spellings for Tamil,
// Malayalam, Telugu and Hindi, and the Mart grocery staples and the Pharma item vocabulary have no
// Kannada corpus at all. So the Kannada side is *spelled* instead of looked up — the same syllable
// rules `internal/translit` renders `lang=kn` with — for every canonical word and romanized variant
// the dictionary already knows. One table, two readers: the write path's auto-fill and the spoken-word
// index can never disagree about how a word is written in Kannada.
//
// This is a spelling aid, not a dictionary: "biryani" cannot be known to be ಬಿರಿಯಾಣಿ rather than
// ಬಿರಿಯಾನಿ, which is why the seller's field stays editable.

// KannadaVirama closes a syllable (a consonant with no inherent vowel).
const KannadaVirama = "್"

// ScriptVowel is one vowel sound: its romanization, its independent letter (word-initial) and its
// matra (the sign written after a consonant).
type ScriptVowel struct {
	Latin       string
	Independent string
	Matra       string
}

// KannadaConsonants is Kannada's romanization vocabulary, longest form first so greedy matching
// prefers "chh" over "ch" and "th" over "t". The sounds Kannada borrows keep their own letters
// (ಷ ಫ ಜ) rather than being folded onto the nearest native one.
var KannadaConsonants = []struct{ Latin, Letter string }{
	{"chh", "ಛ"},
	{"zh", "ಜ"},
	{"ng", "ಂಗ"},
	{"nj", "ಂಜ"},
	{"sh", "ಷ"},
	{"th", "ತ"},
	{"dh", "ದ"},
	{"kh", "ಖ"},
	{"gh", "ಗ"},
	{"ph", "ಫ"},
	{"bh", "ಬ"},
	{"ch", "ಚ"},
	{"ks", "ಕ್ಸ"},
	{"k", "ಕ"},
	{"g", "ಗ"},
	{"c", "ಚ"},
	{"j", "ಜ"},
	{"t", "ಟ"},
	{"d", "ಡ"},
	{"n", "ನ"},
	{"p", "ಪ"},
	{"b", "ಬ"},
	{"m", "ಮ"},
	{"y", "ಯ"},
	{"r", "ರ"},
	{"l", "ಲ"},
	{"v", "ವ"},
	{"w", "ವ"},
	{"s", "ಸ"},
	{"h", "ಹ"},
	{"f", "ಫ"},
	{"z", "ಜ"},
	{"q", "ಕ"},
	{"x", "ಕ್ಸ"},
}

// KannadaVowels is Kannada's vowel vocabulary, longest form first so "aa" wins over "a".
var KannadaVowels = []ScriptVowel{
	{"au", "ಔ", "ೌ"},
	{"ai", "ಐ", "ೈ"},
	{"aa", "ಆ", "ಾ"},
	{"ee", "ಈ", "ೀ"},
	{"ii", "ಈ", "ೀ"},
	{"oo", "ಊ", "ೂ"},
	{"uu", "ಊ", "ೂ"},
	{"a", "ಅ", ""},
	{"e", "ಎ", "ೆ"},
	{"i", "ಇ", "ಿ"},
	{"o", "ಒ", "ೊ"},
	{"u", "ಉ", "ು"},
}

// SpellKannada renders one English token in Kannada letters. A token that carries a digit, an
// Indian script or a known unit is returned unchanged, so "500mg", "5kg" and "1L" survive a
// transliteration verbatim — the pack size the catalogue compares is never respelled.
func SpellKannada(token string) string {
	trimmed := strings.TrimSpace(token)
	if trimmed == "" {
		return token
	}
	if !spellable(trimmed) {
		return trimmed
	}
	lower := strings.ToLower(trimmed)
	var b strings.Builder
	pendingConsonant := false
	flush := func() {
		if pendingConsonant {
			b.WriteString(KannadaVirama)
			pendingConsonant = false
		}
	}
	for i := 0; i < len(lower); {
		if latin, letter := kannadaConsonantMatch(lower[i:]); latin != "" {
			if pendingConsonant {
				flush()
			}
			// A voiceless stop between two vowels doubles, the convention every South
			// Indian loan spelling uses (Tata → ಟಾಟಾ, bakery → ಬೇಕರಿ).
			if kannadaGeminates(lower, i, latin) {
				b.WriteString(letter + KannadaVirama + letter)
			} else {
				b.WriteString(letter)
			}
			pendingConsonant = true
			i += len(latin)
			continue
		}
		if v, ok := kannadaVowelMatch(lower[i:]); ok {
			if pendingConsonant {
				b.WriteString(v.Matra)
				pendingConsonant = false
			} else {
				b.WriteString(v.Independent)
			}
			i += len(v.Latin)
			continue
		}
		flush()
		// Punctuation and anything that is not a Latin letter keeps the token's shape.
		b.WriteRune(rune(lower[i]))
		i++
	}
	flush()
	return b.String()
}

// KannadaSpellings spells one word in Kannada and keeps the answer stable for the index: the
// caller de-duplicates and caps the list, so one word never floods the alias bag.
func KannadaSpellings(token string) []string {
	spelled := SpellKannada(token)
	if spelled == "" || spelled == strings.TrimSpace(token) {
		return nil
	}
	return []string{spelled}
}

func kannadaConsonantMatch(rest string) (string, string) {
	for _, c := range KannadaConsonants {
		if strings.HasPrefix(rest, c.Latin) {
			return c.Latin, c.Letter
		}
	}
	return "", ""
}

func kannadaVowelMatch(rest string) (ScriptVowel, bool) {
	for _, v := range KannadaVowels {
		if strings.HasPrefix(rest, v.Latin) {
			return v, true
		}
	}
	return ScriptVowel{}, false
}

// kannadaGeminates reports whether the consonant at pos should double: it sits between two vowels
// and is one of the voiceless stops English loan words stress.
func kannadaGeminates(lower string, pos int, latin string) bool {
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
	return isLatinVowel(lower[pos-1]) && isLatinVowel(lower[next])
}

func isLatinVowel(b byte) bool {
	switch b {
	case 'a', 'e', 'i', 'o', 'u':
		return true
	}
	return false
}

// spellable reports whether a token is a word to spell: it must carry a Latin letter, and it must
// not carry a digit or a letter outside the Latin alphabet. Those keep their shape — "500mg", "1L" and
// "5kg" are pack sizes the catalogue compares, and a word already written in one of the platform's
// scripts is never respelled. A bare unit token has no digit to protect, so spelling it costs nothing
// (the dosage strings that matter always carry their number).
func spellable(token string) bool {
	hasLatin := false
	for _, r := range token {
		switch {
		case unicode.IsDigit(r):
			return false
		case r > unicode.MaxASCII:
			return false
		case unicode.IsLetter(r):
			hasLatin = true
		}
	}
	return hasLatin
}

// maxKannadaSpellings caps how many rule-spelled Kannada forms one entry contributes: the
// canonical word plus its romanized variants, so a heavily aliased entry cannot flood the index.
const maxKannadaSpellings = 6

// seedKannada fills the Kannada spelling of every entry the embedded dictionary left without one.
// The artifact carries Tamil, Malayalam, Telugu and Hindi spellings from Aksharantar; Kannada has no
// corpus at all for the Mart staples and the Pharma items, so it is spelled from the roman variants.
// An entry that already carries Kannada keeps it: a curated spelling always wins.
func seedKannada(entries map[string]Entry) {
	for canonical, e := range entries {
		if len(e.KN) > 0 {
			continue
		}
		words := make([]string, 0, len(e.Roman)+1)
		words = append(words, canonical)
		words = append(words, e.Roman...)
		seen := make(map[string]struct{}, maxKannadaSpellings)
		kn := make([]string, 0, maxKannadaSpellings)
		for _, w := range words {
			if len(kn) == maxKannadaSpellings {
				break
			}
			for _, spelled := range KannadaSpellings(w) {
				if _, dup := seen[spelled]; dup {
					continue
				}
				seen[spelled] = struct{}{}
				kn = append(kn, spelled)
				if len(kn) == maxKannadaSpellings {
					break
				}
			}
		}
		if len(kn) == 0 {
			continue
		}
		e.KN = kn
		entries[canonical] = e
	}
}
