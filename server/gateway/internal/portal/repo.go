package portal

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/faazio/server/gateway/internal/platform/locale"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ErrEmailTaken is returned when the (case-insensitive) email is already in use.
var ErrEmailTaken = errors.New("portal: email already in use")

// PortalUser is one admins.portal_users row (never carries the raw password).
type PortalUser struct {
	UserID       string
	Email        string
	DisplayName  string
	PasswordHash string
	// PasswordView is the sealed display copy of the credential's current password (0181), written on
	// every set/change/reset so the superadmin console can reveal it. Write-only here — read it
	// through PasswordView().
	PasswordView      string
	Role              string
	Active            bool
	MustChange        bool
	FailedAttempts    int
	LockedUntil       *time.Time
	LastLoginAt       *time.Time
	PasswordChangedAt time.Time
	SellerID          string
	StateCode         string
	DistrictCode      string
	// SubRole is empty for a seller owner/admin; STAFF|VIEWER for a seller sub-user credential.
	SubRole string
	// SubUserID links a sub-user credential to its sellers.sub_users roster row (empty for an owner).
	SubUserID string
	// InviteStatus is the login lifecycle for an invite-minted credential (0131): pending / active /
	// expired. Empty only on rows created before the column existed (treated as active).
	InviteStatus    string
	InviteExpiresAt *time.Time
	CreatedAt       time.Time
	// Vertical scope (0130) for a DISTRICT_ADMIN login. VerticalScoped is false for every other role
	// and for a district admin whose roster row is missing — those keep full access (legacy tokens).
	VerticalScoped bool
	MartAccess     bool
	FoodAccess     bool
	PharmaAccess   bool
	// DeletedAt is set when the credential is in the trash (0128). Non-nil rows are excluded from
	// every auth lookup, list and identity gate, and are purged 7 days after this instant.
	DeletedAt *time.Time
	// DeleteReason is the superadmin's stated reason; kept with the trashed row until it is purged.
	DeleteReason string

	// Hierarchy grant (0179). Capabilities/ScopeDistricts are deny-by-default (empty = role
	// baseline, resolved by internal/platform/auth). DelegationFlags are the owner's
	// canManageSubAdmins / canManageDistrictRecord switches on a DISTRICT_ADMIN.
	Capabilities    []string
	ScopeDistricts  []string
	ScopeJillas     []string
	ScopeZones      []string
	ParentUserID    string
	DelegationFlags map[string]bool
	GrantVersion    int
	GrantExpiresAt  *time.Time
	GrantLimits     map[string]any
	GrantedBy       string
	Phone           string

	// Seller identity joined for the superadmin credentials board only (the List/ListDeleted reads).
	// Empty for a login with no seller_id (district/super admins) and for a seller row that is gone.
	// StoreNames is every directory.stores name for the seller, comma-joined.
	OwnerName    string
	ContactPhone string
	ContactEmail string
	StoreNames   string
	// Source is where the seller applied from ('web' landing page or 'app', 0129), Status is the
	// account's seller_status, and LoginState/LoginBlockReason are the provisioning verdict (0209), so
	// the board can badge a landing-page applicant and flag a login that was skipped.
	Source           string
	Status           string
	LoginState       string
	LoginBlockReason string
}

// UnprovisionedSeller is a seller account with no live portal login yet (0209) — it is ACTIVE with
// its provisioning skipped/failed, or still PENDING_REVIEW awaiting approval. The credentials board
// lists it next to the issued credentials, so a landing-page ("web") or app applicant is never
// invisible just because they have no login row to search.
type UnprovisionedSeller struct {
	SellerID     string
	Status       string
	Source       string
	ShopName     string
	OwnerName    string
	ContactPhone string
	ContactEmail string
	StateCode    string
	DistrictCode string
	// LoginState is the persisted provisioning verdict (0209) — PENDING_APPROVAL for an application
	// still in review, SKIPPED/FAILED for an approved account whose login was never minted.
	LoginState       string
	LoginBlockReason string
	CreatedAt        time.Time
}

// Grant is the 0179 hierarchy grant a portal token carries: minted claims only, never recomputed
// per request, so a grant edit takes effect at the next mint (≤ the 15-minute access TTL).
type Grant struct {
	Capabilities    []string
	ScopeDistricts  []string
	ScopeJillas     []string
	ScopeZones      []string
	ParentUserID    string
	DelegationFlags map[string]bool
	GrantVersion    int
	GrantExpiresAt  *time.Time
}

// Deleted reports whether the credential is in the trash window.
func (u PortalUser) Deleted() bool { return u.DeletedAt != nil }

// Session is one admins.portal_sessions row (0038 lifetime columns included).
type Session struct {
	SessionID         string
	UserID            string
	TokenHash         string
	ExpiresAt         time.Time // sliding idle expiry (last rotation + RefreshIdleTTL)
	UsedAt            *time.Time
	RevokedAt         *time.Time
	AbsoluteExpiresAt time.Time // hard family cap, set at login, never extended (0038)
	LastSeenAt        *time.Time
	ReuseGraceUntil   *time.Time // replay within this window is idempotent, not theft (0038)
	UAHash            string
	RotatedToHash     string // hash of the child token this row rotated to (0038)
}

// Repo reads/writes the admins portal credential + session tables. All SQL is parameterized.
type Repo struct {
	pool *db.Pool
}

// New returns a portal repo.
func New(pool *db.Pool) *Repo { return &Repo{pool: pool} }

func (r *Repo) ready() error {
	if r.pool == nil {
		return fmt.Errorf("portal: database not configured")
	}
	return nil
}

