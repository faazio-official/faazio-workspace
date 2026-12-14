// Package voice turns an Indian-language or romanized spoken query into the
// catalog's canonical English dish term, and enriches a dish name with the
// native spellings gathered from ai4bharat/Aksharantar.
//
// The dictionary is an offline artifact (cmd/voicegen) embedded in the binary:
// the raw 26M-row Aksharantar corpus is never shipped or queried. Lookups are
// in-memory and sub-microsecond; the gateway additionally caches voice results
// in Valkey (see internal/search).
package voice

import (
	_ "embed"
	"encoding/json"
	"sort"
	"strings"
	"sync"
	"unicode"
)

//go:embed food_phonetics.json
var rawDictionary []byte

// Entry is one canonical dish and its spellings per script.
type Entry struct {
	Roman []string `json:"roman"`
	TA    []string `json:"ta"`
	KN    []string `json:"kn"`
	ML    []string `json:"ml"`
	TE    []string `json:"te"`
	HI    []string `json:"hi"`
}

type dictionary struct {
	Version int              `json:"version"`
	Words   map[string]Entry `json:"words"`
}

var (
	once        sync.Once
	entries     map[string]Entry
	romanIndex  map[string]string
	nativeIndex map[string]string
)

func load() {
	once.Do(func() {
		var d dictionary
		if err := json.Unmarshal(rawDictionary, &d); err != nil {
			entries, romanIndex, nativeIndex = map[string]Entry{}, map[string]string{}, map[string]string{}
			return
		}
		entries = d.Words
		applyCuratedKannada(entries)
		seedKannada(entries)
		romanIndex = make(map[string]string, len(entries)*4)
		nativeIndex = make(map[string]string, len(entries)*4)
		// Sorted so a collision between two canonicals resolves the same way on
		// every boot instead of depending on Go's random map order.
		canonicals := make([]string, 0, len(entries))
		for canonical := range entries {
			canonicals = append(canonicals, canonical)
		}
		sort.Strings(canonicals)
		// Two passes so a canonical's own spelling always wins a romanization
		// collision against another dish's variant.
		for _, canonical := range canonicals {
			romanIndex[normLatin(canonical)] = canonical
		}
		for _, canonical := range canonicals {
			e := entries[canonical]
			for _, r := range e.Roman {
				if k := normLatin(r); k != "" {
					if _, exists := romanIndex[k]; !exists {
						romanIndex[k] = canonical
					}
				}
			}
			for _, list := range [][]string{e.TA, e.KN, e.ML, e.TE, e.HI} {
				for _, native := range list {
					if k := normalizeNative(native); k != "" {
						if _, exists := nativeIndex[k]; !exists {
							nativeIndex[k] = canonical
						}
					}
				}
			}
		}
	})
}

// Canonical returns the canonical English dish term for one spoken word, if the
// word is a known native spelling or romanized variant.
func Canonical(word string) (string, bool) {
	load()
	w := normalizeNative(word)
	if w == "" {
		return "", false
	}
	if c, ok := nativeIndex[w]; ok {
		return c, true
	}
	if c, ok := nativeIndex[stripNativeSuffix(w)]; ok {
		return c, true
	}
	if c, ok := romanIndex[normLatin(word)]; ok {
		return c, true
	}
	return "", false
}

// EntryFor returns the alias entry for a canonical term.
func EntryFor(canonical string) (Entry, bool) {
	load()
	e, ok := entries[canonical]
	return e, ok
}

// Enrich expands a dish name into every known native spelling and romanized
// variant, space-joined for the catalog.phonetic_aliases column. Words without a
// dictionary entry are skipped; the caller keeps the original name separately.
func Enrich(name string) string {
	load()
	if len(entries) == 0 {
		return ""
	}
	var b strings.Builder
	seen := make(map[string]struct{})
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
	for _, word := range textFields(name) {
		canonical, ok := Canonical(word)
		if !ok {
			continue
		}
		e := entries[canonical]
		for _, list := range [][]string{e.Roman, e.TA, e.KN, e.ML, e.TE, e.HI} {
			for _, alias := range list {
				add(alias)
			}
		}
		if b.Len() > maxAliasesBytes {
			break
		}
	}
	out := b.String()
	if len(out) > maxAliasesBytes {
		out = truncateRunes(out, maxAliasesBytes)
	}
	return out
}

// Candidates normalizes up to three speech-recognition alternatives, drops
// filler words, and maps known words to their canonical dish term. Duplicates
// and empty strings are removed; the result is capped at three entries.
func Candidates(raw ...string) []string {
	out := make([]string, 0, len(raw))
	seen := make(map[string]struct{}, len(raw))
	for _, r := range raw {
		cleaned := cleanQuery(r)
		if cleaned == "" {
			continue
		}
		if _, ok := seen[cleaned]; ok {
			continue
		}
		seen[cleaned] = struct{}{}
		out = append(out, cleaned)
		if len(out) == 3 {
			break
		}
	}
	return out
}

