package sellers

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/faazio/server/gateway/internal/portal"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// provisionRouter wires the real login provisioner, which handlerRouter leaves out: the approval
// collision check and the merge rescue are both about the portal credential, so the router under test
// must own one.
func provisionRouter(t *testing.T, pool *pgxpool.Pool) http.Handler {
	t.Helper()
	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	NewHandler(New(pool), c, nil,
		portal.NewSellerLoginProvisioner(portal.New(pool), portal.NewHasher("test-pepper"))).
		WithPhotos(fakePhotos{}).Register(r)
	return r
}

// merchantBody is one application for a merchant identity: a FOOD shop with a valid licence (so an
// approval can publish it, 0207), its own shop phone (the public form validates one per shop) and one
// shop-front picture.
func merchantBody(phone, email, shop string) string {
	return `{"ownerName":"` + shop + ` Owner","stateCode":"TN","districtCode":"TTC",` +
		`"gstin":"29ABCDE1234F1ZW","pan":"ABCDE1234F","contactPhone":"` + phone + `",` +
		`"contactEmail":"` + email + `","otpVerified":true,"contractTier":"STANDARD",` +
		`"termsAccepted":true,"partnerAgreementAccepted":true,"ipLicenseGranted":true,` +
		`"bankName":"HDFC Bank","bankAccountNumber":"123456789012","bankIfsc":"HDFC0001234",` +
		`"bankBeneficiary":"` + shop + ` Owner","passbookFileKey":"kyc/gate/passbook.jpg",` +
		`"vendors":[{"name":"` + shop + `","app":"FOOD","categoryId":"` + catChickenRootID + `",` +
		`"platformFeePct":10,"phone":"` + phone + `",` +
		`"address":"12 Market Road","latitude":10.9,"longitude":79.8,` +
		`"fssaiNumber":"12345678901234","fssaiFileKey":"kyc/gate/fssai.jpg",` +
		`"fssaiAssetId":"asset_gate_fssai","shopPhotoIds":["img_testgate1"]}]}`
}

// createTestSellerBody posts one application for a merchant identity and returns the created row.
// `user` must be unique per merchant: a create with the caller's own account reads it back
// (GetByUserID), and an empty id would match the first account whose user_id is NULL — adding a
// shop to THAT merchant instead of filing a new application.
func createTestSellerBody(t *testing.T, h http.Handler, user, phone, body string) Seller {
	t.Helper()
	rec := do(t, h, http.MethodPost, "/sellers", body,
		map[string]string{"X-Dev-Phone": phone, "X-Dev-User": user})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create application = %d body=%s", rec.Code, rec.Body.String())
	}
	var created Seller
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode created seller %s: %v", rec.Body.String(), err)
	}
	return created
}

// approveAsDistrictAdmin activates one application the way the seller queue does.
func approveAsDistrictAdmin(t *testing.T, h http.Handler, sellerID string) (int, string) {
	t.Helper()
	rec := do(t, h, http.MethodPatch, "/sellers/"+sellerID+"/status", `{"status":"ACTIVE"}`,
		map[string]string{"X-Dev-Role": "DISTRICT_ADMIN", "X-Dev-District": "TTC", "X-Dev-State": "TN"})
	return rec.Code, rec.Body.String()
}

// cleanupMerchantAccounts removes everything a test merchant owns, portal logins included: a login
// minted on an address the account has since rotated away outlives its seller row otherwise.
func cleanupMerchantAccounts(t *testing.T, pool *pgxpool.Pool, emails ...string) {
	t.Helper()
	ctx := context.Background()
	run := func() {
		for _, email := range emails {
			_, _ = pool.Exec(ctx, `delete from admins.portal_users where lower(email) = lower($1)`, email)
			_, _ = pool.Exec(ctx, `delete from sellers.document_requests where seller_id in
				(select seller_id from sellers.sellers where lower(contact_email) = lower($1))`, email)
			_, _ = pool.Exec(ctx, `delete from directory.stores where seller_id in
				(select seller_id from sellers.sellers where lower(contact_email) = lower($1))`, email)
			_, _ = pool.Exec(ctx, `delete from sellers.sellers where lower(contact_email) = lower($1)`, email)
		}
	}
	run()
	t.Cleanup(run)
}

