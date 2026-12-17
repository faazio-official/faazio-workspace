package admins

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/jackc/pgx/v5"
)

// passwordHasher hashes a portal credential password (implemented by portal.Hasher — passed in from
// the composition root; admins never imports the sibling portal context, monolith-breakdown.md §2).
type passwordHasher interface {
	Hash(password string) (string, error)
	// Seal keeps the recoverable display copy the superadmin console can reveal (0181).
	Seal(password string) (string, error)
}

// ConflictError is a hard duplicate/identity block returned before any row is written. The role/id
// identify the existing identity (role like SUPER_ADMIN/SELLER/DISTRICT_ADMIN, id like pu-*/sel-*/adm-*)
// so the portal can name it without leaking anything sensitive.
type ConflictError struct {
	Code            string
	Message         string
	ConflictingRole string
	ConflictingID   string
}

func (e *ConflictError) Error() string { return e.Message }

// IsConflict reports whether the error is an identity/duplicate block (HTTP 409).
func IsConflict(err error) bool {
	var ce *ConflictError
	return errors.As(err, &ce)
}

// AsConflict unwraps a *ConflictError (nil when the error is not a conflict).
func AsConflict(err error) *ConflictError {
	var ce *ConflictError
	if errors.As(err, &ce) {
		return ce
	}
	return nil
}

// CreateParams is the per-create input the Provisioner verifies inside the tx. Callers normalise first.
type CreateParams struct {
	Name         string
	Email        string // trimmed + lowercased
	PhoneDigits  string // NormalisePhone output (exactly 10 digits)
	DistrictCode string // normalised + IsValidDistrict
	StateCode    string // parent state, derived from DistrictCode (or legacy state scope)
	IssueLogin   bool
	Password     string
	// InviteMode mints the DISTRICT_ADMIN login in a pending-invite state (single-use token, no
	// temporary password) instead of requiring Password. Implies IssueLogin.
	InviteMode bool
	// Per-vertical scope for the roster row (0130).
	MartAccess   bool
	FoodAccess   bool
	PharmaAccess bool
}

// CredentialDTO is the portal_users row emitted by a district-admin creation (never the hash/temp password).
type CredentialDTO struct {
	ID           string `json:"id"`
	Email        string `json:"email"`
	Name         string `json:"name"`
	Role         string `json:"role"`
	DistrictCode string `json:"districtCode,omitempty"`
	StateCode    string `json:"stateCode,omitempty"`
	Active       bool   `json:"active"`
	MustChange   bool   `json:"mustChange"`
	// InviteStatus is "pending" for an invite-mode login, "active" once accepted (0131).
	InviteStatus    string `json:"inviteStatus,omitempty"`
	InviteExpiresAt string `json:"inviteExpiresAt,omitempty"`
	LastLoginAt     string `json:"lastLoginAt,omitempty"`
	CreatedAt       string `json:"createdAt,omitempty"`
}

// CreateResult carries the roster row and, when a login was issued, the credential row. Warnings
// are non-blocking soft notices (never 40x): a shared phone that already belongs to another seller
// or roster row is allowed by policy, so the superadmin can still create and confirm the owner.
// InviteToken is set only for an invite-mode create (returned once, never persisted).
type CreateResult struct {
	Admin           DistrictAdmin
	Credential      CredentialDTO
	LoginIssued     bool
	InviteToken     string
	InviteExpiresAt string
	Warnings        []string
}

// Provisioner owns the unified district-admin creator: the roster + (optionally) the DISTRICT_ADMIN portal
// login are written in ONE tx, and identity collisions are hard-blocked before anything is inserted.
// It is the single writer for the admins context's identity rows (db-schema.md §12.19).
type Provisioner struct {
	pool   *db.Pool
	hasher passwordHasher
}

// NewProvisioner builds a provisioner. hasher is the shared portal.Hasher (empty pepper allowed for
// dev only); a nil hasher makes login issuance impossible (roster-only creation still works).
func NewProvisioner(pool *db.Pool, hasher passwordHasher) *Provisioner {
	return &Provisioner{pool: pool, hasher: hasher}
}

