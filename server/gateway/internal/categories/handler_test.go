package categories

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

func TestValidApp(t *testing.T) {
	for _, a := range []string{"MART", "FOOD", "PHARMA", "MAIN_APP_HEADER"} {
		if !validApp(a) {
			t.Errorf("validApp(%q) = false, want true", a)
		}
	}
	for _, a := range []string{"", "GROCERY", "mart", "ALL"} {
		if validApp(a) {
			t.Errorf("validApp(%q) = true, want false", a)
		}
	}
}

func TestIsUniqueViolation(t *testing.T) {
	if !isUniqueViolation(&pgconn.PgError{Code: "23505"}) {
		t.Fatal("SQLSTATE 23505 must be treated as a duplicate")
	}
	if isUniqueViolation(&pgconn.PgError{Code: "23503"}) {
		t.Fatal("SQLSTATE 23503 (FK violation) is not a duplicate")
	}
	if isUniqueViolation(nil) || isUniqueViolation(errors.New("boom")) {
		t.Fatal("non-pg errors are not duplicates")
	}
}

func TestValidID(t *testing.T) {
	for _, id := range []string{"cat-north-indian", "sub_bt_head", "a1"} {
		if !validID(id) {
			t.Errorf("validID(%q) = false, want true", id)
		}
	}
	for _, id := range []string{"bad id", "a/b", "x!", strings.Repeat("a", 81)} {
		if validID(id) {
			t.Errorf("validID(%q) = true, want false", id)
		}
	}
}

func TestHomeRailError(t *testing.T) {
	yes, no := true, false
	for _, tt := range []struct {
		name string
		app  string
		show *bool
		want string
	}{
		{"unset", "MART", nil, ""},
		{"off", "MART", &no, ""},
		{"mart", "MART", &yes, ""},
		{"pharma", "PHARMA", &yes, ""},
		{"food rejected", "FOOD", &yes, "FOOD categories cannot appear on the home rail"},
		{"food off allowed", "FOOD", &no, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := homeRailError(tt.app, tt.show); got != tt.want {
				t.Fatalf("homeRailError(%q, %v) = %q, want %q", tt.app, tt.show, got, tt.want)
			}
		})
	}
}

// TestHomeRailIsUnbounded pins the locked decisions: no slot cap and no tree-level restriction. The
// signature is the proof of the latter — homeRailError takes no parent id, so a child row cannot be
// rejected by the rail rule. Child rows are additionally covered end-to-end by TestHomeRailList.
func TestHomeRailIsUnbounded(t *testing.T) {
	yes := true
	for _, app := range []string{"MART", "PHARMA"} {
		if msg := homeRailError(app, &yes); msg != "" {
			t.Fatalf("homeRailError(%q, true) = %q, want accepted", app, msg)
		}
	}
}

