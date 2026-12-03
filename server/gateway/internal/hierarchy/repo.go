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
	Active          bool            `json:"active"`
	MustChange      bool            `json:"mustChange"`
	Capabilities    []string        `json:"capabilities"`
	Effective       []string        `json:"effectiveCapabilities"`
	ScopeDistricts  []string        `json:"scopeDistricts,omitempty"`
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
	Capabilities []string
	Limits       map[string]any
	ExpiresAt    *time.Time
	Password     string // temporary; the login is minted must_change=true
}

// UpdateParams is a partial grant update; nil fields are untouched.
type UpdateParams struct {
	Capabilities *[]string
	Districts    *[]string
	Limits       *map[string]any
	ExpiresAt    **time.Time
	Active       *bool
	Delegation   *map[string]bool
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
}

// NewRepo builds the store. A nil hasher makes creation impossible (listing still works).
func NewRepo(pool *db.Pool, hasher PasswordHasher) *Repo { return &Repo{pool: pool, hasher: hasher} }

func (r *Repo) ready() error {
	if r.pool == nil {
		return errors.New("hierarchy: database not configured")
	}
	return nil
}

const adminColumns = `user_id, email, display_name, role, coalesce(district_code,''), coalesce(state_code,''),
	active, must_change, capabilities, scope_districts, coalesce(parent_user_id,''),
	delegation_flags, grant_version, grant_expires_at, grant_limits, coalesce(granted_by,''), created_at`