// Create writes a roster row and, when IssueLogin is true, its DISTRICT_ADMIN portal login in one tx.
// A password-mode login is single-use (must_change locked true). InviteMode instead mints a pending
// invite with a one-time token and no temporary password. Conflicts return a *ConflictError.
func (p *Provisioner) Create(ctx context.Context, in CreateParams) (CreateResult, error) {
	if p.pool == nil {
		return CreateResult{}, errors.New("admins: database not configured")
	}
	if in.InviteMode {
		in.IssueLogin = true
	}
	if in.IssueLogin && p.hasher == nil {
		return CreateResult{}, errors.New("admins: cannot issue a login without a password hasher")
	}

	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return CreateResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	conflict, err := checkCollisions(ctx, tx, in)
	if err != nil {
		return CreateResult{}, err
	}
	if conflict != nil {
		return CreateResult{}, conflict
	}
	warnings, err := phoneWarnings(ctx, tx, in)
	if err != nil {
		return CreateResult{}, err
	}

	admin := DistrictAdmin{
		AdminID: "adm-" + shortID(), Name: in.Name, Email: in.Email, Phone: in.PhoneDigits,
		DistrictCode: in.DistrictCode, StateCode: in.StateCode,
		MartAccess: in.MartAccess, FoodAccess: in.FoodAccess, PharmaAccess: in.PharmaAccess,
	}
	var createdAt, lastActive time.Time
	if err := tx.QueryRow(ctx, `
		insert into admins.district_admins
		  (admin_id, name, email, phone, district_code, state_code, active,
		   mart_access, food_access, pharma_access)
		values ($1,$2,$3,$4,$5,$6,true,$7,$8,$9)
		returning active, created_at, last_active_at`,
		admin.AdminID, admin.Name, admin.Email, admin.Phone, nullIfEmpty(admin.DistrictCode), nullIfEmpty(admin.StateCode),
		admin.MartAccess, admin.FoodAccess, admin.PharmaAccess).
		Scan(&admin.Active, &createdAt, &lastActive); err != nil {
		if conflict := rosterConstraintConflict(ctx, tx, in, err); conflict != nil {
			return CreateResult{}, conflict
		}
		return CreateResult{}, err
	}
	admin.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	admin.LastActiveAt = lastActive.UTC().Format(time.RFC3339)
	res := CreateResult{Admin: admin, Warnings: warnings}

	if !in.IssueLogin {
		if err := tx.Commit(ctx); err != nil {
			return CreateResult{}, err
		}
		return res, nil
	}

	var loginParams loginInsert
	if in.InviteMode {
		raw, hash, err := newInviteToken()
		if err != nil {
			return CreateResult{}, err
		}
		// The pending login has no usable password: hash a throwaway random secret nobody knows, so
		// it cannot authenticate until the invite is accepted (which sets a real password).
		placeholder, err := randomHex(24)
		if err != nil {
			return CreateResult{}, err
		}
		placeholderHash, err := p.hasher.Hash(placeholder)
		if err != nil {
			return CreateResult{}, fmt.Errorf("admins: password hash: %w", err)
		}
		expiresAt := time.Now().Add(InviteTTL)
		loginParams = loginInsert{
			Hash: placeholderHash, InviteTokenHash: hash, InviteExpiresAt: &expiresAt, PendingInvite: true,
		}
		res.InviteToken = raw
		res.InviteExpiresAt = expiresAt.UTC().Format(time.RFC3339)
	} else {
		// Hash binds the login. A hash failure happens BEFORE the portal_users insert, so the roster
		// row created above rolls back with the tx — no orphan roster.
		hash, err := p.hasher.Hash(in.Password)
		if err != nil {
			return CreateResult{}, fmt.Errorf("admins: password hash: %w", err)
		}
		// Sealed display copy for the superadmin console's View action (0181).
		view, err := p.hasher.Seal(in.Password)
		if err != nil {
			return CreateResult{}, fmt.Errorf("admins: seal password: %w", err)
		}
		loginParams = loginInsert{Hash: hash, View: view}
	}
	cred, err := insertDistrictAdminLogin(ctx, tx, in, loginParams)
	if err != nil {
		// Race: a portal login for this email appeared between the gate and the insert. The roster row
		// in this tx rolls back; surface the real blocking identity.
		if conflict, cErr := checkCollisions(ctx, tx, in); cErr == nil && conflict != nil {
			return CreateResult{}, conflict
		}
		return CreateResult{}, err
	}
	res.Credential = cred
	res.LoginIssued = true

	if err := tx.Commit(ctx); err != nil {
		return CreateResult{}, err
	}
	return res, nil
}

