package config

import "testing"

// 0255 — DELIVERY_OFFER_TTL_SECONDS. The offer window is the expires_at the accept endpoint
// enforces and the acceptSeconds the rider push carries, so it must default to the documented
// 30 s and fall back to it (never to an invented number) when the env value is out of bounds.
func TestDeliveryOfferTTLSeconds(t *testing.T) {
	cases := []struct {
		name string
		env  string
		set  bool
		want int
	}{
		{name: "default when unset", want: 30},
		{name: "default when empty", env: "", set: true, want: 30},
		{name: "custom value", env: "45", set: true, want: 45},
		{name: "lower bound accepted", env: "15", set: true, want: 15},
		{name: "upper bound accepted", env: "120", set: true, want: 120},
		{name: "below the bound falls back", env: "14", set: true, want: 30},
		{name: "above the bound falls back", env: "121", set: true, want: 30},
		{name: "zero falls back", env: "0", set: true, want: 30},
		{name: "not a number falls back", env: "30s", set: true, want: 30},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if tc.set {
				t.Setenv("DELIVERY_OFFER_TTL_SECONDS", tc.env)
			}
			if got := Load().DeliveryOfferTTLSeconds; got != tc.want {
				t.Fatalf("DeliveryOfferTTLSeconds = %d, want %d (env %q set=%v)", got, tc.want, tc.env, tc.set)
			}
		})
	}
}

// TestEnvIntBetween pins the helper itself, so a new bounded setting cannot loosen the rule.
func TestEnvIntBetween(t *testing.T) {
	t.Setenv("FAKE_BOUNDED_INT", "abc")
	if got := envIntBetween("FAKE_BOUNDED_INT", 7, 1, 10); got != 7 {
		t.Fatalf("unparsable value = %d, want the fallback 7", got)
	}
	t.Setenv("FAKE_BOUNDED_INT", "10")
	if got := envIntBetween("FAKE_BOUNDED_INT", 7, 1, 10); got != 10 {
		t.Fatalf("in-range value = %d, want 10", got)
	}
	t.Setenv("FAKE_BOUNDED_INT", "11")
	if got := envIntBetween("FAKE_BOUNDED_INT", 7, 1, 10); got != 7 {
		t.Fatalf("out-of-range value = %d, want the fallback 7", got)
	}
}
