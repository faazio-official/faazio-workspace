package catalog

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

func TestSanitizeProductAttributesDropsRefundKeys(t *testing.T) {
	attrs := map[string]any{
		"brand":         "Acme",
		"returnPolicy":  "7_DAY_REPLACEMENT",
		"refund_policy": "NO_REFUND",
		"legalMetrology": map[string]any{
			"manufacturerName": "Acme Foods",
			"returnPolicy":     "NON_RETURNABLE",
			"refundWindowDays": float64(7),
		},
		"highlights": []any{"Fresh", "Local"},
	}

	got := sanitizeProductAttributes(attrs)
	if _, ok := got["returnPolicy"]; ok {
		t.Fatalf("top-level returnPolicy survived: %+v", got)
	}
	if _, ok := got["refund_policy"]; ok {
		t.Fatalf("top-level refund_policy survived: %+v", got)
	}
	lm, ok := got["legalMetrology"].(map[string]any)
	if !ok {
		t.Fatalf("legalMetrology missing: %+v", got)
	}
	if _, ok := lm["returnPolicy"]; ok {
		t.Fatalf("nested returnPolicy survived: %+v", lm)
	}
	if _, ok := lm["refundWindowDays"]; ok {
		t.Fatalf("nested refundWindowDays survived: %+v", lm)
	}
	if lm["manufacturerName"] != "Acme Foods" || got["brand"] != "Acme" {
		t.Fatalf("retained fields lost: %+v", got)
	}
	// The input map is not mutated: the handler still owns its request body.
	if _, ok := attrs["returnPolicy"]; !ok {
		t.Fatalf("input map was mutated")
	}
}

func TestSanitizeProductAttributesDropsEmptyNestedBlock(t *testing.T) {
	got := sanitizeProductAttributes(map[string]any{
		"legalMetrology": map[string]any{"returnPolicy": "NON_RETURNABLE"},
	})
	if _, ok := got["legalMetrology"]; ok {
		t.Fatalf("empty legalMetrology should be dropped, got %+v", got)
	}
	if sanitizeProductAttributes(nil) != nil {
		t.Fatalf("nil attributes must stay nil")
	}
}

// The seller endpoint is the boundary that must hold: a client that still posts a
// return policy gets it stripped before the row is written.
func TestCreateProductHandlerStripsRefundAttributes(t *testing.T) {
	pool := testenv.Pool(t)
	c := testenv.Cache(t)
	h := handlerRouter(t, pool, c, nil)
	sellerA, storeA := seedSellerAndStore(t, pool, "TCH")

	body := `{"storeId":"` + storeA + `","name":"No Refund Field","category":"Test","price":99,` +
		`"attributes":{"brand":"Acme","returnPolicy":"7_DAY_REPLACEMENT",` +
		`"legalMetrology":{"manufacturerName":"Acme Foods","returnPolicy":"NON_RETURNABLE","returnWindowDays":7}}}`
	rec := call(t, h, http.MethodPost, "/seller/products", body, sellerHeaders(sellerA))
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201; body=%s", rec.Code, rec.Body.String())
	}
	var p SellerProduct
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatalf("decode: %v", err)
	}

	var raw []byte
	if err := pool.QueryRow(context.Background(),
		`select attributes from catalog.products where id=$1`, p.ID).Scan(&raw); err != nil {
		t.Fatalf("read attributes: %v", err)
	}
	var stored map[string]any
	if err := json.Unmarshal(raw, &stored); err != nil {
		t.Fatalf("decode attributes: %v (%s)", err, raw)
	}
	if _, ok := stored["returnPolicy"]; ok {
		t.Fatalf("stored attributes kept returnPolicy: %s", raw)
	}
	lm, _ := stored["legalMetrology"].(map[string]any)
	for _, key := range []string{"returnPolicy", "returnWindowDays"} {
		if _, ok := lm[key]; ok {
			t.Fatalf("stored legalMetrology kept %s: %s", key, raw)
		}
	}
	if stored["brand"] != "Acme" || lm["manufacturerName"] != "Acme Foods" {
		t.Fatalf("stored attributes lost kept fields: %s", raw)
	}
}
