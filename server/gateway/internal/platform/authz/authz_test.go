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

// TestEitherOfRoutesOpenOnAnyKey pins the zones operations read: the map console holds
// districts.read, the Dispatch tab holds delivery.dispatch, and either one opens it. Lookup
// still names a single key so the coverage walk and the 403 message keep their shape.
func TestEitherOfRoutesOpenOnAnyKey(t *testing.T) {
	keys, ok := Allowed("GET", "/admin/zones/{zoneId}/health")
	if !ok {
		t.Fatal("GET /admin/zones/{zoneId}/health is not in the authz map")
	}
	want := map[string]bool{"districts.read": true, "delivery.dispatch": true}
	if len(keys) != len(want) {
		t.Fatalf("health route keys = %v, want %v", keys, want)
	}
	for _, key := range keys {
		if !want[key] {
			t.Errorf("health route admits %q, want only %v", key, want)
		}
	}
	if first, mapped := Lookup("GET", "/admin/zones/{zoneId}/health"); !mapped || first != "districts.read" {
		t.Errorf("Lookup = %q (mapped=%v), want districts.read", first, mapped)
	}

	// An ordinary route answers exactly one key through Allowed, so the either-of table never
	// widens a grant it does not name.
	ordinary, ok := Allowed("GET", "/admin/zones")
	if !ok || len(ordinary) != 1 || ordinary[0] != "districts.read" {
		t.Errorf("Allowed(GET /admin/zones) = %v (ok=%v), want [districts.read]", ordinary, ok)
	}
	if _, ok := Allowed("GET", "/not/a/mapped/route"); ok {
		t.Error("an unmapped route must not answer Allowed")
	}
}
