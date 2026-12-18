// Package auth verifies caller tokens (Firebase ID tokens for the mobile app; legacy Supabase
// HS256 for the partner portal) and resolves the app user id + role claims. Platform code carries
// no domain knowledge: the auth_uid → app user_id mapping is injected as a UserResolver by the
// checkout context.
//
// Partner roles (portal) travel as custom JWT claims — `app_role`, `seller_id`, `state_code`,
// `district_code` — either top-level or under `app_metadata`. There is no state-wide admin role: an
// admin claim is DISTRICT_ADMIN with its district. There is no header-based identity bypass: every
// caller must present a verified bearer token.
package auth

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/faazio/server/gateway/internal/platform/authz"
	"github.com/go-chi/chi/v5"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/geo"
)

type ctxKey struct{}
type identityKey struct{}

// Role constants (mirror the portal's Role union).
const (
	RoleSeller = "SELLER"
	// RoleDistrictAdmin is the only scoped partner admin: exactly one district, with state_code
	// derived from it for the read models that still filter by parent state. A login with no district
	// claim is not an admin of anything — there is no state-wide admin role.
	RoleDistrictAdmin = "DISTRICT_ADMIN"
	RoleSuperAdmin    = "SUPER_ADMIN"
	// RoleSuperSubAdmin is a delegated super console login: global scope, capabilities fixed by the
	// owner's grant (0179). It can never touch owner-only settings, secrets or the last super admin.
	RoleSuperSubAdmin = "SUPER_SUB_ADMIN"
	// RoleSuperZonalAdmin is a delegated super console login narrowed to an explicit district set.
	RoleSuperZonalAdmin = "SUPER_ZONAL_ADMIN"
	// RoleDistrictSubAdmin is a district admin's own sub admin: one district, never further delegates.
	RoleDistrictSubAdmin = "DISTRICT_SUB_ADMIN"
	// RoleJillaAdmin is the cluster (Jilla) tier between the super console and the district admin
	// (0222): a set of districts grouped by jilla_code, no state/district claim.
	RoleJillaAdmin = "JILLA_ADMIN"
	// RoleJillaSubAdmin is a jilla admin's own sub admin: one district, never further delegates.
	RoleJillaSubAdmin = "JILLA_SUB_ADMIN"
	// RoleZonalAdmin is a district's zone tier (0222): exactly one district plus a zone set.
	RoleZonalAdmin = "ZONAL_ADMIN"
	// RoleZonalSubAdmin is a zonal admin's own sub admin: one district, never further delegates.
	RoleZonalSubAdmin = "ZONAL_SUB_ADMIN"
)

// IsAdminRole reports whether a role belongs to the portal admin hierarchy (any super variant or any
// district variant). Seller credentials are not admins.
func IsAdminRole(role string) bool {
	switch role {
	case RoleSuperAdmin, RoleSuperSubAdmin, RoleSuperZonalAdmin, RoleDistrictAdmin, RoleDistrictSubAdmin,
		RoleJillaAdmin, RoleJillaSubAdmin, RoleZonalAdmin, RoleZonalSubAdmin:
		return true
	default:
		return false
	}
}

// IsSuperFamilyRole reports whether the role logs into the super console.
func IsSuperFamilyRole(role string) bool {
	switch role {
	case RoleSuperAdmin, RoleSuperSubAdmin, RoleSuperZonalAdmin:
		return true
	default:
		return false
	}
}

// canonicalRole upper-cases a role claim so a lower-case spelling is still recognised.
func canonicalRole(raw string) string {
	return strings.ToUpper(strings.TrimSpace(raw))
}

