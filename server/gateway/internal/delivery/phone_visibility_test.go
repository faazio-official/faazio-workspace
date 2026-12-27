package delivery

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestStopCustomerPhoneForRiderVisibilityWindow(t *testing.T) {
	accepted := Order{Status: "ACCEPTED"}
	assigned := Order{Status: "ASSIGNED"}
	drop := Stop{StopType: "DROP", Status: "AT_CUSTOMER"}
	pickup := Stop{StopType: "PICKUP", Status: "PENDING"}
	done := Stop{StopType: "DROP", Status: "DELIVERED"}
	failed := Stop{StopType: "DROP", Status: "FAILED"}

	cases := []struct {
		name    string
		riderID string
		order   Order
		stop    Stop
		want    string
	}{
		{"accepted active drop to assigned rider", "rider-1", accepted, drop, "9876543210"},
		{"offer before accept hides phone", "rider-1", assigned, drop, ""},
		{"internal caller (no rider) hides phone", "", accepted, drop, ""},
		{"pickup stop hides customer phone", "rider-1", accepted, pickup, ""},
		{"delivered stop hides phone", "rider-1", accepted, done, ""},
		{"failed stop hides phone", "rider-1", accepted, failed, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := stopCustomerPhoneForRider(tc.riderID, tc.order, tc.stop, "9876543210"); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestStopCustomerPhoneIsolationReassignedRider(t *testing.T) {
	o := Order{Status: "ACCEPTED", RiderID: "rider-2"}
	s := Stop{StopType: "DROP", Status: "PENDING"}
	if got := stopCustomerPhoneForRider("rider-1", o, s, "+919876543210"); got != "" {
		t.Fatalf("reassigned rider must not see customer phone, got %q", got)
	}
	if got := stopCustomerPhoneForRider("rider-2", o, s, "+919876543210"); got != "+919876543210" {
		t.Fatalf("assigned rider should see customer phone, got %q", got)
	}
}

func TestRequireCallingReturns501WhenDisabled(t *testing.T) {
	h := &Handler{calls: CallConfig{}}
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Fatal("next handler must not run while calling is disabled")
	})
	rec := httptest.NewRecorder()
	h.requireCalling(next).ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/delivery/o1/call", nil))
	if rec.Code != http.StatusNotImplemented {
		t.Fatalf("status = %d, want 501", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "FEATURE_DISABLED") {
		t.Fatalf("body = %s, want FEATURE_DISABLED", rec.Body.String())
	}
}
