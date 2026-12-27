package sellers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// fakePhotos stands in for the media registry: every submitted id is accepted and echoed as a key.
// Real claiming (DRAFT → ACTIVE, PUBLIC+AVIF only) is covered by the media package's own tests; the
// sellers tests care that an application cannot be created without at least one picture.
type fakePhotos struct{}

func (fakePhotos) Claim(_ context.Context, _ contracts.Querier, ids []string, ownerType, ownerID string) ([]string, error) {
	if ownerType != "SHOP" {
		return nil, fmt.Errorf("unexpected owner type %q", ownerType)
	}
	keys := make([]string, len(ids))
	for i, id := range ids {
		keys[i] = "media/test/" + ownerID + "/" + id + ".avif"
	}
	return keys, nil
}

func handlerRouter(t *testing.T, pool *pgxpool.Pool) http.Handler {
	t.Helper()
	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	NewHandler(New(pool), c, nil, nil).WithPhotos(fakePhotos{}).Register(r)
	return r
}

func do(t *testing.T, h http.Handler, method, path, body string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var reader *strings.Reader
	if body == "" {
		reader = strings.NewReader("")
	} else {
		reader = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, path, reader)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestSellerRoleGating(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)

	// Onboarding (any authenticated caller) creates a PENDING_REVIEW seller.
	phone := testPhone()
	create := do(t, h, http.MethodPost, "/sellers",
		`{"ownerName":"O","stateCode":"TN","districtCode":"TTC",`+
			`"gstin":"29ABCDE1234F1ZW","pan":"ABCDE1234F","contactPhone":"`+phone+`",`+
			`"contactEmail":"gate-role-`+phone+`@e2e-test.local","otpVerified":true,"contractTier":"STANDARD","termsAccepted":true,"partnerAgreementAccepted":true,"ipLicenseGranted":true,`+
			`"bankName":"HDFC Bank","bankAccountNumber":"123456789012","bankIfsc":"HDFC0001234",`+
			`"bankBeneficiary":"Gate Test","passbookFileKey":"kyc/gate/passbook.jpg",`+
			`"vendors":[{"name":"Gate Store","app":"FOOD","categoryId":"`+catChickenRootID+`",`+
			`"platformFeePct":10,`+
			`"fssaiNumber":"12345678901234","fssaiFileKey":"kyc/gate/fssai.jpg","fssaiAssetId":"asset_gate_fssai",`+
			`"shopPhotoIds":["img_testgate1"]}]}`,
		map[string]string{"X-Dev-Phone": phone})
	if create.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s", create.Code, create.Body.String())
	}
	var created Seller
	if err := json.Unmarshal(create.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from directory.stores where seller_id=$1`, created.SellerID)
		_, _ = pool.Exec(context.Background(), `delete from sellers.sellers where seller_id=$1`, created.SellerID)
	})

	// An authenticated caller with no app_role is forbidden (not unauthenticated): 403, not 401.
	if rec := do(t, h, http.MethodGet, "/sellers/"+created.SellerID, "", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("no-role read status = %d, want 403", rec.Code)
	}

	// The seller themself can read.
	self := do(t, h, http.MethodGet, "/sellers/"+created.SellerID, "",
		map[string]string{"X-Dev-Role": "SELLER", "X-Dev-Seller": created.SellerID})
	if self.Code != http.StatusOK {
		t.Fatalf("seller read status = %d body=%s", self.Code, self.Body.String())
	}

	// A seller may not change their own status (moderation is admin-only).
	if rec := do(t, h, http.MethodPatch, "/sellers/"+created.SellerID+"/status", `{"status":"ACTIVE"}`,
		map[string]string{"X-Dev-Role": "SELLER", "X-Dev-Seller": created.SellerID}); rec.Code != http.StatusForbidden {
		t.Fatalf("seller status change status = %d, want 403", rec.Code)
	}

	// A district admin in the seller's district can activate.
	admin := do(t, h, http.MethodPatch, "/sellers/"+created.SellerID+"/status", `{"status":"ACTIVE"}`,
		map[string]string{"X-Dev-Role": "DISTRICT_ADMIN", "X-Dev-District": "TTC", "X-Dev-State": "TN"})
	if admin.Code != http.StatusOK {
		t.Fatalf("admin status change status = %d body=%s", admin.Code, admin.Body.String())
	}

	// A district admin from another district cannot see the seller.
	other := do(t, h, http.MethodGet, "/sellers/"+created.SellerID, "",
		map[string]string{"X-Dev-Role": "DISTRICT_ADMIN", "X-Dev-District": "TCO", "X-Dev-State": "TN"})
	if other.Code != http.StatusNotFound {
		t.Fatalf("out-of-state read status = %d, want 404", other.Code)
	}
}

// TestSellerMeRead covers GET /sellers/me: a still-shopper account (no SELLER role) can read its
// own latest application across sessions, and an applicant with no row gets 404.
func TestSellerMeRead(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)

	if rec := do(t, h, http.MethodGet, "/sellers/me", "",
		map[string]string{"X-Dev-User": "user-me-empty"}); rec.Code != http.StatusNotFound {
		t.Fatalf("me before apply status = %d body=%s, want 404", rec.Code, rec.Body.String())
	}

	created := createTestSeller(t, pool, h, "Me Test")

	rec := do(t, h, http.MethodGet, "/sellers/me", "", map[string]string{"X-Dev-User": "user-1"})
	if rec.Code != http.StatusOK {
		t.Fatalf("me status = %d body=%s", rec.Code, rec.Body.String())
	}
	var got Seller
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.SellerID != created.SellerID {
		t.Fatalf("me sellerId = %q, want %q", got.SellerID, created.SellerID)
	}
}

// TestSellerMePortalSellerRead covers GET /sellers/me for a portal SELLER credential (the seller app
// and the web console). Its token carries the seller it is signed in as and its token id is the
// portal credential row ("pu-…"), never the customer-app id in sellers.user_id — or NULL, as a
// landing-page submission stores it — so the user_id read alone answers 404 for every approved
// seller. The seller_id read must answer the row, whichever route created it.
func TestSellerMePortalSellerRead(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)
	created := createTestSeller(t, pool, h, "Portal Me Test")

	rec := do(t, h, http.MethodGet, "/sellers/me", "", map[string]string{
		"X-Dev-Role":   "SELLER",
		"X-Dev-Seller": created.SellerID,
		"X-Dev-User":   "pu-portal-me-1",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("portal seller me status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var got Seller
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.SellerID != created.SellerID {
		t.Fatalf("portal seller me sellerId = %q, want %q", got.SellerID, created.SellerID)
	}

	// A seller token that names no live row is an honest 404, never a guessed row.
	missing := do(t, h, http.MethodGet, "/sellers/me", "", map[string]string{
		"X-Dev-Role":   "SELLER",
		"X-Dev-Seller": "sel-does-not-exist",
		"X-Dev-User":   "pu-portal-me-2",
	})
	if missing.Code != http.StatusNotFound {
		t.Fatalf("unknown portal seller me status = %d, want 404", missing.Code)
	}
}

// TestSellerCreateRejectsInvalidState covers the write-authority check: a code that is not an
// active ISO 3166-2:IN state/UT (admins.states) is rejected instead of persisted.
func TestSellerCreateRejectsInvalidState(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)

	rec := do(t, h, http.MethodPost, "/sellers",
		`{"ownerName":"O","stateCode":"ZZ",`+
			`"pan":"ABCDE1234F","contactPhone":"9876500001",`+
			`"contactEmail":"bad-state@example.com","otpVerified":true,"contractTier":"STANDARD","termsAccepted":true,"partnerAgreementAccepted":true,"ipLicenseGranted":true,`+
			`"bankName":"HDFC Bank","bankAccountNumber":"123456789012","bankIfsc":"HDFC0001234",`+
			`"bankBeneficiary":"Bad State","passbookFileKey":"kyc/gate/passbook.jpg",`+
			`"vendors":[{"name":"Bad Store","app":"FOOD","categoryId":"`+catChickenRootID+`",`+
			`"platformFeePct":10,"shopPhotoIds":["img_badstore1"]}]}`,
		map[string]string{"X-Dev-Phone": "9876500001"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid state status = %d body=%s, want 400", rec.Code, rec.Body.String())
	}
}

// TestContractTiersSeeded verifies the server-owned rate card catalogue (0100) is readable by an
// authenticated applicant and carries the seeded tiers. The client never hardcodes these values.
func TestContractTiersSeeded(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)

	rec := do(t, h, http.MethodGet, "/sellers/contract-tiers", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("contract tiers status = %d body=%s", rec.Code, rec.Body.String())
	}
	var tiers []ContractTier
	if err := json.Unmarshal(rec.Body.Bytes(), &tiers); err != nil {
		t.Fatalf("decode tiers: %v body=%s", err, rec.Body.String())
	}
	byCode := map[string]ContractTier{}
	for _, tier := range tiers {
		byCode[tier.TierCode] = tier
	}
	for code, commission := range map[string]int{"STARTER": 12, "STANDARD": 10, "ENTERPRISE": 8} {
		tier, ok := byCode[code]
		if !ok {
			t.Fatalf("seed tier %s missing from %+v", code, tiers)
		}
		if tier.CommissionPct != commission || tier.RateCardVersion == "" || tier.SettlementDays < 0 {
			t.Fatalf("seed tier %s = %+v, want commission %d and a rate-card version", code, tier, commission)
		}
	}
}

// TestSellerCreateRequiresContractAcceptance covers the clickwrap + rate-card gates (0100): a
// submission without all three acceptances or with an unknown tier never reaches persistence.
func TestSellerCreateRequiresContractAcceptance(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)

	body := func(tier string, terms, partner, ip bool) string {
		return fmt.Sprintf(`{"ownerName":"O","stateCode":"TN",`+
			`"districtCode":"TTC","pan":"ABCDE1234F","contactPhone":"9876500002",`+
			`"contactEmail":"contract-test@example.com","otpVerified":true,`+
			`"contractTier":"%s","termsAccepted":%t,"partnerAgreementAccepted":%t,`+
			`"ipLicenseGranted":%t,"bankName":"HDFC Bank",`+
			`"bankAccountNumber":"123456789012","bankIfsc":"HDFC0001234",`+
			`"bankBeneficiary":"Contract Test","passbookFileKey":"kyc/gate/passbook.jpg",`+
			`"vendors":[{"name":"Contract Store","app":"FOOD","categoryId":"`+catChickenRootID+`",`+
			`"platformFeePct":10,"shopPhotoIds":["img_contract1"]}]}`,
			tier, terms, partner, ip)
	}
	headers := map[string]string{"X-Dev-Phone": "9876500002"}

	rec := do(t, h, http.MethodPost, "/sellers", body("STANDARD", false, true, true), headers)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "agreements_required") {
		t.Fatalf("missing agreements = %d %s, want 400 agreements_required", rec.Code, rec.Body.String())
	}

	rec = do(t, h, http.MethodPost, "/sellers", body("NOPE", true, true, true), headers)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "invalid_contract_tier") {
		t.Fatalf("unknown tier = %d %s, want 400 invalid_contract_tier", rec.Code, rec.Body.String())
	}
}

// TestSellerCreateDuplicateEmailConflict covers the 409 mapping for the lower(contact_email)
// uniqueness constraint (0068): a second application is a clean conflict, never an opaque 500.
func TestSellerCreateDuplicateEmailConflict(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)

	const email = "dupe-create@example.com"
	cleanup := func() {
		ctx := context.Background()
		_, _ = pool.Exec(ctx, `delete from directory.stores where seller_id in `+
			`(select seller_id from sellers.sellers where lower(contact_email)=lower($1))`, email)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where lower(contact_email)=lower($1)`, email)
	}
	cleanup()
	t.Cleanup(cleanup)

	body := func(phone, name string) string {
		return `{` + `"ownerName":"O","stateCode":"TN",` +
			`"districtCode":"TTC","pan":"ABCDE1234F","contactPhone":"` + phone + `",` +
			`"contactEmail":"` + email + `","otpVerified":true,"contractTier":"STANDARD","termsAccepted":true,"partnerAgreementAccepted":true,"ipLicenseGranted":true,` +
			`"bankName":"HDFC Bank","bankAccountNumber":"123456789012","bankIfsc":"HDFC0001234",` +
			`"bankBeneficiary":"` + name + `","passbookFileKey":"kyc/gate/passbook.jpg",` +
			`"vendors":[{"name":"` + name + ` Store","app":"FOOD","categoryId":"` + catChickenRootID + `",` +
			`"platformFeePct":10,"shopPhotoIds":["img_dupe1"]}]}`
	}

	// Two distinct accounts (X-Dev-User) sharing one contact email: the same account would instead be
	// adding a shop under 0192 and never reach the uniqueness constraint.
	phoneA, phoneB := testPhone(), testPhone()
	first := do(t, h, http.MethodPost, "/sellers", body(phoneA, "Dupe One"),
		map[string]string{"X-Dev-Phone": phoneA, "X-Dev-User": "user-dupe-one"})
	if first.Code != http.StatusCreated {
		t.Fatalf("first create status = %d body=%s", first.Code, first.Body.String())
	}
	second := do(t, h, http.MethodPost, "/sellers", body(phoneB, "Dupe Two"),
		map[string]string{"X-Dev-Phone": phoneB, "X-Dev-User": "user-dupe-two"})
	if second.Code != http.StatusConflict {
		t.Fatalf("duplicate email status = %d body=%s, want 409", second.Code, second.Body.String())
	}
}

