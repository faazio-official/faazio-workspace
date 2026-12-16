package auth

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/geo"
)

// Portal token contract — a distinct issuer/audience from Firebase and legacy Supabase tokens.
const (
	PortalIssuer   = "faazio-portal"
	PortalAudience = "portal"
)

// PortalVerifier validates the gateway-native portal access JWT (HS256) minted by
// internal/portal. It pins iss/aud/exp/app_role and checks the logout jti denylist.
type PortalVerifier struct {
	secret []byte
	cache  *cache.Cache
	cutoff TokenCutoffReader
}

// TokenCutoffReader resolves the persisted tokens_valid_after cut-off (0235).
type TokenCutoffReader interface {
	TokenValidAfter(ctx context.Context, userID string) (time.Time, bool, error)
}

// WithCutoff wires the durable cut-off reader; the Valkey marker remains the fast path.
func (v *PortalVerifier) WithCutoff(r TokenCutoffReader) *PortalVerifier {
	v.cutoff = r
	return v
}

// NewPortalVerifier builds a verifier. A nil cache simply means logout cannot denylist an
// already-issued token (documented Valkey-off degradation).
func NewPortalVerifier(secret []byte, c *cache.Cache) *PortalVerifier {
	return &PortalVerifier{secret: secret, cache: c}
}