// TestCreateValidation pins the 400s that run before any DB access: with a nil pool every accepted
// body would 500, so a 400 proves the validator rejected it first. A child rail row is absent here on
// purpose — it is valid now (TestHomeRailList proves the tree level reaches the rail).
func TestCreateValidation(t *testing.T) {
	h := NewHandler(NewRepo(nil))
	// A complete, valid top-level container body: identity + one leaf child. Each case below breaks
	// exactly one rule so the 400 can only come from that rule.
	root := func(extra string) string {
		return `{"app":"MART","name":"X","nameTa":"எக்ஸ்","subCategories":[{"name":"Y","nameTa":"ஒய்","gstRateCategoryId":"gst-mart-packaged"}]` + extra + `}`
	}
	for _, tt := range []struct{ name, body string }{
		{"unknown app", `{"app":"GROCERY","name":"X","nameTa":"எக்ஸ்"}`},
		{"empty name", `{"app":"MART","name":"   ","nameTa":"எக்ஸ்"}`},
		{"name too long", `{"app":"MART","name":"` + strings.Repeat("a", 121) + `","nameTa":"எக்ஸ்"}`},
		{"bad id", root(`,"id":"bad id!"`)},
		{"body not json", `{`},
		{"missing tamil name", `{"app":"MART","name":"X","subCategories":[{"name":"Y","nameTa":"ஒய்","gstRateCategoryId":"gst-mart-packaged"}]}`},
		{"blank tamil name", `{"app":"MART","name":"X","nameTa":"   "}`},
		{"root without subcategories", `{"app":"MART","name":"X","nameTa":"எக்ஸ்"}`},
		{"root with zero subcategories", `{"app":"MART","name":"X","nameTa":"எக்ஸ்","subCategories":[]}`},
		{"root with gst", root(`,"gstRateCategoryId":"gst-mart-packaged"`)},
		{"root with search query", root(`,"searchQuery":"android"`)},
		{"root with pack units", root(`,"allowedUnits":["kg"]`)},
		{"root with pack sizes", root(`,"packSizeSpecs":["1 kg"]`)},
		{"food rail", `{"app":"FOOD","name":"X","nameTa":"எக்ஸ்","showOnHomeRail":true,"subCategories":[{"name":"Y","nameTa":"ஒய்"}]}`},
		{"missing sub gst", `{"app":"MART","name":"X","nameTa":"எக்ஸ்","subCategories":[{"name":"Y","nameTa":"ஒய்"}]}`},
		{"missing sub tamil name", `{"app":"MART","name":"X","nameTa":"எக்ஸ்","subCategories":[{"name":"Y","gstRateCategoryId":"gst-mart-packaged"}]}`},
		{"tamil name latin", `{"app":"MART","name":"X","nameTa":"Milk","subCategories":[{"name":"Y","nameTa":"ஒய்","gstRateCategoryId":"gst-mart-packaged"}]}`},
		{"tamil name too long", `{"app":"MART","name":"X","nameTa":"` + strings.Repeat("ண", 121) + `","subCategories":[{"name":"Y","nameTa":"ஒய்","gstRateCategoryId":"gst-mart-packaged"}]}`},
		{"unknown header", root(`,"headerLabels":["BANNER"]`)},
		{"foreign app header", root(`,"headerLabels":["PHARMA"]`)},
		{"food main header", `{"app":"FOOD","name":"X","nameTa":"எக்ஸ்","headerLabels":["MAIN_APP_HEADER"],"subCategories":[{"name":"Y","nameTa":"ஒய்"}]}`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/categories", strings.NewReader(tt.body))
			rr := httptest.NewRecorder()
			h.create(rr, req)
			if rr.Code != http.StatusBadRequest {
				t.Fatalf("POST /categories body=%q → status %d, want 400", tt.body, rr.Code)
			}
		})
	}
}

