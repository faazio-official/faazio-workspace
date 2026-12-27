// Package hierarchy owns the delegated admin hierarchy introduced by 0179: super sub admins,
// super zonal admins and district sub admins, plus the capability/scope/delegation grants that
// bound them. It is the only writer for those rows on admins.portal_users (the district-admin
// provisioner stays the writer for DISTRICT_ADMIN roster + login pairs).
//
// Authority: docs/architecture/admin-hierarchy.md.
package hierarchy

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/faazio/server/gateway/internal/platform/geo"
	"github.com/jackc/pgx/v5"
)

// ErrValidation marks a 400-class input error.
var ErrValidation = errors.New("hierarchy: invalid input")

// ErrNotFound marks an absent (or not-visible) subject.
var ErrNotFound = errors.New("hierarchy: not found")

// ErrForbidden marks a rule violation by the caller (a district admin reaching outside its district,
// a sub admin trying to widen itself, a grant past the caller's own capabilities).
var ErrForbidden = errors.New("hierarchy: not allowed")

// ErrConflict marks a duplicate email or a rule the DB constraint also guards.
var ErrConflict = errors.New("hierarchy: conflict")

// ValidationError carries a stable code for the portal.
type ValidationError struct {
	Code    string
	Message string
}

func (e *ValidationError) Error() string { return e.Message }
func (e *ValidationError) Unwrap() error { return ErrValidation }

// PasswordHasher hashes a temporary password (portal.Hasher from the composition root).
type PasswordHasher interface {
	Hash(password string) (string, error)
	// Seal keeps the recoverable display copy the superadmin console can reveal (0181).
	Seal(password string) (string, error)
}

// Admin is one hierarchy subject as the portal sees it (never the password hash).
type Admin struct {
	UserID          string          `json:"userId"`
	Email           string          `json:"email"`
	DisplayName     string          `json:"displayName"`
	Role            string          `json:"role"`
	DistrictCode    string          `json:"districtCode,omitempty"`
	StateCode       string          `json:"stateCode,omitempty"`
	Phone           string          `json:"phone,omitempty"`
	Active          bool            `json:"active"`
	MustChange      bool            `json:"mustChange"`
	Capabilities    []string        `json:"capabilities"`
	Effective       []string        `json:"effectiveCapabilities"`
	ScopeDistricts  []string        `json:"scopeDistricts,omitempty"`
	ScopeJillas     []string        `json:"scopeJillas,omitempty"`
	ScopeZones      []string        `json:"scopeZones,omitempty"`
	MartAccess      bool            `json:"martAccess"`
	FoodAccess      bool            `json:"foodAccess"`
	PharmaAccess    bool            `json:"pharmaAccess"`
	ParentUserID    string          `json:"parentUserId,omitempty"`
	DelegationFlags map[string]bool `json:"delegationFlags,omitempty"`
	GrantVersion    int             `json:"grantVersion"`
	GrantExpiresAt  string          `json:"grantExpiresAt,omitempty"`
	GrantExpired    bool            `json:"grantExpired"`
	GrantLimits     map[string]any  `json:"grantLimits,omitempty"`
	GrantedBy       string          `json:"grantedBy,omitempty"`
	CreatedAt       string          `json:"createdAt,omitempty"`
}

// CreateParams is a fully normalised create request.
type CreateParams struct {
	Email        string
	DisplayName  string
	Role         string
	DistrictCode string
	Districts    []string
	Jillas       []string
	Zones        []string
	Capabilities []string
	Limits       map[string]any
	ExpiresAt    *time.Time
	Password     string // temporary; the login is minted must_change=true
	Phone        string
	MartAccess   *bool
	FoodAccess   *bool
	PharmaAccess *bool
	InviteMode   string // "invite" | "password"
	Delegation   map[string]bool
}

// UpdateParams is a partial grant update; nil fields are untouched.
type UpdateParams struct {
	Capabilities *[]string
	Districts    *[]string
	Jillas       *[]string
	Zones        *[]string
	Limits       *map[string]any
	ExpiresAt    **time.Time
	Active       *bool
	Delegation   *map[string]bool
	Phone        *string
	MartAccess   *bool
	FoodAccess   *bool
	PharmaAccess *bool
}

// HistoryEntry is one append-only grant change.
type HistoryEntry struct {
	ChangeKind  string          `json:"changeKind"`
	ActorUserID string          `json:"actorUserId"`
	ActorRole   string          `json:"actorRole"`
	Before      json.RawMessage `json:"before"`
	After       json.RawMessage `json:"after"`
	CreatedAt   string          `json:"createdAt"`
}

// Repo is the store.
type Repo struct {
	pool   *db.Pool
	hasher PasswordHasher
	// onGrantChange is called after a grant write commits, so the auth middleware's
	// grant_version snapshot (Valkey, 2 s) is dropped the instant the row moved and the
	// target admin's next request answers 401 token_stale instead of honouring the old grant.
	onGrantChange func(userID string)
}

// NewRepo builds the store. A nil hasher makes creation impossible (listing still works).
func NewRepo(pool *db.Pool, hasher PasswordHasher) *Repo { return &Repo{pool: pool, hasher: hasher} }

// OnGrantChange registers the cache-invalidation callback run after every committed grant write.
func (r *Repo) OnGrantChange(fn func(userID string)) *Repo {
	r.onGrantChange = fn
	return r
}

// grantChanged tells the composition root that one login's grant moved.
func (r *Repo) grantChanged(userID string) {
	if r.onGrantChange != nil && userID != "" {
		r.onGrantChange(userID)
	}
}

// grantChangedTree invalidates the moved login and every delegated child it owns, so a parent
// pause or scope shrink reaches child sessions on their very next request instead of waiting for
// the 2 s snapshot to expire.
func (r *Repo) grantChangedTree(ctx context.Context, userID string) {
	r.grantChanged(userID)
	if r.pool == nil || userID == "" {
		return
	}
	rows, err := r.pool.Query(ctx,
		`select user_id from admins.portal_users where parent_user_id = $1 and deleted_at is null`, userID)
	if err != nil {
		return
	}
	defer rows.Close()
	for rows.Next() {
		var child string
		if rows.Scan(&child) == nil {
			r.grantChanged(child)
		}
	}
}