// Identity is the resolved caller: app user id (may be empty for admins with no checkout.users
// row) plus the partner role claims.
type Identity struct {
	UserID       string
	Role         string
	SellerID     string
	StateCode    string
	DistrictCode string
	// SubRole distinguishes a seller sub-user credential: STAFF (full console except owner-only
	// actions) or VIEWER (read-only). Empty for a seller owner and every admin.
	SubRole string
	// Jti is the access-token id (portal tokens only) — used for logout denylisting.
	Jti string
	// SessionFamily is the refresh family (admins.portal_sessions.session_id) the portal access
	// token was minted from (0237). Empty on every non-portal token. The devices boards use it to
	// mark the session the viewer is using right now; it grants nothing.
	SessionFamily string
	// Portal marks a gateway-native portal session (sub is a admins.portal_users id, not an app
	// user id), so the middleware never tries to resolve it against checkout.users.
	Portal bool
	// MustChange is set when a portal user still has the initial password; every route except
	// /auth/portal/* is refused until they rotate it. SUPER_ADMIN is never issued a forced
	// rotation, so this is only ever set for SELLER/DISTRICT_ADMIN.
	MustChange bool
	// Phone is the verified `phone_number` claim of a Firebase ID token. Empty for portal/legacy
	// tokens — a caller with an empty Phone has no server-verified phone, so OTPSigned rejects them.
	Phone string
	// Email is the verified, lower-cased `email` claim of a Firebase ID token. Empty for portal and
	// legacy tokens and for a phone-only sign-in, so a caller with an empty Email can never claim an
	// unclaimed application by email.
	Email string
	// Vertical scope (0130): only a DISTRICT_ADMIN portal login carries it. VerticalSet=false means
	// the caller is unrestricted (every non-district-admin, and a pre-0130 district login).
	VerticalSet  bool
	MartAccess   bool
	FoodAccess   bool
	PharmaAccess bool
	// Capabilities is the effective capability set (role baseline ∪ granted) minted at login (0179).
	// Empty for non-portal callers and for a pre-0179 token; such a token falls back to the role
	// baseline so a live session is never locked out by the upgrade.
	Capabilities []string
	// ScopeDistricts is a SUPER_ZONAL_ADMIN's explicit district set. Empty means "not district-set
	// scoped" (every other role, and a legacy token).
	ScopeDistricts []string
	// ScopeJillas is a JILLA_ADMIN / JILLA_SUB_ADMIN / SUPER_ZONAL_ADMIN's jilla set.
	ScopeJillas []string
	// ScopeZones is a ZONAL_ADMIN / ZONAL_SUB_ADMIN's zone set inside their district.
	ScopeZones []string
	// ParentUserID is the admin that created this delegated login ("" for a root login).
	ParentUserID string
	// DelegationFlags is the JSON-decoded delegation policy of a SUPER_ADMIN/DISTRICT_ADMIN row.
	DelegationFlags DelegationFlags
	// GrantVersion changes on every grant edit; the portal surfaces it so a stale session can be
	// detected. GrantExpired drops every granted capability but keeps the role baseline.
	GrantVersion int
	GrantExpired bool
}

// DelegationFlags is the owner-controlled delegation policy on an admin row.
type DelegationFlags struct {
	CanManageSubAdmins      bool `json:"canManageSubAdmins"`
	CanManageDistrictRecord bool `json:"canManageDistrictRecord"`
	CanCreateZonalAdmins    bool `json:"canCreateZonalAdmins"`
	CanAssignZonalDistricts bool `json:"canAssignZonalDistricts"`
}

// UserResolver maps a verified auth subject (Firebase UID / legacy auth.uid) to an app user slug.
type UserResolver interface {
	ResolveUserID(ctx context.Context, authUID string) (string, error)
}

// UserProvisioner is the optional stronger contract: resolve-or-create. Phone-OTP users have no
// pre-existing checkout.users row, so the checkout resolver implements this to link the subject on
// first authenticated call (and record the phone/email from the verified token).
type UserProvisioner interface {
	ProvisionUserID(ctx context.Context, authUID, phone, email string) (string, error)
}

// Config is the auth middleware configuration.
type Config struct {
	// JWTSecret verifies legacy Supabase/GoTrue HS256 tokens (portal partners). Mobile phone
	// OTP uses Firebase and is verified by Firebase when set.
	JWTSecret []byte
	Firebase  *FirebaseVerifier
	// Portal verifies gateway-native portal tokens (HS256, iss/aud pinned; role + scope checked). Distinct
	// from JWTSecret so a portal token can never pass the legacy GoTrue verifier.
	Portal *PortalVerifier
	// GrantState reads the live grant_version + active flag of a portal login so a grant edit
	// (capability, scope, pause, delete) refuses the very next request with 401 token_stale
	// instead of honouring a token minted before the edit for its full 15-minute life. Nil
	// degrades to "trust the token until it expires".
	GrantState GrantStateReader
	Resolver   UserResolver
}

// GrantStateReader returns the live admins.portal_users state for one portal login. The second
// and third results are active and found; an error or a missing row leaves the token usable (the
// next mint re-reads the row anyway), so a transient DB blip never signs an operator out.
type GrantStateReader interface {
	GrantState(ctx context.Context, userID string) (grantVersion int, active bool, found bool, err error)
}

// authenticatedNoStore is the header block a tenant-scoped authenticated reply carries out of the
// origin. An authenticated read is per-account (the seller console's boards share a URL across
// tenants), so a proxy that stores one replays it for the next session. The CDN headers are the ones
// Cloudflare evaluates, and they only count while the matching Cache Rule's Edge TTL is
// "respect origin": an override-mode rule ("Ignore cache-control header and use this TTL") ignores
// every origin cache-control header, Cloudflare-CDN-Cache-Control included. The guarantee is the
// dashboard's Bypass Cache rule for the path (docs/architecture/caching-cloudflare-valkey.md §2a);
// these headers are what stops a browser, a corporate proxy or a respect-origin rule from storing it.
var authenticatedNoStore = map[string]string{
	"Cache-Control":                "private, no-store, no-cache, must-revalidate",
	"CDN-Cache-Control":            "no-store",
	"Cloudflare-CDN-Cache-Control": "no-store",
}

