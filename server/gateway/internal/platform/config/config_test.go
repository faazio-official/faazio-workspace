package config

import "testing"

func TestEnvClampedInt(t *testing.T) {
	cases := []struct {
		name string
		env  string
		set  bool
		want int
	}{
		{name: "unset uses fallback", set: false, want: 30},
		{name: "blank uses fallback", env: "   ", set: true, want: 30},
		{name: "invalid uses fallback", env: "abc", set: true, want: 30},
		{name: "below range clamps low", env: "5", set: true, want: 15},
		{name: "inside range kept", env: "45", set: true, want: 45},
		{name: "above range clamps high", env: "999", set: true, want: 120},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if tc.set {
				t.Setenv("FAZIO_TEST_CLAMP", tc.env)
			}
			if got := envClampedInt("FAZIO_TEST_CLAMP", 30, 15, 120); got != tc.want {
				t.Fatalf("envClampedInt = %d, want %d", got, tc.want)
			}
		})
	}
}
