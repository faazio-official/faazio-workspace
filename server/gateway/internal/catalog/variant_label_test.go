package catalog

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/jackc/pgx/v5/pgconn"
)

func packQty(v float64) *float64 { return &v }

// A pack size must produce the same label whichever flow writes it: create and update both go through
// resolvePackFields, so the unique index never sees "1 l" and "1 L" as two different packs.
func TestResolvePackFieldsLabel(t *testing.T) {
	cases := []struct {
		name        string
		packType    string
		netUnit     string
		netQty      *float64
		label       string
		defaultUnit string
		wantUnit    string
		wantLabel   string
	}{
		{"litre derives lowercase unit", "L", "", packQty(1), "", "", "1 l", "1 l"},
		{"explicit label is kept", "L", "", packQty(1), "1 L", "", "1 l", "1 L"},
		{"grams", "G", "", packQty(500), "", "", "500 g", "500 g"},
		{"pieces", "PIECE", "", packQty(6), "", "", "6 pieces", "6 pieces"},
		{"no pack type falls back to the product unit", "", "", nil, "", "250 g pack", "250 g pack", "250 g pack"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			pack, err := resolvePackFields(tc.packType, tc.netUnit, tc.netQty, tc.label, tc.defaultUnit)
			if err != nil {
				t.Fatalf("resolve: %v", err)
			}
			if pack.Unit != tc.wantUnit || pack.Label != tc.wantLabel {
				t.Fatalf("unit=%q label=%q, want unit=%q label=%q",
					pack.Unit, pack.Label, tc.wantUnit, tc.wantLabel)
			}
		})
	}
}

func TestResolvePackFieldsRejectsBadPacks(t *testing.T) {
	if _, err := resolvePackFields("L", "", nil, "", ""); err == nil {
		t.Fatal("missing net qty must be rejected")
	}
	if _, err := resolvePackFields("BARREL", "", packQty(1), "", ""); err == nil {
		t.Fatal("unknown pack type must be rejected")
	}
}

// The duplicate check compares what the unique index compares — lower(btrim(label)) — so case and
// surrounding whitespace cannot smuggle two identical packs past it.
func TestDuplicateOptionLabel(t *testing.T) {
	cases := []struct {
		name   string
		labels []string
		want   string
	}{
		{"distinct sizes pass", []string{"250 g", "500 g", "1 L"}, ""},
		{"case difference is a duplicate", []string{"1 L", "1 l"}, "1 l"},
		{"whitespace difference is a duplicate", []string{"500 g", " 500 G "}, "500 G"},
		{"empty labels are ignored", []string{"", " ", "250 g"}, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := duplicateOptionLabel(tc.labels); got != tc.want {
				t.Fatalf("duplicateOptionLabel(%q) = %q, want %q", tc.labels, got, tc.want)
			}
		})
	}
}