// TestApprovalRefusesLoginEmailCollision is the enterprise identity guard: an approval whose contact
// email already owns another seller's portal login must NOT activate the seller into a doomed SKIPPED
// login. The 409 names the account that holds the address, the seller stays in review, and the merge
// then moves the new shop onto that account so the merchant keeps the ONE sign-in they already have.
//
// The submission itself is refused on that email now (409 login_email_in_use), so the row this test
// approves is one filed BEFORE the address was taken — the shape an older gateway left behind: it
// is created on its own email and its contact_email is then pointed at the address that owns the
// holder's live login.
func TestApprovalRefusesLoginEmailCollision(t *testing.T) {
	pool := testenv.Pool(t)
	h := provisionRouter(t, pool)
	ctx := context.Background()
	const (
		sharedEmail    = "enterprise-shared@example.com"
		rotatedEmail   = "enterprise-rotated@example.com"
		applicantEmail = "enterprise-applicant@example.com"
		holderPhone    = "9876500301"
		applicantPhone = "9876500302"
	)
	cleanupMerchantAccounts(t, pool, sharedEmail, rotatedEmail, applicantEmail)

	holder := createTestSellerBody(t, h, "user-enterprise-holder", holderPhone,
		merchantBody(holderPhone, sharedEmail, "Enterprise Holder"))
	if code, body := approveAsDistrictAdmin(t, h, holder.SellerID); code != http.StatusOK {
		t.Fatalf("holder approval = %d body=%s", code, body)
	}
	// The holder rotates their contact email AFTER approval: the portal login keeps the approved
	// address, so the account's contact_email is free for the second application to claim.
	if _, err := pool.Exec(ctx, `update sellers.sellers set contact_email = $2 where seller_id = $1`,
		holder.SellerID, rotatedEmail); err != nil {
		t.Fatalf("rotate holder email: %v", err)
	}

	applicant := createTestSellerBody(t, h, "user-enterprise-applicant", applicantPhone,
		merchantBody(applicantPhone, applicantEmail, "Enterprise Applicant"))
	if applicant.Status != "PENDING_REVIEW" {
		t.Fatalf("applicant status = %q, want PENDING_REVIEW", applicant.Status)
	}
	// The address is now taken by the holder's live login: the submission would be refused today
	// (login_email_in_use), so this is the legacy row an older gateway filed — its contact email
	// points at the address that already owns another account's sign-in.
	if _, err := pool.Exec(ctx, `update sellers.sellers set contact_email = $2 where seller_id = $1`,
		applicant.SellerID, sharedEmail); err != nil {
		t.Fatalf("point applicant at the taken email: %v", err)
	}

	// Approving the second application is the collision: the address it would mint on already has a
	// live login, so the gateway answers 409 instead of activating a seller nothing can sign in as.
	rec := do(t, h, http.MethodPatch, "/sellers/"+applicant.SellerID+"/status", `{"status":"ACTIVE"}`,
		map[string]string{"X-Dev-Role": "DISTRICT_ADMIN", "X-Dev-District": "TTC", "X-Dev-State": "TN"})
	if rec.Code != http.StatusConflict {
		t.Fatalf("colliding approval = %d body=%s, want 409", rec.Code, rec.Body.String())
	}
	var conflict struct {
		Code               string `json:"code"`
		ExistingSellerID   string `json:"existingSellerId"`
		ExistingEmail      string `json:"existingEmail"`
		ExistingBusiness   string `json:"existingBusinessName"`
		ExistingStoreCount int    `json:"existingStoreCount"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &conflict); err != nil {
		t.Fatalf("decode conflict %s: %v", rec.Body.String(), err)
	}
	if conflict.Code != "login_email_conflict" {
		t.Fatalf("conflict code = %q body=%s, want login_email_conflict", conflict.Code, rec.Body.String())
	}
	if conflict.ExistingSellerID != holder.SellerID || conflict.ExistingBusiness != "Enterprise Holder" ||
		conflict.ExistingStoreCount != 1 || !strings.EqualFold(conflict.ExistingEmail, sharedEmail) {
		t.Fatalf("conflict names the wrong account: %+v", conflict)
	}

	// The refusal changed nothing: the applicant still waits in review, with no login of its own.
	var status, loginState string
	if err := pool.QueryRow(ctx, `
		select status::text, login_state from sellers.sellers where seller_id = $1`,
		applicant.SellerID).Scan(&status, &loginState); err != nil {
		t.Fatal(err)
	}
	if status != "PENDING_REVIEW" {
		t.Fatalf("refused approval moved the seller to %q", status)
	}
	if _, ok, err := portal.New(pool).BySellerID(ctx, applicant.SellerID); err != nil || ok {
		t.Fatalf("refused approval must not mint a login: ok=%v err=%v", ok, err)
	}

	// The recommended fix: merge the applicant's shop into the account that already owns the login.
	merged := do(t, h, http.MethodPost,
		"/sellers/"+applicant.SellerID+"/merge-into/"+holder.SellerID, "",
		map[string]string{"X-Dev-Role": "SUPER_ADMIN"})
	if merged.Code != http.StatusOK {
		t.Fatalf("merge = %d body=%s, want 200", merged.Code, merged.Body.String())
	}
	var result struct {
		SourceSellerID   string   `json:"sourceSellerId"`
		TargetSellerID   string   `json:"targetSellerId"`
		StoreIDs         []string `json:"storeIds"`
		TargetStoreCount int      `json:"targetStoreCount"`
	}
	if err := json.Unmarshal(merged.Body.Bytes(), &result); err != nil {
		t.Fatalf("decode merge %s: %v", merged.Body.String(), err)
	}
	if result.SourceSellerID != applicant.SellerID || result.TargetSellerID != holder.SellerID ||
		len(result.StoreIDs) != 1 || result.TargetStoreCount != 2 {
		t.Fatalf("merge result = %+v, want the applicant's one shop under the holder's two", result)
	}

	// The shop moved published, under the holder's login — the merchant's Store Switcher shows it now.
	var (
		owner            string
		live             bool
		approval         string
		sellerState      string
		sourceBlockCause string
	)
	if err := pool.QueryRow(ctx, `
		select seller_id, is_live, approval_status::text from directory.stores where id = $1`,
		result.StoreIDs[0]).Scan(&owner, &live, &approval); err != nil {
		t.Fatal(err)
	}
	if owner != holder.SellerID || !live || approval != "ACTIVE" {
		t.Fatalf("moved shop seller=%q live=%v approval=%q", owner, live, approval)
	}
	if err := pool.QueryRow(ctx, `
		select status::text, login_state, login_block_reason
		  from sellers.sellers where seller_id = $1`, applicant.SellerID).
		Scan(&sellerState, &loginState, &sourceBlockCause); err != nil {
		t.Fatal(err)
	}
	if sellerState != "REJECTED" || loginState != LoginStateSkipped ||
		sourceBlockCause != "Merged store(s) into "+holder.SellerID {
		t.Fatalf("merged source = %q/%q/%q", sellerState, loginState, sourceBlockCause)
	}
	// The holder's own sign-in is untouched: the merge never repoints a credential.
	if login, ok, err := portal.New(pool).BySellerID(ctx, holder.SellerID); err != nil || !ok ||
		!strings.EqualFold(login.Email, sharedEmail) {
		t.Fatalf("holder login after merge: ok=%v err=%v login=%+v", ok, err, login)
	}

	// The merge is Super Admin only, and it refuses to fold an account into itself or into a target
	// that cannot hold shops (the just-retired applicant).
	if rec := do(t, h, http.MethodPost,
		"/sellers/"+applicant.SellerID+"/merge-into/"+holder.SellerID, "",
		map[string]string{
			"X-Dev-Role": "DISTRICT_ADMIN", "X-Dev-District": "TTC", "X-Dev-State": "TN",
		}); rec.Code != http.StatusForbidden {
		t.Fatalf("district admin merge = %d, want 403", rec.Code)
	}
	if rec := do(t, h, http.MethodPost,
		"/sellers/"+holder.SellerID+"/merge-into/"+holder.SellerID, "",
		map[string]string{"X-Dev-Role": "SUPER_ADMIN"}); rec.Code != http.StatusBadRequest {
		t.Fatalf("self merge = %d, want 400", rec.Code)
	}
	if rec := do(t, h, http.MethodPost,
		"/sellers/"+holder.SellerID+"/merge-into/"+applicant.SellerID, "",
		map[string]string{"X-Dev-Role": "SUPER_ADMIN"}); rec.Code != http.StatusConflict {
		t.Fatalf("merge into a retired account = %d, want 409", rec.Code)
	}
}

// TestApprovalForceOverrideTransfersCollidedLogin pins the third fix on the collision dialog: the
// superadmin's deliberate override activates the applicant AND repoints the existing login onto it, so
// the approved seller can sign in — while the account that lost it records the skip (0209).
//
// The holder owns a shop (the collision guard only holds for a working account), so the applicant
// row is created on its own email and its contact_email is then pointed at the taken address — the
// pre-lock shape, since a submission on that address is refused today (login_email_in_use).
func TestApprovalForceOverrideTransfersCollidedLogin(t *testing.T) {
	pool := testenv.Pool(t)
	h := provisionRouter(t, pool)
	ctx := context.Background()
	const (
		sharedEmail    = "enterprise-override@example.com"
		rotatedEmail   = "enterprise-override-rotated@example.com"
		applicantEmail = "enterprise-override-applicant@example.com"
		holderPhone    = "9876500311"
		applicantPhone = "9876500312"
	)
	cleanupMerchantAccounts(t, pool, sharedEmail, rotatedEmail, applicantEmail)

	holder := createTestSellerBody(t, h, "user-enterprise-override-holder", holderPhone,
		merchantBody(holderPhone, sharedEmail, "Override Holder"))
	if code, body := approveAsDistrictAdmin(t, h, holder.SellerID); code != http.StatusOK {
		t.Fatalf("holder approval = %d body=%s", code, body)
	}
	if _, err := pool.Exec(ctx, `update sellers.sellers set contact_email = $2 where seller_id = $1`,
		holder.SellerID, rotatedEmail); err != nil {
		t.Fatalf("rotate holder email: %v", err)
	}
	applicant := createTestSellerBody(t, h, "user-enterprise-override-applicant", applicantPhone,
		merchantBody(applicantPhone, applicantEmail, "Override Applicant"))
	if _, err := pool.Exec(ctx, `update sellers.sellers set contact_email = $2 where seller_id = $1`,
		applicant.SellerID, sharedEmail); err != nil {
		t.Fatalf("point applicant at the taken email: %v", err)
	}

	rec := do(t, h, http.MethodPatch, "/sellers/"+applicant.SellerID+"/status",
		`{"status":"ACTIVE","forceOverride":true}`,
		map[string]string{"X-Dev-Role": "SUPER_ADMIN"})
	if rec.Code != http.StatusOK {
		t.Fatalf("override approval = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var resp struct {
		Status     string `json:"status"`
		LoginState string `json:"loginState"`
		Credential *struct {
			Email                  string `json:"email"`
			Created                bool   `json:"created"`
			ReassignedFromSellerID string `json:"reassignedFromSellerId"`
		} `json:"credential"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode approval %s: %v", rec.Body.String(), err)
	}
	if resp.Status != "ACTIVE" || resp.LoginState != LoginStateProvisioned {
		t.Fatalf("override approval status=%q loginState=%q", resp.Status, resp.LoginState)
	}
	if resp.Credential == nil || !resp.Credential.Created ||
		resp.Credential.ReassignedFromSellerID != holder.SellerID ||
		!strings.EqualFold(resp.Credential.Email, sharedEmail) {
		t.Fatalf("override credential = %+v", resp.Credential)
	}

	// The login now belongs to the approved applicant, and the account that lost it says so.
	if login, ok, err := portal.New(pool).BySellerID(ctx, applicant.SellerID); err != nil || !ok ||
		!strings.EqualFold(login.Email, sharedEmail) {
		t.Fatalf("applicant login after override: ok=%v err=%v login=%+v", ok, err, login)
	}
	var loginState, blockReason string
	if err := pool.QueryRow(ctx, `
		select login_state, login_block_reason from sellers.sellers where seller_id = $1`,
		holder.SellerID).Scan(&loginState, &blockReason); err != nil {
		t.Fatal(err)
	}
	if loginState != LoginStateSkipped || blockReason != loginReassignedReason {
		t.Fatalf("holder verdict = %q/%q", loginState, blockReason)
	}
}