// delegatedVerticalAllowed rejects a child grant that would hold a vertical toggle its parent
// lacks (no privilege elevation through an assistant account).
func delegatedVerticalAllowed(parentMart, parentFood, parentPharma bool, u UpdateParams) error {
	if (u.MartAccess != nil && *u.MartAccess && !parentMart) ||
		(u.FoodAccess != nil && *u.FoodAccess && !parentFood) ||
		(u.PharmaAccess != nil && *u.PharmaAccess && !parentPharma) {
		return fmt.Errorf("%w: a sub admin cannot hold a vertical its parent lacks", ErrForbidden)
	}
	return nil
}

func (r *Repo) ready() error {
	if r.pool == nil {
		return errors.New("hierarchy: database not configured")
	}
	return nil
}

const adminColumns = `user_id, email, display_name, role, coalesce(district_code,''), coalesce(state_code,''),
	coalesce(phone,''), active, must_change, capabilities, scope_districts,
	coalesce(scope_jillas,'{}'), coalesce(scope_zones,'{}'),
	mart_access, food_access, pharma_access, coalesce(parent_user_id,''),
	delegation_flags, grant_version, grant_expires_at, grant_limits, coalesce(granted_by,''), created_at`

func scanAdmin(row pgx.Row) (Admin, error) {
	var a Admin
	var expires *time.Time
	var created time.Time
	err := row.Scan(&a.UserID, &a.Email, &a.DisplayName, &a.Role, &a.DistrictCode, &a.StateCode,
		&a.Phone, &a.Active, &a.MustChange, &a.Capabilities, &a.ScopeDistricts,
		&a.ScopeJillas, &a.ScopeZones, &a.MartAccess, &a.FoodAccess, &a.PharmaAccess, &a.ParentUserID,
		&a.DelegationFlags, &a.GrantVersion, &expires, &a.GrantLimits, &a.GrantedBy, &created)
	if err != nil {
		return Admin{}, err
	}
	if a.Capabilities == nil {
		a.Capabilities = []string{}
	}
	if a.ScopeDistricts == nil {
		a.ScopeDistricts = []string{}
	}
	if a.ScopeJillas == nil {
		a.ScopeJillas = []string{}
	}
	if a.ScopeZones == nil {
		a.ScopeZones = []string{}
	}
	if a.DelegationFlags == nil {
		a.DelegationFlags = map[string]bool{}
	}
	if a.GrantLimits == nil {
		a.GrantLimits = map[string]any{}
	}
	if expires != nil {
		a.GrantExpiresAt = expires.UTC().Format(time.RFC3339)
		a.GrantExpired = !expires.After(time.Now())
	}
	a.Effective = auth.EffectiveCapabilities(a.Role, a.Capabilities, a.GrantExpired)
	a.CreatedAt = created.UTC().Format(time.RFC3339)
	return a, nil
}