// Both shapes of the failure answer 409 duplicate_variant_label: the typed repo error, and a raw
// SQLSTATE 23505 raised by products_variant_group_label_uidx when a race slips past the pre-check.
func TestFailDuplicateVariantLabelMaps409(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want bool
	}{
		{
			"typed duplicate error",
			fmt.Errorf("%w: %q", ErrDuplicateVariantLabel, "1 L"),
			true,
		},
		{
			"unique violation on the label index",
			&pgconn.PgError{Code: "23505", ConstraintName: "products_variant_group_label_uidx"},
			true,
		},
		{
			"unique violation on another index is not a label conflict",
			&pgconn.PgError{Code: "23505", ConstraintName: "products_pkey"},
			false,
		},
		{"unrelated database failure", fmt.Errorf("catalog: connection reset"), false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			handled := failDuplicateVariantLabel(rec, tc.err)
			if handled != tc.want {
				t.Fatalf("handled = %v, want %v", handled, tc.want)
			}
			if !tc.want {
				if rec.Code != http.StatusOK || rec.Body.Len() != 0 {
					t.Fatalf("unhandled error wrote a response: %d %s", rec.Code, rec.Body.String())
				}
				return
			}
			if rec.Code != http.StatusConflict {
				t.Fatalf("status = %d, want 409; body=%s", rec.Code, rec.Body.String())
			}
			var body struct {
				Error string `json:"error"`
				Code  string `json:"code"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("decode: %v (%s)", err, rec.Body.String())
			}
			if body.Code != "duplicate_variant_label" {
				t.Fatalf("code = %q, want duplicate_variant_label", body.Code)
			}
			if body.Error != "Each option must have a unique pack size or label." {
				t.Fatalf("message = %q", body.Error)
			}
		})
	}
}

// Live-database proof: duplicate pack labels are rejected as 409 before any row is written, and
// three distinct packs still create three option rows in one group.
func TestCreateProductDuplicateVariantLabel(t *testing.T) {
	pool := testenv.Pool(t)
	c := testenv.Cache(t)
	h := handlerRouter(t, pool, c, nil)
	sellerID, storeID := seedSellerAndStore(t, pool, "TCH")
	hdr := sellerHeaders(sellerID)

	countRows := func() int {
		t.Helper()
		var n int
		if err := pool.QueryRow(context.Background(),
			`select count(*) from catalog.products where store_id = $1`, storeID).Scan(&n); err != nil {
			t.Fatalf("count products: %v", err)
		}
		return n
	}

	duplicate := `{"storeId":"` + storeID + `","name":"Pack Duplicate","category":"Test",` +
		`"description":"Two packs of one size","price":100,"options":[` +
		`{"packType":"L","netQty":1,"netUnit":"l","variantLabel":"1 L","price":100},` +
		`{"packType":"L","netQty":1,"netUnit":"l","variantLabel":"1 l","price":100}]}`
	rec := call(t, h, http.MethodPost, "/seller/products", duplicate, hdr)
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate labels: status = %d, want 409; body=%s", rec.Code, rec.Body.String())
	}
	var dupBody struct {
		Error string `json:"error"`
		Code  string `json:"code"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &dupBody); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body.String())
	}
	if dupBody.Code != "duplicate_variant_label" {
		t.Fatalf("code = %q, want duplicate_variant_label", dupBody.Code)
	}
	if got := countRows(); got != 0 {
		t.Fatalf("rejected create wrote %d product rows, want 0", got)
	}

	distinct := `{"storeId":"` + storeID + `","name":"Pack Trio","category":"Test",` +
		`"description":"Three distinct packs","price":100,"options":[` +
		`{"packType":"G","netQty":250,"netUnit":"g","variantLabel":"250 g","price":100},` +
		`{"packType":"G","netQty":500,"netUnit":"g","variantLabel":"500 g","price":180},` +
		`{"packType":"L","netQty":1,"netUnit":"l","variantLabel":"1 L","price":300}]}`
	rec = call(t, h, http.MethodPost, "/seller/products", distinct, hdr)
	if rec.Code != http.StatusCreated {
		t.Fatalf("distinct labels: status = %d, want 201; body=%s", rec.Code, rec.Body.String())
	}
	var created struct {
		SellerProduct
		Options []SellerProduct `json:"options"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body.String())
	}
	if len(created.Options) != 3 {
		t.Fatalf("options = %d, want 3", len(created.Options))
	}
	seen := map[string]bool{}
	for _, opt := range created.Options {
		if opt.VariantGroupID != created.VariantGroupID {
			t.Fatalf("option %s has group %q, want %q", opt.ID, opt.VariantGroupID, created.VariantGroupID)
		}
		key := normalizeVariantLabel(opt.VariantLabel)
		if seen[key] {
			t.Fatalf("duplicate label %q survived the write", opt.VariantLabel)
		}
		seen[key] = true
	}
	if got := countRows(); got != 3 {
		t.Fatalf("created %d rows, want 3", got)
	}
}