// Verify checks the signature + claims. Any malformation is a hard failure (no partial acceptance).
func (v *PortalVerifier) Verify(ctx context.Context, token string) (jwtClaims, error) {
	if len(v.secret) == 0 {
		return jwtClaims{}, errors.New("portal verifier not configured")
	}
	if token == "" {
		return jwtClaims{}, errNoToken
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return jwtClaims{}, errors.New("malformed portal token")
	}
	headerJSON, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return jwtClaims{}, errors.New("bad portal header")
	}
	var header struct {
		Alg string `json:"alg"`
	}
	if err := json.Unmarshal(headerJSON, &header); err != nil || header.Alg != "HS256" {
		return jwtClaims{}, errors.New("bad portal alg")
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return jwtClaims{}, errors.New("bad portal signature encoding")
	}
	mac := hmac.New(sha256.New, v.secret)
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if !hmac.Equal(sig, mac.Sum(nil)) {
		return jwtClaims{}, errors.New("portal signature mismatch")
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return jwtClaims{}, errors.New("bad portal payload encoding")
	}
	var claims jwtClaims
	if err := json.Unmarshal(payload, &claims); err != nil {
		return jwtClaims{}, errors.New("bad portal claims")
	}
	if claims.Iss != PortalIssuer || claims.Aud != PortalAudience {
		return jwtClaims{}, errors.New("portal issuer/audience mismatch")
	}
	if claims.Exp == 0 || time.Unix(claims.Exp, 0).Before(time.Now()) {
		return jwtClaims{}, errors.New("portal token expired")
	}
	if claims.Sub == "" || claims.Jti == "" {
		return jwtClaims{}, errors.New("portal token missing subject/jti")
	}
	role := canonicalRole(claims.AppRole)
	claims.AppRole = role
	switch role {
	case RoleSuperAdmin:
		// Seeded operational accounts; no scope.
	case RoleSeller:
		claims.SellerID = strings.TrimSpace(claims.SellerID)
		if claims.SellerID == "" {
			return jwtClaims{}, errors.New("portal seller token missing seller_id")
		}
		switch strings.ToUpper(strings.TrimSpace(claims.SubRole)) {
		case "STAFF", "VIEWER":
			claims.SubRole = strings.ToUpper(strings.TrimSpace(claims.SubRole))
		default:
			claims.SubRole = ""
		}
	case RoleDistrictAdmin:
		claims.DistrictCode = geo.Normalise(claims.DistrictCode)
		claims.StateCode = strings.ToUpper(strings.TrimSpace(claims.StateCode))
		if claims.DistrictCode != "" {
			if !geo.IsValid(claims.DistrictCode) {
				return jwtClaims{}, errors.New("portal token has an unknown district_code")
			}
			if claims.StateCode == "" {
				claims.StateCode = geo.StateForDistrict(claims.DistrictCode)
			}
		}
		// Legacy state-scoped admins (created before the district rollout) carry only state_code.
		if claims.DistrictCode == "" && len(claims.StateCode) != 2 {
			return jwtClaims{}, errors.New("portal district-admin token missing district_code/state_code")
		}
	case RoleSuperSubAdmin:
		// Global scope (all districts) by design; nothing else may be claimed.
		claims.DistrictCode = ""
		claims.StateCode = ""
	case RoleSuperZonalAdmin:
		// The only district-limited super role: scope_districts is mandatory, every entry must be a
		// known district, and no single-district/state claim may also be present.
		if len(claims.ScopeDistricts) == 0 {
			return jwtClaims{}, errors.New("portal zonal token missing scope_districts")
		}
		seen := map[string]bool{}
		for _, d := range claims.ScopeDistricts {
			d = geo.Normalise(d)
			if !geo.IsValid(d) || seen[d] {
				return jwtClaims{}, errors.New("portal zonal token has an unknown scope_district")
			}
			seen[d] = true
		}
		claims.ScopeDistricts = sortedKeys(seen)
		claims.DistrictCode = ""
		claims.StateCode = ""
	case RoleDistrictSubAdmin:
		// Delegated child of a district admin: hard district scope plus a parent link, and grant
		// expiry (if minted) is enforced by the identity resolver, not here — an expired grant
		// keeps the session alive at the role baseline rather than logging the user out mid-shift.
		claims.DistrictCode = geo.Normalise(claims.DistrictCode)
		if claims.DistrictCode == "" || !geo.IsValid(claims.DistrictCode) {
			return jwtClaims{}, errors.New("portal district-sub token missing district_code")
		}
		claims.StateCode = geo.StateForDistrict(claims.DistrictCode)
		if claims.ParentUserID == "" {
			return jwtClaims{}, errors.New("portal district-sub token missing parent_user_id")
		}
	case RoleJillaAdmin:
		// Cluster scope (0222) lives in admins.portal_users.scope_jillas; every jilla admin
		// must name at least one known jilla and carries no single-district/state claim.
		claims.ScopeJillas = normaliseCodes(claims.ScopeJillas)
		if len(claims.ScopeJillas) == 0 {
			return jwtClaims{}, errors.New("portal jilla-admin token missing scope_jillas")
		}
		claims.DistrictCode = ""
		claims.StateCode = ""
	case RoleJillaSubAdmin:
		// A jilla sub admin is bound to one district plus a parent link.
		claims.DistrictCode = geo.Normalise(claims.DistrictCode)
		if claims.DistrictCode == "" || !geo.IsValid(claims.DistrictCode) {
			return jwtClaims{}, errors.New("portal jilla-sub token missing district_code")
		}
		claims.StateCode = geo.StateForDistrict(claims.DistrictCode)
		claims.ScopeJillas = normaliseCodes(claims.ScopeJillas)
		if claims.ParentUserID == "" {
			return jwtClaims{}, errors.New("portal jilla-sub token missing parent_user_id")
		}
	case RoleZonalAdmin:
		// A zone tier sits inside exactly one district: the district claim is mandatory and
		// its zone set must be non-empty.
		claims.DistrictCode = geo.Normalise(claims.DistrictCode)
		if claims.DistrictCode == "" || !geo.IsValid(claims.DistrictCode) {
			return jwtClaims{}, errors.New("portal zonal-admin token missing district_code")
		}
		claims.StateCode = geo.StateForDistrict(claims.DistrictCode)
		claims.ScopeZones = normaliseCodes(claims.ScopeZones)
		if len(claims.ScopeZones) == 0 {
			return jwtClaims{}, errors.New("portal zonal-admin token missing scope_zones")
		}
	case RoleZonalSubAdmin:
		claims.DistrictCode = geo.Normalise(claims.DistrictCode)
		if claims.DistrictCode == "" || !geo.IsValid(claims.DistrictCode) {
			return jwtClaims{}, errors.New("portal zonal-sub token missing district_code")
		}
		claims.StateCode = geo.StateForDistrict(claims.DistrictCode)
		claims.ScopeZones = normaliseCodes(claims.ScopeZones)
		if len(claims.ScopeZones) == 0 {
			return jwtClaims{}, errors.New("portal zonal-sub token missing scope_zones")
		}
		if claims.ParentUserID == "" {
			return jwtClaims{}, errors.New("portal zonal-sub token missing parent_user_id")
		}
	case RoleDistrictSubAdmin:
		// Delegated child of a district admin: hard district scope plus a parent link, and grant
		// expiry (if minted) is enforced by the identity resolver, not here — an expired grant
		// keeps the session alive at the role baseline rather than logging the user out mid-shift.
		claims.DistrictCode = geo.Normalise(claims.DistrictCode)
		if claims.DistrictCode == "" || !geo.IsValid(claims.DistrictCode) {
			return jwtClaims{}, errors.New("portal district-sub token missing district_code")
		}
		claims.StateCode = geo.StateForDistrict(claims.DistrictCode)
		if claims.ParentUserID == "" {
			return jwtClaims{}, errors.New("portal district-sub token missing parent_user_id")
		}
	default:
		return jwtClaims{}, errors.New("portal token role not allowed")
	}
	// Only a SELLER may carry a sub-user role; an admin token can never become a sub-user.
	if role != RoleSeller {
		claims.SubRole = ""
	}
	if v.cache != nil && v.cache.Exists(ctx, cache.PortalDeny(claims.Jti)) {
		return jwtClaims{}, errors.New("portal token revoked")
	}
	// Global session revocation (0235): a password change writes tokens_valid_after; every access
	// token minted before that instant is rejected on every browser/device. The marker lives in
	// Valkey (shared across instances) and the DB column is the durable source.
	if v.cache != nil && claims.Iat > 0 {
		if cutoff, ok := v.cache.GetInt(ctx, cache.PortalSessionCutoff(claims.Sub)); ok && cutoff > 0 && claims.Iat < cutoff {
			return jwtClaims{}, errors.New("portal token revoked")
		}
	}
	if v.cutoff != nil && claims.Iat > 0 {
		if cutoff, ok, err := v.cutoff.TokenValidAfter(ctx, claims.Sub); err == nil && ok && claims.Iat < cutoff.Unix() {
			return jwtClaims{}, errors.New("portal token revoked")
		}
	}
	claims.Portal = true
	return claims, nil
}

// normaliseCodes normalises a list of district/jilla/zone codes, deduplicates it and sorts it.
func normaliseCodes(in []string) []string {
	set := map[string]bool{}
	for _, code := range in {
		code = strings.ToUpper(strings.TrimSpace(code))
		if code != "" {
			set[code] = true
		}
	}
	return sortedKeys(set)
}

// sortedKeys returns the keys of a non-empty string set in a deterministic order (grant claims are
// compared by tests and by the grant-version bump, so claim order must not wobble).
func sortedKeys(set map[string]bool) []string {
	out := make([]string, 0, len(set))
	for k := range set {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
