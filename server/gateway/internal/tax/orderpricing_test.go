package tax

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// A repo built without a pool returns the owner's stated card, so the preview arithmetic is pinned
// without a database.
func previewHandler() http.Handler {
	h := NewHandler(NewRepo(nil))
	return http.HandlerFunc(h.billPreview)
}

func TestBillPreviewDeliveryMatchesTheOwnerBill(t *testing.T) {
	rec := httptest.NewRecorder()
	previewHandler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet,
		"/tax/bill-preview?menuPaisa=20000&mode=DELIVERY&distanceKm=1.2", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	var bill struct {
		FaazioMenuPaisa  int64 `json:"faazioMenuPaisa"`
		ChargesPaisa     int64 `json:"chargesPaisa"`
		DeliveryFeePaisa int64 `json:"deliveryFeePaisa"`
		TotalPaisa       int64 `json:"totalPaisa"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &bill); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if bill.FaazioMenuPaisa != 20600 || bill.ChargesPaisa != 1442 || bill.DeliveryFeePaisa != 2500 || bill.TotalPaisa != 24542 {
		t.Errorf("delivery bill = %+v, want 20600/1442/2500/24542", bill)
	}
}

func TestBillPreviewPickupMatchesTheOwnerBill(t *testing.T) {
	rec := httptest.NewRecorder()
	previewHandler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet,
		"/tax/bill-preview?menuPaisa=20000&mode=PICKUP&distanceKm=1.2", nil))

	var bill struct {
		ChargesPaisa     int64 `json:"chargesPaisa"`
		DeliveryFeePaisa int64 `json:"deliveryFeePaisa"`
		TotalPaisa       int64 `json:"totalPaisa"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &bill); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if bill.ChargesPaisa != 618 || bill.DeliveryFeePaisa != 0 || bill.TotalPaisa != 21218 {
		t.Errorf("pickup bill = %+v, want 618/0/21218", bill)
	}
}

func TestBillPreviewRequiresMenuPaisa(t *testing.T) {
	rec := httptest.NewRecorder()
	previewHandler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/tax/bill-preview?mode=DELIVERY", nil))
	if rec.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", rec.Code)
	}
}

func TestOrderPricingValidation(t *testing.T) {
	if !DefaultOrderPricing().Valid() {
		t.Fatal("the owner's default card must be valid")
	}
	for name, mutate := range map[string]func(*OrderPricing){
		"markup above 100":    func(p *OrderPricing) { p.MenuMarkupPct = 140 },
		"negative pickup pct": func(p *OrderPricing) { p.PickupChargePct = -1 },
		"negative surge":      func(p *OrderPricing) { p.RainSurgePaisa = -1 },
		"negative base fee":   func(p *OrderPricing) { p.BaseFeePaisa = -25 },
		"base distance past":  func(p *OrderPricing) { p.BaseDistanceKm = 101 },
	} {
		card := DefaultOrderPricing()
		mutate(&card)
		if card.Valid() {
			t.Errorf("%s: card should be rejected", name)
		}
	}
}
