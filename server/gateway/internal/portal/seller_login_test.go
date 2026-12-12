package portal

import (
	"context"
	"encoding/hex"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/auth"
)

func TestProvisionSellerLoginSkipsWithoutValidEmail(t *testing.T) {
	p := NewSellerLoginProvisioner(New(nil), NewHasher("test-pepper"))
	// forceOverride is a superadmin decision, never a way around the email gate.
	for _, email := range []string{"", "   ", "not-an-email", "a@b"} {
		got, err := p.ProvisionSellerLogin(context.Background(), "sel-1", email, "Shop", true)
		if err != nil {
			t.Fatalf("email %q: unexpected error: %v", email, err)
		}
		if !got.Skipped || got.Created || got.TemporaryPassword != "" {
			t.Fatalf("email %q: want skipped, got %+v", email, got)
		}
		if got.ExistingUserID != "" {
			t.Fatalf("email %q: a skip with no lookup names no existing login, got %+v", email, got)
		}
	}
}

// A live login that already owns the requested address decides the outcome, and only another
// seller's owner login is overridable: an admin sign-in and a seller staff credential are refused
// even when the superadmin asked to override.
func TestCollisionVerdict(t *testing.T) {
	for _, tc := range []struct {
		name     string
		existing PortalUser
		force    bool
		want     loginCollision
		wantWhy  string
	}{
		{
			name:     "admin login is never overridable",
			existing: PortalUser{UserID: "pu-admin", Email: "ops@faazio.in", Role: auth.RoleDistrictAdmin},
			force:    true,
			want:     collisionSkip,
			wantWhy:  "email belongs to an admin account — enter a different login email",
		},
		{
			name:     "seller staff login is never overridable",
			existing: PortalUser{UserID: "pu-staff", Email: "staff@shop.in", Role: auth.RoleSeller, SubRole: "STAFF", SellerID: "sel-2"},
			force:    true,
			want:     collisionSkip,
			wantWhy:  "email belongs to a seller staff login — enter a different login email",
		},
		{
			name:     "same seller reuses its own login",
			existing: PortalUser{UserID: "pu-own", Email: "own@shop.in", Role: auth.RoleSeller, SellerID: "sel-1"},
			want:     collisionReuse,
		},
		{
			name:     "another seller's login is refused without an override",
			existing: PortalUser{UserID: "pu-other", Email: "other@shop.in", Role: auth.RoleSeller, SellerID: "sel-2"},
			want:     collisionSkip,
			wantWhy:  loginTakenReason,
		},
		{
			name:     "another seller's login is reassigned with an override",
			existing: PortalUser{UserID: "pu-other", Email: "other@shop.in", Role: auth.RoleSeller, SellerID: "sel-2"},
			force:    true,
			want:     collisionOverride,
		},
	} {
		got, reason := collisionVerdict(tc.existing, "sel-1", tc.force)
		if got != tc.want {
			t.Fatalf("%s: collision = %v, want %v", tc.name, got, tc.want)
		}
		if reason != tc.wantWhy {
			t.Fatalf("%s: reason = %q, want %q", tc.name, reason, tc.wantWhy)
		}
	}
}

func TestTemporaryPasswordIsStrongHex(t *testing.T) {
	pw, err := temporaryPassword()
	if err != nil {
		t.Fatal(err)
	}
	if len(pw) != 36 {
		t.Fatalf("want 36 chars, got %d", len(pw))
	}
	if _, err := hex.DecodeString(pw); err != nil {
		t.Fatalf("not hex: %v", err)
	}
	if weakPassword(pw, "") {
		t.Fatal("generated password must not be weak")
	}
}
