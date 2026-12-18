package server

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/config"
	"github.com/go-chi/chi/v5"
)

// matrixEntry is one role-gated route family on the real router. cap is the capability the authz
// route map requires (empty when the route is unmapped); allowed lists the portal roles the
// authorization layer must admit, exactly as the design intends: legacy roles are gated by
// auth.RequireRole alone, delegated roles (*_SUB_ADMIN) fall back to the capability map.
type matrixEntry struct {
	method  string
	path    string
	pattern string
	cap     string
	allowed map[string]bool
}

var matrixRoles = []string{
	"", // shopper: a resolved app user with no portal role
	auth.RoleSeller,
	auth.RoleDistrictAdmin,
	auth.RoleDistrictSubAdmin,
	auth.RoleSuperAdmin,
}

// TestAuthorizationMatrix is the role × route table: every gated route family the router mounts
// is exercised with each portal role against the production middleware stack. An admitted caller
// may answer any status except 401/403 (with nil dependencies the handler answers its 5xx
// "unavailable" envelope) — the question is whether authorization let the caller through, not
// whether the handler succeeded. Every non-admitted role, and an anonymous caller, must be
// refused with exactly 401 or 403.
func TestAuthorizationMatrix(t *testing.T) {
	router := NewRouter(Deps{Config: config.Config{}}).(*chi.Mux)

	entries := []matrixEntry{
		{
			// Seller settlement ledger: seller-scoped; delegated admins with payouts.read.
			method: http.MethodGet, path: "/settlements", pattern: "/settlements", cap: "payouts.read",
			allowed: map[string]bool{auth.RoleSeller: true, auth.RoleDistrictSubAdmin: true, auth.RoleSuperAdmin: true},
		},
		{
			// Admin seller payout queue: legacy district admin + delegated admins with payouts.read.
			method: http.MethodGet, path: "/admin/seller/payouts", pattern: "/admin/seller/payouts", cap: "payouts.read",
			allowed: map[string]bool{auth.RoleDistrictAdmin: true, auth.RoleDistrictSubAdmin: true, auth.RoleSuperAdmin: true},
		},
		{
			// Payout invoice detail: delegated admins with payouts.read + super admin; the legacy
			// district admin is not on this group's RequireRole list.
			method: http.MethodGet, path: "/admin/seller/payout-invoices/probe-payout",
			pattern: "/admin/seller/payout-invoices/{payoutId}", cap: "payouts.read",
			allowed: map[string]bool{auth.RoleDistrictSubAdmin: true, auth.RoleSuperAdmin: true},
		},
		{
			// Delivery partner roster: legacy district admin + delegated admins with riders.read.
			method: http.MethodGet, path: "/admin/delivery-boys", pattern: "/admin/delivery-boys", cap: "riders.read",
			allowed: map[string]bool{auth.RoleDistrictAdmin: true, auth.RoleDistrictSubAdmin: true, auth.RoleSuperAdmin: true},
		},
		{
			// Delivery payout settings: legacy role gate only (unmapped route).
			method: http.MethodGet, path: "/delivery/payout-settings", pattern: "/delivery/payout-settings",
			allowed: map[string]bool{auth.RoleDistrictAdmin: true, auth.RoleSuperAdmin: true},
		},
		{
			// App config read: super admin, and delegated admins granted appConfig.read (the
			// delegated-role capability fallback applies on this mapped route too).
			method: http.MethodGet, path: "/admin/app-config", pattern: "/admin/app-config", cap: "appConfig.read",
			allowed: map[string]bool{auth.RoleDistrictSubAdmin: true, auth.RoleSuperAdmin: true},
		},
	}

	do := func(t *testing.T, e matrixEntry, id auth.Identity) int {
		t.Helper()
		req := httptest.NewRequest(e.method, e.path, nil)
		if id.UserID != "" || id.Role != "" {
			req = req.WithContext(auth.WithIdentity(req.Context(), id))
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec.Code
	}

	check := func(t *testing.T, e matrixEntry, label string, admitted bool, code int) {
		t.Helper()
		if admitted {
			if code == http.StatusUnauthorized || code == http.StatusForbidden {
				t.Errorf("%s %s as %s: authorization refused (HTTP %d); expected admission",
					e.method, e.path, label, code)
			}
		} else if code != http.StatusUnauthorized && code != http.StatusForbidden {
			t.Errorf("%s %s as %s: authorization admitted the caller (HTTP %d); expected 401/403",
				e.method, e.path, label, code)
		}
	}

	for _, e := range entries {
		for _, role := range matrixRoles {
			id := auth.Identity{
				UserID: "matrix-probe-" + role, Role: role, Portal: true,
				StateCode: "KA", DistrictCode: "probe-district",
			}
			switch role {
			case auth.RoleSeller:
				id.SellerID = "probe-seller"
			case auth.RoleDistrictSubAdmin:
				if e.cap != "" {
					id.Capabilities = []string{e.cap}
				}
			case auth.RoleSuperAdmin:
				id.Capabilities = []string{"*"}
			}
			check(t, e, roleLabel(role), e.allowed[role], do(t, e, id))
		}

		// A delegated admin without the route's capability must be refused wherever the capability
		// map is the gate for delegated roles.
		if e.cap != "" {
			code := do(t, e, auth.Identity{UserID: "matrix-probe-no-cap", Role: auth.RoleDistrictSubAdmin, Portal: true, StateCode: "KA", DistrictCode: "probe-district"})
			check(t, e, "DISTRICT_SUB_ADMIN without "+e.cap, false, code)
		}

		// Anonymous (no identity at all) must never be admitted to a gated route.
		check(t, e, "anonymous", false, do(t, e, auth.Identity{}))
	}
}

func roleLabel(role string) string {
	if role == "" {
		return "shopper(no portal role)"
	}
	return role
}
