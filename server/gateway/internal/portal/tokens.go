package portal

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/faazio/server/gateway/internal/platform/auth"
)

// Token contract (docs/architecture/web-portal.md): distinct iss/aud so a portal token can never be
// mistaken for a Firebase ID token or a legacy Supabase JWT.
const (
	TokenIssuer   = auth.PortalIssuer
	TokenAudience = auth.PortalAudience
	// AccessTTL is deliberately short: a stolen bearer token is useful for minutes, not hours.
	AccessTTL = 15 * time.Minute
	// RefreshIdleTTL is the sliding idle window of an opaque refresh family: every rotation resets
	// it, so an active operator never signs out (GCP "returning user stays").
	RefreshIdleTTL = 30 * 24 * time.Hour
	// RefreshAbsoluteTTL is the hard cap of a refresh family. It is set once at login and never
	// extended on rotation, so an abandoned/stolen family dies even if it keeps getting reused.
	// One year mirrors the GCP pattern: roster security comes from rotation, reuse detection, family
	// revoke and the 30-day sliding idle — not from a short absolute cap.
	RefreshAbsoluteTTL = 365 * 24 * time.Hour
	// ReuseGrace is how long a just-rotated token stays idempotent: a concurrent refresh racing on
	// the same token within this window is a grace-accept, not theft. Tunable 10-60s.
	ReuseGrace    = 30 * time.Second
	refreshPrefix = "faazio_pr_"
)

// Minter signs access JWTs and mints opaque refresh tokens.
type Minter struct {
	secret []byte
	now    func() time.Time
}

// NewMinter builds a minter. An empty secret disables portal login at the handler layer.
func NewMinter(secret string) *Minter {
	return &Minter{secret: []byte(secret), now: time.Now}
}

// Enabled reports whether a signing secret is configured.
func (m *Minter) Enabled() bool { return m != nil && len(m.secret) > 0 }

// VerticalScope is the per-vertical (Mart/Food/Pharma) access a DISTRICT_ADMIN login carries. Scoped
// is false for every other role and for a district admin whose roster row is missing — those keep
// full access (legacy behaviour).
type VerticalScope struct {
	Scoped bool
	Mart   bool
	Food   bool
	Pharma bool
}

// MintAccess is the legacy shorthand: no hierarchy grant (role baseline only), no session family.
func (m *Minter) MintAccess(userID, role, sellerID, districtCode, stateCode, subRole string, mustChange bool, vertical VerticalScope) (token, jti string, expiresAt time.Time, err error) {
	return m.MintAccessWithGrant(userID, role, sellerID, districtCode, stateCode, subRole, mustChange, vertical, Grant{}, "")
}

// MintAccessWithGrant returns a signed HS256 access JWT and its jti/expiry. A seller login carries
// seller_id; a district-admin login carries district_code plus the parent state_code (legacy
// state-scoped admins may carry only state_code). A seller sub-user also carries sub_role
// (STAFF|VIEWER) so the gateway can enforce the read-only / owner-only boundary server-side. The
// verifier rejects a missing scope. A scoped district admin additionally carries its 0130 vertical
// flags so every context can enforce them without a DB round-trip. A delegated hierarchy login
// (0179) carries its grant: minted caps, scope districts, parent link, delegation flags, version
// and expiry — the verifier resolves the effective set, never trusting owner-only keys. family is
// the refresh family the token was minted from (0237); the devices boards use it to mark the
// session the caller is using right now. Empty for the legacy MintAccess shorthand.
func (m *Minter) MintAccessWithGrant(userID, role, sellerID, districtCode, stateCode, subRole string, mustChange bool, vertical VerticalScope, grant Grant, family string) (token, jti string, expiresAt time.Time, err error) {
	if !m.Enabled() {
		return "", "", time.Time{}, errors.New("portal: jwt secret not configured")
	}
	jti, err = randomHex(16)
	if err != nil {
		return "", "", time.Time{}, err
	}
	now := m.now().UTC()
	exp := now.Add(AccessTTL)
	header, _ := json.Marshal(map[string]string{"alg": "HS256", "typ": "JWT"})
	claimsMap := map[string]any{
		"iss":           TokenIssuer,
		"aud":           TokenAudience,
		"sub":           userID,
		"app_role":      role,
		"seller_id":     sellerID,
		"district_code": districtCode,
		"state_code":    stateCode,
		"sub_role":      subRole,
		"jti":           jti,
		"must_change":   mustChange,
		"iat":           now.Unix(),
		"exp":           exp.Unix(),
	}
	if vertical.Scoped {
		claimsMap["vertical_scoped"] = true
		claimsMap["mart_access"] = vertical.Mart
		claimsMap["food_access"] = vertical.Food
		claimsMap["pharma_access"] = vertical.Pharma
	}
	if family != "" {
		// Binds the bearer token to the refresh family it came from, so the devices boards can
		// flag "this is the session you are using right now" (0237). Never a secret: a family id
		// is only useful with the matching refresh cookie.
		claimsMap["family"] = family
	}
	if len(grant.Capabilities) > 0 || len(grant.ScopeDistricts) > 0 || len(grant.ScopeJillas) > 0 ||
		len(grant.ScopeZones) > 0 || grant.ParentUserID != "" ||
		grant.GrantVersion > 0 || grant.GrantExpiresAt != nil || len(grant.DelegationFlags) > 0 {
		// Mint only non-empty grant keys: an absent key means "role baseline" to the verifier, so a
		// partially-filled grant can never look like a full one.
		if len(grant.Capabilities) > 0 {
			claimsMap["caps"] = grant.Capabilities
		}
		if len(grant.ScopeDistricts) > 0 {
			claimsMap["scope_districts"] = grant.ScopeDistricts
		}
		if len(grant.ScopeJillas) > 0 {
			claimsMap["scope_jillas"] = grant.ScopeJillas
		}
		if len(grant.ScopeZones) > 0 {
			claimsMap["scope_zones"] = grant.ScopeZones
		}
		if grant.ParentUserID != "" {
			claimsMap["parent_user_id"] = grant.ParentUserID
		}
		if len(grant.DelegationFlags) > 0 {
			claimsMap["delegation_flags"] = grant.DelegationFlags
		}
		if grant.GrantVersion > 0 {
			claimsMap["grant_version"] = grant.GrantVersion
		}
		if grant.GrantExpiresAt != nil {
			claimsMap["grant_expires_at"] = grant.GrantExpiresAt.Unix()
		}
	}
	claims, _ := json.Marshal(claimsMap)
	signing := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(claims)
	mac := hmac.New(sha256.New, m.secret)
	mac.Write([]byte(signing))
	return signing + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), jti, exp, nil
}

// NewRefresh returns a raw opaque refresh token (given to the client) and its SHA-256 hash (stored).
func NewRefresh() (raw, hash string, err error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", "", fmt.Errorf("portal: refresh token: %w", err)
	}
	raw = refreshPrefix + base64.RawURLEncoding.EncodeToString(b)
	return raw, HashRefresh(raw), nil
}

// HashRefresh is the at-rest representation of a refresh token.
func HashRefresh(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// newSessionID returns a refresh-family id.
func newSessionID() (string, error) {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return "ps-" + hex.EncodeToString(b), nil
}

func randomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// Portal roles issued by the credential store: SUPER_ADMIN, DISTRICT_ADMIN, SELLER.
const RoleSuperAdmin = auth.RoleSuperAdmin
