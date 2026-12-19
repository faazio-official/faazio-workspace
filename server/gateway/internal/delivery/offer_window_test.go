package delivery

import (
	"testing"
	"time"
)

func TestOfferWindow(t *testing.T) {
	h := &Handler{}
	if got := h.offerWindow(); got != DefaultOfferTTL {
		t.Fatalf("zero-value offerWindow = %v, want default %v", got, DefaultOfferTTL)
	}
	cases := []struct {
		in   time.Duration
		want time.Duration
	}{
		{in: -time.Second, want: DefaultOfferTTL},
		{in: 0, want: DefaultOfferTTL},
		{in: 5 * time.Second, want: 15 * time.Second},
		{in: 45 * time.Second, want: 45 * time.Second},
		{in: 10 * time.Minute, want: 120 * time.Second},
	}
	for _, tc := range cases {
		h.WithOfferTTL(tc.in)
		if got := h.offerWindow(); got != tc.want {
			t.Fatalf("WithOfferTTL(%v) -> offerWindow %v, want %v", tc.in, got, tc.want)
		}
	}
}
