package cartstock

import (
	"errors"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/storehours"
)

// The cart guard is the first place a shopper can be told "this dish closed at lunch" — checkout is
// the last. These cases pin the decision itemWindowError makes for SetCartItem's qty > 0 branch.
func TestItemWindowErrorRefusesClosedItems(t *testing.T) {
	ist, err := time.LoadLocation("Asia/Kolkata")
	if err != nil {
		t.Fatalf("load Asia/Kolkata: %v", err)
	}
	// Thursday 2026-12-10, 20:00 IST — after the 07:00–10:30 breakfast window, before the shop closes.
	now := time.Date(2026, 12, 10, 20, 0, 0, 0, ist)

	closed := []storehours.TimeSlot{{Start: "07:00", End: "10:30"}}
	overnight := []storehours.TimeSlot{{Start: "22:00", End: "02:00"}}

	cases := []struct {
		name      string
		openTime  string
		closeTime string
		slots     []storehours.TimeSlot
		wantErr   bool
		wantNext  string
	}{
		{
			name: "inside its only window", openTime: "09:00", closeTime: "21:00",
			slots: []storehours.TimeSlot{{Start: "18:00", End: "21:00"}},
		},
		{
			// The slot reopens at 07:00 but the shop does not open until 09:00, so the label must
			// name the first instant the item is actually sellable.
			name: "outside its only window", openTime: "09:00", closeTime: "21:00",
			slots: closed, wantErr: true, wantNext: "Tomorrow, 9:00 AM",
		},
		{
			name: "no slots inherits the shop window", openTime: "09:00", closeTime: "21:00",
		},
		{
			name: "overnight window still open at 20:00", openTime: "00:00", closeTime: "23:59",
			slots: overnight, wantErr: true,
		},
		{
			name: "shop closed wins over an open slot", openTime: "09:00", closeTime: "19:00",
			slots: []storehours.TimeSlot{{Start: "08:00", End: "23:00"}}, wantErr: true,
		},
		{
			name: "unknown item (no row) is left to stock and checkout",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := itemWindowError("sku-1", sellableItem{
				Name: "Poha", OpenTime: tc.openTime, CloseTime: tc.closeTime, Slots: tc.slots,
			}, now)
			if !tc.wantErr {
				if got != nil {
					t.Fatalf("want allowed, got %v", got)
				}
				return
			}
			if got == nil {
				t.Fatal("want refused, got nil")
			}
			if !errors.Is(got, ErrItemUnavailable) {
				t.Fatalf("want ErrItemUnavailable, got %v", got)
			}
			if got.Name != "Poha" || got.ProductID != "sku-1" {
				t.Fatalf("error must name the line: %q / %q", got.Name, got.ProductID)
			}
			if tc.wantNext != "" && got.NextAt != tc.wantNext {
				t.Fatalf("want next %q, got %q", tc.wantNext, got.NextAt)
			}
			if got.NextAt == "" {
				t.Fatal("refusal must carry the reopening label for the client 409")
			}
		})
	}
}

// A blank name means the id matched no product or dish row: the guard must stay out of the way so the
// stock/seller checks and checkout report the real reason (removal paths depend on never blocking).
func TestItemWindowErrorSkipsUnknownRows(t *testing.T) {
	if got := itemWindowError("ghost", sellableItem{}, time.Now()); got != nil {
		t.Fatalf("unknown row must not refuse the add, got %v", got)
	}
}

// assertSellableNow returns windowErr: a sellable item must produce a real nil error, or the
// handler treats the typed nil *ItemWindowError as unavailable and panics in unavailableMessage.
func TestWindowErrAllowedIsUntypedNil(t *testing.T) {
	now := time.Now()
	if err := windowErr("sku-1", sellableItem{}, now); err != nil {
		t.Fatalf("allowed item must return nil, got %#v", err)
	}
	ist, err := time.LoadLocation("Asia/Kolkata")
	if err != nil {
		t.Fatalf("load Asia/Kolkata: %v", err)
	}
	closed := sellableItem{Name: "Poha", OpenTime: "07:00", CloseTime: "10:30"}
	err = windowErr("sku-1", closed, time.Date(2026, 12, 10, 20, 0, 0, 0, ist))
	if !errors.Is(err, ErrItemUnavailable) {
		t.Fatalf("closed item must refuse, got %v", err)
	}
	if msg := unavailableMessage(err); msg == "" {
		t.Fatal("refusal must carry a message")
	}
}
