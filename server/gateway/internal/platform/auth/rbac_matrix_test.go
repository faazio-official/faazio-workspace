package auth

import (
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/authz"
)

func TestRBACBaselineBoundaries(t *testing.T) {
	for _, role := range []string{RoleDistrictSubAdmin, RoleJillaSubAdmin, RoleZonalSubAdmin, RoleSeller} {
		if got := RoleBaseline(role); len(got) != 0 {
			t.Fatalf("RoleBaseline(%s) = %v, want empty", role, got)
		}
	}

	if got := RoleBaseline(RoleSuperAdmin); len(got) != len(KnownCapabilities()) {
		t.Fatalf("SUPER_ADMIN baseline has %d capabilities, want %d", len(got), len(KnownCapabilities()))
	}

	for _, role := range []string{RoleSuperSubAdmin, RoleSuperZonalAdmin, RoleDistrictAdmin, RoleJillaAdmin, RoleZonalAdmin} {
		for _, key := range RoleBaseline(role) {
			if _, ok := CapabilityByKey(key); !ok {
				t.Fatalf("%s baseline has unknown capability %q", role, key)
			}
		}
	}

	if RoleBaseline(RoleSeller) != nil && len(RoleBaseline(RoleSeller)) != 0 {
		t.Fatalf("SELLER must have no portal capability baseline")
	}
	if got := RoleBaseline(RoleDistrictAdmin); contains(got, "payouts.markPaid") {
		t.Fatalf("DISTRICT_ADMIN must not mark payouts paid: %v", got)
	}
	if got := RoleBaseline(RoleDistrictAdmin); contains(got, "accountings.basis.manage") {
		t.Fatalf("DISTRICT_ADMIN holds owner-only accounting capability: %v", got)
	}
}

func TestGrantRulesNarrowAndExpire(t *testing.T) {
	if got := EffectiveCapabilities(RoleSeller, []string{"alerts.read"}, false); contains(got, "alerts.read") {
		t.Fatal("seller grant widened baseline")
	}
	if got := EffectiveCapabilities(RoleSuperSubAdmin, []string{"districts.manage"}, true); contains(got, "districts.manage") {
		t.Fatal("expired grant still conferred districts.manage")
	}
	if got := EffectiveCapabilities(RoleSuperSubAdmin, []string{"districts.manage"}, false); !contains(got, "districts.manage") {
		t.Fatal("active grant did not confer districts.manage")
	}
	if got := EffectiveCapabilities(RoleSuperSubAdmin, []string{"accountings.basis.manage"}, false); contains(got, "accountings.basis.manage") {
		t.Fatal("owner-only capability was granted through delegation")
	}
	if got := EffectiveCapabilities(RoleSuperSubAdmin, []string{"alerts.read"}, true); !contains(got, "alerts.read") {
		t.Fatal("expired grant removed baseline capability")
	}
}