// testPhoneSeq hands every test seller its own 10-digit phone in the 987651xxxx range so package
// tests never collide with each other or with a seeded E2E seller's shop phone.
var testPhoneSeq atomic.Int64

func testPhone() string {
	return fmt.Sprintf("987651%04d", testPhoneSeq.Add(1))
}

func createTestSeller(t *testing.T, pool *pgxpool.Pool, h http.Handler, name string) Seller {
	t.Helper()
	phone := testPhone()
	create := do(t, h, http.MethodPost, "/sellers",
		`{"ownerName":"O","stateCode":"TN","districtCode":"TTC",`+
			`"gstin":"29ABCDE1234F1ZW","pan":"ABCDE1234F","contactPhone":"`+phone+`",`+
			`"contactEmail":"seller-test-`+phone+`@e2e-test.local","otpVerified":true,"contractTier":"STANDARD","termsAccepted":true,"partnerAgreementAccepted":true,"ipLicenseGranted":true,`+
			`"bankName":"HDFC Bank","bankAccountNumber":"123456789012","bankIfsc":"HDFC0001234",`+
			`"bankBeneficiary":"`+name+`","passbookFileKey":"kyc/gate/passbook.jpg",`+
			`"vendors":[{"name":"`+name+` Store","app":"FOOD","categoryId":"`+catChickenRootID+`",`+
			`"platformFeePct":10,`+
			`"fssaiNumber":"12345678901234","fssaiFileKey":"kyc/gate/fssai.jpg","fssaiAssetId":"asset_gate_fssai",`+
			`"shopPhotoIds":["img_testgate1"]}]}`,
		map[string]string{"X-Dev-Phone": phone})
	if create.Code != http.StatusCreated {
		t.Fatalf("create for %s status = %d body=%s", name, create.Code, create.Body.String())
	}
	var s Seller
	if err := json.Unmarshal(create.Body.Bytes(), &s); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from sellers.seller_request_history where seller_id=$1`, s.SellerID)
		_, _ = pool.Exec(context.Background(), `delete from sellers.kyc_verification_log where seller_id=$1`, s.SellerID)
		_, _ = pool.Exec(context.Background(), `delete from sellers.bank_accounts where seller_id=$1`, s.SellerID)
		_, _ = pool.Exec(context.Background(), `delete from sellers.kyc_documents where seller_id=$1`, s.SellerID)
		_, _ = pool.Exec(context.Background(), `delete from directory.stores where seller_id=$1`, s.SellerID)
		_, _ = pool.Exec(context.Background(), `delete from sellers.sellers where seller_id=$1`, s.SellerID)
	})
	return s
}

func TestRejectResubmit(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)
	s := createTestSeller(t, pool, h, "Reject Test")
	adminH := map[string]string{"X-Dev-Role": "DISTRICT_ADMIN", "X-Dev-District": "TTC", "X-Dev-State": "TN"}

	// A short/no reason is rejected.
	short := do(t, h, http.MethodPost, "/sellers/"+s.SellerID+"/reject", `{"reason":"no"}`,
		map[string]string{"X-Dev-Role": "DISTRICT_ADMIN", "X-Dev-District": "TTC", "X-Dev-State": "TN"})
	if short.Code != http.StatusBadRequest {
		t.Fatalf("short reason status = %d, want 400", short.Code)
	}

	// Admin rejects: REJECTED + one history entry.
	reject := do(t, h, http.MethodPost, "/sellers/"+s.SellerID+"/reject",
		`{"reason":"Passbook illegible"}`, adminH)
	if reject.Code != http.StatusOK {
		t.Fatalf("reject status = %d body=%s", reject.Code, reject.Body.String())
	}
	var rejected Seller
	if err := json.Unmarshal(reject.Body.Bytes(), &rejected); err != nil {
		t.Fatal(err)
	}
	if rejected.Status != "REJECTED" || rejected.RejectionReason != "Passbook illegible" {
		t.Fatalf("rejected = %+v", rejected)
	}
	var hist []map[string]any
	if err := json.Unmarshal(rejected.RejectionHistory, &hist); err != nil {
		t.Fatalf("rejection history: %v", err)
	}
	if len(hist) != 1 {
		t.Fatalf("rejection history length = %d, want 1", len(hist))
	}

	// A district admin from another district cannot moderate this seller.
	illegal := do(t, h, http.MethodPost, "/sellers/"+s.SellerID+"/reject",
		`{"reason":"outside scope"}`, map[string]string{"X-Dev-Role": "DISTRICT_ADMIN", "X-Dev-District": "TCO", "X-Dev-State": "TN"})
	if illegal.Code != http.StatusNotFound {
		t.Fatalf("out-of-state reject status = %d, want 404", illegal.Code)
	}

	// The seller (REJECTED only) resubmits after the rejection.
	edit := do(t, h, http.MethodPost, "/sellers/"+s.SellerID+"/edit",
		`{"ownerName":"O","stateCode":"TN","districtCode":"TTC",
		  "gstin":"29ABCDE1234F1ZW","pan":"ABCDE1234F","businessAddress":"","contactPhone":"",
		  "contactEmail":"` + s.ContactEmail + `"}`,
		map[string]string{"X-Dev-Role": "SELLER", "X-Dev-Seller": s.SellerID})
	if edit.Code != http.StatusOK {
		t.Fatalf("edit status = %d body=%s", edit.Code, edit.Body.String())
	}
	var resub Seller
	if err := json.Unmarshal(edit.Body.Bytes(), &resub); err != nil {
		t.Fatal(err)
	}
	if resub.Status != "PENDING_REVIEW" || resub.RejectionReason != "" {
		t.Fatalf("resubmitted = status %q reason %q", resub.Status, resub.RejectionReason)
	}
	var n int
	if err := pool.QueryRow(context.Background(),
		`select count(*) from sellers.seller_request_history where seller_id=$1`, s.SellerID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n == 0 {
		t.Fatal("resubmit did not record field history")
	}

	// Editing again while PENDING_REVIEW is a 409.
	again := do(t, h, http.MethodPost, "/sellers/"+s.SellerID+"/edit",
		`{"ownerName":"O","stateCode":"TN","districtCode":"TTC",
		  "gstin":"29ABCDE1234F1ZW","pan":"ABCDE1234F","businessAddress":"","contactPhone":"",
		  "contactEmail":"` + s.ContactEmail + `"}`,
		map[string]string{"X-Dev-Role": "SELLER", "X-Dev-Seller": s.SellerID})
	if again.Code != http.StatusConflict {
		t.Fatalf("non-rejected edit status = %d, want 409", again.Code)
	}
}

func TestVerifyDoc(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)
	s := createTestSeller(t, pool, h, "Verify Doc Test")

	verified := do(t, h, http.MethodPost, "/sellers/"+s.SellerID+"/verify-doc/PASSBOOK", `{}`,
		map[string]string{"X-Dev-Role": "DISTRICT_ADMIN", "X-Dev-District": "TTC", "X-Dev-State": "TN"})
	if verified.Code != http.StatusOK {
		t.Fatalf("verify-doc status = %d body=%s", verified.Code, verified.Body.String())
	}
	var n int
	if err := pool.QueryRow(context.Background(),
		`select count(*) from sellers.kyc_verification_log where seller_id=$1 and doc_type='PASSBOOK'`,
		s.SellerID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("verification log rows = %d, want 1", n)
	}
	var docVerified bool
	if err := pool.QueryRow(context.Background(),
		`select verified from sellers.kyc_documents where seller_id=$1 and doc_type='PASSBOOK'`,
		s.SellerID).Scan(&docVerified); err != nil {
		t.Fatal(err)
	}
	if !docVerified {
		t.Fatal("passbook document was not marked verified")
	}

	// An invalid docType is 400.
	bad := do(t, h, http.MethodPost, "/sellers/"+s.SellerID+"/verify-doc/DRIVING_LICENCE", `{}`,
		map[string]string{"X-Dev-Role": "DISTRICT_ADMIN", "X-Dev-District": "TTC", "X-Dev-State": "TN"})
	if bad.Code != http.StatusBadRequest {
		t.Fatalf("invalid docType status = %d, want 400", bad.Code)
	}
}

// TestSetStatusRecordsReason covers PATCH /sellers/{id}/status accepting a moderator reason: a
// REJECTED transition persists it to rejection_reason + history, and an overlong reason is a 400.
func TestSetStatusRecordsReason(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)
	s := createTestSeller(t, pool, h, "Status Reason Test")
	adminH := map[string]string{"X-Dev-Role": "DISTRICT_ADMIN", "X-Dev-District": "TTC", "X-Dev-State": "TN"}

	rec := do(t, h, http.MethodPatch, "/sellers/"+s.SellerID+"/status",
		`{"status":"REJECTED","reason":"blurry shop licence"}`, adminH)
	if rec.Code != http.StatusOK {
		t.Fatalf("status reason code = %d body=%s", rec.Code, rec.Body.String())
	}
	var got Seller
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Status != "REJECTED" || got.RejectionReason != "blurry shop licence" {
		t.Fatalf("rejected seller = %+v", got)
	}
	var hist []map[string]any
	if err := json.Unmarshal(got.RejectionHistory, &hist); err != nil {
		t.Fatalf("rejection history: %v", err)
	}
	if len(hist) != 1 {
		t.Fatalf("rejection history length = %d, want 1", len(hist))
	}

	overlong := do(t, h, http.MethodPatch, "/sellers/"+s.SellerID+"/status",
		`{"status":"SUSPENDED","reason":"`+strings.Repeat("x", 501)+`"}`, adminH)
	if overlong.Code != http.StatusBadRequest {
		t.Fatalf("overlong reason status = %d, want 400", overlong.Code)
	}
}

// TestSellerSettingsRouteGating exercises the seller-settings routes without a database: the role
// gate rejects non-sellers and the request validation rejects bad input before any repo call.
func TestSellerSettingsRouteGating(t *testing.T) {
	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	NewHandler(New(nil), c, nil, nil).Register(r)
	sellerH := map[string]string{"X-Dev-Role": "SELLER", "X-Dev-Seller": "sel-1"}

	if rec := do(t, r, http.MethodGet, "/seller/sub-users", "", map[string]string{"X-Dev-Role": "SUPER_ADMIN"}); rec.Code != http.StatusForbidden {
		t.Fatalf("non-seller GET /seller/sub-users = %d, want 403", rec.Code)
	}
	cases := []struct {
		name, path, body string
	}{
		{"bad role", "/seller/sub-users", `{"name":"A","email":"a@b.com","role":"OWNER"}`},
		{"bad email", "/seller/sub-users", `{"name":"A","email":"nope","role":"STAFF"}`},
		{"blank name", "/seller/sub-users", `{"name":"  ","email":"a@b.com","role":"STAFF"}`},
	}
	for _, tc := range cases {
		rec := do(t, r, http.MethodPost, tc.path, tc.body, sellerH)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: POST %s = %d, want 400 (body=%s)", tc.name, tc.path, rec.Code, rec.Body.String())
		}
	}
}

type stubSubUserProvisioner struct{}

func (stubSubUserProvisioner) EmailInUse(context.Context, string) (bool, error) { return false, nil }
func (stubSubUserProvisioner) CreateSubUserLogin(context.Context, contracts.SubUserLogin) (contracts.SubUserLoginResult, error) {
	return contracts.SubUserLoginResult{}, nil
}
func (stubSubUserProvisioner) DeactivateSubUser(context.Context, string) error { return nil }

func TestSubUserOwnerOnlyAndAcceptValidation(t *testing.T) {
	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	NewHandler(New(nil), c, nil, nil).WithSubUsers(stubSubUserProvisioner{}).Register(r)

	sellerH := map[string]string{"X-Dev-Role": "SELLER", "X-Dev-Seller": "sel-1"}
	staffH := map[string]string{"X-Dev-Role": "SELLER", "X-Dev-Seller": "sel-1", "X-Dev-Sub-Role": "STAFF"}
	viewerH := map[string]string{"X-Dev-Role": "SELLER", "X-Dev-Seller": "sel-1", "X-Dev-Sub-Role": "VIEWER"}

	for _, header := range []map[string]string{staffH, viewerH} {
		rec := do(t, r, http.MethodGet, "/seller/sub-users", "", header)
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "owner_only") {
			t.Fatalf("sub-user roster access = %d %s, want 403 owner_only", rec.Code, rec.Body.String())
		}
	}
	// The owner is not blocked by the owner-only guard (the nil repo then yields a 500, not a 403).
	if rec := do(t, r, http.MethodGet, "/seller/sub-users", "", sellerH); rec.Code == http.StatusForbidden {
		t.Fatalf("owner was blocked from the roster: %s", rec.Body.String())
	}
	// Accept is public and validates its body before touching the repo.
	if rec := do(t, r, http.MethodPost, "/seller/sub-users/accept", `{}`, nil); rec.Code != http.StatusBadRequest {
		t.Fatalf("accept empty body = %d, want 400", rec.Code)
	}
}

// TestListDraftsReturnsBareArray pins the wire contract of GET /seller-drafts: a bare JSON array,
// because the superadmin console (useSellerDrafts) types it as SellerDraftRecord[] and maps it
// directly. An {items:[...]} envelope here white-screens the console (`.map is not a function`).
// TestDismissDraftIsSuperadminOnly pins that the console's dismiss action is not reachable by a
// seller (or any non-superadmin) account: DELETE /seller-drafts/{userId} removes another person's
// draft, so the role gate — not the UI — has to hold.
func TestDismissDraftIsSuperadminOnly(t *testing.T) {
	// The role gate rejects before the repo is touched, so this runs with no database.
	h := handlerRouter(t, nil)

	for _, role := range []string{"SELLER", "CUSTOMER", "DELIVERY_PARTNER"} {
		rec := do(t, h, http.MethodDelete, "/seller-drafts/some-user-id", "",
			map[string]string{"X-Dev-Role": role})
		if rec.Code != http.StatusForbidden {
			t.Fatalf("role %s delete draft = %d, want 403", role, rec.Code)
		}
	}
}

func TestListDraftsReturnsBareArray(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)

	rec := do(t, h, http.MethodGet, "/seller-drafts", "",
		map[string]string{"X-Dev-Role": "SUPER_ADMIN"})
	if rec.Code != http.StatusOK {
		t.Fatalf("seller drafts status = %d body=%s", rec.Code, rec.Body.String())
	}
	var items []Draft
	if err := json.Unmarshal(rec.Body.Bytes(), &items); err != nil {
		t.Fatalf("body is not a bare JSON array: %v body=%s", err, rec.Body.String())
	}
}

// TestDraftDetailsSanitized pins the shape the superadmin console reads back: codes upper-cased and
// bounded, free text trimmed to one line, attachment status only ever captured/missing, and an
// out-of-range pin dropped rather than stored.
func TestDraftDetailsSanitized(t *testing.T) {
	got := DraftDetails{
		OwnerName:         "  Ravi   Kumar  ",
		PAN:               " abcde1234f ",
		BankIFSC:          " hdfc0001234 ",
		ShopAddress:       "12 MG Road\nBengaluru",
		BankAccount:       "1234567890123456789012345678901234567890",
		LicenceLabel:      "FSSAI licence",
		LicenceNumber:     " 11223344556677 ",
		Photos:            DraftPhotos{Shop: "CAPTURED", Licence: "missing", Passbook: "nonsense"},
		Pinned:            true,
		Latitude:          12.97,
		Longitude:         77.59,
		OwnerPhoneCountry: "+91",
	}.sanitized()

	if got.OwnerName != "Ravi Kumar" {
		t.Fatalf("owner name = %q, want single-line trimmed", got.OwnerName)
	}
	if got.PAN != "ABCDE1234F" || got.BankIFSC != "HDFC0001234" || got.LicenceNumber != "11223344556677" {
		t.Fatalf("codes not normalised: pan=%q ifsc=%q licence=%q", got.PAN, got.BankIFSC, got.LicenceNumber)
	}
	if got.ShopAddress != "12 MG Road\nBengaluru" {
		t.Fatalf("shop address = %q, want typed newlines preserved", got.ShopAddress)
	}
	if len(got.BankAccount) != draftAccountMax {
		t.Fatalf("bank account length = %d, want bounded to %d", len(got.BankAccount), draftAccountMax)
	}
	if got.Photos.Shop != "captured" || got.Photos.Licence != "missing" || got.Photos.Passbook != "" {
		t.Fatalf("photo status = %+v, want captured/missing/empty", got.Photos)
	}
	if !got.Pinned || got.Latitude != 12.97 {
		t.Fatalf("pin lost: %+v", got)
	}
	if out := (DraftDetails{Pinned: true, Latitude: 120, Longitude: 77}).sanitized(); out.Pinned {
		t.Fatalf("out-of-range pin kept: %+v", out)
	}
	if (DraftDetails{ContactEmail: "a@b.com"}).anyTyped() != true {
		t.Fatal("a typed email should count as draft content")
	}
	if (DraftDetails{}).anyTyped() {
		t.Fatal("an empty form should not create a support row")
	}
}

// TestSellerCreateSource covers the landing-page/app provenance field: an omitted source defaults to
// 'app', 'web' is persisted and echoed back, and any other value is a clean 400 rather than a
// silently recorded origin.
func TestSellerCreateSource(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)

	const email = "source-test@example.com"
	cleanup := func() {
		ctx := context.Background()
		_, _ = pool.Exec(ctx, `delete from directory.stores where seller_id in `+
			`(select seller_id from sellers.sellers where lower(contact_email)=lower($1))`, email)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where lower(contact_email)=lower($1)`, email)
	}
	cleanup()
	t.Cleanup(cleanup)

	body := func(phone, source string) string {
		field := ""
		if source != "" {
			field = `,"source":"` + source + `"`
		}
		return `{` + `"ownerName":"O","stateCode":"TN",` +
			`"districtCode":"TTC","pan":"ABCDE1234F","contactPhone":"` + phone + `",` +
			`"contactEmail":"` + email + `","otpVerified":true,"contractTier":"STANDARD","termsAccepted":true,"partnerAgreementAccepted":true,"ipLicenseGranted":true,` +
			`"bankName":"HDFC Bank","bankAccountNumber":"123456789012","bankIfsc":"HDFC0001234",` +
			`"bankBeneficiary":"Source Test","passbookFileKey":"kyc/gate/passbook.jpg"` + field +
			`,"vendors":[{"name":"Source Store","app":"FOOD","categoryId":"` + catChickenRootID + `",` +
			`"platformFeePct":10,"shopPhotoIds":["img_source1"]}]}`
	}

	rec := do(t, h, http.MethodPost, "/sellers", body("9876500010", "mobile"),
		map[string]string{"X-Dev-Phone": "9876500010", "X-Dev-User": "user-source-bad"})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "bad_request") {
		t.Fatalf("invalid source = %d %s, want 400 bad_request", rec.Code, rec.Body.String())
	}

	rec = do(t, h, http.MethodPost, "/sellers", body("9876500011", "web"),
		map[string]string{"X-Dev-Phone": "9876500011", "X-Dev-User": "user-source-web"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("web source status = %d body=%s", rec.Code, rec.Body.String())
	}
	var created Seller
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Source != "web" {
		t.Fatalf("created source = %q, want web", created.Source)
	}

	// The admin list/detail SQL reads this column back; assert the row itself carries the web origin.
	var stored string
	if err := pool.QueryRow(context.Background(),
		`select source from sellers.sellers where seller_id=$1`, created.SellerID).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored != "web" {
		t.Fatalf("stored source = %q, want web", stored)
	}
}

func TestPublicContractTierPayloadHasNoInternalFields(t *testing.T) {
	raw, err := json.Marshal(ContractTier{TierCode: "STARTER", Name: "Starter", CommissionPct: 12})
	if err != nil {
		t.Fatal(err)
	}
	for _, forbidden := range []string{"notes", "actorId", "reason", "sellerShareBps", "platformShareBps"} {
		if strings.Contains(string(raw), `"`+forbidden+`"`) {
			t.Fatalf("public contract tier payload leaked %q: %s", forbidden, raw)
		}
	}
}
