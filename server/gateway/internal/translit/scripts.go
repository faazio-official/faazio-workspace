package translit

import (
	"strings"

	"github.com/faazio/server/gateway/internal/voice"
)

// The four translated languages share one syllable rule: a bare consonant carries the inherent
// vowel, a virama closes a syllable, a vowel that starts a syllable takes its independent letter and
// a vowel after a consonant takes its matra. Tamil lives in translit.go (it has the grantha letters
// and the long-vowel loan rule the other three do not need); Hindi (Devanagari) and Malayalam live
// here, and the /transliterate?lang=all batch fills all four at once.
//
// Kannada is the fourth: its rule table lives in internal/voice (voice.SpellKannada), because the
// spoken-word index spells the catalogue's Mart and Pharma vocabulary with it and the two readers must
// never disagree about how a word is written.
//
// As with Tamil this is a spelling aid, not a dictionary: a word the seller knows better stays
// editable in every language.

// latinConsonantKeys is the romanization vocabulary, longest form first so greedy matching prefers
// "chh" over "ch", "th" over "t" and "ks" over "k".
var latinConsonantKeys = []string{
	"chh", "zh", "ng", "nj", "sh", "th", "dh", "kh", "gh", "ph", "bh", "ch", "ks",
	"k", "g", "c", "j", "t", "d", "n", "p", "b", "m", "y", "r", "l", "v", "w",
	"s", "h", "f", "z", "q", "x",
}

// latinVowelKeys is the vowel vocabulary, longest form first so "aa" wins over "a".
var latinVowelKeys = []string{"au", "ai", "aa", "ee", "ii", "oo", "uu", "a", "e", "i", "o", "u"}

type scriptLetters struct {
	virama     string
	consonants map[string]string
	vowels     map[string]vowelRule
}

// scripts holds the two scripts rendered by the generic rule engine here. Kannada is absent on
// purpose: scriptSpeller routes it to voice.SpellKannada.
var scripts = map[string]scriptLetters{
	"hi": {
		virama: "्",
		consonants: map[string]string{
			"chh": "छ", "zh": "झ", "ng": "ंग", "nj": "ंज", "sh": "श", "th": "थ", "dh": "ध",
			"kh": "ख", "gh": "घ", "ph": "फ", "bh": "भ", "ch": "च", "ks": "क्स", "k": "क",
			"g": "ग", "c": "च", "j": "ज", "t": "ट", "d": "ड", "n": "न", "p": "प", "b": "ब",
			"m": "म", "y": "य", "r": "र", "l": "ल", "v": "व", "w": "व", "s": "स", "h": "ह",
			"f": "फ", "z": "ज़", "q": "क", "x": "क्स",
		},
		vowels: map[string]vowelRule{
			"au": {"au", "औ", "ौ"}, "ai": {"ai", "ऐ", "ै"}, "aa": {"aa", "आ", "ा"},
			"ee": {"ee", "ई", "ी"}, "ii": {"ii", "ई", "ी"}, "oo": {"oo", "ऊ", "ू"},
			"uu": {"uu", "ऊ", "ू"}, "a": {"a", "अ", ""}, "e": {"e", "ए", "े"},
			"i": {"i", "इ", "ि"}, "o": {"o", "ओ", "ो"}, "u": {"u", "उ", "ु"},
		},
	},
	"ml": {
		virama: "്",
		consonants: map[string]string{
			"chh": "ഛ", "zh": "ഴ", "ng": "ങ", "nj": "ഞ", "sh": "ഷ", "th": "ത", "dh": "ദ",
			"kh": "ഖ", "gh": "ഗ", "ph": "ഫ", "bh": "ഭ", "ch": "ച", "ks": "ക്സ", "k": "ക",
			"g": "ഗ", "c": "ച", "j": "ജ", "t": "ട", "d": "ഡ", "n": "ന", "p": "പ", "b": "ബ",
			"m": "മ", "y": "യ", "r": "ര", "l": "ല", "v": "വ", "w": "വ", "s": "സ", "h": "ഹ",
			"f": "ഫ", "z": "ജ", "q": "ക", "x": "ക്സ",
		},
		vowels: map[string]vowelRule{
			"au": {"au", "ഔ", "ൌ"}, "ai": {"ai", "ഐ", "ൈ"}, "aa": {"aa", "ആ", "ാ"},
			"ee": {"ee", "ഈ", "ീ"}, "ii": {"ii", "ഈ", "ീ"}, "oo": {"oo", "ഊ", "ൂ"},
			"uu": {"uu", "ഊ", "ൂ"}, "a": {"a", "അ", ""}, "e": {"e", "എ", "െ"},
			"i": {"i", "ഇ", "ി"}, "o": {"o", "ഒ", "ൊ"}, "u": {"u", "ഉ", "ു"},
		},
	},
}

// scriptSpeller resolves one language's word speller, or nil for a language the platform does not
// ship. Kannada comes from internal/voice so the write path and the spoken-word index agree.
func scriptSpeller(lang string) func(string) string {
	switch lang {
	case "kn":
		return voice.SpellKannada
	case "hi", "ml":
		letters := scripts[lang]
		return func(token string) string { return applyScript(letters, token) }
	}
	return nil
}

// AllResult is the /transliterate?lang=all response: the same Result shape per translated
// language, so one typed English name fills the Tamil, Kannada, Hindi and Malayalam fields in one
// round-trip instead of four debounced calls.
type AllResult map[string]Result