// TestTenRoleRouteCapabilityMatrix checks every mapped gateway route against the baseline of all
// ten portal roles. It pins the invariants the RBAC model relies on: SUPER_ADMIN opens every
// route, roles without a baseline open none, owner-only capabilities never appear on a non-owner
// role, and a sample of boundary routes matches the intended role split.
func TestTenRoleRouteCapabilityMatrix(t *testing.T) {
	roles := []string{
		RoleSuperAdmin,
		RoleSuperSubAdmin,
		RoleSuperZonalAdmin,
		RoleDistrictAdmin,
		RoleDistrictSubAdmin,
		RoleJillaAdmin,
		RoleJillaSubAdmin,
		RoleZonalAdmin,
		RoleZonalSubAdmin,
		RoleSeller,
	}
	seen := map[string]bool{}
	for _, role := range roles {
		if seen[role] {
			t.Fatalf("duplicate role in matrix: %s", role)
		}
		seen[role] = true
	}
	if len(roles) != 10 {
		t.Fatalf("matrix covers %d roles, want 10", len(roles))
	}

	baseline := func(role string) map[string]bool {
		out := map[string]bool{}
		for _, key := range RoleBaseline(role) {
			out[key] = true
		}
		return out
	}
	opens := func(role string, caps map[string]bool, keys []string) bool {
		if role == RoleSuperAdmin {
			return true
		}
		for _, key := range keys {
			if caps[key] {
				return true
			}
		}
		return false
	}

	routes := authz.Routes()
	if len(routes) == 0 {
		t.Fatal("authz route map is empty")
	}
	for route, firstCap := range routes {
		method, pattern, ok := strings.Cut(route, " ")
		if !ok {
			t.Fatalf("route key %q is not \"METHOD /pattern\"", route)
		}
		keys, mapped := authz.Allowed(method, pattern)
		if !mapped || len(keys) == 0 {
			t.Fatalf("%s is in Routes() but Allowed() returned no capabilities", route)
		}
		if keys[0] != firstCap {
			t.Fatalf("%s first capability = %q, Routes() says %q", route, keys[0], firstCap)
		}
		if got, found := authz.Lookup(method, pattern); !found || got != firstCap {
			t.Fatalf("Lookup(%s) = (%q, %v), want (%q, true)", route, got, found, firstCap)
		}
		ownerOnly := false
		for _, key := range keys {
			capability, exists := CapabilityByKey(key)
			if !exists {
				t.Fatalf("%s maps to unknown capability %q", route, key)
			}
			if capability.Risk == RiskOwnerOnly {
				ownerOnly = true
			}
		}
		for _, role := range roles {
			caps := baseline(role)
			allowed := opens(role, caps, keys)
			if len(caps) == 0 && allowed {
				t.Fatalf("%s opens %s but has no baseline capabilities", role, route)
			}
			if role != RoleSuperAdmin && allowed {
				for _, key := range keys {
					if caps[key] {
						if capability, _ := CapabilityByKey(key); capability.Risk == RiskOwnerOnly {
							t.Fatalf("non-super role %s opens owner-only %s via %s", role, route, key)
						}
					}
				}
			}
			if ownerOnly && role != RoleSuperAdmin && allowed {
				t.Fatalf("owner-only route %s opens for %s", route, role)
			}
		}
	}

	cases := []struct {
		role    string
		method  string
		pattern string
		want    bool
	}{
		{RoleSuperAdmin, "DELETE", "/sellers/{id}", true},
		{RoleSuperAdmin, "POST", "/admin/accountings/basis", true},
		{RoleSuperSubAdmin, "DELETE", "/sellers/{id}", true},
		{RoleSuperSubAdmin, "GET", "/admin/alerts", true},
		{RoleSuperSubAdmin, "GET", "/admin/zones/{zoneId}/health", true},
		{RoleSuperSubAdmin, "PUT", "/admin/app-config/{key}", false},
		{RoleSuperSubAdmin, "POST", "/admin/accountings/basis", false},
		{RoleSuperZonalAdmin, "GET", "/admin/zones/{zoneId}/health", true},
		{RoleSuperZonalAdmin, "DELETE", "/sellers/{id}", true},
		{RoleSuperZonalAdmin, "PUT", "/admin/app-config/{key}", false},
		{RoleDistrictAdmin, "GET", "/admin/zones/{zoneId}/health", true},
		{RoleDistrictAdmin, "GET", "/admin/district/orders", true},
		{RoleDistrictAdmin, "DELETE", "/sellers/{id}", false},
		{RoleDistrictAdmin, "GET", "/admin/alerts", true},
		{RoleDistrictAdmin, "PUT", "/admin/app-config/{key}", false},
		{RoleDistrictAdmin, "POST", "/admin/accountings/basis", false},
		{RoleDistrictSubAdmin, "GET", "/admin/district/orders", false},
		{RoleJillaAdmin, "GET", "/admin/zones/{zoneId}/health", true},
		{RoleJillaAdmin, "DELETE", "/sellers/{id}", false},
		{RoleJillaAdmin, "GET", "/admin/alerts", false},
		{RoleJillaSubAdmin, "GET", "/admin/zones/{zoneId}/health", false},
		{RoleZonalAdmin, "GET", "/admin/zones/{zoneId}/health", false},
		{RoleZonalAdmin, "GET", "/admin/district/orders", true},
		{RoleZonalAdmin, "DELETE", "/sellers/{id}", false},
		{RoleZonalAdmin, "GET", "/admin/alerts", false},
		{RoleZonalSubAdmin, "GET", "/admin/zones/{zoneId}/health", false},
		{RoleSeller, "GET", "/sellers", false},
		{RoleSeller, "GET", "/admin/zones/{zoneId}/health", false},
	}
	for _, c := range cases {
		keys, ok := authz.Allowed(c.method, c.pattern)
		if !ok {
			t.Fatalf("test case route %s %s is not mapped", c.method, c.pattern)
		}
		if got := opens(c.role, baseline(c.role), keys); got != c.want {
			t.Errorf("%s on %s %s = %v, want %v (caps=%v)", c.role, c.method, c.pattern, got, c.want, keys)
		}
	}
}

func contains(list []string, want string) bool {
	for _, got := range list {
		if got == want {
			return true
		}
	}
	return false
}
