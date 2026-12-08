package delivery

import (
	"strconv"
	"testing"
	"time"
)

// TestHandoverOTPTTLCoversFullTrip pins the dead-end fix: the handover code is re-armed at
// AT_CUSTOMER, so its window must outlast a normal delivery trip rather than the old 10 minutes
// counted from dispatch.
func TestHandoverOTPTTLCoversFullTrip(t *testing.T) {
	if handoverOTPTTL < 30*time.Minute {
		t.Fatalf("handoverOTPTTL = %s, want at least 30m so a late arrival still verifies", handoverOTPTTL)
	}
}

func TestNewPickupOTPIsFourDigitsInRange(t *testing.T) {
	seen := make(map[string]struct{}, 64)
	for i := 0; i < 64; i++ {
		otp, err := newPickupOTP()
		if err != nil {
			t.Fatalf("mint: %v", err)
		}
		if len(otp) != 4 {
			t.Fatalf("otp %q is not 4 digits", otp)
		}
		n, err := strconv.Atoi(otp)
		if err != nil {
			t.Fatalf("otp %q is not numeric: %v", otp, err)
		}
		if n < pickupOTPMin || n > pickupOTPMax {
			t.Fatalf("otp %q outside %d-%d", otp, pickupOTPMin, pickupOTPMax)
		}
		seen[otp] = struct{}{}
	}
	// 64 draws from 9000 values colliding every time would mean the generator is not random.
	if len(seen) == 1 {
		t.Fatal("every pickup OTP was identical")
	}
}

// The stored hash is bound to the stop, so a code issued for one stop can never verify another.
func TestPickupOTPHashBindsStop(t *testing.T) {
	if hashOTP("1234", "stop-a") == hashOTP("1234", "stop-b") {
		t.Fatal("same code hashed identically for two stops")
	}
	if hashOTP("1234", "stop-a") == hashOTP("4321", "stop-a") {
		t.Fatal("different codes hashed identically for one stop")
	}
}

func TestStoreLabelFallback(t *testing.T) {
	if got := storeLabel("  "); got != "the store" {
		t.Fatalf("blank label = %q", got)
	}
	if got := storeLabel("Faazio Mart"); got != "Faazio Mart" {
		t.Fatalf("label = %q", got)
	}
}