func scopeLabel(districtCode string) string {
	if districtCode == "" {
		return "a legacy state scope"
	}
	return districtCode
}

// checkCollisions returns the FIRST blocking identity (email only — one person, one role): a
// portal_users email across any role → SUPER_ADMIN/SELLER/DISTRICT_ADMIN block; a roster email reuse →
// block. Phone is NOT here: a shared phone is a soft warning (phoneWarnings), never a 409, because
// a single phone can legitimately cover several people (team/SME lines). Runs inside the create tx
// so a concurrent insert cannot race it; the 0036 unique indexes are the frontier backstop.
func checkCollisions(ctx context.Context, tx pgx.Tx, in CreateParams) (*ConflictError, error) {
	var id, role, sellerID, districtCode string
	err := tx.QueryRow(ctx, `
		select user_id, role, coalesce(seller_id,''), coalesce(district_code,'')
		  from admins.portal_users
		 where lower(email) = lower($1) and deleted_at is null
		 limit 1`, in.Email).Scan(&id, &role, &sellerID, &districtCode)
	switch {
	case err == nil:
		switch role {
		case "SUPER_ADMIN":
			return &ConflictError{Code: "email_used_by_super_admin", Message: "this email already belongs to an active SUPER_ADMIN login", ConflictingRole: role, ConflictingID: id}, nil
		case "SELLER":
			return &ConflictError{Code: "email_used_by_seller", Message: "this email already belongs to seller " + sellerID, ConflictingRole: role, ConflictingID: sellerID}, nil
		default:
			return &ConflictError{Code: "email_has_district_login", Message: "this email already has a DISTRICT_ADMIN login for " + scopeLabel(districtCode), ConflictingRole: role, ConflictingID: id}, nil
		}
	case !errors.Is(err, pgx.ErrNoRows):
		return nil, err
	}

	err = tx.QueryRow(ctx, `
		select admin_id, coalesce(district_code,'') from admins.district_admins
		 where lower(email) = lower($1)
		 limit 1`, in.Email).Scan(&id, &districtCode)
	switch {
	case err == nil:
		return &ConflictError{Code: "email_has_district_roster", Message: "this email already has a DISTRICT_ADMIN roster for " + scopeLabel(districtCode), ConflictingRole: "DISTRICT_ADMIN", ConflictingID: id}, nil
	case !errors.Is(err, pgx.ErrNoRows):
		return nil, err
	}
	return nil, nil
}

// phoneWarnings returns soft, non-blocking notices when the incoming phone already belongs to a
// seller or to another roster row. Never blocks — policy decision (shared/SME phones). A fresh
// phone yields no warnings.
func phoneWarnings(ctx context.Context, tx pgx.Tx, in CreateParams) ([]string, error) {
	out := []string{}
	// sellers.sellers.phone may carry +91/91/0 prefixes (legacy seed) while the roster stores the bare
	// 10 digits — normalise the seller side to digits + strip leading 091/91/0 before comparing.
	var sellerID string
	err := tx.QueryRow(ctx, `
		select seller_id from sellers.sellers
		 where phone <> '' and phone is not null
		   and regexp_replace(regexp_replace(regexp_replace(regexp_replace(phone, '\D', '', 'g'), '^091', ''), '^91', ''), '^0', '') = $1
		 limit 1`, in.PhoneDigits).Scan(&sellerID)
	switch {
	case err == nil:
		out = append(out, "phone already belongs to seller "+sellerID)
	case !errors.Is(err, pgx.ErrNoRows):
		return nil, err
	}

	var adminID, districtCode string
	err = tx.QueryRow(ctx, `
		select admin_id, coalesce(district_code,'') from admins.district_admins
		 where regexp_replace(phone, '\D', '', 'g') = $1
		 limit 1`, in.PhoneDigits).Scan(&adminID, &districtCode)
	switch {
	case err == nil:
		out = append(out, "phone already belongs to the DISTRICT_ADMIN roster for "+scopeLabel(districtCode))
	case !errors.Is(err, pgx.ErrNoRows):
		return nil, err
	}
	return out, nil
}