// publicEdgeCacheable reports whether a path is one of the anonymous catalogue reads the zone's Cache
// Rules serve from the edge (docs/architecture/caching-cloudflare-valkey.md §2a: /sdui*,
// /search*, /product*, /stores, /store/*, /media/resolve, /coupons, /promo/*, /ads/live). The mobile
// app attaches its bearer to these calls as well, so stamping no-store on every request that carries
// an Authorization header would keep the edge from answering any signed-in shopper's home, search or
// store read — the whole point of those rules' TTLs. Every other path is tenant-scoped and gets the
// block, whether or not the caller was identified.
func publicEdgeCacheable(path string) bool {
	switch {
	case path == "/sdui" || strings.HasPrefix(path, "/sdui/"):
		return true
	case path == "/search" || strings.HasPrefix(path, "/search/"):
		return true
	case path == "/product" || strings.HasPrefix(path, "/product/"),
		path == "/products" || strings.HasPrefix(path, "/products/"):
		return true
	case path == "/stores" || strings.HasPrefix(path, "/stores/"),
		strings.HasPrefix(path, "/store/"):
		return true
	case path == "/media/resolve":
		return true
	case path == "/coupons", strings.HasPrefix(path, "/promo/"), path == "/ads/live":
		return true
	default:
		return false
	}
}

// Middleware returns a chi-compatible middleware that attaches the caller identity to the
// request context. A missing, malformed or expired token never fails the request here: the
// identity stays empty and the handler or a later gate (Require / RequireRole) decides. That is
// what keeps public catalog reads answering 200 for a guest whose stale Bearer header is still
// attached by the client. The one exception is a portal session that still has the initial
// password: it is confined to /auth/portal/* so a shared default can never reach the control
// plane. SUPER_ADMIN is exempt: it is never issued a forced rotation (see portal.defaultForceChange).
func Middleware(cfg Config) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id := Identity{}
			if claims, err := verifyToken(r, cfg); err == nil {
				if claims.Portal {
					// A portal subject is already the portal user id (never an app user id).
					id.UserID = claims.Sub
					id.Portal = true
				} else if cfg.Resolver != nil {
					// Prefer resolve-or-create so a first phone-OTP login links auth.users.id →
					// checkout.users without a portal/manual row; fall back to read-only resolution.
					if p, ok := cfg.Resolver.(UserProvisioner); ok {
						if resolved, rerr := p.ProvisionUserID(r.Context(), claims.Sub, claims.Phone, claims.Email); rerr == nil {
							id.UserID = resolved
						}
					} else if resolved, rerr := cfg.Resolver.ResolveUserID(r.Context(), claims.Sub); rerr == nil {
						id.UserID = resolved
					}
				}
				id.Role = claims.appRole()
				id.SellerID = claims.sellerID()
				id.StateCode = claims.stateCode()
				id.DistrictCode = claims.districtCode()
				id.SubRole = claims.subRole()
				id.Jti = claims.Jti
				id.SessionFamily = claims.SessionFamily
				id.MustChange = claims.MustChange
				id.Phone = claims.Phone
				id.Email = strings.ToLower(strings.TrimSpace(claims.Email))
				id.VerticalSet = claims.VerticalScoped
				id.MartAccess = claims.MartAccess
				id.FoodAccess = claims.FoodAccess
				id.PharmaAccess = claims.PharmaAccess
				id.Capabilities = claims.effectiveCaps(time.Now().Unix())
				id.ScopeDistricts = claims.ScopeDistricts
				id.ScopeJillas = claims.ScopeJillas
				id.ScopeZones = claims.ScopeZones
				id.ParentUserID = claims.ParentUserID
				if claims.DelegationFlags != nil {
					id.DelegationFlags = *claims.DelegationFlags
				}
				id.GrantVersion = claims.GrantVersion
				id.GrantExpired = claims.grantExpired(time.Now().Unix())
			}
			if (r.Header.Get("Authorization") != "" || id.UserID != "" || id.Role != "" || id.SellerID != "") && !publicEdgeCacheable(r.URL.Path) {
				// Authenticated, tenant-scoped reply: no proxy may store it, and Vary names the
				// credentials it would be keyed on. The public catalogue reads above are skipped so
				// their edge rules keep answering a signed-in shopper.
				for name, value := range authenticatedNoStore {
					w.Header().Set(name, value)
				}
				w.Header().Add("Vary", "Authorization, If-None-Match")
			}
			if id.Portal && id.MustChange && id.Role != RoleSuperAdmin && !strings.HasPrefix(r.URL.Path, "/auth/portal/") {
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"error":"password change required","code":"password_change_required"}`))
				return
			}
			// Instant permission propagation: a portal token carries the grant_version it was
			// minted with. When the live row has moved on (a capability, scope, expiry or pause
			// edit), or the login is no longer active, the request answers 401 token_stale so the
			// portal refreshes its token silently and re-renders the sidebar from the new
			// effective set — instead of honouring a revoked capability until the 15-minute TTL.
			if id.Portal && id.UserID != "" && cfg.GrantState != nil {
				if version, active, found, gerr := cfg.GrantState.GrantState(r.Context(), id.UserID); gerr == nil && found {
					if !active || version > id.GrantVersion {
						w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token", error_description="token_stale"`)
						tokenStale(w)
						return
					}
				}
			}
			if id.UserID != "" || id.Role != "" || id.SellerID != "" {
				ctx := context.WithValue(r.Context(), identityKey{}, id)
				if id.UserID != "" {
					ctx = context.WithValue(ctx, ctxKey{}, id.UserID)
				}
				r = r.WithContext(ctx)
			}
			next.ServeHTTP(w, r)
		})
	}
}

