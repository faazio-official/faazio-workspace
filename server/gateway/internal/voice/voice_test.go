package voice

import (
	"strings"
	"testing"
)

func TestCanonicalRomanized(t *testing.T) {
	cases := map[string]string{
		"dhosa":    "dosa",
		"dosai":    "dosa",
		"biriyani": "biryani",
		"idly":     "idli",
		"porotta":  "parotta",
		"vadai":    "vada",
	}
	for in, want := range cases {
		got, ok := Canonical(in)
		if !ok || got != want {
			t.Fatalf("Canonical(%q) = %q, %v; want %q, true", in, got, ok, want)
		}
	}
}

func TestCanonicalNative(t *testing.T) {
	cases := map[string]string{
		"தோசை":     "dosa",
		"பிரியாணி": "biryani",
		"सांभर":    "sambar",
		"ബിരിയാണി": "biryani",
	}
	for in, want := range cases {
		got, ok := Canonical(in)
		if !ok || got != want {
			t.Fatalf("Canonical(%q) = %q, %v; want %q, true", in, got, ok, want)
		}
	}
}

func TestCandidatesDropsFillersAndDedupes(t *testing.T) {
	got := Candidates("show me masala dosai", "masala dosa", "", "வேண்டும் தோசை")
	if len(got) != 2 {
		t.Fatalf("Candidates = %v, want 2 entries", got)
	}
	if got[0] != "masala dosa" {
		t.Fatalf("first candidate = %q, want %q", got[0], "masala dosa")
	}
	if got[1] != "dosa" {
		t.Fatalf("second candidate = %q, want %q", got[1], "dosa")
	}
}

func TestCandidatesCapAtThree(t *testing.T) {
	got := Candidates("dosa", "idli", "vada", "sambar")
	if len(got) != 3 {
		t.Fatalf("Candidates cap = %d, want 3 (%v)", len(got), got)
	}
}

func TestEnrichAddsNativeSpellings(t *testing.T) {
	aliases := Enrich("Masala Dosa")
	if aliases == "" {
		t.Fatal("Enrich(Masala Dosa) returned empty")
	}
	for _, want := range []string{"dosa", "தோசை", "दोसा"} {
		if !strings.Contains(aliases, want) {
			t.Fatalf("Enrich(Masala Dosa) missing %q: %s", want, aliases)
		}
	}
}

func TestEnrichUnknownIsEmpty(t *testing.T) {
	if got := Enrich("Quantum Widget"); got != "" {
		t.Fatalf("Enrich(unknown) = %q, want empty", got)
	}
}