// rosterConstraintConflict re-derives a precise 409 when the roster insert hits a unique index (a
// concurrent writer slipped past the gate) — the 0036 unique constraints are the for-sure backstop.
func rosterConstraintConflict(ctx context.Context, tx pgx.Tx, in CreateParams, insertErr error) *ConflictError {
	if !isUniqueViolation(insertErr) {
		return nil
	}
	var adminID, stateCode string
	if err := tx.QueryRow(ctx, `
		select admin_id, coalesce(district_code,'') from admins.district_admins
		 where lower(email) = lower($1) or regexp_replace(phone, '\D', '', 'g') = $2
		 limit 1`, in.Email, in.PhoneDigits).Scan(&adminID, &stateCode); err == nil {
		return &ConflictError{Code: "email_has_district_roster", Message: "this email/phone already has a DISTRICT_ADMIN roster for " + stateCode, ConflictingRole: "DISTRICT_ADMIN", ConflictingID: adminID}
	}
	return &ConflictError{Code: "duplicate_identity", Message: "this identity already has a DISTRICT_ADMIN roster", ConflictingRole: "DISTRICT_ADMIN", ConflictingID: ""}
}

func isUniqueViolation(err error) bool {
	var pgErr interface{ SQLState() string }
	return errors.As(err, &pgErr) && pgErr.SQLState() == "23505"
}

// loginInsert carries the columns insertDistrictAdminLogin varies between password mode and invite
// mode. PendingInvite mints the row in invite_status='pending' with a hashed one-time token.
type loginInsert struct {
	Hash            string
	View            string
	InviteTokenHash string
	InviteExpiresAt *time.Time
	PendingInvite   bool
}

// insertDistrictAdminLogin inserts the DISTRICT_ADMIN portal credential. Password mode locks
// must_change true (the temporary password is single-use by design; 0034 keeps SUPER_ADMIN exempt).
// Invite mode instead stores invite_status='pending', a hashed one-time token and its expiry, with a
// throwaway password hash so the row cannot authenticate until the invite is accepted.
func insertDistrictAdminLogin(ctx context.Context, tx pgx.Tx, in CreateParams, li loginInsert) (CredentialDTO, error) {
	userID, err := randomHex(12)
	if err != nil {
		return CredentialDTO{}, err
	}
	userID = "pu-" + userID
	var c CredentialDTO
	var createdAt time.Time
	var inviteStatus string
	err = tx.QueryRow(ctx, `
		insert into admins.portal_users
		  (user_id, email, display_name, password_hash, password_view, role, active, must_change, district_code, state_code,
		   invite_status, invite_token_hash, invite_expires_at)
		values ($1,$2,$3,$4,nullif($5,''),'DISTRICT_ADMIN',true,true,$6,$7,$8,$9,$10)
		returning user_id, email, display_name, role, active, must_change, invite_status, created_at`,
		userID, in.Email, in.Name, li.Hash, li.View, nullIfEmpty(in.DistrictCode), nullIfEmpty(in.StateCode),
		inviteStatusValue(li.PendingInvite), nullableString(li.InviteTokenHash), li.InviteExpiresAt).
		Scan(&c.ID, &c.Email, &c.Name, &c.Role, &c.Active, &c.MustChange, &inviteStatus, &createdAt)
	if err != nil {
		return CredentialDTO{}, err
	}
	c.DistrictCode = in.DistrictCode
	c.StateCode = in.StateCode
	c.InviteStatus = inviteStatus
	if li.InviteExpiresAt != nil {
		c.InviteExpiresAt = li.InviteExpiresAt.UTC().Format(time.RFC3339)
	}
	c.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	return c, nil
}