// List returns the hierarchy rows visible to the caller: a super admin sees every delegated role in
// its scope (all for SUPER_ADMIN/SUPER_SUB_ADMIN, the assigned districts for SUPER_ZONAL_ADMIN), a
// district admin sees itself plus its district's sub admins. SUPER_ADMIN rows are never listed
// through the hierarchy API (the owner account is managed by the seed + its own guard).
func (r *Repo) List(ctx context.Context, actor auth.Identity) ([]Admin, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		select `+adminColumns+`
		  from admins.portal_users
		 where deleted_at is null
		   and role in ('SUPER_SUB_ADMIN','SUPER_ZONAL_ADMIN','JILLA_ADMIN','JILLA_SUB_ADMIN',
		                'DISTRICT_ADMIN','DISTRICT_SUB_ADMIN','ZONAL_ADMIN','ZONAL_SUB_ADMIN')
		   and (
		         $1 in ('SUPER_ADMIN','SUPER_SUB_ADMIN')
		      or user_id = $4
		      or ($1 = 'SUPER_ZONAL_ADMIN' and (
		             scope_districts && $2::text[]
		          or scope_jillas && $5::text[]
		          or ($3 <> '' and district_code = $3)))
		      or ($1 in ('JILLA_ADMIN','JILLA_SUB_ADMIN') and (
		             scope_jillas && $5::text[]
		          or ($3 <> '' and district_code = $3)))
		      or ($1 in ('DISTRICT_ADMIN','DISTRICT_SUB_ADMIN','ZONAL_ADMIN','ZONAL_SUB_ADMIN') and (
		             district_code = $3))
		   )
		 order by role, display_name`,
		actor.Role, actor.ScopeDistricts, actor.DistrictCode, actor.UserID,
		actor.ScopeJillas)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Admin{}
	for rows.Next() {
		a, err := scanAdmin(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// Get returns one visible subject.
func (r *Repo) Get(ctx context.Context, actor auth.Identity, userID string) (Admin, error) {
	if err := r.ready(); err != nil {
		return Admin{}, err
	}
	a, err := scanAdmin(r.pool.QueryRow(ctx, `select `+adminColumns+` from admins.portal_users where user_id = $1 and deleted_at is null`, userID))
	if errors.Is(err, pgx.ErrNoRows) {
		return Admin{}, ErrNotFound
	}
	if err != nil {
		return Admin{}, err
	}
	if !visible(actor, a) {
		// Not-visible and absent look identical: the hierarchy is not a user-enumeration oracle.
		return Admin{}, ErrNotFound
	}
	return a, nil
}

// visible mirrors List's scope predicate for a single row.
func visible(actor auth.Identity, a Admin) bool {
	if a.UserID == actor.UserID {
		return true
	}
	switch actor.Role {
	case auth.RoleSuperAdmin, auth.RoleSuperSubAdmin:
		return true
	case auth.RoleSuperZonalAdmin:
		return intersects(actor.ScopeDistricts, a.ScopeDistricts) ||
			intersects(actor.ScopeJillas, a.ScopeJillas) ||
			(a.DistrictCode != "" && a.DistrictCode == actor.DistrictCode)
	case auth.RoleJillaAdmin, auth.RoleJillaSubAdmin:
		return intersects(actor.ScopeJillas, a.ScopeJillas) ||
			(a.DistrictCode != "" && a.DistrictCode == actor.DistrictCode)
	case auth.RoleDistrictAdmin, auth.RoleDistrictSubAdmin, auth.RoleZonalAdmin, auth.RoleZonalSubAdmin:
		return a.DistrictCode != "" && a.DistrictCode == actor.DistrictCode
	default:
		return false
	}
}

// intersects reports whether two string sets share at least one non-empty element.
func intersects(a, b []string) bool {
	for _, x := range a {
		if x == "" {
			continue
		}
		for _, y := range b {
			if x == y {
				return true
			}
		}
	}
	return false
}

// Create validates and writes a delegated admin in one tx, appends grant history, and returns the row.
// The rules live here (not in the HTTP layer) so a second caller cannot bypass them:
//   - SUPER_SUB_ADMIN / SUPER_ZONAL_ADMIN may only be created by a super role holding the matching
//     hierarchy capability; a zonal admin must name at least one valid district.
//   - DISTRICT_SUB_ADMIN may only be created by a DISTRICT_ADMIN that holds
//     hierarchy.districtTeam.allow and has the canManageSubAdmins delegation flag, inside its own
//     district, with capabilities that are a subset of its own effective set.
//   - owner-only capabilities can never be granted; unknown keys are rejected.
func (r *Repo) Create(ctx context.Context, actor auth.Identity, p CreateParams) (Admin, error) {
	if err := r.ready(); err != nil {
		return Admin{}, err
	}
	if r.hasher == nil {
		return Admin{}, errors.New("hierarchy: password hasher not configured")
	}
	if err := normalizeCreate(actor, &p); err != nil {
		return Admin{}, err
	}
	if actor.Role == auth.RoleJillaAdmin && p.Role == auth.RoleDistrictAdmin {
		// A jilla admin may only place a district inside its own jilla set.
		var jilla string
		_ = r.pool.QueryRow(ctx, `select coalesce(jilla_code,'') from admins.district_master where district_code = $1`, p.DistrictCode).Scan(&jilla)
		if !contains(actor.ScopeJillas, jilla) {
			return Admin{}, fmt.Errorf("%w: district %s is outside your jillas", ErrForbidden, p.DistrictCode)
		}
	}
	hash, err := r.hasher.Hash(p.Password)
	if err != nil {
		return Admin{}, fmt.Errorf("hierarchy: hash password: %w", err)
	}
	// Sealed display copy of the temporary password, for the superadmin console's View action (0181).
	view, err := r.hasher.Seal(p.Password)
	if err != nil {
		return Admin{}, fmt.Errorf("hierarchy: seal password: %w", err)
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Admin{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if isSubRole(p.Role) {
		// Quota: a parent may hold at most maxSubAdmins active children (default 10).
		limit := int64(10)
		var raw []byte
		if err := tx.QueryRow(ctx, `select grant_limits from admins.portal_users where user_id = $1`, actor.UserID).Scan(&raw); err == nil {
			var limits map[string]any
			_ = json.Unmarshal(raw, &limits)
			if n, ok := toInt(limits["maxSubAdmins"]); ok && n > 0 {
				limit = n
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return Admin{}, err
		}
		n, err := r.CountChildren(ctx, tx, actor.UserID)
		if err != nil {
			return Admin{}, err
		}
		if int64(n) >= limit {
			return Admin{}, &ValidationError{Code: "quota_reached", Message: fmt.Sprintf("you can hold at most %d sub admins", limit)}
		}
	}

	id, err := RandomID()
	if err != nil {
		return Admin{}, err
	}
	state := geo.StateForDistrict(p.DistrictCode)
	mart := derefBool(p.MartAccess, true)
	food := derefBool(p.FoodAccess, true)
	pharma := derefBool(p.PharmaAccess, true)
	if actor.VerticalSet {
		if (mart && !actor.MartAccess) || (food && !actor.FoodAccess) || (pharma && !actor.PharmaAccess) {
			return Admin{}, fmt.Errorf("%w: a sub admin cannot hold a vertical its parent lacks", ErrForbidden)
		}
	}
	caps := p.Capabilities
	if caps == nil {
		caps = []string{}
	}
	districts := p.Districts
	if districts == nil {
		districts = []string{}
	}
	jillas := p.Jillas
	if jillas == nil {
		jillas = []string{}
	}
	zones := p.Zones
	if zones == nil {
		zones = []string{}
	}
	limits, _ := json.Marshal(p.Limits)
	delegation, _ := json.Marshal(p.Delegation)
	if p.Delegation == nil {
		delegation = []byte("{}")
	}
	var expires any
	if p.ExpiresAt != nil {
		expires = *p.ExpiresAt
	}
	parent := actor.UserID
	err = tx.QueryRow(ctx, `
		insert into admins.portal_users
		  (user_id, email, display_name, password_hash, password_view, role, state_code, district_code,
		   phone, active, must_change, capabilities, scope_districts, scope_jillas, scope_zones,
		   mart_access, food_access, pharma_access, parent_user_id, delegation_flags, grant_version,
		   grant_expires_at, grant_limits, granted_by)
		values ($1, lower($2), $3, $4, nullif($5, ''), $6, $7, $8,
		        nullif($9, ''), true, true, $10, $11, $12, $13,
		        $14, $15, $16, $17, $18, 1,
		        $19, $20, $21)
		returning user_id`,
		id, p.Email, p.DisplayName, hash, view, p.Role, nullIfEmpty(state), nullIfEmpty(p.DistrictCode),
		p.Phone, caps, districts, jillas, zones,
		mart, food, pharma, parent, delegation,
		expires, limits, actor.UserID).
		Scan(&id)
	if err != nil {
		if isUniqueViolation(err) {
			return Admin{}, fmt.Errorf("%w: this email already has a portal login", ErrConflict)
		}
		return Admin{}, err
	}
	if p.Role == auth.RoleDistrictAdmin && p.DistrictCode != "" {
		// Keep the legacy district roster in sync so existing roster reads keep working.
		if _, err := tx.Exec(ctx, `
			insert into admins.district_admins
			  (admin_id, name, email, phone, district_code, state_code, active,
			   mart_access, food_access, pharma_access)
			values ($1, $2, $3, $4, $5, $6, true, $7, $8, $9)`,
			"adm-"+id, p.DisplayName, p.Email, p.Phone, p.DistrictCode, state, mart, food, pharma); err != nil {
			if isUniqueViolation(err) {
				return Admin{}, fmt.Errorf("%w: this district admin already exists", ErrConflict)
			}
			return Admin{}, err
		}
	}
	if err := appendHistory(ctx, tx, id, actor, "create", map[string]any{}, map[string]any{
		"role": p.Role, "capabilities": p.Capabilities, "scopeDistricts": p.Districts,
		"districtCode": p.DistrictCode, "limits": p.Limits,
	}); err != nil {
		return Admin{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Admin{}, err
	}
	r.grantChanged(id)
	return r.Get(ctx, actor, id)
}

// Update applies a partial grant change after re-checking every rule against the caller. It bumps
// grant_version so the subject's next mint picks the change up, and appends history.
func (r *Repo) Update(ctx context.Context, actor auth.Identity, userID string, u UpdateParams) (Admin, error) {
	if err := r.ready(); err != nil {
		return Admin{}, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Admin{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	subject, err := scanAdmin(tx.QueryRow(ctx, `select `+adminColumns+` from admins.portal_users
		where user_id = $1 and deleted_at is null for update`, userID))
	if errors.Is(err, pgx.ErrNoRows) {
		return Admin{}, ErrNotFound
	}
	if err != nil {
		return Admin{}, err
	}
	if !visible(actor, subject) {
		return Admin{}, ErrNotFound
	}

	kind, err := authorizeUpdate(actor, subject, u)
	if err != nil {
		return Admin{}, err
	}

	// A delegated child can never hold a vertical toggle its parent does not have.
	if subject.ParentUserID != "" {
		var pMart, pFood, pPharma bool
		if err := tx.QueryRow(ctx, `
			select mart_access, food_access, pharma_access
			  from admins.portal_users
			 where user_id = $1 and deleted_at is null`, subject.ParentUserID).Scan(&pMart, &pFood, &pPharma); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return Admin{}, fmt.Errorf("%w: parent grant is unavailable", ErrForbidden)
			}
			return Admin{}, err
		}
		if err := delegatedVerticalAllowed(pMart, pFood, pPharma, u); err != nil {
			return Admin{}, err
		}
	}

	before := map[string]any{
		"capabilities": subject.Capabilities, "scopeDistricts": subject.ScopeDistricts,
		"delegationFlags": subject.DelegationFlags, "grantLimits": subject.GrantLimits,
		"grantExpiresAt": subject.GrantExpiresAt, "active": subject.Active,
	}
	sets := []string{"grant_version = grant_version + 1", "granted_by = $2"}
	args := []any{userID, actor.UserID}
	add := func(fragment string, v any) {
		args = append(args, v)
		sets = append(sets, fmt.Sprintf(fragment, len(args)))
	}
	if u.Capabilities != nil {
		add("capabilities = $%d", *u.Capabilities)
	}
	if u.Districts != nil {
		add("scope_districts = $%d", *u.Districts)
	}
	if u.Jillas != nil {
		add("scope_jillas = $%d", *u.Jillas)
	}
	if u.Zones != nil {
		add("scope_zones = $%d", *u.Zones)
	}
	if u.Phone != nil {
		add("phone = nullif($%d, '')", *u.Phone)
	}
	if u.MartAccess != nil {
		add("mart_access = $%d", *u.MartAccess)
	}
	if u.FoodAccess != nil {
		add("food_access = $%d", *u.FoodAccess)
	}
	if u.PharmaAccess != nil {
		add("pharma_access = $%d", *u.PharmaAccess)
	}
	if u.Limits != nil {
		raw, _ := json.Marshal(*u.Limits)
		add("grant_limits = $%d", string(raw))
	}
	if u.ExpiresAt != nil {
		add("grant_expires_at = $%d", *u.ExpiresAt)
	}
	if u.Active != nil {
		add("active = $%d", *u.Active)
	}
	if u.Delegation != nil {
		raw, _ := json.Marshal(*u.Delegation)
		add("delegation_flags = $%d", string(raw))
	}
	if _, err := tx.Exec(ctx, `update admins.portal_users set `+strings.Join(sets, ", ")+` where user_id = $1`, args...); err != nil {
		if isUniqueViolation(err) {
			return Admin{}, fmt.Errorf("%w: duplicate identity", ErrConflict)
		}
		return Admin{}, err
	}
	after := map[string]any{}
	if u.Capabilities != nil {
		after["capabilities"] = *u.Capabilities
	}
	if u.Districts != nil {
		after["scopeDistricts"] = *u.Districts
	}
	if u.Jillas != nil {
		after["scopeJillas"] = *u.Jillas
	}
	if u.Zones != nil {
		after["scopeZones"] = *u.Zones
	}
	if u.Phone != nil {
		after["phone"] = *u.Phone
	}
	if u.MartAccess != nil {
		after["martAccess"] = *u.MartAccess
	}
	if u.FoodAccess != nil {
		after["foodAccess"] = *u.FoodAccess
	}
	if u.PharmaAccess != nil {
		after["pharmaAccess"] = *u.PharmaAccess
	}
	if u.Limits != nil {
		after["grantLimits"] = *u.Limits
	}
	if u.ExpiresAt != nil {
		after["grantExpiresAt"] = *u.ExpiresAt
	}
	if u.Active != nil {
		after["active"] = *u.Active
	}
	if u.Delegation != nil {
		after["delegationFlags"] = *u.Delegation
	}
	if err := appendHistory(ctx, tx, userID, actor, kind, before, after); err != nil {
		return Admin{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Admin{}, err
	}
	r.grantChangedTree(ctx, userID)
	return r.Get(ctx, actor, userID)
}

// Delete soft-deletes a delegated admin (never a SUPER_ADMIN, never the caller's own row) and
// records the change.
func (r *Repo) Delete(ctx context.Context, actor auth.Identity, userID string) error {
	if err := r.ready(); err != nil {
		return err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	subject, err := scanAdmin(tx.QueryRow(ctx, `select `+adminColumns+` from admins.portal_users
		where user_id = $1 and deleted_at is null for update`, userID))
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if err := authorizeDelete(actor, subject); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx,
		`update admins.portal_users set deleted_at = now(), active = false, grant_version = grant_version + 1 where user_id = $1`, userID); err != nil {
		return err
	}
	if err := appendHistory(ctx, tx, userID, actor, "status",
		map[string]any{"deleted": false}, map[string]any{"deleted": true}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	r.grantChangedTree(ctx, userID)
	return nil
}

// History returns the append-only grant change log for one visible subject, newest first.
func (r *Repo) History(ctx context.Context, actor auth.Identity, userID string) ([]HistoryEntry, error) {
	if _, err := r.Get(ctx, actor, userID); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		select change_kind, actor_user_id, actor_role, before_state, after_state, created_at
		  from admins.grant_history where subject_user_id = $1
		 order by created_at desc, id desc limit 200`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []HistoryEntry{}
	for rows.Next() {
		var h HistoryEntry
		var before, after []byte
		var created time.Time
		if err := rows.Scan(&h.ChangeKind, &h.ActorUserID, &h.ActorRole, &before, &after, &created); err != nil {
			return nil, err
		}
		h.Before, h.After = json.RawMessage(before), json.RawMessage(after)
		h.CreatedAt = created.UTC().Format(time.RFC3339)
		out = append(out, h)
	}
	return out, rows.Err()
}