// TestDuplicateGuardMatchesLegacyShopPhoneFormat pins the registration half of the guard: a live
// application whose SHOP phone is stored in a shape written before 0197 ("+91 98765 00303") is the
// same shop as a submission of the bare digits, so the second submission is a 409 that names the
// shop phone — never a second seller row, and never a unique-index failure surfacing as a 500. (0233:
// the shop phone is the account identifier; the owner phone may be reused across accounts.)
func TestDuplicateGuardMatchesLegacyShopPhoneFormat(t *testing.T) {
	pool := testenv.Pool(t)
	h := provisionRouter(t, pool)
	ctx := context.Background()
	const (
		legacyEmail = "enterprise-legacy-phone@example.com"
		retryEmail  = "enterprise-legacy-phone-retry@example.com"
		phoneKey    = "9876500303"
	)
	cleanupMerchantAccounts(t, pool, legacyEmail, retryEmail)

	held := createTestSellerBody(t, h, "user-enterprise-legacy-phone", phoneKey,
		merchantBody("+91"+phoneKey, legacyEmail, "Legacy Phone"))
	if _, err := pool.Exec(ctx, `update directory.stores set phone = $2 where seller_id = $1`,
		held.SellerID, "+91 98765 00303"); err != nil {
		t.Fatalf("seed legacy shop phone: %v", err)
	}

	rec := do(t, h, http.MethodPost, "/public/sellers",
		merchantBody(phoneKey, retryEmail, "Legacy Phone Retry"), nil)
	if rec.Code != http.StatusConflict {
		t.Fatalf("legacy shop phone resubmission = %d body=%s, want 409", rec.Code, rec.Body.String())
	}
	var conflict struct {
		Code         string `json:"code"`
		MatchedField string `json:"matchedField"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &conflict); err != nil {
		t.Fatalf("decode conflict %s: %v", rec.Body.String(), err)
	}
	if conflict.Code != "application_already_exists" || conflict.MatchedField != "shop_phone" {
		t.Fatalf("conflict = %+v, want the shop phone field named", conflict)
	}
	var rows int
	if err := pool.QueryRow(ctx, `
		select count(*) from sellers.sellers
		 where right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) = $1`,
		phoneKey).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 1 {
		t.Fatalf("applications for one shop phone = %d, want 1", rows)
	}
}