// TestLevelValidation pins the strict two-level taxonomy split: a top-level row is a CONTAINER
// (identity + children only) and a sub-category is the only level that carries a GST slab and pack
// vocabulary.
func TestLevelValidation(t *testing.T) {
	units := []string{"kg"}
	sizes := []string{"1 kg"}
	one := []SubCategoryInput{{Name: "Leaf", App: "MART", NameTA: "இலை", GSTRateCategoryID: "gst-mart-packaged"}}
	none := []SubCategoryInput{}
	for _, tt := range []struct {
		name            string
		in              Input
		requireChildren bool
		want            string
	}{
		{"valid container", Input{App: "MART", SubCategories: &one}, true, ""},
		{"container without children", Input{App: "MART"}, true, "a top-level category needs at least one sub-category"},
		{"container with zero children", Input{App: "MART", SubCategories: &none}, true, "a top-level category needs at least one sub-category"},
		{"container gst", Input{App: "MART", GSTRateCategoryID: "gst-mart-packaged", SubCategories: &one}, true, "a top-level category cannot carry a GST rate"},
		{"container search", Input{App: "MART", SearchQuery: "android", SubCategories: &one}, true, "a top-level category cannot carry a vendor search query"},
		{"container units", Input{App: "MART", AllowedUnits: &units, SubCategories: &one}, true, "a top-level category cannot carry pack units or sizes"},
		{"container sizes", Input{App: "MART", PackSizeSpecs: &sizes, SubCategories: &one}, true, "a top-level category cannot carry pack units or sizes"},
		{"update keeps children", Input{App: "MART"}, false, ""},
		{"update may not empty children", Input{App: "MART", SubCategories: &none}, false, "a top-level category needs at least one sub-category"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := topLevelError(&tt.in, tt.requireChildren); got != tt.want {
				t.Fatalf("topLevelError(%+v) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}

	for _, tt := range []struct {
		name       string
		in         Input
		requireGST bool
		want       string
	}{
		{"valid leaf", Input{App: "MART", GSTRateCategoryID: "gst-mart-packaged"}, true, ""},
		{"leaf without gst", Input{App: "MART"}, true, "a GST rate category is required"},
		{"leaf food exempt", Input{App: "FOOD"}, true, ""},
		{"leaf update without gst", Input{App: "MART"}, false, ""},
		{"leaf cannot nest", Input{App: "MART", GSTRateCategoryID: "gst-mart-packaged", SubCategories: &one}, true, "a sub-category cannot contain sub-categories"},
		{"leaf cannot nest empty", Input{App: "MART", GSTRateCategoryID: "gst-mart-packaged", SubCategories: &none}, false, "a sub-category cannot contain sub-categories"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := subLevelError(&tt.in, tt.requireGST); got != tt.want {
				t.Fatalf("subLevelError(%+v) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}
}

func TestTamilNameRequired(t *testing.T) {
	for _, tt := range []struct{ value, want string }{
		{"", "a Tamil name is required"},
		{"   ", "a Tamil name is required"},
		{"Milk", "Tamil name accepts Tamil letters only"},
		{"பால்", ""},
	} {
		if got := tamilNameError(tt.value); got != tt.want {
			t.Fatalf("tamilNameError(%q) = %q, want %q", tt.value, got, tt.want)
		}
	}
}

func TestNormalizeHeaderLabels(t *testing.T) {
	if got := normalizeHeaderLabels(nil); got != nil {
		t.Fatalf("nil stays nil (unchanged), got %v", got)
	}
	blank := []string{}
	if got := normalizeHeaderLabels(&blank); got == nil || len(*got) != 0 {
		t.Fatalf("empty array means clear, got %v", got)
	}
	in := []string{" mart", "MART", "main_app_header", " "}
	got := normalizeHeaderLabels(&in)
	if got == nil || len(*got) != 2 || (*got)[0] != "MART" || (*got)[1] != "MAIN_APP_HEADER" {
		t.Fatalf("normalizeHeaderLabels = %v, want [MART MAIN_APP_HEADER]", got)
	}
}

func TestHeaderLabelError(t *testing.T) {
	yes := []string{"MAIN_APP_HEADER"}
	for _, tt := range []struct {
		name   string
		app    string
		labels *[]string
		want   string
	}{
		{"unchanged", "MART", nil, ""},
		{"mart shared", "MART", &yes, ""},
		{"pharma shared", "PHARMA", &yes, ""},
		{"header only", "MAIN_APP_HEADER", &yes, ""},
		{"header only with vendor label", "MAIN_APP_HEADER", &[]string{"MAIN_APP_HEADER", "MART"},
			"a category can only be listed under its own app: MART"},
		{"food shared", "FOOD", &yes, "FOOD categories cannot be tagged MAIN_APP_HEADER"},
		{"own app", "MART", &[]string{"MART"}, ""},
		{"foreign app", "MART", &[]string{"FOOD"}, "a category can only be listed under its own app: FOOD"},
		{"unknown", "MART", &[]string{"BANNER"}, "unknown header label: BANNER"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := headerLabelError(tt.app, tt.labels); got != tt.want {
				t.Fatalf("headerLabelError(%q, %v) = %q, want %q", tt.app, tt.labels, got, tt.want)
			}
		})
	}
}

// TestGSTValidation pins the mandatory GST pick: a vendor-sub-app or header-only row must name a slab,
// while FOOD is exempt (the gateway pins every FOOD row to the 5% food slab).
func TestGSTValidation(t *testing.T) {
	for _, tt := range []struct {
		name string
		app  string
		rate string
		want string
	}{
		{"mart missing", "MART", "", "a GST rate category is required"},
		{"mart present", "MART", "gst-mart-packaged", ""},
		{"header only missing", "MAIN_APP_HEADER", " ", "a GST rate category is required"},
		{"header only present", "MAIN_APP_HEADER", "gst-mart-household", ""},
		{"food exempt", "FOOD", "", ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := gstError(tt.app, tt.rate); got != tt.want {
				t.Fatalf("gstError(%q, %q) = %q, want %q", tt.app, tt.rate, got, tt.want)
			}
		})
	}
}

// TestSubCategoryValidation pins Option B: every inline sub-category carries its own mandatory GST
// rate pick (FOOD children are exempt) and a mandatory Tamil name.
func TestSubCategoryValidation(t *testing.T) {
	withRate := func(name, app, rate string) SubCategoryInput {
		return SubCategoryInput{
			Name: name, App: app, GSTRateCategoryID: rate,
			NameTA: "ஆண்ட்ராய்டு",
		}
	}
	for _, tt := range []struct {
		name string
		app  string
		subs *[]SubCategoryInput
		want string
	}{
		{"nil unchanged", "MART", nil, ""},
		{
			"missing name", "MART",
			&[]SubCategoryInput{withRate("", "MART", "gst-mart-packaged")},
			"every sub-category needs a name",
		},
		{
			"missing tamil name", "MART",
			&[]SubCategoryInput{{
				Name: "Android", App: "MART", GSTRateCategoryID: "gst-mart-packaged",
			}},
			"every sub-category needs a Tamil name",
		},
		{
			"latin tamil name", "MART",
			&[]SubCategoryInput{{
				Name: "Android", App: "MART", GSTRateCategoryID: "gst-mart-packaged",
				NameTA: "Android",
			}},
			"sub-category Tamil name accepts Tamil letters only",
		},
		{
			"tamil name too long", "MART",
			&[]SubCategoryInput{{
				Name: "Android", App: "MART", GSTRateCategoryID: "gst-mart-packaged",
				NameTA: strings.Repeat("ண", 121),
			}},
			"sub-category Tamil name accepts Tamil letters only",
		},
		{
			"missing rate", "MART",
			&[]SubCategoryInput{withRate("Android", "MART", "")},
			"every sub-category needs a GST rate category",
		},
		{
			"inherits parent app for rate check", "MAIN_APP_HEADER",
			&[]SubCategoryInput{withRate("iPhone", "", "")},
			"every sub-category needs a GST rate category",
		},
		{
			"food child exempt", "FOOD",
			&[]SubCategoryInput{withRate("Biryani", "FOOD", "")},
			"",
		},
		{
			"valid", "MAIN_APP_HEADER",
			&[]SubCategoryInput{withRate("Android", "MAIN_APP_HEADER", "gst-mart-household")},
			"",
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := subCategoryError(tt.app, tt.subs); got != tt.want {
				t.Fatalf("subCategoryError(%q, %v) = %q, want %q", tt.app, tt.subs, got, tt.want)
			}
		})
	}
}

func TestResolveHeaderLabels(t *testing.T) {
	on, off := true, false
	labels, rail := resolveHeaderLabels("MART", nil, nil, nil)
	if rail || !containsLabel(labels, "MART") || containsLabel(labels, "MAIN_APP_HEADER") {
		t.Fatalf("create mart = %v rail=%v, want primary label only, no shared header", labels, rail)
	}

	explicit := []string{"MAIN_APP_HEADER", "MART"}
	labels, rail = resolveHeaderLabels("MART", &explicit, nil, nil)
	if !rail || !containsLabel(labels, "MART") || !containsLabel(labels, "MAIN_APP_HEADER") {
		t.Fatalf("explicit shared mart = %v rail=%v", labels, rail)
	}

	labels, rail = resolveHeaderLabels("MART", nil, &off, []string{"MART", "MAIN_APP_HEADER"})
	if rail || containsLabel(labels, "MAIN_APP_HEADER") || !containsLabel(labels, "MART") {
		t.Fatalf("legacy rail off = %v rail=%v, want shared header dropped", labels, rail)
	}

	labels, rail = resolveHeaderLabels("MART", nil, &on, []string{"MART"})
	if !rail || !containsLabel(labels, "MAIN_APP_HEADER") {
		t.Fatalf("legacy rail on = %v rail=%v, want shared header added", labels, rail)
	}

	// An explicit label list wins over a conflicting legacy rail flag.
	labels, rail = resolveHeaderLabels("MART", &explicit, &off, nil)
	if !rail || !containsLabel(labels, "MAIN_APP_HEADER") {
		t.Fatalf("explicit wins = %v rail=%v, want the explicit shared label kept", labels, rail)
	}

	foodExplicit := []string{"FOOD", "MAIN_APP_HEADER"}
	labels, rail = resolveHeaderLabels("FOOD", &foodExplicit, &on, nil)
	if rail || containsLabel(labels, "MAIN_APP_HEADER") || !containsLabel(labels, "FOOD") {
		t.Fatalf("food = %v rail=%v, want MAIN_APP_HEADER rejected", labels, rail)
	}

	// Switching app drops the old primary label but keeps an explicit shared header.
	labels, rail = resolveHeaderLabels("PHARMA", nil, nil, []string{"MART", "MAIN_APP_HEADER"})
	if !containsLabel(labels, "PHARMA") || containsLabel(labels, "MART") || !rail {
		t.Fatalf("app switch = %v rail=%v", labels, rail)
	}

	// A header-only row is its own primary: the MAIN_APP_HEADER label stands alone, no vendor label.
	labels, rail = resolveHeaderLabels("MAIN_APP_HEADER", nil, nil, nil)
	if !rail || len(labels) != 1 || labels[0] != "MAIN_APP_HEADER" {
		t.Fatalf("header only = %v rail=%v, want [MAIN_APP_HEADER]", labels, rail)
	}
}

func containsLabel(labels []string, want string) bool {
	for _, h := range labels {
		if h == want {
			return true
		}
	}
	return false
}

// TestReadListFilters pins the shared query parsing: `?header=` accepts the four curated labels (any
// case) and rejects anything else before any DB access.
func TestReadListFilters(t *testing.T) {
	h := NewHandler(NewRepo(nil))
	for _, tt := range []struct {
		name  string
		query string
		want  int
	}{
		{"header ok", "?header=main_app_header", http.StatusOK},
		{"header mart", "?header=MART&app=mart", http.StatusOK},
		{"header unknown", "?header=BANNER", http.StatusBadRequest},
		{"app unknown", "?app=GROCERY", http.StatusBadRequest},
	} {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/admin/categories"+tt.query, nil)
			rr := httptest.NewRecorder()
			h.adminList(rr, req)
			// A nil pool makes any accepted read 500; only the malformed cases 400 before that.
			if tt.want == http.StatusBadRequest && rr.Code != http.StatusBadRequest {
				t.Fatalf("GET %s → %d, want 400", tt.query, rr.Code)
			}
			if tt.want == http.StatusOK && rr.Code == http.StatusBadRequest {
				t.Fatalf("GET %s → 400, want the filter to be accepted", tt.query)
			}
		})
	}
}

// TestSubCategoryDuplicateNames pins the sibling-uniqueness rule on the inline child set: two rows in
// one save may not share a name (case- and space-insensitive), matching the gateway's tree invariant.
func TestSubCategoryDuplicateNames(t *testing.T) {
	sub := func(name string) SubCategoryInput {
		return SubCategoryInput{Name: name, App: "MART", GSTRateCategoryID: "gst-mart-packaged", NameTA: "ஆண்ட்ராய்டு"}
	}
	if got := subCategoryError("MART", &[]SubCategoryInput{sub("Android"), sub("android ")}); got != "two sub-categories of this category share the same name" {
		t.Fatalf("duplicate names = %q, want the duplicate rejection", got)
	}
	if got := subCategoryError("MART", &[]SubCategoryInput{sub("Android"), sub("Apple")}); got != "" {
		t.Fatalf("distinct names = %q, want no error", got)
	}
}

// TestCleanPackInput pins that the parent's own vocabulary and every inline child's share one
// cap-and-tidy pass, so create and update cannot drift apart.
func TestCleanPackInput(t *testing.T) {
	units := []string{" g ", "", "KG", "g"}
	sizes := []string{"500 g", "  1 kg  "}
	childUnits := []string{"Pcs", "PCS"}
	child := []SubCategoryInput{{Name: "Android", App: "MART", AllowedUnits: &childUnits}}
	in := Input{AllowedUnits: &units, PackSizeSpecs: &sizes, SubCategories: &child}
	if msg := cleanPackInput(&in); msg != "" {
		t.Fatalf("cleanPackInput = %q, want acceptance", msg)
	}
	if got := *in.AllowedUnits; len(got) != 2 || got[0] != "g" || got[1] != "KG" {
		t.Fatalf("allowed units = %v, want [g KG]", got)
	}
	if got := *in.PackSizeSpecs; len(got) != 2 || got[0] != "500 g" || got[1] != "1 kg" {
		t.Fatalf("pack sizes = %v, want [500 g 1 kg]", got)
	}
	if got := (*in.SubCategories)[0].AllowedUnits; got == nil || len(*got) != 1 {
		t.Fatalf("child units = %v, want the de-duplicated list", got)
	}
	tooMany := make([]string, 13)
	for i := range tooMany {
		tooMany[i] = string(rune('a' + i))
	}
	if msg := cleanPackInput(&Input{AllowedUnits: &tooMany}); msg == "" {
		t.Fatal("13 units must be rejected by the shared cleaner")
	}
}

// TestWriteErrorMapping pins how the repo's integrity sentinels reach the portal: a duplicate sibling
// is a 409 the sheet can point at, a foreign child id and a cross-sector slab are 400s.
func TestWriteErrorMapping(t *testing.T) {
	for _, tt := range []struct {
		name string
		err  error
		want int
		code string
	}{
		{"duplicate sibling", ErrSiblingNameTaken, http.StatusConflict, "duplicate_name"},
		{"wrapped duplicate", fmtDuplicate(), http.StatusConflict, "duplicate_name"},
		{"foreign child", ErrChildInUse, http.StatusBadRequest, "bad_request"},
		{"gst sector", ErrGSTRateSector, http.StatusBadRequest, "bad_request"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rr := httptest.NewRecorder()
			if !writeError(rr, tt.err) {
				t.Fatalf("writeError(%v) did not handle the sentinel", tt.err)
			}
			if rr.Code != tt.want {
				t.Fatalf("status = %d, want %d", rr.Code, tt.want)
			}
			if !strings.Contains(rr.Body.String(), tt.code) {
				t.Fatalf("body = %s, want code %q", rr.Body.String(), tt.code)
			}
		})
	}
	rr := httptest.NewRecorder()
	if writeError(rr, errors.New("boom")) {
		t.Fatal("an unmapped error must fall through to the caller's 500")
	}
}

// fmtDuplicate returns the sentinel wrapped the way the repo returns it, so the mapping is checked
// against errors.Is rather than a bare equality.
func fmtDuplicate() error { return fmt.Errorf("create category: %w", ErrSiblingNameTaken) }

// TestImageURLError: the rail/icon value is stored verbatim and rendered by the phone, so only an
// empty string or an absolute https URL gets through — never //, javascript:, a relative path, or a
// payload longer than 512 chars.
func TestImageURLError(t *testing.T) {
	for _, ok := range []string{"", "   ", "https://cdn.faazio.com/categories/image/171-poster.webp"} {
		if msg := imageURLError("railImageUrl", ok); msg != "" {
			t.Fatalf("imageURLError(%q) = %q, want accepted", ok, msg)
		}
	}
	for _, bad := range []string{
		"http://cdn.faazio.com/x.webp",
		"javascript:alert(1)",
		"/relative.png",
		"cdn.faazio.com/x.webp",
		"https://",
		"https://cdn.faazio.com/" + strings.Repeat("x", 512),
	} {
		if msg := imageURLError("railImageUrl", bad); msg == "" {
			t.Fatalf("imageURLError(%q) accepted, want rejected", bad)
		}
	}
}