// CountChildren reports how many active child admins hang off a parent (quota check).
func (r *Repo) CountChildren(ctx context.Context, tx pgx.Tx, parentID string) (int, error) {
	var n int
	err := tx.QueryRow(ctx, `select count(*) from admins.portal_users
		where parent_user_id = $1 and deleted_at is null and active`, parentID).Scan(&n)
	return n, err
}

// GeoDistrict is one admins.district_master row as the hierarchy geo picker sees it.
type GeoDistrict struct {
	DistrictCode  string `json:"districtCode"`
	DistrictName  string `json:"districtName"`
	StateCode     string `json:"stateCode"`
	JillaCode     string `json:"jillaCode,omitempty"`
	ZoneCode      string `json:"zoneCode,omitempty"`
	MartEnabled   bool   `json:"martEnabled"`
	FoodEnabled   bool   `json:"foodEnabled"`
	PharmaEnabled bool   `json:"pharmaEnabled"`
}

// Geo is the geographic hierarchy the admin picker renders: states -> jillas -> districts -> zones.
type Geo struct {
	States    []string      `json:"states"`
	Jillas    []string      `json:"jillas"`
	Districts []GeoDistrict `json:"districts"`
	Zones     []string      `json:"zones"`
}

// Geo reads the district master and derives the selectable hierarchy. It is a pure read: the caller
// still validates every scope it writes against the same master.
func (r *Repo) Geo(ctx context.Context) (Geo, error) {
	if err := r.ready(); err != nil {
		return Geo{}, err
	}
	rows, err := r.pool.Query(ctx, `
		select district_code, district_name, state_code::text,
		       coalesce(jilla_code,''), coalesce(zone_code,''),
		       mart_enabled, food_enabled, pharma_enabled
		  from admins.district_master
		 where deleted_at is null and is_active
		 order by (state_code <> 'TN'), state_code, district_name`)
	if err != nil {
		return Geo{}, err
	}
	defer rows.Close()
	out := Geo{States: []string{}, Jillas: []string{}, Districts: []GeoDistrict{}, Zones: []string{}}
	states, jillas, zones := map[string]struct{}{}, map[string]struct{}{}, map[string]struct{}{}
	for rows.Next() {
		var d GeoDistrict
		if err := rows.Scan(&d.DistrictCode, &d.DistrictName, &d.StateCode, &d.JillaCode, &d.ZoneCode,
			&d.MartEnabled, &d.FoodEnabled, &d.PharmaEnabled); err != nil {
			return Geo{}, err
		}
		out.Districts = append(out.Districts, d)
		if d.StateCode != "" {
			states[d.StateCode] = struct{}{}
		}
		if d.JillaCode != "" {
			jillas[d.JillaCode] = struct{}{}
		}
		if d.ZoneCode != "" {
			zones[d.ZoneCode] = struct{}{}
		}
	}
	if err := rows.Err(); err != nil {
		return Geo{}, err
	}
	for s := range states {
		out.States = append(out.States, s)
	}
	for j := range jillas {
		out.Jillas = append(out.Jillas, j)
	}
	for z := range zones {
		out.Zones = append(out.Zones, z)
	}
	sort.Strings(out.States)
	sort.Strings(out.Jillas)
	sort.Strings(out.Zones)
	return out, nil
}