// routeCapabilities returns every capability that opens the route: one key for an ordinary route,
// several when any one of them is enough (the Zones operations read). ok is false when the route
// is outside the authz map.
func routeCapabilities(r *http.Request) ([]string, bool) {
	return authz.Allowed(r.Method, chi.RouteContext(r.Context()).RoutePattern())
}

// holdsAny reports whether the identity holds any one of the keys.
func holdsAny(id Identity, keys []string) bool {
	for _, key := range keys {
		if id.HasCapability(key) {
			return true
		}
	}
	return false
}

// Require rejects unauthenticated requests (no resolved app user id). It also enforces the
// route → capability map (internal/platform/authz): when the resolved pattern requires a capability
// the caller's effective set lacks, the request is refused with 403 and the missing key. Routes
// outside the map are unaffected, so mobile/app routes and public flows keep their own gates.
func Require(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if UserID(r.Context()) == "" {
			unauthorized(w)
			return
		}
		if required, ok := routeCapabilities(r); ok {
			if id, found := IdentityFromContext(r.Context()); !found {
				forbiddenCapability(w, required[0])
				return
			} else if IsAdminRole(id.Role) && !holdsAny(id, required) {
				// Only the admin hierarchy is authorized by the capability map. Sellers keep
				// their per-handler ownership checks on the JWT seller_id, and a shopper (no
				// portal role) still reads its own tickets, returns and public offers — both
				// carry no capability baseline, so the map must not lock them out.
				forbiddenCapability(w, required[0])
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func forbiddenCapability(w http.ResponseWriter, capability string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusForbidden)
	_, _ = w.Write([]byte(`{"error":"you do not have permission for this action","code":"forbidden","capability":"` + capability + `"}`))
}

// RequireRole rejects callers whose app_role is not one of roles. A resolved app user id with no
// role is not accepted (partner routes are role-gated). HTTP semantics: an anonymous caller (no
// resolved identity) is 401 (sign in again); an authenticated caller whose role is simply not
// allowed is 403 — the caller is known but lacks the privilege, so clients must keep the session.
func RequireRole(roles ...string) func(http.Handler) http.Handler {
	allowed := make(map[string]struct{}, len(roles))
	for _, role := range roles {
		allowed[strings.ToUpper(role)] = struct{}{}
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if _, ok := allowed[Role(r.Context())]; ok {
				next.ServeHTTP(w, r)
				return
			}
			id, identified := IdentityFromContext(r.Context())
			if !identified {
				unauthorized(w)
				return
			}
			// Delegated hierarchy roles (0179) are not in the legacy role lists above. For them the
			// authz route map is the authority: a mapped route is allowed exactly when the identity
			// holds its capability, and refused with that capability named. Legacy roles keep their
			// role-list semantics unchanged, so nothing widens for SELLER/DISTRICT_ADMIN.
			if isDelegatedRole(id.Role) {
				if required, mapped := routeCapabilities(r); mapped {
					if holdsAny(id, required) {
						next.ServeHTTP(w, r)
						return
					}
					forbiddenCapability(w, required[0])
					return
				}
			}
			forbidden(w)
		})
	}
}

// RequireSellerOwner blocks a seller sub-user (STAFF or VIEWER) from an owner-only action: managing
// the staff roster, account-level alert preferences, the business profile/bank account and the
// sign-in identity. Admins are unaffected (this is a sub-user boundary, not a role gate).
func RequireSellerOwner(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if Role(r.Context()) == RoleSeller && SubRole(r.Context()) != "" {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":"the shop owner only","code":"owner_only"}`))
			return
		}
		next.ServeHTTP(w, r)
	})
}

// EnforceSubUserReadOnly makes VIEWER credentials read-only server-side. It is mounted globally
// after the auth middleware so it covers every seller-scoped write across contexts, not just the
// settings routes. Portal credential endpoints are exempt so a viewer can rotate their own password,
// refresh and sign out. Non-sub-user callers are unaffected.
func EnforceSubUserReadOnly() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if SubRole(r.Context()) == "VIEWER" {
				switch r.Method {
				case http.MethodGet, http.MethodHead, http.MethodOptions:
				default:
					if !strings.HasPrefix(r.URL.Path, "/auth/portal/") {
						w.Header().Set("Content-Type", "application/json; charset=utf-8")
						w.WriteHeader(http.StatusForbidden)
						_, _ = w.Write([]byte(`{"error":"viewer accounts are read-only","code":"read_only"}`))
						return
					}
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}

// isDelegatedRole reports the roles whose authority is the capability map, not a role list.
func isDelegatedRole(role string) bool {
	switch role {
	case RoleSuperSubAdmin, RoleSuperZonalAdmin, RoleDistrictSubAdmin,
		RoleJillaAdmin, RoleJillaSubAdmin, RoleZonalAdmin, RoleZonalSubAdmin:
		return true
	}
	return false
}

func unauthorized(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusUnauthorized)
	_, _ = w.Write([]byte(`{"error":"authentication required","code":"unauthorized"}`))
}

