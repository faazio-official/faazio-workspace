package categories

import "testing"

// A live category may not carry a blank language (0217's categories_active_translated), and no portal
// form authors Kannada, Hindi or Malayalam yet, so the write path derives them from the English name.
func TestCategoryTranslationsFillsFiveLanguages(t *testing.T) {
	ta, kn, hi, ml := categoryTranslations("Fresh Tomatoes", "", "", "", "")
	for _, tt := range []struct {
		lang  string
		value string
		block rune
	}{
		{"ta", ta, '\u0B80'},
		{"kn", kn, '\u0C80'},
		{"hi", hi, '\u0900'},
		{"ml", ml, '\u0D00'},
	} {
		if tt.value == "" {
			t.Fatalf("%s: derived name is blank", tt.lang)
		}
		if first := []rune(tt.value)[0]; first < tt.block || first > tt.block+0x7F {
			t.Fatalf("%s: %q is not written in its own script", tt.lang, tt.value)
		}
	}
}

// An authored Tamil name always wins: the admin's spelling is the translation, not a rendering of the
// English name, and a later save must never replace it with the transliteration.
func TestCategoryTranslationsKeepsAuthoredTamil(t *testing.T) {
	ta, _, _, _ := categoryTranslations("Fresh Tomatoes", "புதிய தக்காளி", "", "", "")
	if ta != "புதிய தக்காளி" {
		t.Fatalf("ta = %q, want the authored name", ta)
	}
}

// A blank name has nothing to derive from; the columns stay blank rather than failing the write.
func TestCategoryTranslationsBlankName(t *testing.T) {
	ta, kn, hi, ml := categoryTranslations("", "", "", "", "")
	if ta != "" || kn != "" || hi != "" || ml != "" {
		t.Fatalf("blank name derived %q/%q/%q/%q, want empty", ta, kn, hi, ml)
	}
}
