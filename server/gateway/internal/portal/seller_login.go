package portal

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"strings"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
)

// loginTakenReason is the verdict of an email that already belongs to another portal login. It names
// no PII (it is persisted as sellers.sellers.login_block_reason and shown on the board) and the
// alternate-email retry, or the superadmin override, is the fix.
const loginTakenReason = "contact email already has a portal login"

// shellRetiredReason is persisted on the EMPTY account shell a re-linked login used to point at: the
// shell owns no shop, so it is retired as REJECTED (superseded) and can never be scoped to again.
const shellRetiredReason = "superseded — its login now signs in to the approved shop"

// SellerLoginProvisioner creates the scoped SELLER portal credential the seller app signs in with
// once an application is approved. It is deliberately idempotent: re-approving a seller (or a
// concurrent approval) reuses the existing login instead of minting a second credential, so a
// seller is never locked out by a rotation they did not ask for.
type SellerLoginProvisioner struct {
	repo   *Repo
	hasher *Hasher
}

// NewSellerLoginProvisioner builds the provisioner around the shared portal repo + Argon2id hasher.
func NewSellerLoginProvisioner(repo *Repo, hasher *Hasher) *SellerLoginProvisioner {
	return &SellerLoginProvisioner{repo: repo, hasher: hasher}
}

// loginCollision is what a live credential that already owns the requested email means for the
// target seller.
type loginCollision int

const (
	// collisionCreate means no live login owns the address: mint a fresh credential.
	collisionCreate loginCollision = iota
	// collisionReuse means the row already is this seller's login: reuse it untouched.
	collisionReuse
	// collisionSkip means the address can never be used here: refuse and change nothing.
	collisionSkip
	// collisionOverride means a force override may reassign that login to this seller.
	collisionOverride
)

// collisionVerdict decides that outcome, so every branch is provable without a database. An admin
// account and a seller staff (sub-user) login are refused even with forceOverride — a seller may
// never overwrite an admin sign-in, nor take over a staff credential — and only another seller's
// owner login is both reportable (its seller/user ids) and overridable.
func collisionVerdict(existing PortalUser, sellerID string, forceOverride bool) (loginCollision, string) {
	switch {
	case existing.Role != auth.RoleSeller:
		return collisionSkip, "email belongs to an admin account — enter a different login email"
	case existing.SubRole != "":
		return collisionSkip, "email belongs to a seller staff login — enter a different login email"
	case existing.SellerID == sellerID:
		return collisionReuse, ""
	case !forceOverride:
		return collisionSkip, loginTakenReason
	default:
		return collisionOverride, ""
	}
}

// ProvisionSellerLogin returns the seller's login, creating it when absent. A missing/invalid
// contact email or an email already used by another account is reported as Skipped (the approval
// itself still succeeds); a real storage/hash failure is returned as an error. forceOverride
// reassigns and resets another seller's login that owns that address (the superadmin's one-click
// override), so a collided email is re-issueable instead of refused forever.
func (p *SellerLoginProvisioner) ProvisionSellerLogin(ctx context.Context, sellerID, email, displayName string, forceOverride bool) (contracts.SellerLogin, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	displayName = strings.TrimSpace(displayName)
	if sellerID == "" || !validEmail(email) {
		return contracts.SellerLogin{Skipped: true, Reason: "seller has no valid contact email"}, nil
	}

	// Idempotent reuse by seller first: a seller may have rotated their sign-in email since approval,
	// so matching on email alone could mint a second login on the old contact address. Reusing the
	// seller's existing login keeps "one approval → one credential" true across an email change.
	if existing, ok, err := p.repo.BySellerID(ctx, sellerID); err != nil {
		return contracts.SellerLogin{}, err
	} else if ok {
		return contracts.SellerLogin{UserID: existing.UserID, Email: existing.Email}, nil
	}

	// Idempotent reuse: the same seller + email already has a login.
	if existing, ok, err := p.repo.ByEmailLower(ctx, email); err != nil {
		return contracts.SellerLogin{}, err
	} else if ok {
		// An EMPTY account shell (0 shops) never blocks the approval: the login is re-linked to the
		// newly approved seller and the shell is retired, so the merchant signs straight into the
		// shop they were approved for instead of hitting a collision nobody can fix. An explicit
		// forceOverride keeps its own meaning (reassign AND reset the password).
		if !forceOverride && p.emptyShell(ctx, existing, sellerID) {
			return p.relink(ctx, existing, sellerID, displayName)
		}
		return p.resolveCollision(ctx, existing, sellerID, displayName, forceOverride)
	}

	return p.mint(ctx, sellerID, email, displayName)
}

