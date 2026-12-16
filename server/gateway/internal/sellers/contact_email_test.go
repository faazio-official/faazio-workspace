package sellers

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// TestProfileContactEmailCrossRoleGuard covers PATCH /sellers/{id} with a contactEmail: an admin may
// fix a seller's contact email, but only to an address no other role owns. The guard checks every
// live portal login, an active district-admin roster row (a pending invite has no login yet) and
// every other seller application in one transaction, answers the structured 409
// email_belongs_to_other_role, and keeps the seller's own portal login on the new address (clearing
// a collision-skipped login state) when a free address is saved.
func TestProfileContactEmailCrossRoleGuard(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)
	repo := New(pool)
	ctx := context.Background()

	const (
		oldEmail     = "contact-guard-seller@example.com"
		freeEmail    = "contact-guard-free@example.com"
		adminEmail   = "contact-guard-admin@example.com"
		adminName    = "Faizal Basha S"
		adminUserID  = "pu-contact-guard-admin"
		sellerLogin  = "pu-contact-guard-seller"
		rosterID     = "adm-contact-guard"
		rosterEmail  = "contact-guard-roster@example.com"
		otherEmail   = "contact-guard-other@example.com"
		otherPhone   = "9876500799"
	)

	// Two sellers, one admin login, one pending district-admin roster row.
	var secondSellerID string
	cleanup := func() {
		_, _ = pool.Exec(ctx, `delete from admins.portal_users where user_id = any($1::text[])`,
			[]string{adminUserID, sellerLogin})
		_, _ = pool.Exec(ctx, `delete from admins.district_admins where admin_id = $1`, rosterID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where lower(contact_email) = any($1::text[])`,
			[]string{oldEmail, freeEmail, otherEmail})
	}
	cleanup()
	t.Cleanup(cleanup)

	seller, err := repo.Create(ctx, "user-contact-guard", Seller{
		OwnerName: "Contact Guard", GSTIN: "29ABCDE1234F1ZW", PAN: "ABCDE1234F",
		BusinessAddress: "1 Test Road", ContactPhone: "+91 9876500701",
		ContactEmail: oldEmail, StateCode: "TN", DistrictCode: "TTC",
	})
	if err != nil {
		t.Fatalf("create seller: %v", err)
	}
	second, err := repo.Create(ctx, "user-contact-guard-2", Seller{
		OwnerName: "Other Seller", GSTIN: "29ABCDE1234F1ZW", PAN: "ABCDE1234F",
		BusinessAddress: "2 Test Road", ContactPhone: "+91 " + otherPhone,
		ContactEmail: otherEmail, StateCode: "TN", DistrictCode: "TTC",
	})
	if err != nil {
		t.Fatalf("create second seller: %v", err)
	}
	secondSellerID = second.SellerID

	// The seller's own login sits on the old address, and the old approval left the account
	// SKIPPED because that address collided at the time.
	if _, err := pool.Exec(ctx, `
		update sellers.sellers
		   set login_state = 'SKIPPED', login_block_reason = 'contact email already has a portal login'
		 where seller_id = $1`, seller.SellerID); err != nil {
		t.Fatalf("seed skipped login state: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into admins.portal_users
		  (user_id, email, display_name, password_hash, role, active, must_change, seller_id)
		values ($1, $2, 'Contact Guard', 'x', 'SELLER', true, true, $3)`,
		sellerLogin, oldEmail, seller.SellerID); err != nil {
		t.Fatalf("seed seller login: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into admins.portal_users
		  (user_id, email, display_name, password_hash, role, active, must_change)
		values ($1, $2, $3, 'x', 'SUPER_ADMIN', true, true)`,
		adminUserID, adminEmail, adminName); err != nil {
		t.Fatalf("seed super admin login: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into admins.district_admins (admin_id, name, email, phone, district_code, state_code, active)
		values ($1, 'Pending District Admin', $2, '9000000099', 'TTC', 'TN', true)`,
		rosterID, rosterEmail); err != nil {
		t.Fatalf("seed district roster: %v", err)
	}

	adminHeaders := map[string]string{"X-Dev-Role": "SUPER_ADMIN", "X-Dev-User": adminUserID}
	path := "/sellers/" + seller.SellerID

	// The seller themselves may not move their own sign-in address: admin-only.
	if rec := do(t, h, http.MethodPatch, path, `{"contactEmail":"`+oldEmail+`"}`,
		map[string]string{"X-Dev-Role": "SELLER", "X-Dev-Seller": seller.SellerID}); rec.Code != http.StatusForbidden {
		t.Fatalf("seller contactEmail edit status = %d, want 403; body=%s", rec.Code, rec.Body.String())
	}

	// An admin's login: 409 email_belongs_to_other_role naming the role, account and id.
	rec := do(t, h, http.MethodPatch, path, `{"contactEmail":"`+adminEmail+`"}`, adminHeaders)
	if rec.Code != http.StatusConflict {
		t.Fatalf("admin email conflict status = %d, want 409; body=%s", rec.Code, rec.Body.String())
	}
	var conflict struct {
		Code         string `json:"code"`
		Message      string `json:"message"`
		ConflictRole string `json:"conflictRole"`
		ConflictName string `json:"conflictName"`
		ConflictID   string `json:"conflictId"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &conflict); err != nil {
		t.Fatalf("decode conflict %s: %v", rec.Body.String(), err)
	}
	if conflict.Code != EmailBelongsToOtherRoleCode || conflict.ConflictRole != "SUPER_ADMIN" ||
		conflict.ConflictName != adminName || conflict.ConflictID != adminUserID {
		t.Fatalf("admin conflict = %+v body=%s", conflict, rec.Body.String())
	}

	// A pending district-admin roster row (no portal login yet) is a conflict too.
	rec = do(t, h, http.MethodPatch, path, `{"contactEmail":"`+rosterEmail+`"}`, adminHeaders)
	if rec.Code != http.StatusConflict {
		t.Fatalf("roster email conflict status = %d, want 409; body=%s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &conflict); err != nil {
		t.Fatalf("decode roster conflict %s: %v", rec.Body.String(), err)
	}
	if conflict.ConflictRole != "DISTRICT_ADMIN" || conflict.ConflictID != rosterID {
		t.Fatalf("roster conflict = %+v body=%s", conflict, rec.Body.String())
	}

	// Another seller's contact email is a conflict on that seller account.
	rec = do(t, h, http.MethodPatch, path, `{"contactEmail":"`+otherEmail+`"}`, adminHeaders)
	if rec.Code != http.StatusConflict {
		t.Fatalf("seller email conflict status = %d, want 409; body=%s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &conflict); err != nil {
		t.Fatalf("decode seller conflict %s: %v", rec.Body.String(), err)
	}
	if conflict.ConflictRole != "SELLER" || conflict.ConflictID != secondSellerID {
		t.Fatalf("seller conflict = %+v body=%s", conflict, rec.Body.String())
	}

	// Nothing above moved the stored address.
	var stored string
	if err := pool.QueryRow(ctx, `select coalesce(contact_email,'') from sellers.sellers where seller_id=$1`,
		seller.SellerID).Scan(&stored); err != nil {
		t.Fatalf("read contact email: %v", err)
	}
	if stored != oldEmail {
		t.Fatalf("contact email moved on a refused edit: %q", stored)
	}

	// A free address saves (200), the seller's own login follows it, and the collision-skipped
	// login state is cleared so provisioning can run again.
	rec = do(t, h, http.MethodPatch, path, `{"contactEmail":" `+freeEmail+` "}`, adminHeaders)
	if rec.Code != http.StatusOK {
		t.Fatalf("free email status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	var updated Seller
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode updated seller %s: %v", rec.Body.String(), err)
	}
	if updated.ContactEmail != freeEmail || updated.LoginState != LoginStatePendingApproval ||
		updated.LoginBlockReason != "" {
		t.Fatalf("updated seller = %+v", updated)
	}
	var loginEmail string
	if err := pool.QueryRow(ctx, `select email from admins.portal_users where user_id=$1`,
		sellerLogin).Scan(&loginEmail); err != nil {
		t.Fatalf("read seller login email: %v", err)
	}
	if loginEmail != freeEmail {
		t.Fatalf("seller login email = %q, want %q", loginEmail, freeEmail)
	}
	var adminStill string
	if err := pool.QueryRow(ctx, `select email from admins.portal_users where user_id=$1`,
		adminUserID).Scan(&adminStill); err != nil {
		t.Fatalf("read admin email: %v", err)
	}
	if adminStill != adminEmail {
		t.Fatalf("admin email changed to %q", adminStill)
	}
}