/* ---------------------------------------------------------------- rules */

// isSubRole reports whether a role is a sub-admin tier (quota + creation rules apply).
func isSubRole(role string) bool {
	switch role {
	case auth.RoleSuperSubAdmin, auth.RoleJillaSubAdmin, auth.RoleDistrictSubAdmin, auth.RoleZonalSubAdmin:
		return true
	}
	return false
}

func isSuperFamily(role string) bool {
	return role == auth.RoleSuperAdmin || role == auth.RoleSuperSubAdmin || role == auth.RoleSuperZonalAdmin
}

func derefBool(v *bool, fallback bool) bool {
	if v == nil {
		return fallback
	}
	return *v
}

func nullIfEmpty(v string) any {
	if v == "" {
		return nil
	}
	return v
}

// fullManager reports whether the caller may create and manage every delegated tier: the owner, or
// a super-family admin holding hierarchy.subAdmins.manage.
func fullManager(actor auth.Identity) bool {
	if actor.Role == auth.RoleSuperAdmin {
		return true
	}
	return isSuperFamily(actor.Role) && actor.HasCapability("hierarchy.subAdmins.manage")
}

func normalizeCreate(actor auth.Identity, p *CreateParams) error {
	p.Email = strings.TrimSpace(strings.ToLower(p.Email))
	p.DisplayName = strings.TrimSpace(p.DisplayName)
	p.Phone = strings.TrimSpace(p.Phone)
	p.DistrictCode = geo.Normalise(p.DistrictCode)
	if p.Email == "" || !strings.Contains(p.Email, "@") {
		return &ValidationError{Code: "invalid_email", Message: "a valid email is required"}
	}
	if len(p.DisplayName) < 2 {
		return &ValidationError{Code: "invalid_name", Message: "a display name is required"}
	}
	if len(p.Password) < 12 {
		return &ValidationError{Code: "weak_password", Message: "the temporary password must be at least 12 characters"}
	}
	if err := ValidateLimits(p.Limits); err != nil {
		return err
	}
	if p.ExpiresAt != nil && !p.ExpiresAt.After(time.Now()) {
		return &ValidationError{Code: "invalid_expiry", Message: "grant expiry must be in the future"}
	}

	manager := fullManager(actor)
	switch p.Role {
	case auth.RoleSuperSubAdmin:
		if !manager {
			return fmt.Errorf("%w: hierarchy.subAdmins.manage is required", ErrForbidden)
		}
		if actor.Role != auth.RoleSuperAdmin && actor.Role != auth.RoleSuperSubAdmin {
			return fmt.Errorf("%w: only the owner or a super sub admin can create a super sub admin", ErrForbidden)
		}
		p.DistrictCode, p.Districts, p.Jillas, p.Zones = "", nil, nil, nil
	case auth.RoleSuperZonalAdmin:
		if !manager {
			return fmt.Errorf("%w: hierarchy.zonalAdmins.manage is required", ErrForbidden)
		}
		districts, err := normalizeDistricts(p.Districts)
		if err != nil {
			return err
		}
		p.Districts = districts
		p.DistrictCode, p.Jillas, p.Zones = "", nil, nil
	case auth.RoleJillaAdmin:
		if !manager {
			return fmt.Errorf("%w: hierarchy.subAdmins.manage is required", ErrForbidden)
		}
		jillas, err := normalizeCodes(p.Jillas, "missing_jillas", "select at least one jilla")
		if err != nil {
			return err
		}
		p.Jillas = jillas
		p.DistrictCode, p.Districts, p.Zones = "", nil, nil
	case auth.RoleJillaSubAdmin:
		if !manager && actor.Role != auth.RoleJillaAdmin {
			return fmt.Errorf("%w: only a jilla admin can create a jilla sub admin", ErrForbidden)
		}
		jillas, err := normalizeCodes(p.Jillas, "missing_jillas", "select at least one jilla")
		if err != nil {
			return err
		}
		if actor.Role == auth.RoleJillaAdmin {
			for _, j := range jillas {
				if !contains(actor.ScopeJillas, j) {
					return fmt.Errorf("%w: jilla %s is outside your scope", ErrForbidden, j)
				}
			}
		}
		p.Jillas = jillas
		p.DistrictCode = geo.Normalise(p.DistrictCode)
		if p.DistrictCode == "" || !geo.IsValid(p.DistrictCode) {
			return &ValidationError{Code: "unknown_district", Message: "a valid district is required"}
		}
		p.Districts, p.Zones = nil, nil
	case auth.RoleDistrictAdmin:
		if !manager && actor.Role != auth.RoleJillaAdmin {
			return fmt.Errorf("%w: only a super admin or jilla admin can create a district admin", ErrForbidden)
		}
		if !geo.IsValid(p.DistrictCode) {
			return &ValidationError{Code: "unknown_district", Message: "a valid district is required"}
		}
		if actor.Role == auth.RoleJillaAdmin {
			// Keep the jilla on the row so a jilla admin can manage only its own districts.
			p.Jillas = append([]string(nil), actor.ScopeJillas...)
		} else {
			p.Jillas = nil
		}
		p.Districts, p.Zones = nil, nil
	case auth.RoleDistrictSubAdmin:
		if actor.Role == auth.RoleDistrictAdmin {
			// Both guardrails apply: the owner's canManageSubAdmins switch AND the
			// hierarchy.districtTeam.allow capability. A district admin whose switch is
			// toggled off (or who lost the capability) can no longer mint sub admins.
			if !actor.DelegationFlags.CanManageSubAdmins {
				return fmt.Errorf("%w: district sub admin delegation is disabled", ErrForbidden)
			}
			if !actor.HasCapability("hierarchy.districtTeam.allow") {
				return fmt.Errorf("%w: hierarchy.districtTeam.allow is required", ErrForbidden)
			}
			if !geo.IsValid(actor.DistrictCode) {
				return &ValidationError{Code: "unknown_district", Message: "the caller has no valid district"}
			}
			p.DistrictCode = actor.DistrictCode
		} else if actor.Role == auth.RoleDistrictSubAdmin {
			if !actor.DelegationFlags.CanManageSubAdmins {
				return fmt.Errorf("%w: district sub admin delegation is disabled", ErrForbidden)
			}
			p.DistrictCode = actor.DistrictCode
		} else if manager {
			if !geo.IsValid(p.DistrictCode) {
				return &ValidationError{Code: "unknown_district", Message: "a valid district is required"}
			}
		} else {
			return fmt.Errorf("%w: you cannot create a district sub admin", ErrForbidden)
		}
		p.Districts, p.Jillas, p.Zones = nil, nil, nil
	case auth.RoleZonalAdmin:
		if actor.Role == auth.RoleDistrictAdmin {
			p.DistrictCode = actor.DistrictCode
		} else if !manager {
			return fmt.Errorf("%w: only a district admin or super admin can create a zonal admin", ErrForbidden)
		}
		if !geo.IsValid(p.DistrictCode) {
			return &ValidationError{Code: "unknown_district", Message: "a valid district is required"}
		}
		zones, err := normalizeCodes(p.Zones, "missing_zones", "select at least one zone")
		if err != nil {
			return err
		}
		p.Zones = zones
		p.Districts, p.Jillas = nil, nil
	case auth.RoleZonalSubAdmin:
		if actor.Role == auth.RoleZonalAdmin {
			p.DistrictCode = actor.DistrictCode
			zones, err := normalizeCodes(p.Zones, "missing_zones", "select at least one zone")
			if err != nil {
				return err
			}
			for _, z := range zones {
				if !contains(actor.ScopeZones, z) {
					return fmt.Errorf("%w: zone %s is outside your scope", ErrForbidden, z)
				}
			}
			p.Zones = zones
		} else if manager {
			if !geo.IsValid(p.DistrictCode) {
				return &ValidationError{Code: "unknown_district", Message: "a valid district is required"}
			}
			zones, err := normalizeCodes(p.Zones, "missing_zones", "select at least one zone")
			if err != nil {
				return err
			}
			p.Zones = zones
		} else {
			return fmt.Errorf("%w: only a zonal admin can create a zonal sub admin", ErrForbidden)
		}
		p.Districts, p.Jillas = nil, nil
	default:
		return &ValidationError{Code: "invalid_role", Message: "unknown admin role"}
	}

	// Defaults for vertical access: an omitted flag means "full access".
	if p.MartAccess == nil {
		t := true
		p.MartAccess = &t
	}
	if p.FoodAccess == nil {
		t := true
		p.FoodAccess = &t
	}
	if p.PharmaAccess == nil {
		t := true
		p.PharmaAccess = &t
	}

	caps, err := normalizeCapabilities(p.Capabilities, actor)
	if err != nil {
		return err
	}
	p.Capabilities = caps
	return nil
}