// emptyShell reports whether the live login that already owns email points only at an EMPTY seller
// account — a shell that owns no shop (0 directory.stores rows). Approving the new seller then
// re-links that login instead of refusing it. A portal login that names no seller (an admin), a
// staff credential, this seller's own login and a seller with a shop are never an empty shell.
func (p *SellerLoginProvisioner) emptyShell(ctx context.Context, existing PortalUser, sellerID string) bool {
	if existing.Role != auth.RoleSeller || existing.SubRole != "" {
		return false
	}
	if existing.SellerID == "" || existing.SellerID == sellerID {
		return false
	}
	n, err := p.repo.StoreCount(ctx, existing.SellerID)
	return err == nil && n == 0
}

// CheckSellerLoginConflict reports the live login that already owns email, without minting,
// reassigning or resetting anything — the read-only half of ProvisionSellerLogin. An approval asks it
// BEFORE it commits the activation: activating a seller whose login can only be skipped leaves an ACTIVE
// account with nothing to sign in with, which is the stranded row 0209 records on the credentials
// board. Skipped=true means the address is taken; ExistingSellerID/ExistingUserID name the other
// seller's owner login (the one collision a superadmin can merge or transfer), and both stay empty for
// an admin or a staff login, which no seller may ever take over.
func (p *SellerLoginProvisioner) CheckSellerLoginConflict(ctx context.Context, sellerID, email string) (contracts.SellerLogin, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	if sellerID == "" || !validEmail(email) {
		return contracts.SellerLogin{}, nil
	}
	// A seller that already holds a login can never collide: ProvisionSellerLogin reuses that row
	// before it ever looks at the address (an email rotated since approval).
	if _, ok, err := p.repo.BySellerID(ctx, sellerID); err != nil {
		return contracts.SellerLogin{}, err
	} else if ok {
		return contracts.SellerLogin{}, nil
	}
	existing, ok, err := p.repo.ByEmailLower(ctx, email)
	if err != nil || !ok {
		return contracts.SellerLogin{}, err
	}
	// forceOverride is false on purpose: this answers what the approval would do on its own, and an
	// override is the caller's separate, deliberate decision.
	action, reason := collisionVerdict(existing, sellerID, false)
	if action != collisionSkip {
		return contracts.SellerLogin{}, nil
	}
	// An EMPTY account shell (0 shops) is not a conflict: the approval re-links that login to the
	// newly approved seller, so the activation may proceed and the merchant keeps their sign-in.
	if p.emptyShell(ctx, existing, sellerID) {
		return contracts.SellerLogin{}, nil
	}
	conflict := contracts.SellerLogin{Skipped: true, Reason: reason, Email: existing.Email}
	if existing.Role == auth.RoleSeller && existing.SubRole == "" {
		conflict.ExistingSellerID, conflict.ExistingUserID = existing.SellerID, existing.UserID
	}
	return conflict, nil
}

// resolveCollision handles the live login that already owns the address: reuse it when it is this
// seller's own, refuse when it can never be used here, otherwise report the other seller so the
// console can offer the override — and reassign + reset that login when the override was asked for.
func (p *SellerLoginProvisioner) resolveCollision(ctx context.Context, existing PortalUser, sellerID, displayName string, forceOverride bool) (contracts.SellerLogin, error) {
	action, reason := collisionVerdict(existing, sellerID, forceOverride)
	switch action {
	case collisionReuse:
		return contracts.SellerLogin{UserID: existing.UserID, Email: existing.Email}, nil
	case collisionSkip:
		login := contracts.SellerLogin{Skipped: true, Reason: reason}
		// Name the other seller's owner login only when the override can actually fix it, so the
		// console offers a one-click override for a seller collision and never for anything else.
		if existing.Role == auth.RoleSeller && existing.SubRole == "" {
			login.ExistingSellerID, login.ExistingUserID = existing.SellerID, existing.UserID
		}
		return login, nil
	}

	password, err := temporaryPassword()
	if err != nil {
		return contracts.SellerLogin{}, err
	}
	hash, err := p.hasher.Hash(password)
	if err != nil {
		return contracts.SellerLogin{}, err
	}
	// Seal the fresh temporary password so the superadmin console can show it again (0181); the
	// Argon2id hash stays the sign-in authority.
	sealed, err := p.hasher.Vault().Seal(password)
	if err != nil {
		return contracts.SellerLogin{}, err
	}
	if displayName == "" {
		displayName = existing.Email
	}
	ok, err := p.repo.ReassignSellerLogin(ctx, existing.UserID, sellerID, displayName, hash, sealed)
	if err != nil {
		return contracts.SellerLogin{}, err
	}
	if !ok {
		// The row was trashed or purged between the lookup and the write, so there is nothing to
		// reassign: report the ordinary refusal (the retry then mints a fresh login).
		return contracts.SellerLogin{
			Skipped: true, Reason: loginTakenReason,
			ExistingSellerID: existing.SellerID, ExistingUserID: existing.UserID,
		}, nil
	}
	return contracts.SellerLogin{
		UserID:                 existing.UserID,
		Email:                  existing.Email,
		TemporaryPassword:      password,
		Created:                true,
		ReassignedFromSellerID: existing.SellerID,
	}, nil
}

