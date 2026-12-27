package hierarchy

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/auth"
)

func districtAdminActor(caps ...string) auth.Identity {
	return auth.Identity{
		Role:         auth.RoleDistrictAdmin,
		UserID:       "pu-district",
		DistrictCode: "TCH",
		StateCode:    "TN",
		Capabilities: append([]string{"hierarchy.districtTeam.allow", "catalog.read"}, caps...),
		DelegationFlags: auth.DelegationFlags{
			CanManageSubAdmins: true,
		},
	}
}

func validCreate(role string) CreateParams {
	return CreateParams{
		Email:        "sub@example.com",
		DisplayName:  "Sub Admin",
		Role:         role,
		Password:     "correct-horse",
		Capabilities: []string{"catalog.read"},
	}
}

func who(district string) func() CreateParams {
	return func() CreateParams {
		p := validCreate(auth.RoleDistrictSubAdmin)
		p.DistrictCode = district
		return p
	}
}

func TestDistrictSubAdminCreateRules(t *testing.T) {
	actor := districtAdminActor()

	p := who("TNC")()
	if err := normalizeCreate(actor, &p); err != nil {
		t.Fatalf("valid create rejected: %v", err)
	}
	if p.DistrictCode != "TCH" {
		t.Fatalf("district must be forced to the caller's own, got %q", p.DistrictCode)
	}

	// Both guardrails: the canManageSubAdmins switch AND the districtTeam.allow capability. A
	// district admin whose switch is toggled off can no longer mint sub admins.
	off := actor
	off.DelegationFlags = auth.DelegationFlags{}
	p = validCreate(auth.RoleDistrictSubAdmin)
	if err := normalizeCreate(off, &p); !errors.Is(err, ErrForbidden) {
		t.Fatalf("district admin with the switch toggled off must be forbidden, got %v", err)
	}

	// Losing the capability closes the path too, even with the switch on.
	noCap := auth.Identity{
		Role: auth.RoleDistrictAdmin, UserID: "pu-district", DistrictCode: "TCH", StateCode: "TN",
		Capabilities:    []string{"catalog.read"},
		DelegationFlags: auth.DelegationFlags{CanManageSubAdmins: true},
	}
	p = validCreate(auth.RoleDistrictSubAdmin)
	if err := normalizeCreate(noCap, &p); !errors.Is(err, ErrForbidden) {
		t.Fatalf("district admin without hierarchy.districtTeam.allow must be forbidden, got %v", err)
	}

	// A district sub-admin cannot create another unless the delegation flag is on.
	subActor := auth.Identity{
		Role: auth.RoleDistrictSubAdmin, UserID: "pu-sub", DistrictCode: "TCH",
		Capabilities:    []string{"catalog.read"},
		DelegationFlags: auth.DelegationFlags{},
	}
	p = validCreate(auth.RoleDistrictSubAdmin)
	if err := normalizeCreate(subActor, &p); !errors.Is(err, ErrForbidden) {
		t.Fatalf("district sub-admin without delegation must be forbidden, got %v", err)
	}
	subActor.DelegationFlags.CanManageSubAdmins = true
	if err := normalizeCreate(subActor, &p); err != nil {
		t.Fatalf("delegating district sub-admin create rejected: %v", err)
	}

	// Capability the caller does not hold cannot be granted.
	p = validCreate(auth.RoleDistrictSubAdmin)
	p.Capabilities = []string{"sdui.manage"}
	if err := normalizeCreate(actor, &p); !errors.Is(err, ErrForbidden) {
		t.Fatalf("granting an unheld capability must be forbidden, got %v", err)
	}

	// Owner-only capability can never be delegated, even by the owner.
	owner := auth.Identity{Role: auth.RoleSuperAdmin, UserID: "pu-owner", Capabilities: []string{"*"}}
	p = validCreate(auth.RoleSuperSubAdmin)
	p.Capabilities = []string{"hierarchy.delegation.manage"}
	if err := normalizeCreate(owner, &p); !errors.Is(err, ErrValidation) {
		t.Fatalf("owner-only capability must be rejected, got %v", err)
	}
}

func TestSuperRoleCreationScope(t *testing.T) {
	owner := auth.Identity{Role: auth.RoleSuperAdmin, UserID: "pu-owner", Capabilities: []string{"*"}}

	p := validCreate(auth.RoleSuperZonalAdmin)
	p.Districts = []string{}
	if err := normalizeCreate(owner, &p); !errors.Is(err, ErrValidation) {
		t.Fatalf("zonal create without districts must be rejected, got %v", err)
	}

	p = validCreate(auth.RoleSuperZonalAdmin)
	p.Districts = []string{"TNC", "TCH", "TNC"}
	if err := normalizeCreate(owner, &p); err != nil {
		t.Fatalf("valid zonal create rejected: %v", err)
	}
	if strings.Join(p.Districts, ",") != "TCH,TNC" {
		t.Fatalf("districts must be de-duplicated and sorted, got %v", p.Districts)
	}

	if err := normalizeCreate(districtAdminActor(), &p); !errors.Is(err, ErrForbidden) {
		t.Fatalf("a district admin must not create super roles, got %v", err)
	}
}