func scanAdmin(row pgx.Row) (Admin, error) {
	var a Admin
	var expires *time.Time
	var created time.Time
	err := row.Scan(&a.UserID, &a.Email, &a.DisplayName, &a.Role, &a.DistrictCode, &a.StateCode,
		&a.Active, &a.MustChange, &a.Capabilities, &a.ScopeDistricts, &a.ParentUserID,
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
		   and role in ('SUPER_SUB_ADMIN','SUPER_ZONAL_ADMIN','DISTRICT_ADMIN','DISTRICT_SUB_ADMIN')
		   and (
		         $1 = 'SUPER_ADMIN' or $1 = 'SUPER_SUB_ADMIN'
		      or ($1 = 'SUPER_ZONAL_ADMIN' and (
		             scope_districts && $2::text[]
		          or ($3 <> '' and district_code = $3)))
		      or ($1 in ('DISTRICT_ADMIN','DISTRICT_SUB_ADMIN') and (
		             district_code = $3 or user_id = $4))
		   )
		 order by role, display_name`, actor.Role, actor.ScopeDistricts, actor.DistrictCode, actor.UserID)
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
	switch actor.Role {
	case auth.RoleSuperAdmin, auth.RoleSuperSubAdmin:
		return true
	case auth.RoleSuperZonalAdmin:
		if a.UserID == actor.UserID {
			return true
		}
		for _, d := range actor.ScopeDistricts {
			if a.DistrictCode == d {
				return true
			}
			for _, sd := range a.ScopeDistricts {
				if sd == d {
					return true
				}
			}
		}
		return false
	default:
		return a.UserID == actor.UserID || (a.DistrictCode != "" && a.DistrictCode == actor.DistrictCode)
	}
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

	if p.Role == auth.RoleDistrictSubAdmin {
		// Quota: a district admin may hold at most maxSubAdmins active children (default 10).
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
			return Admin{}, &ValidationError{Code: "quota_reached", Message: fmt.Sprintf("you can hold at most %d district sub admins", limit)}
		}
	}

	id, err := RandomID()
	if err != nil {
		return Admin{}, err
	}
	var district, state any
	if p.Role == auth.RoleDistrictSubAdmin {
		district = p.DistrictCode
		state = geo.StateForDistrict(p.DistrictCode)
	}
	capJSON := p.Capabilities
	limits, _ := json.Marshal(p.Limits)
	var expires any
	if p.ExpiresAt != nil {
		expires = *p.ExpiresAt
	}
	parent := actor.UserID
	err = tx.QueryRow(ctx, `
		insert into admins.portal_users
		  (user_id, email, display_name, password_hash, password_view, role, state_code, district_code, active, must_change,
		   capabilities, scope_districts, parent_user_id, delegation_flags, grant_version,
		   grant_expires_at, grant_limits, granted_by)
		values ($1, lower($2), $3, $4, nullif($5, ''), $6, $7, $8, true, true, $9, $10, $11, '{}'::jsonb, 1, $12, $13, $14)
		returning user_id`,
		id, p.Email, p.DisplayName, hash, view, p.Role, state, district, capJSON, p.Districts, parent, expires, limits, actor.UserID).
		Scan(&id)
	if err != nil {
		if isUniqueViolation(err) {
			return Admin{}, fmt.Errorf("%w: this email already has a portal login", ErrConflict)
		}
		return Admin{}, err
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
	return tx.Commit(ctx)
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

/* ---------------------------------------------------------------- rules */

func normalizeCreate(actor auth.Identity, p *CreateParams) error {
	p.Email = strings.TrimSpace(strings.ToLower(p.Email))
	p.DisplayName = strings.TrimSpace(p.DisplayName)
	p.DistrictCode = geo.Normalise(p.DistrictCode)
	if p.Email == "" || !strings.Contains(p.Email, "@") {
		return &ValidationError{Code: "invalid_email", Message: "a valid email is required"}
	}
	if len(p.DisplayName) < 2 {
		return &ValidationError{Code: "invalid_name", Message: "a display name is required"}
	}
	if len(p.Password) < 8 {
		return &ValidationError{Code: "weak_password", Message: "the temporary password must be at least 8 characters"}
	}
	if err := ValidateLimits(p.Limits); err != nil {
		return err
	}
	if p.ExpiresAt != nil && !p.ExpiresAt.After(time.Now()) {
		return &ValidationError{Code: "invalid_expiry", Message: "grant expiry must be in the future"}
	}

	switch p.Role {
	case auth.RoleSuperSubAdmin:
		if !actor.HasCapability("hierarchy.subAdmins.manage") {
			return fmt.Errorf("%w: hierarchy.subAdmins.manage is required", ErrForbidden)
		}
		if !isSuperRole(actor.Role) {
			return fmt.Errorf("%w: only a super admin can create a super sub admin", ErrForbidden)
		}
		p.DistrictCode, p.Districts = "", nil
	case auth.RoleSuperZonalAdmin:
		if !actor.HasCapability("hierarchy.zonalAdmins.manage") {
			return fmt.Errorf("%w: hierarchy.zonalAdmins.manage is required", ErrForbidden)
		}
		if !isSuperRole(actor.Role) {
			return fmt.Errorf("%w: only a super admin can create a super zonal admin", ErrForbidden)
		}
		if !actor.HasCapability("hierarchy.zonalDistricts.assign") {
			return fmt.Errorf("%w: hierarchy.zonalDistricts.assign is required", ErrForbidden)
		}
		districts, err := normalizeDistricts(p.Districts)
		if err != nil {
			return err
		}
		p.Districts = districts
		p.DistrictCode = ""
	case auth.RoleDistrictSubAdmin:
		if !actor.HasCapability("hierarchy.districtTeam.allow") || !actor.DelegationFlags.CanManageSubAdmins {
			return fmt.Errorf("%w: district sub admin delegation is not enabled for this account", ErrForbidden)
		}
		if actor.Role != auth.RoleDistrictAdmin {
			return fmt.Errorf("%w: only a district admin can create a district sub admin", ErrForbidden)
		}
		if !geo.IsValid(actor.DistrictCode) {
			return &ValidationError{Code: "unknown_district", Message: "the caller has no valid district"}
		}
		// The district is the caller's, never the request's.
		p.DistrictCode = actor.DistrictCode
		p.Districts = nil
	default:
		return &ValidationError{Code: "invalid_role", Message: "role must be SUPER_SUB_ADMIN, SUPER_ZONAL_ADMIN or DISTRICT_SUB_ADMIN"}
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

// authorizeUpdate enforces who may change what, returns the history change kind.
func authorizeUpdate(actor auth.Identity, subject Admin, u UpdateParams) (string, error) {
	if actor.UserID == subject.UserID {
		return "", fmt.Errorf("%w: you cannot edit your own grant", ErrForbidden)
	}
	if subject.Role == auth.RoleSuperAdmin {
		return "", fmt.Errorf("%w: the owner account is not editable through the hierarchy", ErrForbidden)
	}
	super := isSuperRole(actor.Role)
	districtOwns := actor.Role == auth.RoleDistrictAdmin &&
		subject.Role == auth.RoleDistrictSubAdmin &&
		subject.DistrictCode == actor.DistrictCode

	if u.Delegation != nil {
		// Owner-only policy switch: only SUPER_ADMIN (hierarchy.delegation.manage is owner-only and
		// the baseline grants "*" to SUPER_ADMIN alone).
		if !actor.HasCapability("hierarchy.delegation.manage") {
			return "", fmt.Errorf("%w: only the owner can change delegation policy", ErrForbidden)
		}
		if subject.Role != auth.RoleDistrictAdmin {
			return "", fmt.Errorf("%w: delegation flags apply to district admins only", ErrForbidden)
		}
	}
	if u.Capabilities != nil {
		caps, err := normalizeCapabilities(*u.Capabilities, actor)
		if err != nil {
			return "", err
		}
		if districtOwns && !actor.DelegationFlags.CanManageSubAdmins {
			return "", fmt.Errorf("%w: district sub admin delegation is disabled", ErrForbidden)
		}
		// A district admin can only give a sub admin what its own tokens can do.
		if districtOwns {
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
			// A zonal admin may only shrink its own zones, never add districts it does not cover.
			for _, d := range districts {
				if !contains(actor.ScopeDistricts, d) {
					return "", fmt.Errorf("%w: district %s is outside your zones", ErrForbidden, d)
				}
			}
		}
		*u.Districts = districts
	}
	if u.Limits != nil {
		if err := ValidateLimits(*u.Limits); err != nil {
			return "", err
		}
		if !super && !districtOwns {
			return "", fmt.Errorf("%w: limits are set by a super admin", ErrForbidden)
		}
	}
	if u.ExpiresAt != nil && *u.ExpiresAt != nil && !(*u.ExpiresAt).After(time.Now()) {
		return "", &ValidationError{Code: "invalid_expiry", Message: "grant expiry must be in the future"}
	}
	if u.Active != nil {
		if !super && !districtOwns {
			return "", fmt.Errorf("%w: you cannot change this account's status", ErrForbidden)
		}
		if *u.Active && subject.GrantExpired {
			return "", &ValidationError{Code: "grant_expired", Message: "extend the grant before reactivating this account"}
		}
	}
	if !super && !districtOwns {
		return "", fmt.Errorf("%w: you cannot manage this account", ErrForbidden)
	}

	switch {
	case u.Delegation != nil:
		return "delegation", nil
	case u.Capabilities != nil:
		return "capabilities", nil
	case u.Districts != nil:
		return "scope", nil
	case u.Limits != nil:
		return "limits", nil
	case u.ExpiresAt != nil:
		return "expiry", nil
	case u.Active != nil:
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
	if isSuperRole(actor.Role) {
		return nil
	}
	if actor.Role == auth.RoleDistrictAdmin && subject.Role == auth.RoleDistrictSubAdmin &&
		subject.DistrictCode == actor.DistrictCode {
		if !actor.DelegationFlags.CanManageSubAdmins {
			return fmt.Errorf("%w: district sub admin delegation is disabled", ErrForbidden)
		}
		return nil
	}
	return fmt.Errorf("%w: you cannot manage this account", ErrForbidden)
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
