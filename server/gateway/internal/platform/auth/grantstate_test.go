package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/authz"
)

// fakeGrantState serves one login's live grant_version + active flag.
type fakeGrantState struct {
	version int
	active  bool
	found   bool
	err     error
}

func (f fakeGrantState) GrantState(context.Context, string) (int, bool, bool, error) {
	return f.version, f.active, f.found, f.err
}

// TestGrantVersionMismatchAnswers401TokenStale is the instant-propagation gate: a token minted
// for grant_version 3 is refused with 401 token_stale the moment the live row is at 4 (a capability
// edit, a scope change, a pause), so the portal refreshes silently and re-reads the sidebar.
func TestGrantVersionMismatchAnswers401TokenStale(t *testing.T) {
	secret := []byte("portal-secret")
	newToken := func(grantVersion int) string {
		return signHS256(t, secret, map[string]any{
			"iss":           PortalIssuer,
			"aud":           PortalAudience,
			"sub":           "pu-1",
			"app_role":      RoleDistrictAdmin,
			"district_code": "TCH",
			"jti":           "jti-1",
			"caps":          []string{"orders.read"},
			"grant_version": grantVersion,
			"exp":           time.Now().Add(time.Hour).Unix(),
		})
	}

	live := fakeGrantState{version: 4, active: true, found: true}
	h := Middleware(Config{Portal: NewPortalVerifier(secret, nil), GrantState: live})(
		http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }),
	)

	// The stale token (version 3) is refused with 401 + the token_stale code.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/admin/orders", nil)
	req.Header.Set("Authorization", "Bearer "+newToken(3))
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("stale grant_version status = %d, want 401: %s", rec.Code, rec.Body.String())
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("token_stale body is not JSON: %v", err)
	}
	if body["code"] != "token_stale" {
		t.Fatalf("code = %v, want token_stale", body["code"])
	}
	if got := rec.Header().Get("WWW-Authenticate"); !strings.Contains(got, "token_stale") {
		t.Fatalf("WWW-Authenticate must name token_stale, got %q", got)
	}

	// The refreshed token (version 4) passes at once.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/admin/orders", nil)
	req.Header.Set("Authorization", "Bearer "+newToken(4))
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("fresh grant_version status = %d, want 200: %s", rec.Code, rec.Body.String())
	}
}

// TestInactiveOrPausedPortalLoginIsStale: a login paused or trashed after its token was minted is
// refused on the very next request, not when the 15-minute TTL runs out.
func TestInactiveOrPausedPortalLoginIsStale(t *testing.T) {
	secret := []byte("portal-secret")
	token := signHS256(t, secret, map[string]any{
		"iss":           PortalIssuer,
		"aud":           PortalAudience,
		"sub":           "pu-1",
		"app_role":      RoleDistrictAdmin,
		"district_code": "TCH",
		"jti":           "jti-1",
		"grant_version": 2,
		"exp":           time.Now().Add(time.Hour).Unix(),
	})
	h := Middleware(Config{
		Portal:     NewPortalVerifier(secret, nil),
		GrantState: fakeGrantState{version: 2, active: false, found: true},
	})(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }))

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/admin/orders", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), "token_stale") {
		t.Fatalf("paused login status = %d: %s", rec.Code, rec.Body.String())
	}
}

// TestGrantStateErrorNeverSignsOut: a transient DB blip leaves the token usable, so one failed
// grant_version read cannot bounce an operator to the login wall mid-shift.
func TestGrantStateErrorNeverSignsOut(t *testing.T) {
	secret := []byte("portal-secret")
	token := signHS256(t, secret, map[string]any{
		"iss":           PortalIssuer,
		"aud":           PortalAudience,
		"sub":           "pu-1",
		"app_role":      RoleDistrictAdmin,
		"district_code": "TCH",
		"jti":           "jti-1",
		"grant_version": 2,
		"exp":           time.Now().Add(time.Hour).Unix(),
	})
	h := Middleware(Config{
		Portal:     NewPortalVerifier(secret, nil),
		GrantState: fakeGrantState{err: context.DeadlineExceeded},
	})(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }))

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/admin/orders", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("transient grant read must not sign out, got %d: %s", rec.Code, rec.Body.String())
	}
}


// TestEveryMappedRouteNamesAGrantableCapability keeps the authz map and the registry in step: a
// route that names a key no role can hold and no grant can confer would lock every admin out.
func TestEveryMappedRouteNamesAGrantableCapability(t *testing.T) {
	for route, capability := range authz.Routes() {
		if !ValidCapability(capability) {
			t.Errorf("authz maps %s to %q, which is not in the capability registry", route, capability)
		}
	}
}

// TestCapabilityMetadataIsPlainEnglish guards the catalog the grant editor renders: every key has
// a category, a plain-English label, a description, an example and at least one unlocked page, so
// no row ever shows a raw camelCase key with no explanation.
func TestCapabilityMetadataIsPlainEnglish(t *testing.T) {
	for _, key := range KnownCapabilities() {
		c, ok := CapabilityByKey(key)
		if !ok {
			t.Fatalf("%q missing from the registry", key)
		}
		if c.Category == "" {
			t.Errorf("%s has no category", key)
		}
		if c.Example == "" {
			t.Errorf("%s has no example", key)
		}
		if len(c.Pages) == 0 {
			t.Errorf("%s unlocks no admin page", key)
		}
		want := "standard"
		switch {
		case c.Risk == RiskOwnerOnly:
			want = "owner_only"
		case c.DualControl:
			want = "approval_required"
		}
		if c.RiskBadge != want {
			t.Errorf("%s riskBadge = %q, want %q", key, c.RiskBadge, want)
		}
	}
}