func isSuperRole(role string) bool {
	return role == auth.RoleSuperAdmin || role == auth.RoleSuperSubAdmin || role == auth.RoleSuperZonalAdmin
}

// normalizeCodes trims, upper-cases, de-duplicates and sorts a scope code list.
func normalizeCodes(in []string, code, message string) ([]string, error) {
	if len(in) == 0 {
		return nil, &ValidationError{Code: code, Message: message}
	}
	set := map[string]struct{}{}
	for _, v := range in {
		v = strings.ToUpper(strings.TrimSpace(v))
		if v == "" {
			continue
		}
		set[v] = struct{}{}
	}
	if len(set) == 0 {
		return nil, &ValidationError{Code: code, Message: message}
	}
	out := make([]string, 0, len(set))
	for v := range set {
		out = append(out, v)
	}
	sort.Strings(out)
	return out, nil
}

func normalizeDistricts(in []string) ([]string, error) {
	if len(in) == 0 {
		return nil, &ValidationError{Code: "missing_districts", Message: "select at least one district"}
	}
	set := map[string]struct{}{}
	for _, d := range in {
		d = geo.Normalise(d)
		if !geo.IsValid(d) {
			return nil, &ValidationError{Code: "unknown_district", Message: "unknown district code " + d}
		}
		set[d] = struct{}{}
	}
	out := make([]string, 0, len(set))
	for d := range set {
		out = append(out, d)
	}
	sort.Strings(out)
	return out, nil
}

