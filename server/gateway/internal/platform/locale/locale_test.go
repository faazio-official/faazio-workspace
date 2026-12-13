package locale

import "testing"

func TestIsValidLocalizedText(t *testing.T) {
	cases := []struct {
		name string
		lang string
		in   string
		want bool
	}{
		{"empty is allowed", "ta", "", true},
		{"tamil word", "ta", "தமிழ்", true},
		{"tamil phrase with space", "ta", "பால் பொடி 500 கிராம்", true},
		{"tamil with digits and punctuation", "ta", "சோப்பு (100) - 5%", true},
		{"latin rejected", "ta", "Milk", false},
		{"mixed rejected", "ta", "பால் Milk", false},
		{"devanagari rejected", "ta", "हिंदी", false},
		{"whitespace only", "ta", "   ", true},
		{"kannada word", "kn", "ತರಕಾರಿ", true},
		{"tamil rejected in kannada", "kn", "தமிழ்", false},
		{"hindi word", "hi", "सब्ज़ी", true},
		{"kannada rejected in hindi", "hi", "ತರಕಾರಿ", false},
		{"malayalam word", "ml", "പച്ചക്കറി", true},
		{"english word", "en", "Vegetables", true},
		{"tamil rejected in english", "en", "காய்கறி", false},
		{"unknown language rejected", "te", "కూరగాయలు", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := IsValidLocalizedText(tc.lang, tc.in); got != tc.want {
				t.Fatalf("IsValidLocalizedText(%q, %q) = %v, want %v", tc.lang, tc.in, got, tc.want)
			}
		})
	}
}

// The pack size stays readable in every translated field: "650mg" and "1L" are what the catalogue and
// the pharma dosage copy carry, and a transliteration must never turn them into script.
func TestIsValidLocalizedTextKeepsUnits(t *testing.T) {
	cases := []struct {
		lang string
		in   string
	}{
		{"ta", "டோலோ 650mg"},
		{"ta", "ஆசிர்வாத் ஆட்டா 5kg"},
		{"kn", "ಡೋಲೋ 650mg"},
		{"hi", "डोलो 650mg"},
		{"ml", "ഡോളോ 650mg"},
		{"ta", "பால் 1L ரூ 60"},
	}
	for _, tc := range cases {
		if !IsValidLocalizedText(tc.lang, tc.in) {
			t.Fatalf("IsValidLocalizedText(%q, %q) = false, want true", tc.lang, tc.in)
		}
	}
	if IsValidLocalizedText("ta", "டோலோ 650mg Milk") {
		t.Fatal("a Latin word next to a digit must not ride along in a translated field")
	}
}

func TestIsTamilText(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want bool
	}{
		{"empty is allowed", "", true},
		{"tamil word", "தமிழ்", true},
		{"tamil phrase with space", "பால் பொடி 500 கிராம்", true},
		{"tamil with digits and punctuation", "சோப்பு (100) - 5%", true},
		{"latin rejected", "Milk", false},
		{"mixed rejected", "பால் Milk", false},
		{"devanagari rejected", "हिंदी", false},
		{"whitespace only", "   ", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := IsTamilText(tc.in); got != tc.want {
				t.Fatalf("IsTamilText(%q) = %v, want %v", tc.in, got, tc.want)
			}
		})
	}
}

func TestIsLanguage(t *testing.T) {
	for _, lang := range []string{"en", "ta", "kn", "hi", "ml"} {
		if !IsLanguage(lang) || !(lang == "en" || IsTranslated(lang)) {
			t.Fatalf("%q must be a shipped language", lang)
		}
	}
	if IsLanguage("te") || IsTranslated("en") {
		t.Fatal("only the five shipped languages are accepted")
	}
}
