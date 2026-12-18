package authz

import "testing"

// TestPreviouslyUnmappedRoutesAreGated pins the routes that used to slip past the map: a support
// ticket read, the district-vertical coverage read, the geography picker and the portal
// notifications feed now name a capability a Super Admin can actually grant and toggle.
func TestPreviouslyUnmappedRoutesAreGated(t *testing.T) {
	cases := []struct {
		method, pattern, want string
	}{
		{"GET", "/support/tickets", "support.read"},
		{"GET", "/admin/district-verticals/views", "coverage.read"},
		{"GET", "/admin/hierarchy/geo", "geo.read"},
		{"GET", "/admin/notifications", "notifications.read"},
		{"GET", "/seller/fee-change-requests", "enquiries.read"},
	}
	for _, c := range cases {
		got, ok := Lookup(c.method, c.pattern)
		if !ok {
			t.Errorf("%s %s is not in the authz map", c.method, c.pattern)
			continue
		}
		if got != c.want {
			t.Errorf("%s %s maps to %s, want %s", c.method, c.pattern, got, c.want)
		}
	}

	// The public blood-requests board carries no capability (a map entry there would be inert:
	// the route is mounted outside auth.Require), while the moderation delete stays gated.
	if _, mapped := Lookup("GET", "/blood-requests"); mapped {
		t.Error("GET /blood-requests is public and must not carry an inert capability")
	}
	if got, ok := Lookup("DELETE", "/blood-requests/{id}"); !ok || got != "blood.manage" {
		t.Errorf("DELETE /blood-requests/{id} must map to blood.manage, got %q (mapped=%v)", got, ok)
	}
}

// TestEveryMappedRouteNamesACapability guards against a half-added entry: every mapped route must
// name a non-empty capability key, so a typo leaves the route gated by something grantable.
func TestEveryMappedRouteNamesACapability(t *testing.T) {
	for route, capability := range Routes() {
		if capability == "" {
			t.Errorf("%s maps to an empty capability", route)
		}
	}
}