// normalizeCapabilities rejects unknown/owner-only keys, requires every requested key to be held by
// the caller (nobody grants what they do not have), and caps the list at the caller's own set.
func normalizeCapabilities(in []string, actor auth.Identity) ([]string, error) {
	set := map[string]struct{}{}
	for _, k := range in {
		k = strings.TrimSpace(k)
		if k == "" {
			continue
		}
		c, ok := auth.CapabilityByKey(k)
		if !ok {
			return nil, &ValidationError{Code: "unknown_capability", Message: "unknown capability " + k}
		}
		if !c.Delegable() {
			return nil, &ValidationError{Code: "owner_only_capability", Message: "capability " + k + " can never be delegated"}
		}
		if !actor.HasCapability(k) {
			return nil, fmt.Errorf("%w: cannot grant %s, you do not hold it", ErrForbidden, k)
		}
		set[k] = struct{}{}
	}
	out := make([]string, 0, len(set))
	for k := range set {
		out = append(out, k)
	}
	sort.Strings(out)
	return out, nil
}

// manageBasis returns how the caller may manage a subject ("super", "jilla", "district", "zonal")
// or "" when they may not. The basis decides how far a grant may be edited (a non-super manager can
// never widen a child past its own capability set).
func manageBasis(actor auth.Identity, subject Admin) string {
	switch actor.Role {
	case auth.RoleSuperAdmin:
		if subject.Role != auth.RoleSuperAdmin {
			return "super"
		}
	case auth.RoleSuperSubAdmin:
		if actor.HasCapability("hierarchy.subAdmins.manage") && subject.Role != auth.RoleSuperAdmin {
			return "super"
		}
	case auth.RoleSuperZonalAdmin:
		if subject.Role == auth.RoleSuperZonalAdmin && actor.HasCapability("hierarchy.zonalDistricts.assign") {
			// A zonal admin may shrink its own district set (subset enforced in authorizeUpdate).
			return "super"
		}
		if actor.HasCapability("hierarchy.subAdmins.manage") &&
			subject.Role != auth.RoleSuperAdmin && subject.Role != auth.RoleSuperSubAdmin &&
			subject.DistrictCode != "" && contains(actor.ScopeDistricts, subject.DistrictCode) {
			return "super"
		}
	case auth.RoleJillaAdmin:
		switch subject.Role {
		case auth.RoleJillaSubAdmin, auth.RoleDistrictAdmin:
			// A jilla admin controls only a district (or jilla sub-admin) inside its own jilla set.
			if len(subject.ScopeJillas) > 0 && !intersects(actor.ScopeJillas, subject.ScopeJillas) {
				return ""
			}
			if len(subject.ScopeJillas) == 0 && subject.DistrictCode != "" && len(actor.ScopeJillas) == 0 {
				return ""
			}
			return "jilla"
		}
	case auth.RoleDistrictAdmin:
		switch subject.Role {
		case auth.RoleDistrictSubAdmin, auth.RoleZonalAdmin, auth.RoleZonalSubAdmin:
			if subject.DistrictCode != "" && subject.DistrictCode == actor.DistrictCode {
				// Managing a district sub admin sits behind the same two guardrails as
				// creating one: the canManageSubAdmins switch AND the districtTeam.allow
				// capability, so toggling either off also closes the edit path.
				if subject.Role == auth.RoleDistrictSubAdmin &&
					(!actor.DelegationFlags.CanManageSubAdmins || !actor.HasCapability("hierarchy.districtTeam.allow")) {
					return ""
				}
				return "district"
			}
		}
	case auth.RoleDistrictSubAdmin:
		if actor.DelegationFlags.CanManageSubAdmins && subject.Role == auth.RoleDistrictSubAdmin &&
			subject.DistrictCode == actor.DistrictCode {
			return "district"
		}
	case auth.RoleZonalAdmin:
		if subject.Role == auth.RoleZonalSubAdmin && subject.DistrictCode == actor.DistrictCode {
			return "zonal"
		}
	}
	return ""
}