const userColumns = `user_id, email, display_name, password_hash, role, active, must_change,
	failed_attempts, locked_until, last_login_at, password_changed_at,
	coalesce(seller_id, ''), coalesce(state_code, ''), coalesce(district_code, ''),
	coalesce(sub_role, ''), coalesce(sub_user_id, ''), coalesce(invite_status, 'active'),
	invite_expires_at, created_at, deleted_at, coalesce(delete_reason, ''),
	coalesce(capabilities, '{}'), coalesce(scope_districts, '{}'), coalesce(scope_jillas, '{}'),
	coalesce(scope_zones, '{}'), coalesce(parent_user_id, ''),
	coalesce(delegation_flags, '{}'::jsonb), coalesce(grant_version, 0), grant_expires_at,
	coalesce(grant_limits, '{}'::jsonb), coalesce(granted_by, ''), coalesce(phone, ''),
	mart_access, food_access, pharma_access`

// userColumnsOnU is userColumns qualified with the `u` alias. The credentials board joins
// sellers.sellers and a directory.stores aggregate, both of which carry seller_id / created_at, so an
// unqualified column list is ambiguous there. Keep this byte-identical to userColumns apart from the
// `u.` qualifiers.
const userColumnsOnU = `u.user_id, u.email, u.display_name, u.password_hash, u.role, u.active, u.must_change,
	u.failed_attempts, u.locked_until, u.last_login_at, u.password_changed_at,
	coalesce(u.seller_id, ''), coalesce(u.state_code, ''), coalesce(u.district_code, ''),
	coalesce(u.sub_role, ''), coalesce(u.sub_user_id, ''), coalesce(u.invite_status, 'active'),
	u.invite_expires_at, u.created_at, u.deleted_at, coalesce(u.delete_reason, ''),
	coalesce(u.capabilities, '{}'), coalesce(u.scope_districts, '{}'), coalesce(u.scope_jillas, '{}'),
	coalesce(u.scope_zones, '{}'), coalesce(u.parent_user_id, ''),
	coalesce(u.delegation_flags, '{}'::jsonb), coalesce(u.grant_version, 0), u.grant_expires_at,
	coalesce(u.grant_limits, '{}'::jsonb), coalesce(u.granted_by, ''), coalesce(u.phone, ''),
	u.mart_access, u.food_access, u.pharma_access`

// credentialColumns adds the seller account + shop identity the superadmin searches by: every shop
// name for the account, the owner name, the phone and the shop contact email, plus the application
// source, the account status and the portal-login provisioning verdict (0209). A login with no seller
// account (a district/super admin) carries empty source/status/login state.
const credentialColumns = userColumnsOnU + `,
	coalesce(s.owner_name, ''), coalesce(s.phone, ''), coalesce(s.contact_email, ''),
	coalesce(sn.store_names, ''),
	coalesce(s.source, ''), coalesce(s.status::text, ''),
	coalesce(s.login_state, ''), coalesce(s.login_block_reason, '')`

// credentialFrom joins the seller account and its shops. The shop names are aggregated once per seller
// in a grouped subquery, so the 200-row board read stays a single pass and cannot multiply rows.
const credentialFrom = ` from admins.portal_users u
	left join sellers.sellers s on s.seller_id = u.seller_id
	left join (
		select seller_id, string_agg(distinct name, ', ' order by name) as store_names
		  from directory.stores
		 group by seller_id
	) sn on sn.seller_id = u.seller_id`

// credentialSearch is the board's 4-field search, applied only when $1 is non-empty (an empty query
// matches every row). It covers the shop name(s), the owner name, the credential's own display name,
// the login email, the shop contact email, and the phone by digits only — so a number matches with or
// without +91, spaces, dashes or brackets.
const credentialSearch = `(
	coalesce(sn.store_names, '') ilike '%' || $1 || '%'
	or coalesce(s.owner_name, '') ilike '%' || $1 || '%'
	or coalesce(u.display_name, '') ilike '%' || $1 || '%'
	or u.email ilike '%' || $1 || '%'
	or coalesce(s.contact_email, '') ilike '%' || $1 || '%'
	or (
		regexp_replace($1, '[^0-9]', '', 'g') <> ''
		and regexp_replace(coalesce(s.phone, ''), '[^0-9]', '', 'g')
			like '%' || regexp_replace($1, '[^0-9]', '', 'g') || '%'
	)
)`

// ByEmailLower looks an account up case-insensitively. ok=false when absent or trashed — a deleted
// credential must never authenticate, and its email is free to be re-issued immediately (0128).
func (r *Repo) ByEmailLower(ctx context.Context, email string) (PortalUser, bool, error) {
	if err := r.ready(); err != nil {
		return PortalUser{}, false, err
	}
	u, err := scanUser(r.pool.QueryRow(ctx, `
		select `+userColumns+`
		  from admins.portal_users
		 where lower(email) = lower($1) and deleted_at is null
		 limit 1`, email))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return PortalUser{}, false, nil
		}
		return PortalUser{}, false, err
	}
	return u, true, nil
}

// DistrictVerticalScope reads the per-vertical access flags (0130) for a district-admin login. The
// roster row is keyed by the login email plus its district (falling back to any active roster row for
// the email when the login has no district claim). ok=false means no roster row: the caller keeps
// full access so a pre-0130 login is not silently narrowed by a missing row.
func (r *Repo) DistrictVerticalScope(ctx context.Context, email, districtCode string) (mart, food, pharma, ok bool, err error) {
	if err := r.ready(); err != nil {
		return false, false, false, false, err
	}
	err = r.pool.QueryRow(ctx, `
		select mart_access, food_access, pharma_access
		  from admins.district_admins
		 where lower(email) = lower($1)
		   and ($2 = '' or coalesce(district_code, '') = $2)
		   and active
		 order by created_at desc
		 limit 1`, email, districtCode).Scan(&mart, &food, &pharma)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, false, false, false, nil
	}
	if err != nil {
		return false, false, false, false, err
	}
	return mart, food, pharma, true, nil
}

