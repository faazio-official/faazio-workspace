package translit

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestTransliterateDictionaryWord(t *testing.T) {
	res := Transliterate("dosa")
	if res.Text == "" {
		t.Fatal("dosa produced an empty spelling")
	}
	if !strings.Contains(res.Text, "ோ") && !strings.Contains(res.Text, "ா") {
		t.Fatalf("dosa = %q, expected a Tamil vowel sign", res.Text)
	}
	for _, r := range res.Text {
		if r < '\u0B80' || r > '\u0BFF' {
			t.Fatalf("dosa = %q contains a non-Tamil rune %q", res.Text, r)
		}
	}
}

func TestTransliterateKeepsNumbersAndUnits(t *testing.T) {
	res := Transliterate("Tata Salt 500mg 1kg 250ml 650")
	for _, keep := range []string{"500mg", "1kg", "250ml", "650"} {
		if !strings.Contains(res.Text, keep) {
			t.Fatalf("%q missing from %q — numbers and units must stay verbatim", keep, res.Text)
		}
	}
	first := res.Words[0]
	if first.Source != "Tata" {
		t.Fatalf("first word source = %q, want Tata", first.Source)
	}
	if strings.Contains(first.Text, "Tata") || first.Text == "" {
		t.Fatalf("Tata was not transliterated: %q", first.Text)
	}
	for _, r := range first.Text {
		if r < '\u0B80' || r > '\u0BFF' {
			t.Fatalf("Tata = %q contains a non-Tamil rune %q", first.Text, r)
		}
	}
}

func TestTransliterateUnknownWordUsesRules(t *testing.T) {
	res := Transliterate("Zylora")
	if res.Text == "" {
		t.Fatal("unknown brand produced no spelling")
	}
	if res.Text == "Zylora" {
		t.Fatal("unknown brand was not transliterated")
	}
	if len(res.Candidates) == 0 || res.Candidates[0] != res.Text {
		t.Fatalf("candidates = %v, expected the best spelling first", res.Candidates)
	}
	if len(res.Words) != 1 || res.Words[0].Text != res.Text {
		t.Fatalf("words = %+v, expected one word matching the text", res.Words)
	}
}

func TestTransliterateEmpty(t *testing.T) {
	res := Transliterate("   ")
	if res.Text != "" || len(res.Candidates) != 0 || len(res.Words) != 0 {
		t.Fatalf("empty query = %+v, expected an empty result", res)
	}
}

func TestAliasesIncludeTamilScript(t *testing.T) {
	aliases := Aliases("Zylora Sauce", "")
	if !strings.Contains(aliases, Tamil("Zylora")) {
		t.Fatalf("aliases = %q, expected the generated Tamil spelling", aliases)
	}
	// A seller-supplied spelling wins over a generated one.
	custom := Aliases("Zylora Sauce", "ஜைலோரா சாஸ்")
	if !strings.Contains(custom, "ஜைலோரா") {
		t.Fatalf("aliases = %q, expected the seller's spelling", custom)
	}
}

func TestKeepVerbatim(t *testing.T) {
	for _, tok := range []string{"500mg", "1kg", "250ml", "650", "2x", "10%", "உப்பு"} {
		if !keepVerbatim(tok) {
			t.Fatalf("%q must stay verbatim", tok)
		}
	}
	for _, tok := range []string{"chicken", "Tata"} {
		if keepVerbatim(tok) {
			t.Fatalf("%q must be transliterated", tok)
		}
	}
}

func TestHandlerShape(t *testing.T) {
	r := chi.NewRouter()
	NewHandler(nil).Register(r)

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/transliterate?lang=ta&q=Tata%20Salt", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	var body struct {
		Text       string   `json:"text"`
		Candidates []string `json:"candidates"`
		Words      []Word   `json:"words"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if body.Text == "" || len(body.Candidates) == 0 || len(body.Words) != 2 {
		t.Fatalf("body = %+v, want text, candidates and one entry per word", body)
	}
}

func TestHandlerRejectsOtherLanguages(t *testing.T) {
	r := chi.NewRouter()
	NewHandler(nil).Register(r)

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/transliterate?lang=hi&q=chicken", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
}

func TestHandlerEmptyQuery(t *testing.T) {
	r := chi.NewRouter()
	NewHandler(nil).Register(r)

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/transliterate?lang=ta&q=", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"candidates":[]`) {
		t.Fatalf("body = %s, expected an empty candidate list", rec.Body.String())
	}
}

func TestHandlerRejectsLongQuery(t *testing.T) {
	r := chi.NewRouter()
	NewHandler(nil).Register(r)

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/transliterate?lang=ta&q="+strings.Repeat("a", MaxQueryRunes+1), nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
}