func TestDistrictAdminCannotWidenSubAdmin(t *testing.T) {
	actor := districtAdminActor("catalog.read")
	subject := Admin{
		UserID: "pu-sub", Role: auth.RoleDistrictSubAdmin, DistrictCode: "TCH",
		Capabilities: []string{"catalog.read"},
	}
	bigger := []string{"catalog.read", "sdui.manage"}
	_, err := authorizeUpdate(actor, subject, UpdateParams{Capabilities: &bigger})
	if !errors.Is(err, ErrForbidden) {
		t.Fatalf("widening past the caller's own set must be forbidden, got %v", err)
	}

	ok := []string{"catalog.read"}
	if _, err := authorizeUpdate(actor, subject, UpdateParams{Capabilities: &ok}); err != nil {
		t.Fatalf("subset update rejected: %v", err)
	}

	// Self-edit is always refused.
	if _, err := authorizeUpdate(subject.Identity(), subject, UpdateParams{Active: boolPtr(false)}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("self edit must be forbidden, got %v", err)
	}

	// Delegation policy is owner-only.
	flags := map[string]bool{"canManageSubAdmins": false}
	if _, err := authorizeUpdate(districtAdminActor(), Admin{UserID: "pu-other", Role: auth.RoleDistrictAdmin}, UpdateParams{Delegation: &flags}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("district admin must not edit delegation policy, got %v", err)
	}
}

func TestZonalAdminOnlyShrinksOwnZones(t *testing.T) {
	zonal := auth.Identity{
		Role: auth.RoleSuperZonalAdmin, UserID: "pu-zonal",
		ScopeDistricts: []string{"TCH"},
		Capabilities:   []string{"hierarchy.zonalDistricts.assign"},
	}
	subject := Admin{UserID: "pu-z2", Role: auth.RoleSuperZonalAdmin, ScopeDistricts: []string{"TCH", "TNC"}}
	shrunk := []string{"TCH"}
	if _, err := authorizeUpdate(zonal, subject, UpdateParams{Districts: &shrunk}); err != nil {
		t.Fatalf("shrinking own zones rejected: %v", err)
	}
	grown := []string{"TCH", "PY0"}
	if _, err := authorizeUpdate(zonal, subject, UpdateParams{Districts: &grown}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("adding a district outside the caller's zones must be forbidden, got %v", err)
	}
}

func TestGrantLimitsAndExpiry(t *testing.T) {
	if err := ValidateLimits(map[string]any{"maxPayoutAmount": float64(5000)}); err != nil {
		t.Fatalf("valid limit rejected: %v", err)
	}
	if err := ValidateLimits(map[string]any{"maxPayoutAmount": float64(-1)}); !errors.Is(err, ErrValidation) {
		t.Fatalf("negative limit must be rejected, got %v", err)
	}
	if err := ValidateLimits(map[string]any{"nope": float64(1)}); !errors.Is(err, ErrValidation) {
		t.Fatalf("unknown limit must be rejected, got %v", err)
	}
	past := time.Now().Add(-time.Minute)
	p := validCreate(auth.RoleSuperSubAdmin)
	p.ExpiresAt = &past
	owner := auth.Identity{Role: auth.RoleSuperAdmin, UserID: "pu-owner", Capabilities: []string{"*"}}
	if err := normalizeCreate(owner, &p); !errors.Is(err, ErrValidation) {
		t.Fatalf("expiry in the past must be rejected, got %v", err)
	}
}

func TestDelegatedVerticalAllowedRejectsElevation(t *testing.T) {
	// A parent without Pharma must not let its assistant switch Pharma on.
	if err := delegatedVerticalAllowed(true, true, false, UpdateParams{PharmaAccess: boolPtr(true)}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("pharma elevation must be rejected, got %v", err)
	}
	// Dropping a vertical, or keeping what the parent holds, stays allowed.
	if err := delegatedVerticalAllowed(true, true, false, UpdateParams{PharmaAccess: boolPtr(false)}); err != nil {
		t.Fatalf("dropping a vertical must stay allowed: %v", err)
	}
	if err := delegatedVerticalAllowed(true, false, false, UpdateParams{MartAccess: boolPtr(true)}); err != nil {
		t.Fatalf("matching parent vertical must stay allowed: %v", err)
	}
}

func (a Admin) Identity() auth.Identity {
	return auth.Identity{Role: a.Role, UserID: a.UserID, DistrictCode: a.DistrictCode, Capabilities: a.Capabilities}
}

func boolPtr(b bool) *bool { return &b }

var _ = json.Marshal