// relink hands the merchant's existing sign-in to the newly approved seller when the login only
// points at an EMPTY account shell (0 shops): the row is repointed WITHOUT resetting its password
// (the merchant keeps the sign-in they already have), and the shell is retired as REJECTED so no
// board or console page can scope to it. When the shell stopped qualifying meanwhile (a shop was
// added, or the row moved) the ordinary collision verdict decides, so an approval never terminates
// silently.
func (p *SellerLoginProvisioner) relink(ctx context.Context, existing PortalUser, sellerID, displayName string) (contracts.SellerLogin, error) {
	if displayName == "" {
		displayName = existing.DisplayName
	}
	if displayName == "" {
		displayName = existing.Email
	}
	ok, err := p.repo.RelinkSellerLogin(ctx, existing.UserID, sellerID, displayName)
	if err != nil {
		return contracts.SellerLogin{}, err
	}
	if !ok {
		return p.resolveCollision(ctx, existing, sellerID, displayName, false)
	}
	if _, rerr := p.repo.RetireShellSeller(ctx, existing.SellerID, shellRetiredReason); rerr != nil {
		return contracts.SellerLogin{}, rerr
	}
	return contracts.SellerLogin{
		UserID:               existing.UserID,
		Email:                existing.Email,
		RelinkedFromSellerID: existing.SellerID,
	}, nil
}

// mint provisions a brand-new seller login on a free address.
func (p *SellerLoginProvisioner) mint(ctx context.Context, sellerID, email, displayName string) (contracts.SellerLogin, error) {
	password, err := temporaryPassword()
	if err != nil {
		return contracts.SellerLogin{}, err
	}
	hash, err := p.hasher.Hash(password)
	if err != nil {
		return contracts.SellerLogin{}, err
	}
	id, err := randomHex(12)
	if err != nil {
		return contracts.SellerLogin{}, err
	}
	if displayName == "" {
		displayName = email
	}
	// Seal the minted temporary password so the superadmin console can show it again (0181); the
	// Argon2id hash stays the sign-in authority.
	sealed, err := p.hasher.Vault().Seal(password)
	if err != nil {
		return contracts.SellerLogin{}, err
	}
	user, err := p.repo.CreateUser(ctx, PortalUser{
		UserID:       "pu-" + id,
		Email:        email,
		DisplayName:  displayName,
		PasswordHash: hash,
		PasswordView: sealed,
		Role:         auth.RoleSeller,
		Active:       true,
		MustChange:   true,
		SellerID:     sellerID,
	})
	if err != nil {
		// A concurrent approval (or an override racing this mint) may have won the unique-email
		// race. Re-read before failing: the winning row is reused, reported or reassigned by the
		// same rules as a login that already existed.
		if errors.Is(err, ErrEmailTaken) {
			if existing, ok, rerr := p.repo.ByEmailLower(ctx, email); rerr == nil && ok {
				return p.resolveCollision(ctx, existing, sellerID, displayName, false)
			}
			return contracts.SellerLogin{Skipped: true, Reason: loginTakenReason}, nil
		}
		return contracts.SellerLogin{}, err
	}
	return contracts.SellerLogin{
		UserID:            user.UserID,
		Email:             user.Email,
		TemporaryPassword: password,
		Created:           true,
	}, nil
}

// temporaryPassword returns a random 36-character hex secret (144 bits) that always satisfies the
// portal password policy. It is hashed immediately and returned to the approving admin only once.
func temporaryPassword() (string, error) {
	b := make([]byte, 18)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}