// tokenStale reports that the presented token is authentic but was minted before the caller's
// grant changed. It is a 401 (not a 403) on purpose: the portal's proxy rotates the refresh
// token on any 401 and replays the request once with the fresh claims, so the restricted endpoint
// is refused on the very next call and then allowed with the new capability set. The code is not
// in the client's dead-session set, so the browser is never bounced to the login wall.
func tokenStale(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusUnauthorized)
	_, _ = w.Write([]byte(`{"error":"your permissions changed, retrying with the new access","code":"token_stale"}`))
}

func forbidden(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusForbidden)
	_, _ = w.Write([]byte(`{"error":"authorization required","code":"forbidden"}`))
}

// UserID returns the resolved app user id, or "" when unauthenticated.
func UserID(ctx context.Context) string {
	if v, ok := ctx.Value(ctxKey{}).(string); ok {
		return v
	}
	return ""
}

// ScopeJillas returns the caller's jilla set (empty for every non-jilla role).
func ScopeJillas(ctx context.Context) []string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.ScopeJillas
	}
	return nil
}

// Role returns the caller's app_role, or "".
func Role(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.Role
	}
	return ""
}

// SellerID returns the caller's seller_id claim, or "".
func SellerID(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.SellerID
	}
	return ""
}

// SubRole returns the seller sub-user role (STAFF/VIEWER), or "" for an owner/admin.
func SubRole(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.SubRole
	}
	return ""
}

// SessionFamily returns the refresh family the portal access token was minted from (0237), or ""
// for every non-portal token. The devices boards use it to mark the caller's current session.
func SessionFamily(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.SessionFamily
	}
	return ""
}

// StateCode returns the caller's state_code claim, or "".
func StateCode(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.StateCode
	}
	return ""
}

// DistrictCode returns the caller's district_code claim, or "" for state-scoped legacy admins.
func DistrictCode(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.DistrictCode
	}
	return ""
}

// Jti returns the access-token id (portal sessions only), or "".
func Jti(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.Jti
	}
	return ""
}

// IsPortal reports whether the caller authenticated with a gateway-native portal token.
func IsPortal(ctx context.Context) bool {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.Portal
	}
	return false
}

// AdminScope returns the district filter for an admin caller. super=true means no row filter
// (SUPER_ADMIN). ok=false means the caller is not an admin, or is a DISTRICT_ADMIN without a
// district claim — strict scoping never falls back to state for a district-scoped resource.
func AdminScope(ctx context.Context) (district string, super bool, ok bool) {
	switch Role(ctx) {
	case RoleSuperAdmin, RoleSuperSubAdmin:
		return "", true, true
	case RoleSuperZonalAdmin, RoleJillaAdmin, RoleJillaSubAdmin:
		// A cluster/zonal super admin acts district by district: the acting district arrives
		// from the verified X-Acting-District header, so every district-scoped handler keeps
		// its single-district shape without widening.
		d := DistrictCode(ctx)
		return d, false, d != ""
	case RoleDistrictAdmin, RoleDistrictSubAdmin, RoleZonalAdmin, RoleZonalSubAdmin:
		d := DistrictCode(ctx)
		return d, false, d != ""
	default:
		return "", false, false
	}
}

// AllowedDistricts returns the district set a caller may act for. unrestricted=true means every
// district (super family). ok=false means the caller is not an admin or has no resolvable scope.
// The returned slice is never the Identity's backing slice.
func AllowedDistricts(ctx context.Context) (districts []string, unrestricted bool, ok bool) {
	switch Role(ctx) {
	case RoleSuperAdmin, RoleSuperSubAdmin:
		return nil, true, true
	case RoleSuperZonalAdmin:
		id, found := ctx.Value(identityKey{}).(Identity)
		if !found || len(id.ScopeDistricts) == 0 {
			return nil, false, false
		}
		return append([]string(nil), id.ScopeDistricts...), false, true
	case RoleDistrictAdmin, RoleDistrictSubAdmin, RoleZonalAdmin, RoleZonalSubAdmin:
		d := DistrictCode(ctx)
		if d == "" {
			return nil, false, false
		}
		return []string{d}, false, true
	case RoleJillaAdmin, RoleJillaSubAdmin:
		// A jilla admin acts district by district; the acting district comes from the verified
		// claim (or X-Acting-District), never from a wider jilla fallback.
		d := DistrictCode(ctx)
		if d == "" {
			return nil, false, false
		}
		return []string{d}, false, true
	default:
		return nil, false, false
	}
}

