package sellers

import (
	"strings"
	"testing"
)

// A Tamil / Kannada / Hindi / Malayalam name must survive clamping byte-for-byte up to the rune
// bound: the old byte slice cut a multi-byte character in half and stored a replacement glyph.
func TestClampTextKeepsMultiByteScriptsWhole(t *testing.T) {
	cases := map[string]string{
		"tamil":     strings.Repeat("அ", 10) + "ப",
		"kannada":   strings.Repeat("ಕ", 10) + "ಠ",
		"hindi":     strings.Repeat("क", 10) + "ख",
		"malayalam": strings.Repeat("ക", 10) + "ഖ",
	}
	for name, in := range cases {
		t.Run(name, func(t *testing.T) {
			got := clampText(in, 10)
			if strings.ContainsRune(got, '\uFFFD') {
				t.Fatalf("clampText introduced a replacement glyph: %q", got)
			}
			if n := len([]rune(got)); n != 10 {
				t.Fatalf("clampText kept %d runes, want 10 (%q)", n, got)
			}
			if !strings.HasPrefix(in, got) {
				t.Fatalf("clampText(%q) = %q is not a prefix of the input", in, got)
			}
		})
	}
}

func TestClampAddressKeepsNewlinesAndRuneBound(t *testing.T) {
	in := "12 முதல் தெரு\n  அண்ணா நகர் \n\nசென்னை 600040"
	got := clampAddress(in, 600)
	if want := "12 முதல் தெரு\nஅண்ணா நகர்\n\nசென்னை 600040"; got != want {
		t.Fatalf("clampAddress = %q, want %q", got, want)
	}
	long := strings.Repeat("ക", 700)
	if n := len([]rune(clampAddress(long, draftAddressMax))); n != draftAddressMax {
		t.Fatalf("address bound = %d runes, want %d", n, draftAddressMax)
	}
}

func TestAnyTypedCountsVerticalAndPinSelections(t *testing.T) {
	if !(DraftDetails{CategoryID: "groceries"}).anyTyped() {
		t.Fatal("a vertical selection alone must keep the draft")
	}
	if !(DraftDetails{DistrictCode: "TCH"}).anyTyped() {
		t.Fatal("a district selection alone must keep the draft")
	}
	if !(DraftDetails{Pinned: true}).anyTyped() {
		t.Fatal("a pinned location alone must keep the draft")
	}
	if (DraftDetails{}).anyTyped() {
		t.Fatal("an empty draft must not be saved")
	}
}