func inviteStatusValue(pending bool) string {
	if pending {
		return "pending"
	}
	return "active"
}

func nullableString(v string) any {
	if v == "" {
		return nil
	}
	return v
}

// SetActive flips the roster flag and mirrors it onto the linked DISTRICT_ADMIN portal login (matched by
// lower(email)); deactivating also revokes its refresh sessions so a dead roster can never leave a
// live login. ok=false when the roster row is absent.
func (p *Provisioner) SetActive(ctx context.Context, adminID string, active bool) (DistrictAdmin, bool, error) {
	if p.pool == nil {
		return DistrictAdmin{}, false, errors.New("admins: database not configured")
	}
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return DistrictAdmin{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var a DistrictAdmin
	var createdAt, lastActive time.Time
	err = tx.QueryRow(ctx, `
		update admins.district_admins set active = $2
		 where admin_id = $1
		 returning admin_id, name, email, phone, coalesce(district_code,''), coalesce(state_code,''), active,
		           mart_access, food_access, pharma_access, created_at, last_active_at`,
		adminID, active).
		Scan(&a.AdminID, &a.Name, &a.Email, &a.Phone, &a.DistrictCode, &a.StateCode, &a.Active,
			&a.MartAccess, &a.FoodAccess, &a.PharmaAccess, &createdAt, &lastActive)
	if errors.Is(err, pgx.ErrNoRows) {
		return DistrictAdmin{}, false, nil
	}
	if err != nil {
		return DistrictAdmin{}, false, err
	}
	a.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	a.LastActiveAt = lastActive.UTC().Format(time.RFC3339)

	if _, err := tx.Exec(ctx, `
		update admins.portal_users
		   set active = $2, updated_at = now()
		 where lower(email) = lower($1) and role = 'DISTRICT_ADMIN' and deleted_at is null`, a.Email, active); err != nil {
		return DistrictAdmin{}, false, err
	}
	if !active {
		if _, err := tx.Exec(ctx, `
			update admins.portal_sessions set revoked_at = now()
			 where revoked_at is null
			   and user_id in (
			     select user_id from admins.portal_users
			      where lower(email) = lower($1) and role = 'DISTRICT_ADMIN' and deleted_at is null)`, a.Email); err != nil {
			return DistrictAdmin{}, false, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return DistrictAdmin{}, false, err
	}
	return a, true, nil
}

// ValidationError is a 400-class input error from a roster edit (bad name/email/phone/district).
type ValidationError struct {
	Code    string
	Message string
}

func (e *ValidationError) Error() string { return e.Message }

// UpdateIdentityParams carries the optional profile fields a super admin may change on a roster row.
// A nil field means "leave unchanged". Phone is raw and is normalised inside the tx.
type UpdateIdentityParams struct {
	Name         *string
	Email        *string
	Phone        *string
	DistrictCode *string
	// Active, when set, is applied in the same transaction as the identity edit so a PUT carrying both
	// can never commit a half-applied change.
	Active *bool
	// Per-vertical scope edits (0130). Nil leaves the current value unchanged.
	MartAccess   *bool
	FoodAccess   *bool
	PharmaAccess *bool
}

// UpdateIdentity edits a district-admin roster row (name/email/phone/district) and keeps the linked
// DISTRICT_ADMIN portal login in sync (email + display name) so the roster↔login link — which
// deactivation keys on lower(email) — never breaks. It backs PUT /district-admins/{id} when the body
// carries profile fields. Identity collisions return a *ConflictError; bad input a *ValidationError.
func (p *Provisioner) UpdateIdentity(ctx context.Context, adminID string, in UpdateIdentityParams) (DistrictAdmin, bool, error) {
	if p.pool == nil {
		return DistrictAdmin{}, false, errors.New("admins: database not configured")
	}
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return DistrictAdmin{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var cur DistrictAdmin
	var createdAt, lastActive time.Time
	err = tx.QueryRow(ctx, `
		select admin_id, name, email, phone, coalesce(district_code,''), coalesce(state_code,''), active,
		       mart_access, food_access, pharma_access, created_at, last_active_at
		  from admins.district_admins where admin_id = $1 for update`, adminID).
		Scan(&cur.AdminID, &cur.Name, &cur.Email, &cur.Phone, &cur.DistrictCode, &cur.StateCode, &cur.Active,
			&cur.MartAccess, &cur.FoodAccess, &cur.PharmaAccess, &createdAt, &lastActive)
	if errors.Is(err, pgx.ErrNoRows) {
		return DistrictAdmin{}, false, nil
	}
	if err != nil {
		return DistrictAdmin{}, false, err
	}

	name := cur.Name
	if in.Name != nil {
		name = strings.TrimSpace(*in.Name)
		if len(name) < 3 || len(name) > 120 {
			return DistrictAdmin{}, false, &ValidationError{Code: "bad_request", Message: "a name of at least 3 characters is required"}
		}
	}
	email := cur.Email
	if in.Email != nil {
		email = strings.ToLower(strings.TrimSpace(*in.Email))
		if !validEmail(email) {
			return DistrictAdmin{}, false, &ValidationError{Code: "bad_request", Message: "a valid email is required"}
		}
	}
	phone := cur.Phone
	if in.Phone != nil {
		digits, ok := NormalisePhone(*in.Phone)
		if !ok {
			return DistrictAdmin{}, false, &ValidationError{Code: "invalid_phone", Message: "phone must be a 10-digit Indian mobile number"}
		}
		phone = digits
	}
	districtCode, stateCode := cur.DistrictCode, cur.StateCode
	if in.DistrictCode != nil {
		districtCode = NormaliseDistrictCode(*in.DistrictCode)
		if districtCode == "" || !IsValidDistrict(districtCode) {
			return DistrictAdmin{}, false, &ValidationError{Code: "unknown_district", Message: "unknown district code"}
		}
		stateCode = StateForDistrict(districtCode)
	}
	active := cur.Active
	if in.Active != nil {
		active = *in.Active
	}
	martAccess, foodAccess, pharmaAccess := cur.MartAccess, cur.FoodAccess, cur.PharmaAccess
	if in.MartAccess != nil {
		martAccess = *in.MartAccess
	}
	if in.FoodAccess != nil {
		foodAccess = *in.FoodAccess
	}
	if in.PharmaAccess != nil {
		pharmaAccess = *in.PharmaAccess
	}

	oldEmail := cur.Email
	if !strings.EqualFold(email, oldEmail) {
		conflict, err := identityEmailConflict(ctx, tx, adminID, oldEmail, email)
		if err != nil {
			return DistrictAdmin{}, false, err
		}
		if conflict != nil {
			return DistrictAdmin{}, false, conflict
		}
	}

	// Keep the linked portal login in sync with the roster identity (and active flag) so the
	// roster↔login link — which deactivation keys on lower(email) — never breaks.
	if _, err := tx.Exec(ctx, `
		update admins.portal_users
		   set email = $2, display_name = $3, active = $4, updated_at = now()
		 where lower(email) = lower($1) and role = 'DISTRICT_ADMIN' and deleted_at is null`, oldEmail, email, name, active); err != nil {
		return DistrictAdmin{}, false, err
	}
	if !active {
		if _, err := tx.Exec(ctx, `
			update admins.portal_sessions set revoked_at = now()
			 where revoked_at is null
			   and user_id in (
			     select user_id from admins.portal_users
			      where lower(email) = lower($1) and role = 'DISTRICT_ADMIN' and deleted_at is null)`, email); err != nil {
			return DistrictAdmin{}, false, err
		}
	}

	var updated DistrictAdmin
	err = tx.QueryRow(ctx, `
		update admins.district_admins
		   set name = $2, email = $3, phone = $4, district_code = nullif($5,''), state_code = $6, active = $7,
		       mart_access = $8, food_access = $9, pharma_access = $10
		 where admin_id = $1
		 returning admin_id, name, email, phone, coalesce(district_code,''), coalesce(state_code,''), active,
		           mart_access, food_access, pharma_access, created_at, last_active_at`,
		adminID, name, email, phone, districtCode, stateCode, active, martAccess, foodAccess, pharmaAccess).
		Scan(&updated.AdminID, &updated.Name, &updated.Email, &updated.Phone, &updated.DistrictCode, &updated.StateCode, &updated.Active,
			&updated.MartAccess, &updated.FoodAccess, &updated.PharmaAccess, &createdAt, &lastActive)
	if err != nil {
		if isUniqueViolation(err) {
			return DistrictAdmin{}, false, &ConflictError{Code: "email_has_district_roster", Message: "this email already belongs to another roster row"}
		}
		return DistrictAdmin{}, false, err
	}
	updated.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	updated.LastActiveAt = lastActive.UTC().Format(time.RFC3339)
	if err := tx.Commit(ctx); err != nil {
		return DistrictAdmin{}, false, err
	}
	return updated, true, nil
}

// identityEmailConflict checks whether newEmail is already owned by a different identity (a portal
// login of any role, or another roster row). The admin's own login (matched by its current email) is
// not a conflict.
func identityEmailConflict(ctx context.Context, tx pgx.Tx, adminID, oldEmail, newEmail string) (*ConflictError, error) {
	var id, role, districtCode, email string
	err := tx.QueryRow(ctx, `
		select user_id, role, coalesce(district_code,''), email
		  from admins.portal_users where lower(email) = lower($1) and deleted_at is null limit 1`, newEmail).
		Scan(&id, &role, &districtCode, &email)
	switch {
	case err == nil:
		if !(strings.EqualFold(email, oldEmail) && role == "DISTRICT_ADMIN") {
			switch role {
			case "SUPER_ADMIN":
				return &ConflictError{Code: "email_used_by_super_admin", Message: "this email already belongs to an active SUPER_ADMIN login", ConflictingRole: role, ConflictingID: id}, nil
			case "SELLER":
				return &ConflictError{Code: "email_used_by_seller", Message: "this email already belongs to a seller login", ConflictingRole: role, ConflictingID: id}, nil
			default:
				return &ConflictError{Code: "email_has_district_login", Message: "this email already has a DISTRICT_ADMIN login for " + scopeLabel(districtCode), ConflictingRole: role, ConflictingID: id}, nil
			}
		}
	case !errors.Is(err, pgx.ErrNoRows):
		return nil, err
	}

	var rosterID, rosterDistrict string
	err = tx.QueryRow(ctx, `
		select admin_id, coalesce(district_code,'') from admins.district_admins
		 where lower(email) = lower($1) and admin_id <> $2 limit 1`, newEmail, adminID).
		Scan(&rosterID, &rosterDistrict)
	switch {
	case err == nil:
		return &ConflictError{Code: "email_has_district_roster", Message: "this email already has a DISTRICT_ADMIN roster for " + scopeLabel(rosterDistrict), ConflictingRole: "DISTRICT_ADMIN", ConflictingID: rosterID}, nil
	case !errors.Is(err, pgx.ErrNoRows):
		return nil, err
	}
	return nil, nil
}

// Delete removes the roster row and its linked DISTRICT_ADMIN portal login (sessions cascade) in one tx.
// Idempotent — an absent row is still a success (matches the legacy DELETE contract).
func (p *Provisioner) Delete(ctx context.Context, adminID string) error {
	if p.pool == nil {
		return errors.New("admins: database not configured")
	}
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var email string
	if err := tx.QueryRow(ctx, `select email from admins.district_admins where admin_id = $1`, adminID).Scan(&email); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if email != "" {
		if _, err := tx.Exec(ctx, `
			delete from admins.portal_users
			 where lower(email) = lower($1) and role = 'DISTRICT_ADMIN'`, email); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `delete from admins.district_admins where admin_id = $1`, adminID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// randomHex returns n random bytes hex-encoded (24 chars for the portal-user id, mirroring portal).
// shortID() in repo.go covers the adm-* ids; crypto/rand.Read is safe for concurrent use.
func randomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}