// InDistrictScope reports whether a district is inside the caller's allowed set. A non-admin (or a
// caller with no scope) is never in scope; unrestricted admins always are.
func InDistrictScope(ctx context.Context, districtCode string) bool {
	districts, unrestricted, ok := AllowedDistricts(ctx)
	if !ok {
		return false
	}
	if unrestricted {
		return true
	}
	for _, d := range districts {
		if d == districtCode && d != "" {
			return true
		}
	}
	return false
}

// IsAdmin reports whether the caller is any admin tier (super, jilla, district or zonal family).
func IsAdmin(ctx context.Context) bool {
	return IsAdminRole(Role(ctx))
}

// CanActForSeller reports whether the caller may read the given seller's data: the seller themself, a
// super admin, or a district admin whose parent state matches. It is the coarse read scope the ads and
// catalogue boards list by; a mutation uses the district-precise CanActForSellerDistrict.
func CanActForSeller(ctx context.Context, sellerID, stateCode string) bool {
	switch Role(ctx) {
	case RoleSuperAdmin, RoleSuperSubAdmin:
		return true
	case RoleSuperZonalAdmin:
		return false
	case RoleDistrictAdmin, RoleDistrictSubAdmin:
		return StateCode(ctx) != "" && StateCode(ctx) == stateCode
	case RoleJillaAdmin:
		// A jilla admin's seller scope is resolved per seller district through the roster.
		return len(ScopeJillas(ctx)) > 0
	case RoleJillaSubAdmin:
		return StateCode(ctx) != "" && StateCode(ctx) == stateCode
	case RoleZonalAdmin, RoleZonalSubAdmin:
		return StateCode(ctx) != "" && StateCode(ctx) == stateCode
	case RoleSeller:
		return SellerID(ctx) != "" && SellerID(ctx) == sellerID
	default:
		return false
	}
}

// CanActForDistrict reports whether the caller may act on a row scoped to a district. Super admins
// may act anywhere; a zonal admin only inside their district set; a district admin must match its
// district. A row that carries no district (or a login with no district claim) is not actionable here.
func CanActForDistrict(ctx context.Context, districtCode, stateCode string) bool {
	switch Role(ctx) {
	case RoleSuperAdmin, RoleSuperSubAdmin:
		return true
	case RoleSuperZonalAdmin:
		return InDistrictScope(ctx, districtCode)
	case RoleDistrictAdmin, RoleDistrictSubAdmin, RoleZonalAdmin, RoleZonalSubAdmin:
		d, row := DistrictCode(ctx), districtCode
		return d != "" && row != "" && d == row
	case RoleJillaAdmin, RoleJillaSubAdmin:
		d, row := DistrictCode(ctx), districtCode
		return d != "" && row != "" && d == row
	default:
		return false
	}
}

// Vertical constants (store/product `app` values and enquiry categories).
const (
	VerticalMart   = "MART"
	VerticalFood   = "FOOD"
	VerticalPharma = "PHARMA"
)

// CanAccessVertical reports whether the caller may act on the given vertical. Every caller except a
// scoped admin (a login minted with VerticalSet) is unrestricted; an unscoped admin (legacy token /
// no roster row) keeps full access. An unknown vertical is not narrowed.
func CanAccessVertical(ctx context.Context, vertical string) bool {
	id, ok := ctx.Value(identityKey{}).(Identity)
	if !ok || !IsAdminRole(id.Role) || !id.VerticalSet {
		return true
	}
	switch strings.ToUpper(strings.TrimSpace(vertical)) {
	case VerticalMart:
		return id.MartAccess
	case VerticalFood:
		return id.FoodAccess
	case VerticalPharma:
		return id.PharmaAccess
	default:
		return true
	}
}

// AllowedVerticals returns the verticals a scoped admin may act on. nil means unrestricted
// (every other caller and a legacy login) — callers treat nil as "no filter".
func AllowedVerticals(ctx context.Context) []string {
	id, ok := ctx.Value(identityKey{}).(Identity)
	if !ok || !IsAdminRole(id.Role) || !id.VerticalSet {
		return nil
	}
	out := make([]string, 0, 3)
	if id.MartAccess {
		out = append(out, VerticalMart)
	}
	if id.FoodAccess {
		out = append(out, VerticalFood)
	}
	if id.PharmaAccess {
		out = append(out, VerticalPharma)
	}
	return out
}

// AllowsVertical reports whether any one of a row's verticals (a seller can own shops in several
// apps) is within the caller's scope. An empty list is treated as unrestricted.
func AllowsVertical(ctx context.Context, verticals ...string) bool {
	if len(verticals) == 0 {
		return true
	}
	for _, v := range verticals {
		if CanAccessVertical(ctx, v) {
			return true
		}
	}
	return false
}