// PreferredLanguage reads one live portal account's saved console language (migration 0214). An
// account that never picked one — or a row written before the column existed — reads as English.
func (r *Repo) PreferredLanguage(ctx context.Context, userID string) (string, bool, error) {
	if err := r.ready(); err != nil {
		return "", false, err
	}
	var lang string
	err := r.pool.QueryRow(ctx, `
		select coalesce(preferred_language, 'en')
		  from admins.portal_users
		 where user_id = $1 and deleted_at is null`, userID).Scan(&lang)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", false, nil
		}
		return "", false, err
	}
	if !locale.IsLanguage(lang) {
		lang = locale.English
	}
	return lang, true, nil
}

// SetPreferredLanguage saves the signed-in portal account's console language, so a seller who signs in
// on another device reads the console in the language they picked instead of only the browser they
// picked it in. ok=false when the account is absent or trashed.
func (r *Repo) SetPreferredLanguage(ctx context.Context, userID, lang string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(ctx, `
		update admins.portal_users
		   set preferred_language = $2
		 where user_id = $1 and deleted_at is null`, userID, lang)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// ByID returns one live account. ok=false when absent or trashed.
func (r *Repo) ByID(ctx context.Context, userID string) (PortalUser, bool, error) {
	if err := r.ready(); err != nil {
		return PortalUser{}, false, err
	}
	u, err := scanUser(r.pool.QueryRow(ctx, `
		select `+userColumns+`
		  from admins.portal_users
		 where user_id = $1 and deleted_at is null`, userID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return PortalUser{}, false, nil
		}
		return PortalUser{}, false, err
	}
	return u, true, nil
}

// ByIDAny returns one account whether or not it is in the trash — used by restore, which must resolve
// a trashed row (ByID deliberately hides it).
func (r *Repo) ByIDAny(ctx context.Context, userID string) (PortalUser, bool, error) {
	if err := r.ready(); err != nil {
		return PortalUser{}, false, err
	}
	u, err := scanUser(r.pool.QueryRow(ctx, `
		select `+userColumns+`
		  from admins.portal_users
		 where user_id = $1`, userID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return PortalUser{}, false, nil
		}
		return PortalUser{}, false, err
	}
	return u, true, nil
}

// BySellerID returns a seller's live owner login (oldest first). Sub-user credentials are excluded
// (`sub_role is null`) so the approval provisioner never reuses a staff login as the owner's, and a
// trashed login is ignored so a re-approval mints a fresh one.
func (r *Repo) BySellerID(ctx context.Context, sellerID string) (PortalUser, bool, error) {
	if err := r.ready(); err != nil {
		return PortalUser{}, false, err
	}
	u, err := scanUser(r.pool.QueryRow(ctx, `
		select `+userColumns+`
		  from admins.portal_users
		 where seller_id = $1 and role = 'SELLER' and sub_role is null and deleted_at is null
		 order by created_at
		 limit 1`, sellerID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return PortalUser{}, false, nil
		}
		return PortalUser{}, false, err
	}
	return u, true, nil
}

// BySubUserID returns the credential linked to a sellers.sub_users row. ok=false when the invite has
// not been accepted yet or the credential is trashed.
func (r *Repo) BySubUserID(ctx context.Context, subUserID string) (PortalUser, bool, error) {
	if err := r.ready(); err != nil {
		return PortalUser{}, false, err
	}
	u, err := scanUser(r.pool.QueryRow(ctx, `
		select `+userColumns+`
		  from admins.portal_users
		 where sub_user_id = $1 and deleted_at is null
		 limit 1`, subUserID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return PortalUser{}, false, nil
		}
		return PortalUser{}, false, err
	}
	return u, true, nil
}

// List returns every live portal credential (never the password hash), newest first, optionally
// narrowed by the superadmin board's search: shop name, owner name, phone or email (q). Trashed rows
// are excluded — they surface through ListDeleted.
func (r *Repo) List(ctx context.Context, q string) ([]PortalUser, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `select `+credentialColumns+credentialFrom+`
		 where u.deleted_at is null
		   and `+credentialSearch+`
		 order by u.created_at desc
		 limit 200`, strings.TrimSpace(q))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PortalUser{}
	for rows.Next() {
		u, err := scanCredential(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// ListDeleted returns the trashed credentials still inside the 7-day undo window (newest deletion
// first), narrowed by the same search, so the superadmin can restore one.
func (r *Repo) ListDeleted(ctx context.Context, q string) ([]PortalUser, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `select `+credentialColumns+credentialFrom+`
		 where u.deleted_at is not null
		   and `+credentialSearch+`
		 order by u.deleted_at desc
		 limit 200`, strings.TrimSpace(q))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PortalUser{}
	for rows.Next() {
		u, err := scanCredential(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// unprovisionedSearch is the same 4-field search as credentialSearch, over the account row itself
// (shop name via the CTE, owner name, contact email and phone by digits only), applied only when $1
// is non-empty so an empty query matches every waiting account.
const unprovisionedSearch = `($1 = ''
	or shop_name ilike '%' || $1 || '%'
	or owner_name ilike '%' || $1 || '%'
	or email ilike '%' || $1 || '%'
	or (
		regexp_replace($1, '[^0-9]', '', 'g') <> ''
		and regexp_replace(phone, '[^0-9]', '', 'g')
			like '%' || regexp_replace($1, '[^0-9]', '', 'g') || '%'
	))`

// ListUnprovisioned returns the seller accounts that can still be waiting for a login — PENDING_REVIEW
// (no approval yet) and ACTIVE (approved, but the automatic provisioning was skipped or failed) — with
// no live admins.portal_users row, newest first, narrowed by the same 4-field search. Without this
// the credentials board could only ever show logins that exist, so the seller an operator had to fix
// was exactly the one it never listed.
func (r *Repo) ListUnprovisioned(ctx context.Context, q string) ([]UnprovisionedSeller, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		with accounts as (
		  select s.seller_id, s.status::text as status, coalesce(s.source, 'app') as source,
		         coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
		                    order by st.created_at limit 1), s.owner_name) as shop_name,
		         s.owner_name, coalesce(s.phone, '') as phone,
		         coalesce(s.contact_email, '') as email,
		         coalesce(s.state_code, '') as state_code,
		         coalesce(s.district_code, '') as district_code,
		         coalesce(s.login_state, 'PENDING_APPROVAL') as login_state,
		         coalesce(s.login_block_reason, '') as login_block_reason,
		         s.created_at
		    from sellers.sellers s
		   where s.status in ('PENDING_REVIEW', 'ACTIVE')
		     and not exists (
		       select 1 from admins.portal_users u
		        where u.seller_id = s.seller_id and u.deleted_at is null
		     )
		)
		select seller_id, status, source, shop_name, owner_name, phone, email, state_code,
		       district_code, login_state, login_block_reason, created_at
		  from accounts
		 where `+unprovisionedSearch+`
		 order by created_at desc
		 limit 200`, strings.TrimSpace(q))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []UnprovisionedSeller{}
	for rows.Next() {
		var s UnprovisionedSeller
		if err := rows.Scan(&s.SellerID, &s.Status, &s.Source, &s.ShopName, &s.OwnerName,
			&s.ContactPhone, &s.ContactEmail, &s.StateCode, &s.DistrictCode, &s.LoginState,
			&s.LoginBlockReason, &s.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func scanUser(row pgx.Row) (PortalUser, error) {
	var u PortalUser
	err := row.Scan(&u.UserID, &u.Email, &u.DisplayName, &u.PasswordHash, &u.Role, &u.Active,
		&u.MustChange, &u.FailedAttempts, &u.LockedUntil, &u.LastLoginAt, &u.PasswordChangedAt,
		&u.SellerID, &u.StateCode, &u.DistrictCode, &u.SubRole, &u.SubUserID, &u.InviteStatus,
		&u.InviteExpiresAt, &u.CreatedAt, &u.DeletedAt, &u.DeleteReason,
		&u.Capabilities, &u.ScopeDistricts, &u.ScopeJillas, &u.ScopeZones, &u.ParentUserID,
		&u.DelegationFlags, &u.GrantVersion, &u.GrantExpiresAt, &u.GrantLimits, &u.GrantedBy,
		&u.Phone, &u.MartAccess, &u.FoodAccess, &u.PharmaAccess)
	if u.DelegationFlags == nil {
		u.DelegationFlags = map[string]bool{}
	}
	if u.GrantLimits == nil {
		u.GrantLimits = map[string]any{}
	}
	return u, err
}

// scanCredential scans one credentials-board row: the credential plus the joined seller fields
// credentialColumns appends, in the same order (identity, then source/status/login verdict).
func scanCredential(row pgx.Row) (PortalUser, error) {
	var u PortalUser
	err := row.Scan(&u.UserID, &u.Email, &u.DisplayName, &u.PasswordHash, &u.Role, &u.Active,
		&u.MustChange, &u.FailedAttempts, &u.LockedUntil, &u.LastLoginAt, &u.PasswordChangedAt,
		&u.SellerID, &u.StateCode, &u.DistrictCode, &u.SubRole, &u.SubUserID, &u.InviteStatus,
		&u.InviteExpiresAt, &u.CreatedAt, &u.DeletedAt, &u.DeleteReason,
		&u.Capabilities, &u.ScopeDistricts, &u.ScopeJillas, &u.ScopeZones, &u.ParentUserID,
		&u.DelegationFlags, &u.GrantVersion, &u.GrantExpiresAt, &u.GrantLimits, &u.GrantedBy,
		&u.Phone, &u.MartAccess, &u.FoodAccess, &u.PharmaAccess,
		&u.OwnerName, &u.ContactPhone, &u.ContactEmail, &u.StoreNames,
		&u.Source, &u.Status, &u.LoginState, &u.LoginBlockReason)
	if u.DelegationFlags == nil {
		u.DelegationFlags = map[string]bool{}
	}
	if u.GrantLimits == nil {
		u.GrantLimits = map[string]any{}
	}
	return u, err
}

// RecordLoginSuccess clears the failure counter and records the login time.
func (r *Repo) RecordLoginSuccess(ctx context.Context, userID string) error {
	if err := r.ready(); err != nil {
		return err
	}
	_, err := r.pool.Exec(ctx, `
		update admins.portal_users
		   set failed_attempts = 0, locked_until = null, last_login_at = now(), updated_at = now()
		 where user_id = $1`, userID)
	return err
}

// RecordLoginFailure increments the durable failure counter and locks the account for 15 minutes
// after 5 consecutive failures. Returns the new counter + lock expiry.
func (r *Repo) RecordLoginFailure(ctx context.Context, userID string) (int, *time.Time, error) {
	if err := r.ready(); err != nil {
		return 0, nil, err
	}
	var (
		failed int
		locked *time.Time
	)
	err := r.pool.QueryRow(ctx, `
		update admins.portal_users
		   set failed_attempts = failed_attempts + 1,
		       locked_until = case
		         when failed_attempts + 1 >= 5 then now() + interval '15 minutes'
		         else locked_until
		       end,
		       updated_at = now()
		 where user_id = $1
		 returning failed_attempts, locked_until`, userID).Scan(&failed, &locked)
	return failed, locked, err
}

// SetPasswordHash stores a new PHC hash and sealed display copy, and clears must_change.
func (r *Repo) SetPasswordHash(ctx context.Context, userID, hash, passwordView string) error {
	if err := r.ready(); err != nil {
		return err
	}
	// A password change ends every session (0222-era policy, PART 2.2): the device the change was
	// made on must sign in again too, so a stolen cookie cannot outlive the password it protected.
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `
		update admins.portal_users
		   set password_hash = $2, password_view = nullif($3, ''), must_change = false,
		       password_changed_at = now(), tokens_valid_after = now(), updated_at = now()
		 where user_id = $1`, userID, hash, passwordView); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		update admins.portal_sessions set revoked_at = now()
		 where user_id = $1 and revoked_at is null`, userID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// BumpTokensValidAfter records the session-revocation cut-off for a login (password/email change).
// Every portal access token minted before this instant is rejected by the verifier.
func (r *Repo) BumpTokensValidAfter(ctx context.Context, userID string) (time.Time, error) {
	if err := r.ready(); err != nil {
		return time.Time{}, err
	}
	var now time.Time
	err := r.pool.QueryRow(ctx, `
		update admins.portal_users
		   set tokens_valid_after = now(), updated_at = now()
		 where user_id = $1
		 returning tokens_valid_after`, userID).Scan(&now)
	return now, err
}

// TokenValidAfter returns the persisted session-revocation cut-off for a login (0235).
func (r *Repo) TokenValidAfter(ctx context.Context, userID string) (time.Time, bool, error) {
	if err := r.ready(); err != nil {
		return time.Time{}, false, err
	}
	var cutoff time.Time
	err := r.pool.QueryRow(ctx,
		`select tokens_valid_after from admins.portal_users where user_id = $1`, userID).Scan(&cutoff)
	if errors.Is(err, pgx.ErrNoRows) {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, err
	}
	return cutoff, true, nil
}

// UpdateEmail stores a new sign-in email for the user. The unique index on lower(email) is the
// authority: a collision is reported as ErrEmailTaken so the handler can answer 409 without leaking
// the other row. ok=false when the user no longer exists.
func (r *Repo) UpdateEmail(ctx context.Context, userID, email string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(ctx, `
		update admins.portal_users
		   set email = $2, updated_at = now()
		 where user_id = $1`, userID, email)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return false, ErrEmailTaken
		}
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// ResetPassword stores a new hash with its sealed display copy (0181, empty when the reset is not
// console-issued), sets must_change to the requested value and clears any lockout.
func (r *Repo) ResetPassword(ctx context.Context, userID, hash, passwordView string, mustChange bool) error {
	if err := r.ready(); err != nil {
		return err
	}
	// A superadmin reset supersedes any outstanding invite: the invite link stops working and the
	// login becomes active with the new password.
	_, err := r.pool.Exec(ctx, `
		update admins.portal_users
		   set password_hash = $2,
		       password_view = nullif($3, ''),
		       must_change = $4,
		       failed_attempts = 0,
		       locked_until = null,
		       invite_status = 'active',
		       invite_token_hash = null,
		       invite_expires_at = null,
		       password_changed_at = now(),
		       updated_at = now()
		 where user_id = $1`, userID, hash, passwordView, mustChange)
	return err
}

// ReassignSellerLogin hands an existing seller owner login to another seller and resets it: the row
// is repointed at the target account with a fresh password, so the superadmin's one-click override
// re-issues a credential that collided instead of being refused forever (0209). The previous
// owner's password stops working immediately and must_change forces a rotation at first sign-in.
// The address itself is unchanged, so the live-only unique index cannot collide. ok=false when the
// row is gone, trashed, or not a seller owner login (a sub-user credential is never reassigned).
func (r *Repo) ReassignSellerLogin(ctx context.Context, userID, sellerID, displayName, hash, passwordView string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(ctx, `
		update admins.portal_users
		   set seller_id = $2,
		       display_name = $3,
		       password_hash = $4,
		       password_view = nullif($5, ''),
		       active = true,
		       must_change = true,
		       failed_attempts = 0,
		       locked_until = null,
		       updated_at = now()
		 where user_id = $1 and role = 'SELLER' and sub_role is null and deleted_at is null`,
		userID, strings.TrimSpace(sellerID), strings.TrimSpace(displayName), hash, passwordView)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// StoreCount returns how many shops (`directory.stores` rows) a seller account owns. The approval
// provisioner reads it to tell an EMPTY account shell (0 shops) from a working account: an empty
// shell's login is re-linked to the newly approved seller instead of being refused as a collision.
func (r *Repo) StoreCount(ctx context.Context, sellerID string) (int, error) {
	if err := r.ready(); err != nil {
		return 0, err
	}
	sellerID = strings.TrimSpace(sellerID)
	if sellerID == "" {
		return 0, nil
	}
	var n int
	if err := r.pool.QueryRow(ctx, `
		select count(*)::int from directory.stores where seller_id = $1`, sellerID).Scan(&n); err != nil {
		return 0, err
	}
	return n, nil
}

// RelinkSellerLogin repoints an EMPTY account shell's owner login at the newly approved seller
// WITHOUT touching its password: the merchant keeps the sign-in they already have and lands straight
// on the shop they were approved for. It only ever moves a live SELLER owner credential whose
// current seller owns no shop, so a working account is never silently taken away from its owner.
// ok=false when the row no longer qualifies (a shop was added, or the row moved or was trashed).
func (r *Repo) RelinkSellerLogin(ctx context.Context, userID, sellerID, displayName string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	sellerID = strings.TrimSpace(sellerID)
	displayName = strings.TrimSpace(displayName)
	if sellerID == "" {
		return false, nil
	}
	tag, err := r.pool.Exec(ctx, `
		update admins.portal_users pu
		   set seller_id = $2,
		       display_name = case when $3 <> '' then $3 else pu.display_name end,
		       active = true,
		       failed_attempts = 0,
		       locked_until = null,
		       updated_at = now()
		 where pu.user_id = $1
		   and pu.role = 'SELLER'
		   and pu.sub_role is null
		   and pu.deleted_at is null
		   and pu.seller_id is distinct from $2
		   and not exists (select 1 from directory.stores st where st.seller_id = pu.seller_id)`,
		userID, sellerID, displayName)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// RetireShellSeller closes the EMPTY account shell a re-linked login used to point at: it owns no
// shop, so it is retired as REJECTED (superseded) and its login verdict records the skip, so no
// board or console page can scope to an account nobody can sign in to any more. Guarded by
// `not exists (directory.stores …)`, so an account with a shop is never retired.
func (r *Repo) RetireShellSeller(ctx context.Context, sellerID, reason string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	sellerID = strings.TrimSpace(sellerID)
	if sellerID == "" {
		return false, nil
	}
	tag, err := r.pool.Exec(ctx, `
		update sellers.sellers s
		   set status = 'REJECTED'::seller_status,
		       rejection_reason = $2,
		       login_state = 'SKIPPED',
		       login_block_reason = $2,
		       updated_at = now()
		 where s.seller_id = $1
		   and s.status::text <> 'REJECTED'
		   and not exists (select 1 from directory.stores st where st.seller_id = s.seller_id)`,
		sellerID, strings.TrimSpace(reason))
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// PasswordView returns the sealed display copy of the credential's password (0181). Empty and
// ok=false when the superadmin console never issued the current password; trashed rows are excluded.
func (r *Repo) PasswordView(ctx context.Context, userID string) (string, bool, error) {
	if err := r.ready(); err != nil {
		return "", false, err
	}
	var sealed string
	err := r.pool.QueryRow(ctx, `
		select coalesce(password_view, '')
		  from admins.portal_users
		 where user_id = $1 and deleted_at is null`, userID).Scan(&sealed)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return sealed, sealed != "", nil
}

// CreateUser inserts one scoped credential. It never accepts a SUPER_ADMIN row from this path;
// that role is seeded operationally (docs/RUNBOOKS/PORTAL_AUTH.md).
func (r *Repo) CreateUser(ctx context.Context, u PortalUser) (PortalUser, error) {
	if err := r.ready(); err != nil {
		return PortalUser{}, err
	}
	_, err := r.pool.Exec(ctx, `
		insert into admins.portal_users
		  (user_id, email, display_name, password_hash, password_view, role, active, must_change, seller_id, state_code, district_code, sub_role, sub_user_id)
		values ($1,$2,$3,$4,nullif($5,''),$6,true,$7,$8,$9,$10,$11,$12)`,
		u.UserID, u.Email, u.DisplayName, u.PasswordHash, u.PasswordView, u.Role, u.MustChange,
		nullable(u.SellerID), nullable(u.StateCode), nullable(u.DistrictCode),
		nullable(u.SubRole), nullable(u.SubUserID))
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return PortalUser{}, ErrEmailTaken
		}
		return PortalUser{}, err
	}
	created, ok, err := r.ByID(ctx, u.UserID)
	if err != nil {
		return PortalUser{}, err
	}
	if !ok {
		return PortalUser{}, fmt.Errorf("portal: created user missing")
	}
	return created, nil
}

// SetUserActive flips the active flag. ok=false when the row is absent or trashed.
func (r *Repo) SetUserActive(ctx context.Context, userID string, active bool) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(ctx, `
		update admins.portal_users
		   set active = $2, updated_at = now()
		 where user_id = $1 and deleted_at is null`, userID, active)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// SoftDelete moves a credential to the trash (deleted_at = now()) and revokes its sessions in one
// statement pair. A trashed row can no longer authenticate (ByEmailLower/ByID exclude it) and its
// email is immediately free to re-issue. ok=false when the row is absent or already trashed.
func (r *Repo) SoftDelete(ctx context.Context, userID, reason string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, `
		update admins.portal_users
		   set deleted_at = now(), delete_reason = $2, active = false, updated_at = now()
		 where user_id = $1 and deleted_at is null`, userID, strings.TrimSpace(reason))
	if err != nil {
		return false, err
	}
	if tag.RowsAffected() == 0 {
		return false, nil
	}
	if _, err := tx.Exec(ctx, `
		update admins.portal_sessions set revoked_at = now()
		 where user_id = $1 and revoked_at is null`, userID); err != nil {
		return false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return false, err
	}
	return true, nil
}

// Restore clears the soft delete so the credential becomes live again (it keeps `active = false` —
// the superadmin re-enables it deliberately rather than silently re-granting access). ok=false when
// the row is absent or not trashed. ErrEmailTaken when the address was re-issued while the row sat in
// the trash (the live-only unique index, 0128), so the caller can answer 409 instead of a 500.
func (r *Repo) Restore(ctx context.Context, userID string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(ctx, `
		update admins.portal_users
		   set deleted_at = null, delete_reason = '', updated_at = now()
		 where user_id = $1 and deleted_at is not null`, userID)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return false, ErrEmailTaken
		}
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// PurgeDeleted permanently removes trashed credentials older than maxAge (sessions cascade; a seller
// sub-user roster row survives with portal_user_id set null). Global sweep; callers pass the trash
// window. Returns the number of rows removed.
func (r *Repo) PurgeDeleted(ctx context.Context, maxAge time.Duration) (int64, error) {
	if err := r.ready(); err != nil {
		return 0, err
	}
	tag, err := r.pool.Exec(ctx, `
		delete from admins.portal_users
		 where deleted_at is not null and deleted_at < $1`, time.Now().Add(-maxAge))
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// CountActiveSuperAdmins reports how many live, active SUPER_ADMIN rows exist (the last-superadmin
// guard). Trashed/deactivated rows do not count.
func (r *Repo) CountActiveSuperAdmins(ctx context.Context) (int, error) {
	if err := r.ready(); err != nil {
		return 0, err
	}
	var count int
	err := r.pool.QueryRow(ctx, `
		select count(*) from admins.portal_users
		 where role = 'SUPER_ADMIN' and active and deleted_at is null`).Scan(&count)
	return count, err
}

// EmailInUse reports whether a LIVE credential (any role) already owns this email — the identity gate
// trashed rows must not block, because their address is free to re-issue.
func (r *Repo) EmailInUse(ctx context.Context, email string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	var ok bool
	err := r.pool.QueryRow(ctx, `
		select exists(
		  select 1 from admins.portal_users
		   where lower(email) = lower($1) and deleted_at is null)`, strings.TrimSpace(email)).Scan(&ok)
	return ok, err
}

// SellerExists reports whether the seller id is real (the credential FK would reject it anyway,
// but a 400 is clearer than a 500).
func (r *Repo) SellerExists(ctx context.Context, sellerID string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	var ok bool
	err := r.pool.QueryRow(ctx, `select exists(select 1 from sellers.sellers where seller_id = $1)`, sellerID).Scan(&ok)
	return ok, err
}

func nullable(v string) any {
	if v == "" {
		return nil
	}
	return v
}

// CreateSession inserts one rotation row. absoluteExpires is the family's hard cap (set at login,
// preserved on rotation); uaHash is a one-way browser fingerprint (never the raw UA); device carries
// the structured telemetry + coarse label (0183/0237); last_seen_at is stamped at creation so a
// never-refreshed session still reports its last activity.
func (r *Repo) CreateSession(ctx context.Context, sessionID, userID, tokenHash string, expiresAt, absoluteExpiresAt time.Time, ipHash, uaHash string, device Device) error {
	if err := r.ready(); err != nil {
		return err
	}
	_, err := r.pool.Exec(ctx, `
		insert into admins.portal_sessions
		  (session_id, user_id, token_hash, expires_at, absolute_expires_at, ip_hash, ua_hash,
		   device_label, client_kind, device_model, os_info, browser_or_app, device_fingerprint, ip_masked, last_seen_at)
		values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14, now())`,
		sessionID, userID, tokenHash, expiresAt, absoluteExpiresAt, ipHash, uaHash,
		device.Label, device.ClientKind, device.DeviceModel, device.OSInfo, device.BrowserOrApp,
		device.Fingerprint, device.IPMasked)
	return err
}

// SellerDevice is one live sign-in — a refresh-token family — of a portal login.
type SellerDevice struct {
	SessionID   string
	DeviceLabel string
	ClientKind  string
	DeviceModel string
	OSInfo      string
	BrowserOrApp string
	Fingerprint string
	IPMasked    string
	Email       string
	Name        string
	Role        string
	SubRole     string
	SignedInAt  time.Time
	LastSeenAt  time.Time
	ExpiresAt   time.Time
}

// deviceAgg is the projection one live family aggregates from its rotation rows: the richest
// telemetry recorded on any row of the family (empty values never win over a filled one).
const deviceAgg = `
	coalesce(max(nullif(s.device_label, '')), '') as device_label,
	coalesce(max(nullif(s.client_kind, '')), '') as client_kind,
	coalesce(max(nullif(s.device_model, '')), '') as device_model,
	coalesce(max(nullif(s.os_info, '')), '') as os_info,
	coalesce(max(nullif(s.browser_or_app, '')), '') as browser_or_app,
	coalesce(max(nullif(s.device_fingerprint, '')), '') as device_fingerprint,
	coalesce(max(nullif(s.ip_masked, '')), '') as ip_masked`

// liveSessionWhere is the "still signed in" predicate shared by both devices boards: an unrevoked
// family with at least one rotation row inside both its idle and absolute expiry.
const liveSessionWhere = `
	and s.revoked_at is null
	and s.expires_at > now()
	and s.absolute_expires_at > now()`

// deviceRows scans the shared projection.
func deviceRows(rows pgx.Rows) ([]SellerDevice, error) {
	defer rows.Close()
	out := make([]SellerDevice, 0, 4)
	for rows.Next() {
		var d SellerDevice
		if err := rows.Scan(&d.SessionID, &d.DeviceLabel, &d.ClientKind, &d.DeviceModel,
			&d.OSInfo, &d.BrowserOrApp, &d.Fingerprint, &d.IPMasked,
			&d.Email, &d.Name, &d.Role, &d.SubRole,
			&d.SignedInAt, &d.LastSeenAt, &d.ExpiresAt); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// SellerDevices lists a seller's live sign-ins, one row per session family, most recent activity
// first. A family is live while any of its rotation rows is unrevoked and inside both its idle and
// absolute expiry, which is what the superadmin console counts as one signed-in device.
func (r *Repo) SellerDevices(ctx context.Context, sellerID string) ([]SellerDevice, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		select s.session_id, `+deviceAgg+`,
		       u.email,
		       coalesce(u.display_name, ''),
		       u.role,
		       coalesce(u.sub_role, ''),
		       min(s.created_at) as signed_in_at,
		       max(coalesce(s.last_seen_at, s.created_at)) as last_seen_at,
		       max(s.absolute_expires_at) as expires_at
		  from admins.portal_sessions s
		  join admins.portal_users u on u.user_id = s.user_id
		 where u.seller_id = $1
		   and u.deleted_at is null
		   `+liveSessionWhere+`
		 group by s.session_id, u.email, u.display_name, u.role, u.sub_role
		 order by max(coalesce(s.last_seen_at, s.created_at)) desc`, sellerID)
	if err != nil {
		return nil, err
	}
	return deviceRows(rows)
}

// AdminUserDevices lists a portal user's (any admin tier's) live sign-ins, one row per session
// family, most recent activity first — the Team & Access devices sheet's source.
func (r *Repo) AdminUserDevices(ctx context.Context, userID string) ([]SellerDevice, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		select s.session_id, `+deviceAgg+`,
		       u.email,
		       coalesce(u.display_name, ''),
		       u.role,
		       coalesce(u.sub_role, ''),
		       min(s.created_at) as signed_in_at,
		       max(coalesce(s.last_seen_at, s.created_at)) as last_seen_at,
		       max(s.absolute_expires_at) as expires_at
		  from admins.portal_sessions s
		  join admins.portal_users u on u.user_id = s.user_id
		 where u.user_id = $1
		   and u.deleted_at is null
		   `+liveSessionWhere+`
		 group by s.session_id, u.email, u.display_name, u.role, u.sub_role
		 order by max(coalesce(s.last_seen_at, s.created_at)) desc`, userID)
	if err != nil {
		return nil, err
	}
	return deviceRows(rows)
}

// RevokeDeviceSession signs out one live device of one seller: the session row is matched against
// the seller's (non-deleted) portal users, so a caller cannot revoke an unrelated user's session by
// guessing session ids. ok=false when no active row matched.
func (r *Repo) RevokeDeviceSession(ctx context.Context, sellerID, sessionID string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(ctx, `
		update admins.portal_sessions s set revoked_at = now()
		 where s.session_id = $2 and s.revoked_at is null
		   and exists (select 1 from admins.portal_users u
		                where u.user_id = s.user_id and u.seller_id = $1 and u.deleted_at is null)`,
		sellerID, sessionID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// SessionByTokenHash looks a refresh row up by the SHA-256 hash of the raw token.
func (r *Repo) SessionByTokenHash(ctx context.Context, hash string) (Session, bool, error) {
	if err := r.ready(); err != nil {
		return Session{}, false, err
	}
	var s Session
	var rotated *string
	err := r.pool.QueryRow(ctx, `
		select session_id, user_id, token_hash, expires_at, used_at, revoked_at,
		       absolute_expires_at, last_seen_at, reuse_grace_until, ua_hash, rotated_to_hash
		  from admins.portal_sessions
		 where token_hash = $1`, hash).
		Scan(&s.SessionID, &s.UserID, &s.TokenHash, &s.ExpiresAt, &s.UsedAt, &s.RevokedAt,
			&s.AbsoluteExpiresAt, &s.LastSeenAt, &s.ReuseGraceUntil, &s.UAHash, &rotated)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Session{}, false, nil
		}
		return Session{}, false, err
	}
	if rotated != nil {
		s.RotatedToHash = *rotated
	}
	return s, true, nil
}

// ConsumeSession atomically rotates a refresh token: marks the presented row used, opens its reuse
// grace window and points it at the child token in one UPDATE — no other rotation can interleave.
// false means the token was already used/revoked (or the family already lapsed idle/absolute) —
// the caller re-reads the row and applies the corresponding verdict. The refreshing device's
// telemetry is stamped on the row so the devices board shows the latest sign-in surface (0237).
func (r *Repo) ConsumeSession(ctx context.Context, hash, rotatedToHash string, graceUntil time.Time, ipHash, uaHash string, device Device) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(ctx, `
		update admins.portal_sessions
		   set used_at = now(),
		       reuse_grace_until = $2,
		       rotated_to_hash = $3,
		       last_seen_at = now(),
		       ip_hash = $4,
		       ua_hash = $5,
		       client_kind = $6,
		       device_model = $7,
		       os_info = $8,
		       browser_or_app = $9,
		       device_fingerprint = $10,
		       ip_masked = $11
		 where token_hash = $1
		   and used_at is null and revoked_at is null
		   and expires_at > now() and absolute_expires_at > now()`,
		hash, graceUntil, rotatedToHash, ipHash, uaHash,
		device.ClientKind, device.DeviceModel, device.OSInfo, device.BrowserOrApp,
		device.Fingerprint, device.IPMasked)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// GracePoint re-points an already-used (but still within grace) token at a newly minted child. It
// is guarded by reuse_grace_until > now() so a grace window that lapsed between verdict and write
// cannot be resurrected. false → treat as theft. The refreshing device's telemetry is stamped so
// the devices board reflects the surface the rotation actually happened on (0237).
func (r *Repo) GracePoint(ctx context.Context, hash, rotatedToHash, ipHash, uaHash string, device Device) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(ctx, `
		update admins.portal_sessions
		   set rotated_to_hash = $2,
		       last_seen_at = now(),
		       ip_hash = $3,
		       ua_hash = $4,
		       client_kind = $5,
		       device_model = $6,
		       os_info = $7,
		       browser_or_app = $8,
		       device_fingerprint = $9,
		       ip_masked = $10
		 where token_hash = $1
		   and used_at is not null and revoked_at is null
		   and reuse_grace_until > now()`,
		hash, rotatedToHash, ipHash, uaHash,
		device.ClientKind, device.DeviceModel, device.OSInfo, device.BrowserOrApp,
		device.Fingerprint, device.IPMasked)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// RevokeSession revokes a single rotation row — used for an idle-timeout (the family survives, so
// a seller's other devices stay signed in).
func (r *Repo) RevokeSession(ctx context.Context, hash string) error {
	if err := r.ready(); err != nil {
		return err
	}
	_, err := r.pool.Exec(ctx, `
		update admins.portal_sessions set revoked_at = now()
		 where token_hash = $1 and revoked_at is null`, hash)
	return err
}

// RevokeFamily revokes every rotation row in one refresh family.
func (r *Repo) RevokeFamily(ctx context.Context, sessionID string) error {
	if err := r.ready(); err != nil {
		return err
	}
	_, err := r.pool.Exec(ctx, `
		update admins.portal_sessions set revoked_at = now()
		 where session_id = $1 and revoked_at is null`, sessionID)
	return err
}

// RevokeUserSessions revokes every refresh session for a user (password change / incident).
func (r *Repo) RevokeUserSessions(ctx context.Context, userID string) error {
	if err := r.ready(); err != nil {
		return err
	}
	_, err := r.pool.Exec(ctx, `
		update admins.portal_sessions set revoked_at = now()
		 where user_id = $1 and revoked_at is null`, userID)
	return err
}

// RevokeDeviceSessionByUser revokes one live device of one portal user by user id — the Team &
// Access remote sign-out. The session row is matched against that user, so a caller cannot revoke
// an unrelated user's session by guessing session ids. ok=false when no active row matched.
func (r *Repo) RevokeDeviceSessionByUser(ctx context.Context, userID, sessionID string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(ctx, `
		update admins.portal_sessions s set revoked_at = now()
		 where s.session_id = $2 and s.revoked_at is null
		   and exists (select 1 from admins.portal_users u
		                where u.user_id = s.user_id and u.user_id = $1 and u.deleted_at is null)`,
		userID, sessionID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() >= 1, nil
}