// authorizeUpdate enforces who may change what, returns the history change kind.
func authorizeUpdate(actor auth.Identity, subject Admin, u UpdateParams) (string, error) {
	if actor.UserID == subject.UserID {
		return "", fmt.Errorf("%w: you cannot edit your own grant", ErrForbidden)
	}
	if subject.Role == auth.RoleSuperAdmin {
		return "", fmt.Errorf("%w: the owner account is not editable through the hierarchy", ErrForbidden)
	}
	basis := manageBasis(actor, subject)
	if basis == "" {
		return "", fmt.Errorf("%w: you cannot manage this account", ErrForbidden)
	}
	super := basis == "super"

	if u.Delegation != nil {
		if !actor.HasCapability("hierarchy.delegation.manage") {
			return "", fmt.Errorf("%w: only the owner can change delegation policy", ErrForbidden)
		}
	}
	if u.Capabilities != nil {
		caps, err := normalizeCapabilities(*u.Capabilities, actor)
		if err != nil {
			return "", err
		}
		if !super {
			ok, rejected := auth.DelegableSubset(actor.Capabilities, caps)
			if len(rejected) > 0 {
				return "", fmt.Errorf("%w: cannot grant %v", ErrForbidden, rejected)
			}
			caps = ok
		}
		*u.Capabilities = caps
	}
	if u.Districts != nil {
		if subject.Role != auth.RoleSuperZonalAdmin {
			return "", fmt.Errorf("%w: only a super zonal admin has a district set", ErrForbidden)
		}
		if !super || !actor.HasCapability("hierarchy.zonalDistricts.assign") {
			return "", fmt.Errorf("%w: hierarchy.zonalDistricts.assign is required", ErrForbidden)
		}
		districts, err := normalizeDistricts(*u.Districts)
		if err != nil {
			return "", err
		}
		if actor.Role == auth.RoleSuperZonalAdmin {
			for _, d := range districts {
				if !contains(actor.ScopeDistricts, d) {
					return "", fmt.Errorf("%w: district %s is outside your zones", ErrForbidden, d)
				}
			}
		}
		*u.Districts = districts
	}
	if u.Jillas != nil {
		switch subject.Role {
		case auth.RoleJillaAdmin, auth.RoleJillaSubAdmin, auth.RoleSuperZonalAdmin:
		default:
			return "", fmt.Errorf("%w: this role has no jilla set", ErrForbidden)
		}
		jillas, err := normalizeCodes(*u.Jillas, "missing_jillas", "select at least one jilla")
		if err != nil {
			return "", err
		}
		if actor.Role == auth.RoleJillaAdmin {
			for _, j := range jillas {
				if !contains(actor.ScopeJillas, j) {
					return "", fmt.Errorf("%w: jilla %s is outside your scope", ErrForbidden, j)
				}
			}
		}
		*u.Jillas = jillas
	}
	if u.Zones != nil {
		if subject.Role != auth.RoleZonalAdmin && subject.Role != auth.RoleZonalSubAdmin {
			return "", fmt.Errorf("%w: only a zonal admin has a zone set", ErrForbidden)
		}
		zones, err := normalizeCodes(*u.Zones, "missing_zones", "select at least one zone")
		if err != nil {
			return "", err
		}
		if actor.Role == auth.RoleZonalAdmin {
			for _, z := range zones {
				if !contains(actor.ScopeZones, z) {
					return "", fmt.Errorf("%w: zone %s is outside your scope", ErrForbidden, z)
				}
			}
		}
		*u.Zones = zones
	}
	if u.Limits != nil {
		if err := ValidateLimits(*u.Limits); err != nil {
			return "", err
		}
		if basis != "super" && basis != "district" && basis != "jilla" {
			return "", fmt.Errorf("%w: limits are set by a parent admin", ErrForbidden)
		}
	}
	if u.ExpiresAt != nil && *u.ExpiresAt != nil && !(*u.ExpiresAt).After(time.Now()) {
		return "", &ValidationError{Code: "invalid_expiry", Message: "grant expiry must be in the future"}
	}
	if u.Active != nil && *u.Active && subject.GrantExpired {
		return "", &ValidationError{Code: "grant_expired", Message: "extend the grant before reactivating this account"}
	}

	switch {
	case u.Delegation != nil:
		return "delegation", nil
	case u.Capabilities != nil:
		return "capabilities", nil
	case u.Districts != nil, u.Jillas != nil, u.Zones != nil:
		return "scope", nil
	case u.Limits != nil:
		return "limits", nil
	case u.ExpiresAt != nil:
		return "expiry", nil
	case u.Active != nil:
		return "status", nil
	case u.Phone != nil, u.MartAccess != nil, u.FoodAccess != nil, u.PharmaAccess != nil:
		return "status", nil
	default:
		return "", &ValidationError{Code: "empty_update", Message: "nothing to update"}
	}
}

func authorizeDelete(actor auth.Identity, subject Admin) error {
	if actor.UserID == subject.UserID {
		return fmt.Errorf("%w: you cannot delete your own account", ErrForbidden)
	}
	if subject.Role == auth.RoleSuperAdmin {
		return fmt.Errorf("%w: the owner account cannot be deleted here", ErrForbidden)
	}
	if manageBasis(actor, subject) == "" {
		return fmt.Errorf("%w: you cannot manage this account", ErrForbidden)
	}
	return nil
}

// limitKeys are the grant limit knobs. Money values are integer paise, never floats.
var limitKeys = map[string]bool{"maxPayoutAmount": true, "maxSubAdmins": true}

// ValidateLimits rejects unknown limit keys and non-positive/negative values.
func ValidateLimits(limits map[string]any) error {
	for k, v := range limits {
		if !limitKeys[k] {
			return &ValidationError{Code: "unknown_limit", Message: "unknown grant limit " + k}
		}
		n, ok := toInt(v)
		if !ok || n < 0 {
			return &ValidationError{Code: "invalid_limit", Message: k + " must be a non-negative integer"}
		}
	}
	return nil
}

func toInt(v any) (int64, bool) {
	switch n := v.(type) {
	case float64:
		return int64(n), float64(int64(n)) == n
	case int:
		return int64(n), true
	case int64:
		return n, true
	case json.Number:
		i, err := n.Int64()
		return i, err == nil
	}
	return 0, false
}

func appendHistory(ctx context.Context, tx pgx.Tx, subjectID string, actor auth.Identity, kind string, before, after map[string]any) error {
	b, _ := json.Marshal(before)
	a, _ := json.Marshal(after)
	_, err := tx.Exec(ctx, `
		insert into admins.grant_history (subject_user_id, actor_user_id, actor_role, change_kind, before_state, after_state)
		values ($1, $2, $3, $4, $5, $6)`, subjectID, actor.UserID, actor.Role, kind, string(b), string(a))
	return err
}

func contains(list []string, v string) bool {
	for _, s := range list {
		if s == v {
			return true
		}
	}
	return false
}

func isUniqueViolation(err error) bool {
	var pgErr interface{ SQLState() string }
	return errors.As(err, &pgErr) && pgErr.SQLState() == "23505"
}

// RandomID returns a hex id (portal_users.user_id is client-generated text).
func RandomID() (string, error) {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return "pu-" + hex.EncodeToString(b), nil
}
