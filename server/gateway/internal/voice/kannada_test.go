package voice

import (
	"strings"
	"testing"
)

// The pack size is a dosage, not a word: a Kannada spelling keeps "500mg" and "5kg" verbatim, and
// a token already written in an Indian script is never respelled.
func TestSpellKannadaKeepsUnitsAndScript(t *testing.T) {
	for _, keep := range []string{"500mg", "1kg", "250ml", "650", "2x", "ಉಪ್ಪು"} {
		if got := SpellKannada(keep); got != keep {
			t.Fatalf("SpellKannada(%q) = %q, must stay verbatim", keep, got)
		}
	}
	if got := SpellKannada("Aashirvaad Atta 5kg"); !strings.Contains(got, "5kg") {
		t.Fatalf("%q lost the pack size", got)
	}
}

// A curated spelling leads and the rule spelling follows, so a spoken Kannada word matches the
// spelling a Karnataka shopper writes first and the deterministic one on a truncated transcript.
func TestCuratedKannadaLeadsTheIndex(t *testing.T) {
	entries := map[string]Entry{
		"dosa": {Roman: []string{"dosa", "dosai"}},
		"atta": {Roman: []string{"aashirvaad atta"}},
	}
	applyCuratedKannada(entries)
	seedKannada(entries)

	if got := entries["dosa"].KN; len(got) == 0 || got[0] != "ದೋಸೆ" {
		t.Fatalf("dosa kn = %v, want the curated ದೋಸೆ first", got)
	}
	// A Mart staple has no curated spelling: the rule spelling covers it, in Kannada letters.
	atta := entries["atta"].KN
	if len(atta) == 0 {
		t.Fatal("atta carries no Kannada spelling")
	}
	for _, r := range atta[0] {
		if r < '\u0C80' || r > '\u0CFF' {
			t.Fatalf("atta = %q contains the non-Kannada rune %q", atta[0], r)
		}
	}
}

// An entry that already carries a Kannada spelling keeps it: seeding never overwrites a curated value.
func TestSeedKannadaKeepsExistingSpellings(t *testing.T) {
	entries := map[string]Entry{"idli": {KN: []string{"ಇಡ್ಲಿ"}}}
	seedKannada(entries)
	if got := entries["idli"].KN; len(got) != 1 || got[0] != "ಇಡ್ಲಿ" {
		t.Fatalf("idli kn = %v, want the stored spelling alone", got)
	}
}

// A truncated transcript resolves: the spoken-word index strips a trailing vowel sign in every
// translated script, so "ದೋಸೆ" cut to "ದೋಸ" and "தோசை" cut to "தோச" both fold to the same key.
func TestStripNativeSuffixCoversEveryScript(t *testing.T) {
	cases := map[string]string{
		"தோசை": "தோச",
		"ದೋಸೆ":  "ದೋಸ",
		"ദോശ":  "ദോശ",
		"दोसा": "दोस",
	}
	for in, want := range cases {
		if got := stripNativeSuffix(in); got != want {
			t.Fatalf("stripNativeSuffix(%q) = %q, want %q", in, got, want)
		}
	}
}