// cleanQuery lowercases, strips punctuation, removes stop words, then folds each
// remaining token onto its canonical dish term when known.
func cleanQuery(raw string) string {
	tokens := textFields(strings.ToLower(raw))
	kept := make([]string, 0, len(tokens))
	for _, t := range tokens {
		if _, stop := stopWords[t]; stop {
			continue
		}
		if len([]rune(t)) == 1 && !isNativeScript(t) {
			continue
		}
		if canonical, ok := Canonical(t); ok {
			kept = append(kept, canonical)
		} else {
			kept = append(kept, t)
		}
	}
	return strings.Join(kept, " ")
}

const maxAliasesBytes = 1600

// textFields splits on whitespace and Unicode punctuation, returning lowercase
// tokens. Native-script words are preserved; punctuation is dropped.
func textFields(s string) []string {
	return strings.FieldsFunc(s, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsPunct(r) || unicode.IsSymbol(r)
	})
}

func isNativeScript(s string) bool {
	for _, r := range s {
		if r > unicode.MaxLatin1 {
			return true
		}
	}
	return false
}

// normalizeNative keeps letters/marks of any script and folds Latin case.
func normalizeNative(s string) string {
	s = strings.TrimSpace(strings.ToLower(s))
	var b strings.Builder
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsMark(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

var latinFold = strings.NewReplacer(
	"ph", "p", "gh", "g", "kh", "k", "bh", "b", "dh", "d", "th", "t",
	"ch", "c", "sh", "s", "zh", "l", "jh", "j", "wh", "v",
	"w", "v", "z", "s", "q", "k", "x", "ks",
)

// normLatin folds a romanization to a stable lookup key. It mirrors the
// generator's norm() so the embedded index and runtime queries agree.
func normLatin(s string) string {
	s = strings.ToLower(s)
	var b strings.Builder
	for _, r := range s {
		if r >= 'a' && r <= 'z' {
			b.WriteRune(r)
		}
	}
	s = latinFold.Replace(b.String())
	var out []rune
	var prev rune
	for _, r := range s {
		if r == prev {
			continue
		}
		out = append(out, r)
		prev = r
	}
	return string(out)
}

// stripNativeSuffix removes trailing vowel signs so a spoken word that the STT engine cut short still
// matches its dictionary form (தோச vs தோசை, ದೋಸ vs ದೋಸೆ).
func stripNativeSuffix(s string) string {
	return strings.TrimRightFunc(s, isNativeVowelSign)
}

// isNativeVowelSign reports whether r is a vowel sign or virama in one of the four translated
// scripts — the mark a truncated transcript drops from the end of a word.
func isNativeVowelSign(r rune) bool {
	switch r {
	case 'ா', 'ி', 'ீ', 'ு', 'ூ', 'ெ', 'ே', 'ை', 'ொ', 'ோ', 'ௌ', '்':
		return true // Tamil
	}
	return r >= '\u0CBE' && r <= '\u0CCC' || // Kannada
		r >= '\u0D3E' && r <= '\u0D4C' || // Malayalam
		r >= '\u093E' && r <= '\u094C' // Devanagari
}

func truncateRunes(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	r := []rune(s)
	for len(string(r)) > maxBytes {
		r = r[:len(r)-1]
	}
	return string(r)
}

// stopWords are spoken fillers (English + romanized + native) that carry no dish
// signal. Native forms are stored in NFC-ish literal form as Aksharantar emits.
var stopWords = func() map[string]struct{} {
	list := []string{
		// English / romanized
		"i", "me", "my", "we", "want", "wants", "need", "show", "find", "search",
		"give", "bring", "get", "order", "please", "some", "any", "the", "a", "an",
		"for", "of", "near", "and", "would", "like", "can", "you", "to", "is", "are",
		"venum", "vendum", "venum", "kaatu", "kattu", "kodu", "kudunga", "kavali",
		"chahiye", "dikhao", "dikha", "mujhe", "muje", "karo", "kro", "dedo",
		"kanikku", "tharu", "tharuu", "enikku", "oru", "oka", "naaku", "chupinch",
		// Tamil
		"வேண்டும்", "வேணும்", "காட்டு", "காட்டுங்க", "கொடுங்க", "கொடு", "தேடு",
		"தேடுங்க", "எனக்கு", "ஒரு", "சாப்பிட", "சாப்பாடு",
		// Malayalam
		"വേണം", "കാണിക്കൂ", "കാണിക്കുക", "ചെയ്യുക", "തരൂ", "തരിക", "എനിക്ക്", "ഒരു",
		// Kannada
		"ಬೇಕು", "ಬೇಕಿತ್ತು", "ತೋರಿಸಿ", "ತೋರಿಸು", "ಕೊಡಿ", "ಕೊಡು", "ನನಗೆ", "ಒಂದು",
		"ಹುಡುಕಿ", "ಹುಡುಕು", "ತಿಳಿಸಿ",
		// Telugu
		"కావాలి", "చూపించు", "చూపించండి", "ఇవ్వండి", "ఇవ్వు", "నాకు", "ఒక",
		// Hindi
		"चाहिए", "दिखाओ", "दिखाएं", "दो", "दीजिए", "मुझे", "एक", "खोजो", "ढूंढो",
	}
	m := make(map[string]struct{}, len(list))
	for _, w := range list {
		m[w] = struct{}{}
	}
	return m
}()
