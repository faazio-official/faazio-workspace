package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/authz"
	"github.com/faazio/server/gateway/internal/platform/config"
	"github.com/go-chi/chi/v5"
)

// adminRouteExempt are routes under an admin prefix that must stay callable without an admin
// session: invite acceptance is token-authorised, not session-authorised.
var adminRouteExempt = map[string]bool{
	"POST /district-admins/accept-invite": true,
	"POST /seller/sub-users/accept":       true,
}

// TestAdminRouteCapabilityCoverage is the phase-3 acceptance gate: every admin route the router
// actually serves must have a capability in the authz map (the thing auth.Require enforces). If a
// new admin route is added without naming its capability, this test fails the build.
func TestAdminRouteCapabilityCoverage(t *testing.T) {
	router := NewRouter(Deps{Config: config.Config{}}).(*chi.Mux)
	missing := []string{}
	checked := 0
	err := chi.Walk(router, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		key := method + " " + route
		if adminRouteExempt[key] {
			return nil
		}
		if !strings.HasPrefix(route, "/admin") && !strings.HasPrefix(route, "/audit-logs") &&
			!strings.HasPrefix(route, "/district-admins") && !strings.HasPrefix(route, "/state-admins") {
			return nil
		}
		checked++
		if _, ok := authz.Lookup(method, route); !ok {
			missing = append(missing, key)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walking the router: %v", err)
	}
	if checked == 0 {
		t.Fatal("no admin routes were discovered; the gate is not exercising the router")
	}
	if len(missing) > 0 {
		t.Fatalf("admin routes without a capability in authz (add them to internal/platform/authz/authz.go):\n  %s",
			strings.Join(missing, "\n  "))
	}
}

// TestEveryMappedRouteExists keeps the map honest in the other direction: a stale entry would gate
// nothing while looking like protection.
func TestEveryMappedRouteExists(t *testing.T) {
	router := NewRouter(Deps{Config: config.Config{}}).(*chi.Mux)
	routes := map[string]bool{}
	_ = chi.Walk(router, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		routes[method+" "+route] = true
		return nil
	})
	for key, capability := range authz.Routes() {
		if !routes[key] {
			t.Errorf("authz maps %q to %s but the router does not serve that route", key, capability)
		}
	}
}

// TestCapabilityGateRefusesWithoutGrant proves the map is actually enforced, not just present: a
// district sub admin without catalog delete is refused on the category delete route (403 with the
// missing capability named), while the same route passes once the capability is held.
func TestCapabilityGateRefusesWithoutGrant(t *testing.T) {
	router := NewRouter(Deps{Config: config.Config{}}).(*chi.Mux)
	denied := auth.Identity{Role: auth.RoleDistrictSubAdmin, Capabilities: []string{}}

	do := func(id auth.Identity) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodDelete, "/admin/app-config/some-key", nil)
		req = req.WithContext(auth.WithIdentity(req.Context(), id))
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}

	rec := do(denied)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for a client without appConfig.manage, got %d: %s", rec.Code, rec.Body.String())
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("403 body is not JSON: %v", err)
	}
	if body["capability"] != "appConfig.manage" {
		t.Fatalf("403 should name the missing capability appConfig.manage, got %v", body["capability"])
	}

	allowed := denied
	allowed.Capabilities = []string{"appConfig.manage"}
	rec = do(allowed)
	if rec.Code == http.StatusForbidden {
		t.Fatalf("capability holder was still refused: %s", rec.Body.String())
	}
}
