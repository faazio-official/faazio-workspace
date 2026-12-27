package checkout

import "testing"

func TestTrackingRiderVisibleWindow(t *testing.T) {
	if !trackingRiderVisible("OUT_FOR_DELIVERY") {
		t.Fatal("expected rider phone visible while OUT_FOR_DELIVERY")
	}
	for _, status := range []string{"NEW", "ACCEPTED", "PACKED", "Delivered", "Cancelled", ""} {
		if trackingRiderVisible(status) {
			t.Fatalf("expected rider phone hidden for status %q", status)
		}
	}
}