// TransliterateLang renders q into one of the four translated languages. An unknown or blank
// language falls back to Tamil, the behaviour every pre-0214 caller already had.
func TransliterateLang(lang, q string) Result {
	switch strings.ToLower(strings.TrimSpace(lang)) {
	case "kn":
		return renderScript(q, "kn")
	case "hi":
		return renderScript(q, "hi")
	case "ml":
		return renderScript(q, "ml")
	default:
		return Transliterate(q)
	}
}

// TransliterateAll renders q into every translated language in one pass. The four spellings are
// produced from the same word list, so a portal form's four fields stay aligned word by word.
func TransliterateAll(q string) AllResult {
	return AllResult{
		"ta": Transliterate(q),
		"kn": renderScript(q, "kn"),
		"hi": renderScript(q, "hi"),
		"ml": renderScript(q, "ml"),
	}
}

// renderScript is Transliterate for a script in scriptSpeller. Known words still come from the
// Aksharantar dictionary the voice package embeds (so "biryani" keeps its familiar spelling);
// everything else falls back to the deterministic syllable rules.
func renderScript(q, lang string) Result {
	res := Result{Text: "", Candidates: []string{}, Words: []Word{}}
	fields := strings.Fields(q)
	if len(fields) == 0 {
		return res
	}
	spell := scriptSpeller(lang)
	if spell == nil {
		return res
	}
	parts := make([]string, 0, len(fields))
	variants := make([]string, 0, len(fields))
	variantDiffers := false
	for _, f := range fields {
		w := scriptWord(lang, spell, f)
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

// scriptWord renders one English token. A token that already holds a digit, a non-Latin script or a
// known unit stays verbatim, so "650mg", "1L" and "5kg" never change (the catalogue compares pack
// sizes, and the pharma dosage copy must stay readable).
func scriptWord(lang string, spell func(string) string, token string) Word {
	trimmed := strings.TrimSpace(token)
	if trimmed == "" {
		return Word{Source: token, Text: token, Candidates: []string{token}}
	}
	if keepVerbatim(trimmed) {
		return Word{Source: trimmed, Text: trimmed, Candidates: []string{trimmed}}
	}
	if canonical, ok := voice.Canonical(trimmed); ok {
		if entry, found := voice.EntryFor(canonical); found {
			if spellings := entrySpellings(entry, lang); len(spellings) > 0 {
				cands := dedupe(spellings, maxCandidates)
				if len(cands) > 0 {
					return Word{Source: trimmed, Text: cands[0], Candidates: cands}
				}
			}
		}
	}
	primary := spell(trimmed)
	cands := []string{primary}
	return Word{Source: trimmed, Text: primary, Candidates: cands}
}

// entrySpellings returns the dictionary spellings of one language, or nil when the entry has none.
func entrySpellings(e voice.Entry, lang string) []string {
	switch lang {
	case "ta":
		return e.TA
	case "kn":
		return e.KN
	case "hi":
		return e.HI
	case "ml":
		return e.ML
	}
	return nil
}

// applyScript runs the syllable rules for one token.
func applyScript(letters scriptLetters, token string) string {
	lower := strings.ToLower(token)
	var b strings.Builder
	pendingConsonant := false
	flush := func() {
		if pendingConsonant {
			b.WriteString(letters.virama)
			pendingConsonant = false
		}
	}
	for i := 0; i < len(lower); {
		if latin := scriptConsonantMatch(letters, lower[i:]); latin != "" {
			if pendingConsonant {
				flush()
			}
			letter := letters.consonants[latin]
			// A voiceless stop between two vowels doubles, the same convention Tamil uses
			// (Tata → ಟಾಟಾ, bakery → ಬೇಕರಿ) so a loan word reads naturally.
			if scriptGeminates(lower, i, latin) {
				b.WriteString(letter + letters.virama + letter)
			} else {
				b.WriteString(letter)
			}
			pendingConsonant = true
			i += len(latin)
			continue
		}
		if v, ok := scriptVowelMatch(letters, lower[i:]); ok {
			if pendingConsonant {
				b.WriteString(v.matra)
				pendingConsonant = false
			} else {
				// A word-initial "a" is the inherent vowel every script carries, so it is not
				// written as a separate letter (Ashoka → ಅಶೋಕ is spelled with ಅ, not अ + a).
				b.WriteString(v.independent)
			}
			i += len(v.latin)
			continue
		}
		flush()
		// Punctuation and anything else keeps the token's shape.
		b.WriteRune(rune(lower[i]))
		i++
	}
	flush()
	return b.String()
}

func scriptConsonantMatch(letters scriptLetters, rest string) string {
	for _, key := range latinConsonantKeys {
		if strings.HasPrefix(rest, key) {
			if _, ok := letters.consonants[key]; ok {
				return key
			}
		}
	}
	return ""
}

func scriptVowelMatch(letters scriptLetters, rest string) (vowelRule, bool) {
	for _, key := range latinVowelKeys {
		if strings.HasPrefix(rest, key) {
			if v, ok := letters.vowels[key]; ok {
				return v, true
			}
		}
	}
	return vowelRule{}, false
}

// scriptGeminates reports whether the consonant at pos should double: it sits between two vowels
// and is one of the voiceless stops English loan words stress.
func scriptGeminates(lower string, pos int, latin string) bool {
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