// CanActForSellerDistrict is the district-precise predicate used by the sellers context. A district
// admin with a district claim may only act on sellers in that district; a seller row without a district
// is super-admin only. A zonal admin is limited to their district set. Super admins (including the
// delegated super variants) may act anywhere.
func CanActForSellerDistrict(ctx context.Context, sellerID, districtCode, stateCode string) bool {
	switch Role(ctx) {
	case RoleSuperAdmin, RoleSuperSubAdmin:
		return true
	case RoleSuperZonalAdmin:
		return InDistrictScope(ctx, districtCode)
	case RoleDistrictAdmin, RoleDistrictSubAdmin, RoleZonalAdmin, RoleZonalSubAdmin:
		d := DistrictCode(ctx)
		return d != "" && districtCode != "" && d == districtCode
	case RoleJillaAdmin, RoleJillaSubAdmin:
		d := DistrictCode(ctx)
		return d != "" && districtCode != "" && d == districtCode
	case RoleSeller:
		return SellerID(ctx) != "" && SellerID(ctx) == sellerID
	default:
		return false
	}
}

// OTPSigned reports whether the caller's identity carries a server-verified phone that matches the
// given contact phone. The OTP is the "digital signature" on a seller application: trusting a
// client-asserted `otpVerified` flag without binding it to a verified phone would let any caller
// sign an application for an arbitrary contact phone.
func OTPSigned(ctx context.Context, contactPhone string) bool {
	id, ok := ctx.Value(identityKey{}).(Identity)
	if !ok {
		return false
	}
	if id.Phone == "" {
		return false
	}
	return samePhone(id.Phone, contactPhone)
}

// samePhone compares two phone strings by their trailing 10 digits (robust to +91, spaces, dashes).
func samePhone(a, b string) bool {
	da, db := phoneDigits(a), phoneDigits(b)
	if len(da) < 10 || len(db) < 10 {
		return false
	}
	return da[len(da)-10:] == db[len(db)-10:]
}

