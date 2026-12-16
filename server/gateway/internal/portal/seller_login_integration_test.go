package portal

import (
	"context"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// A force override hands an existing seller login to another seller and resets it: the row is
// repointed, its password replaced, its lockout and failure counter cleared and must_change forced,
// so a collided email is re-issued instead of refused. The previous owner is left with no login.
func TestProvisionSellerLoginForceOverrideReassigns(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	p := NewSellerLoginProvisioner(repo, NewHasher("test-pepper"))
	ctx := context.Background()
	const (
		fromSeller = "sel-override-test-a"
		toSeller   = "sel-override-test-b"
		email      = "override-reset-test@faazio.in"
		spareEmail = "override-reset-test-a@faazio.in"
	)

	// The rows are the test's own, so it seeds and removes them on any DB (local, compose, CI).
	cleanup := func() {
		if _, err := pool.Exec(ctx, `delete from admins.portal_users where lower(email) = any($1)`,
			[]string{email, spareEmail}); err != nil {
			t.Errorf("cleanup portal logins: %v", err)
		}
		if _, err := pool.Exec(ctx, `delete from directory.stores where seller_id = any($1)`,
			[]string{fromSeller, toSeller}); err != nil {
			t.Errorf("cleanup stores: %v", err)
		}
		if _, err := pool.Exec(ctx, `delete from sellers.sellers where seller_id = any($1)`,
			[]string{fromSeller, toSeller}); err != nil {
			t.Errorf("cleanup sellers: %v", err)
		}
	}
	cleanup()
	t.Cleanup(cleanup)

	for _, s := range []struct{ id, owner string }{
		{fromSeller, "Override Test A"},
		{toSeller, "Override Test B"},
	} {
		// business_name and category are gone (0150 / 0068): an account is its owner's name and the
		// shops it owns, so these three columns are the whole application identity.
		if _, err := pool.Exec(ctx, `
			insert into sellers.sellers (seller_id, owner_name, state_code)
			values ($1, $2, 'TN')`, s.id, s.owner); err != nil {
			t.Fatalf("seed seller %s: %v", s.id, err)
		}
	}
	// The holder owns a shop: a login pointing at a WORKING account is the collision the force
	// override resolves (an empty 0-store shell is re-linked automatically instead).
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, state_code, phone, approval_status)
		values ('store-override-test-a', 'MART', 'Override Test A Shop', $1, 'TN',
		        '+919876599001', 'ACTIVE')`, fromSeller); err != nil {
		t.Fatalf("seed holder shop: %v", err)
	}

	seeded, err := p.ProvisionSellerLogin(ctx, fromSeller, email, "Override Test A", false)
	if err != nil {
		t.Fatalf("seed login: %v", err)
	}
	if !seeded.Created || seeded.TemporaryPassword == "" || seeded.UserID == "" {
		t.Fatalf("seed login: want a fresh credential, got %+v", seeded)
	}

	// Without the override the collision is refused and names the seller + login that own it.
	refused, err := p.ProvisionSellerLogin(ctx, toSeller, email, "Override Test B", false)
	if err != nil {
		t.Fatalf("refusal: %v", err)
	}
	if !refused.Skipped || refused.Reason != loginTakenReason {
		t.Fatalf("refusal: want the %q skip, got %+v", loginTakenReason, refused)
	}
	if refused.ExistingSellerID != fromSeller || refused.ExistingUserID != seeded.UserID {
		t.Fatalf("refusal: want the existing login named, got %+v", refused)
	}

	// A stale lockout and failure counter must not survive the reset that follows.
	if _, err := pool.Exec(ctx, `
		update admins.portal_users
		   set failed_attempts = 4, locked_until = now() + interval '10 minutes'
		 where user_id = $1`, seeded.UserID); err != nil {
		t.Fatalf("seed lockout: %v", err)
	}

	override, err := p.ProvisionSellerLogin(ctx, toSeller, email, "Override Test B", true)
	if err != nil {
		t.Fatalf("override: %v", err)
	}
	if !override.Created || override.TemporaryPassword == "" {
		t.Fatalf("override: want a fresh temporary password, got %+v", override)
	}
	if override.UserID != seeded.UserID || override.Email != email {
		t.Fatalf("override: want the same row re-issued, got %+v", override)
	}
	if override.ReassignedFromSellerID != fromSeller {
		t.Fatalf("override: want reassignedFromSellerId %q, got %+v", fromSeller, override)
	}

	row, ok, err := repo.ByID(ctx, seeded.UserID)
	if err != nil || !ok {
		t.Fatalf("re-read login: ok=%v err=%v", ok, err)
	}
	if row.SellerID != toSeller || row.DisplayName != "Override Test B" {
		t.Fatalf("want the row repointed at %q, got %+v", toSeller, row)
	}
	if !row.Active || !row.MustChange || row.FailedAttempts != 0 || row.LockedUntil != nil {
		t.Fatalf("want active, must_change, attempts=0 and no lockout, got %+v", row)
	}
	// PasswordView is write-only on the row, so the resealed display copy is read back through the
	// repository and must open to the password the override just returned.
	sealed, found, err := repo.PasswordView(ctx, seeded.UserID)
	if err != nil || !found {
		t.Fatalf("want a resealed display copy: found=%v err=%v", found, err)
	}
	shown, err := NewVault("test-pepper").Open(sealed)
	if err != nil || shown != override.TemporaryPassword {
		t.Fatalf("want the display copy to be the new password, got %q (err %v)", shown, err)
	}

	// The previous owner has no login any more, so a re-provision mints a brand-new one for them.
	fresh, err := p.ProvisionSellerLogin(ctx, fromSeller, spareEmail, "Override Test A", false)
	if err != nil {
		t.Fatalf("previous owner re-provision: %v", err)
	}
	if !fresh.Created || fresh.UserID == seeded.UserID || fresh.Email != spareEmail {
		t.Fatalf("previous owner: want a new login, got %+v", fresh)
	}
}

// TestProvisionSellerLoginRelinksEmptyShellLogin pins the approval reconciliation for an EMPTY
// account shell: a live seller login that points only at a seller owning 0 directory.stores rows is
// re-linked to the newly approved seller instead of being refused as a collision. The merchant keeps
// the password they already have (no reset, no temporary password), the shell is retired as REJECTED
// with the skipped login verdict, and the read-only conflict check agrees — an empty shell is not a
// conflict, so the approval may commit.
func TestProvisionSellerLoginRelinksEmptyShellLogin(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	p := NewSellerLoginProvisioner(repo, NewHasher("test-pepper"))
	ctx := context.Background()
	const (
		shellSeller = "sel-shell-relink-test-a"
		newSeller   = "sel-shell-relink-test-b"
		email       = "shell-relink-test@faazio.in"
	)
	cleanup := func() {
		if _, err := pool.Exec(ctx, `delete from admins.portal_users where lower(email) = $1`, email); err != nil {
			t.Errorf("cleanup portal logins: %v", err)
		}
		if _, err := pool.Exec(ctx, `delete from directory.stores where seller_id = $1`, newSeller); err != nil {
			t.Errorf("cleanup stores: %v", err)
		}
		if _, err := pool.Exec(ctx, `delete from sellers.sellers where seller_id = any($1)`,
			[]string{shellSeller, newSeller}); err != nil {
			t.Errorf("cleanup sellers: %v", err)
		}
	}
	cleanup()
	t.Cleanup(cleanup)

	for _, s := range []struct{ id, owner, status string }{
		{shellSeller, "Shell Test A", "ACTIVE"},
		{newSeller, "Shell Test B", "PENDING_REVIEW"},
	} {
		if _, err := pool.Exec(ctx, `
			insert into sellers.sellers (seller_id, owner_name, state_code, status)
			values ($1, $2, 'TN', $3::seller_status)`, s.id, s.owner, s.status); err != nil {
			t.Fatalf("seed seller %s: %v", s.id, err)
		}
	}
	// The newly approved account owns a shop; the shell owns none — that is what makes it a shell.
	// The shop waits unapproved and offline (is_live is only legal on an ACTIVE shop, 0201).
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, state_code, phone, approval_status, is_live)
		values ('store-shell-relink-test-b', 'MART', 'Shell Test B Shop', $1, 'TN',
		        '+919876599011', 'PENDING_REVIEW', false)`, newSeller); err != nil {
		t.Fatalf("seed shop: %v", err)
	}

	seeded, err := p.ProvisionSellerLogin(ctx, shellSeller, email, "Shell Test A", false)
	if err != nil {
		t.Fatalf("seed login: %v", err)
	}
	if !seeded.Created || seeded.UserID == "" || seeded.TemporaryPassword == "" {
		t.Fatalf("seed login: want a fresh credential, got %+v", seeded)
	}

	// The read-only half agrees: an empty shell is not a conflict, so the approval may proceed.
	conflict, err := p.CheckSellerLoginConflict(ctx, newSeller, email)
	if err != nil {
		t.Fatalf("conflict check: %v", err)
	}
	if conflict.Skipped || conflict.ExistingSellerID != "" || conflict.ExistingUserID != "" {
		t.Fatalf("empty shell reported as a conflict: %+v", conflict)
	}

	relinked, err := p.ProvisionSellerLogin(ctx, newSeller, email, "Shell Test B", false)
	if err != nil {
		t.Fatalf("relink: %v", err)
	}
	if relinked.Skipped || relinked.Created || relinked.TemporaryPassword != "" {
		t.Fatalf("relink: want the existing login reused without a reset, got %+v", relinked)
	}
	if relinked.UserID != seeded.UserID || relinked.Email != email ||
		relinked.RelinkedFromSellerID != shellSeller {
		t.Fatalf("relink: want the same row moved from %q, got %+v", shellSeller, relinked)
	}

	row, ok, err := repo.ByID(ctx, seeded.UserID)
	if err != nil || !ok {
		t.Fatalf("re-read login: ok=%v err=%v", ok, err)
	}
	if row.SellerID != newSeller || row.DisplayName != "Shell Test B" {
		t.Fatalf("want the row repointed at %q, got %+v", newSeller, row)
	}
	if !row.Active || row.FailedAttempts != 0 || row.LockedUntil != nil {
		t.Fatalf("want active with no lockout, got %+v", row)
	}
	// The password is the one the merchant already had: the relink never resets it.
	sealed, found, err := repo.PasswordView(ctx, seeded.UserID)
	if err != nil || !found {
		t.Fatalf("want the display copy kept: found=%v err=%v", found, err)
	}
	shown, err := NewVault("test-pepper").Open(sealed)
	if err != nil || shown != seeded.TemporaryPassword {
		t.Fatalf("want the same password kept, got %q (err %v)", shown, err)
	}

	// The empty shell is retired as REJECTED and records the skipped login verdict.
	var shellStatus, shellLoginState string
	if err := pool.QueryRow(ctx, `
		select status::text, login_state from sellers.sellers where seller_id = $1`,
		shellSeller).Scan(&shellStatus, &shellLoginState); err != nil {
		t.Fatal(err)
	}
	if shellStatus != "REJECTED" || shellLoginState != "SKIPPED" {
		t.Fatalf("shell verdict = %q/%q, want REJECTED/SKIPPED", shellStatus, shellLoginState)
	}
	// The login is reachable from the approved seller only — never from the retired shell.
	if _, ok, err := repo.BySellerID(ctx, shellSeller); err != nil || ok {
		t.Fatalf("shell still owns a login: ok=%v err=%v", ok, err)
	}
	if owner, ok, err := repo.BySellerID(ctx, newSeller); err != nil || !ok || owner.UserID != seeded.UserID {
		t.Fatalf("approved seller login: ok=%v err=%v owner=%+v", ok, err, owner)
	}
}