// phoneDigits keeps only the digits of a phone string.
func phoneDigits(v string) string {
	var b strings.Builder
	for _, r := range v {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

var errNoToken = errors.New("no token")

// jwtClaims is the subset of a verified JWT we read.
type jwtClaims struct {
	Sub          string `json:"sub"`
	Exp          int64  `json:"exp"`
	Iat          int64  `json:"iat"`
	Iss          string `json:"iss"`
	Aud          string `json:"aud"`
	Jti          string `json:"jti"`
	Phone        string `json:"phone"`
	Email        string `json:"email"`
	AppRole      string `json:"app_role"`
	SellerID     string `json:"seller_id"`
	StateCode    string `json:"state_code"`
	DistrictCode string `json:"district_code"`
	SubRole      string `json:"sub_role"`
	AppMetadata  struct {
		AppRole      string `json:"app_role"`
		Role         string `json:"role"`
		SellerID     string `json:"seller_id"`
		StateCode    string `json:"state_code"`
		DistrictCode string `json:"district_code"`
	} `json:"app_metadata"`
	// MustChange confines a first-login portal session to the password-change routes.
	MustChange bool `json:"must_change"`
	// Vertical scope (0130): present only on a DISTRICT_ADMIN portal token minted after the flags
	// shipped. Absent → unrestricted (legacy token).
	VerticalScoped bool `json:"vertical_scoped"`
	MartAccess     bool `json:"mart_access"`
	FoodAccess     bool `json:"food_access"`
	PharmaAccess   bool `json:"pharma_access"`
	// Hierarchy grant (0179): minted only on portal tokens. A legacy token (claims absent) falls
	// back to the role baseline in grantFallback() so a live session is never locked out.
	Capabilities    []string         `json:"caps"`
	ScopeDistricts  []string         `json:"scope_districts"`
	ScopeJillas     []string         `json:"scope_jillas"`
	ScopeZones      []string         `json:"scope_zones"`
	ParentUserID    string           `json:"parent_user_id"`
	DelegationFlags *DelegationFlags `json:"delegation_flags"`
	GrantVersion    int              `json:"grant_version"`
	GrantExpiresAt  int64            `json:"grant_expires_at"`
	// Portal marks a gateway-native portal token (never serialized from the wire).
	Portal bool `json:"-"`
	// SessionFamily is the refresh family the token was minted from (0237); devices boards use it
	// to mark the caller's current session. Absent on legacy tokens and non-portal tokens.
	SessionFamily string `json:"family"`
}

// grantExpired reports whether a minted grant has lapsed at time now.
func (c jwtClaims) grantExpired(now int64) bool {
	return c.GrantExpiresAt > 0 && now >= c.GrantExpiresAt
}

// effectiveCaps resolves the token's capability set: the minted list when present, otherwise the
// role baseline (pre-0179 token). Owner-only capabilities never survive a grant even if a stale
// token still lists them.
func (c jwtClaims) effectiveCaps(now int64) []string {
	expired := c.grantExpired(now)
	granted := c.Capabilities
	if len(granted) == 0 && !expired {
		// Legacy token: mint the baseline into the identity so RequireCapability works unchanged.
		return RoleBaseline(c.appRole())
	}
	return EffectiveCapabilities(c.appRole(), granted, expired)
}

func (c jwtClaims) appRole() string {
	if c.AppRole != "" {
		return canonicalRole(c.AppRole)
	}
	if c.AppMetadata.AppRole != "" {
		return canonicalRole(c.AppMetadata.AppRole)
	}
	role := canonicalRole(c.AppMetadata.Role)
	switch role {
	case RoleSeller, RoleDistrictAdmin, RoleSuperAdmin:
		return role
	}
	return ""
}

func (c jwtClaims) sellerID() string {
	if c.SellerID != "" {
		return c.SellerID
	}
	return c.AppMetadata.SellerID
}

func (c jwtClaims) stateCode() string {
	if c.StateCode != "" {
		return strings.ToUpper(c.StateCode)
	}
	return strings.ToUpper(c.AppMetadata.StateCode)
}

func (c jwtClaims) districtCode() string {
	if c.DistrictCode != "" {
		return geo.Normalise(c.DistrictCode)
	}
	return geo.Normalise(c.AppMetadata.DistrictCode)
}

// subRole canonicalises the seller sub-user role; anything other than STAFF/VIEWER becomes "".
func (c jwtClaims) subRole() string {
	switch strings.ToUpper(strings.TrimSpace(c.SubRole)) {
	case "STAFF":
		return "STAFF"
	case "VIEWER":
		return "VIEWER"
	default:
		return ""
	}
}

// verifyToken accepts a Firebase ID token when configured, then falls back to the legacy
// Supabase/GoTrue HS256 verifier so the partner portal keeps working during the migration.
// A token must still pass one full signature+claim check; the fallback is not a bypass.
func verifyToken(r *http.Request, cfg Config) (jwtClaims, error) {
	if cfg.Firebase != nil {
		claims, err := cfg.Firebase.Verify(r.Context(), tokenFromRequest(r))
		if err == nil {
			return claims, nil
		}
		if len(cfg.JWTSecret) == 0 && cfg.Portal == nil {
			return jwtClaims{}, err
		}
	}
	if cfg.Portal != nil {
		claims, err := cfg.Portal.Verify(r.Context(), tokenFromRequest(r))
		if err == nil {
			return claims, nil
		}
		if len(cfg.JWTSecret) == 0 {
			return jwtClaims{}, err
		}
	}
	return claimsFromRequest(r, cfg.JWTSecret)
}

// tokenFromRequest returns the raw bearer token (empty when absent); Firebase verification
// reports the malformed/missing-token error itself.
func tokenFromRequest(r *http.Request) string {
	header := r.Header.Get("Authorization")
	if !strings.HasPrefix(header, "Bearer ") {
		return ""
	}
	return strings.TrimSpace(strings.TrimPrefix(header, "Bearer "))
}

func bearerToken(r *http.Request) (string, error) {
	header := r.Header.Get("Authorization")
	if !strings.HasPrefix(header, "Bearer ") {
		return "", errNoToken
	}
	token := strings.TrimSpace(strings.TrimPrefix(header, "Bearer "))
	if token == "" {
		return "", errNoToken
	}
	return token, nil
}

func claimsFromRequest(r *http.Request, secret []byte) (jwtClaims, error) {
	if len(secret) == 0 {
		return jwtClaims{}, errors.New("auth secret not configured")
	}
	token, err := bearerToken(r)
	if err != nil {
		return jwtClaims{}, err
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return jwtClaims{}, errors.New("malformed token")
	}
	signingInput := parts[0] + "." + parts[1]
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return jwtClaims{}, errors.New("bad signature encoding")
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(signingInput))
	if !hmac.Equal(sig, mac.Sum(nil)) {
		return jwtClaims{}, errors.New("signature mismatch")
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return jwtClaims{}, errors.New("bad payload encoding")
	}
	var claims jwtClaims
	if err := json.Unmarshal(payload, &claims); err != nil {
		return jwtClaims{}, errors.New("bad claims")
	}
	if claims.Exp != 0 && time.Unix(claims.Exp, 0).Before(time.Now()) {
		return jwtClaims{}, errors.New("token expired")
	}
	if claims.Sub == "" {
		return jwtClaims{}, errors.New("no subject")
	}
	return claims, nil
}

// Phone returns the verified `phone_number` claim (E.164), or "" for anonymous/legacy/dev callers.
func Phone(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.Phone
	}
	return ""
}

// Email returns the verified, lower-cased `email` claim of a Firebase ID token, or "" for anonymous,
// portal, legacy and phone-only callers — none of them carries a verified address.
func Email(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.Email
	}
	return ""
}

// IdentityFromContext returns the verified identity (the same value Role/UserID read) and whether
// one is present. Contexts without a verified identity yield the zero Identity.
func IdentityFromContext(ctx context.Context) (Identity, bool) {
	id, ok := ctx.Value(identityKey{}).(Identity)
	return id, ok
}

// WithIdentity returns a context carrying an explicit identity. It is used by in-process tests and
// internal tooling; HTTP callers always go through Middleware and a verified bearer token.
func WithIdentity(ctx context.Context, id Identity) context.Context {
	ctx = context.WithValue(ctx, identityKey{}, id)
	if id.UserID != "" {
		ctx = context.WithValue(ctx, ctxKey{}, id.UserID)
	}
	return ctx
}
