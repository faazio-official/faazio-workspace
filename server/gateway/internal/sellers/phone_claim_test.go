package sellers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// TestNormalizeIndianPhone pins the canonical form every write of sellers.sellers.phone goes through
// (0197). The landing page submits E.164, the app token carries E.164, an operator types whatever —
// all of them have to collapse to one identity so the duplicate guard and the claim agree.
func TestNormalizeIndianPhone(t *testing.T) {
	cases := map[string]string{
		"+91 98765 43210": "+919876543210",
		"9876543210":      "+919876543210",
		"09876543210":     "+919876543210",
		"919876543210":    "+919876543210",
		"+919876543210":   "+919876543210",
		"(98765)43210":    "+919876543210",
		"98765-43210":     "+919876543210",
		"12345":           "",
		"":                "",
		"not a phone":     "",
	}
	for raw, want := range cases {
		if got := normalizeIndianPhone(raw); got != want {
			t.Errorf("normalizeIndianPhone(%q) = %q, want %q", raw, got, want)
		}
	}
	if !samePhone("+91 98765 43210", "9876543210") {
		t.Error("samePhone should treat both spellings of one number as the same merchant")
	}
	if samePhone("9876543210", "9876543211") {
		t.Error("samePhone should not match different numbers")
	}
	if got := maskPhone("+919876543210"); got != "+91 98****3210" {
		t.Errorf("maskPhone = %q", got)
	}
}

// publicBodyFor builds a landing-page ("source = web") application for one merchant identity whose
// shop number is the same as the owner number ("Same as owner number" ticked).
func publicBodyFor(phone, email, shop string) string {
	return publicBodyForShop(phone, phone, email, shop)
}

// publicBodyForShop builds a landing-page ("source = web") application with a distinct owner number
// and shop number — what the "same owner number, another shop" rule (0233) submits.
func publicBodyForShop(ownerPhone, shopPhone, email, shop string) string {
	return `{"ownerName":"` + shop + ` Owner","stateCode":"PY","districtCode":"PY1",` +
		`"gstin":"33ABCDE1234F1Z5",` +
		`"pan":"ABCDE1234F","contactPhone":"` + ownerPhone + `","contactEmail":"` + email + `",` +
		`"businessAddress":"12 Market Road, Karaikal","contractTier":"STANDARD",` +
		`"termsAccepted":true,"partnerAgreementAccepted":true,"ipLicenseGranted":true,` +
		`"bankName":"HDFC Bank","bankAccountNumber":"123456789012","bankIfsc":"HDFC0001234",` +
		`"bankBeneficiary":"` + shop + ` Owner","passbookFileKey":"media/kyc/test/passbook.jpg",` +
		`"vendors":[{"name":"` + shop + `","app":"FOOD","categoryId":"` + catChickenRootID + `",` +
		`"platformFeePct":10,"phone":"` + shopPhone + `",` +
		`"address":"12 Market Road","latitude":10.9,"longitude":79.8,"shopPhotoIds":["img_claim1"]}]}`
}

func cleanupMerchants(t *testing.T, emails ...string) {
	t.Helper()
	pool := testenv.Pool(t)
	ctx := context.Background()
	run := func() {
		for _, email := range emails {
			_, _ = pool.Exec(ctx, `delete from sellers.document_requests where seller_id in
				(select seller_id from sellers.sellers where lower(contact_email)=lower($1))`, email)
			_, _ = pool.Exec(ctx, `delete from directory.stores where seller_id in
				(select seller_id from sellers.sellers where lower(contact_email)=lower($1))`, email)
			_, _ = pool.Exec(ctx, `delete from sellers.sellers where lower(contact_email)=lower($1)`, email)
		}
	}
	run()
	t.Cleanup(run)
}

// TestPublicSellerSameOwnerPhoneAllowsSecondShop pins the multi-shop rule (0233): one OWNER phone
// may own many independent shops, so a second application under the same owner number — with a fresh
// shop phone and a fresh login email — creates a second, separate account. Reusing the first
// account's shop phone is still refused, and that 409 names the shop phone. Reusing the first
// account's email is refused on the email. The owner phone is stored in its canonical form
// whichever way it was typed.
func TestPublicSellerSameOwnerPhoneAllowsSecondShop(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)
	const (
		emailA   = "dup-phone-a@example.com"
		emailB   = "dup-phone-b@example.com"
		emailC   = "dup-phone-c@example.com"
		shopA    = "9876500310"
		shopB    = "9876500311"
		shopC    = "9876500312"
		ownerKey = "9876500300"
	)
	cleanupMerchants(t, emailA, emailB, emailC)
	ctx := context.Background()
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from directory.stores where
			right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) in ($1,$2,$3)`, shopA, shopB, shopC)
	})

	first := do(t, h, http.MethodPost, "/public/sellers",
		publicBodyForShop(ownerKey, shopA, emailA, "Dup Store A"), nil)
	if first.Code != http.StatusCreated {
		t.Fatalf("first submit status = %d body=%s", first.Code, first.Body.String())
	}
	var created Seller
	if err := json.Unmarshal(first.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}

	var stored string
	if err := pool.QueryRow(ctx,
		`select phone from sellers.sellers where seller_id = $1`, created.SellerID).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored != "+919876500300" {
		t.Fatalf("stored phone = %q, want the canonical +919876500300", stored)
	}

	// Same owner number (typed differently), a new shop number and a new login email: a second,
	// independent shop account under the same owner phone.
	second := do(t, h, http.MethodPost, "/public/sellers",
		publicBodyForShop("+91 98765 00300", shopB, emailB, "Dup Store B"), nil)
	if second.Code != http.StatusCreated {
		t.Fatalf("second submit on the same owner phone status = %d body=%s", second.Code, second.Body.String())
	}
	var secondApp Seller
	if err := json.Unmarshal(second.Body.Bytes(), &secondApp); err != nil {
		t.Fatal(err)
	}
	if secondApp.SellerID == created.SellerID {
		t.Fatalf("second shop reused %q, want a new account", created.SellerID)
	}

	var rows int
	if err := pool.QueryRow(ctx, `
		select count(*) from sellers.sellers
		 where right(regexp_replace(coalesce(phone,''), '\D', '', 'g'), 10) = $1`, ownerKey).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 2 {
		t.Fatalf("accounts for one owner phone = %d, want 2 (one owner phone owns many shops)", rows)
	}

	var body struct {
		Code         string `json:"code"`
		Status       string `json:"status"`
		BusinessName string `json:"businessName"`
		MaskedPhone  string `json:"maskedPhone"`
		MatchedField string `json:"matchedField"`
		Error        struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}

	// The first account's shop number is taken: another submission reusing it is refused, and the
	// 409 names the shop phone rather than the owner number.
	third := do(t, h, http.MethodPost, "/public/sellers",
		publicBodyForShop(ownerKey, shopA, emailC, "Dup Store C"), nil)
	if third.Code != http.StatusConflict {
		t.Fatalf("duplicate shop phone submit status = %d body=%s", third.Code, third.Body.String())
	}
	if err := json.Unmarshal(third.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Code != "application_already_exists" || body.Error.Code != "application_already_exists" {
		t.Fatalf("code = %q / error.code = %q", body.Code, body.Error.Code)
	}
	if body.MatchedField != "shop_phone" {
		t.Fatalf("matchedField = %q, want shop_phone", body.MatchedField)
	}
	if body.Status != "PENDING_REVIEW" {
		t.Fatalf("status = %q, want PENDING_REVIEW", body.Status)
	}
	if body.MaskedPhone != "+91 98****0300" {
		t.Fatalf("maskedPhone = %q, want the existing account's masked number", body.MaskedPhone)
	}
	if !strings.Contains(body.Error.Message, "shop phone") {
		t.Fatalf("error.message = %q, want it to name the shop phone", body.Error.Message)
	}
	if body.BusinessName == "" {
		t.Fatalf("businessName is empty: the 409 card cannot name the shop")
	}

	// The first account's login email is taken: a submission reusing it with a fresh owner number
	// and shop number is refused on the email.
	fourth := do(t, h, http.MethodPost, "/public/sellers",
		publicBodyForShop("9876500301", shopC, emailA, "Dup Store D"), nil)
	if fourth.Code != http.StatusConflict {
		t.Fatalf("duplicate email submit status = %d body=%s", fourth.Code, fourth.Body.String())
	}
	body.MatchedField = ""
	if err := json.Unmarshal(fourth.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Code != "application_already_exists" || body.MatchedField != "email" {
		t.Fatalf("fourth conflict = %+v, want application_already_exists on email", body)
	}
}

// TestPublicSellerDuplicateEmailNamesTheField covers the other half of the duplicate guard: a second
// application that reuses the contact email with a different owner phone is the same merchant, and the
// 409 has to name the email — the phone the answer carries is the existing row's, not the one entered.
func TestPublicSellerDuplicateEmailNamesTheField(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)
	const email = "dup-email@example.com"
	cleanupMerchants(t, email)

	first := do(t, h, http.MethodPost, "/public/sellers", publicBodyFor("9876500500", email, "Email Store A"), nil)
	if first.Code != http.StatusCreated {
		t.Fatalf("first submit status = %d body=%s", first.Code, first.Body.String())
	}

	second := do(t, h, http.MethodPost, "/public/sellers", publicBodyFor("9876500501", email, "Email Store B"), nil)
	if second.Code != http.StatusConflict {
		t.Fatalf("duplicate submit status = %d body=%s", second.Code, second.Body.String())
	}
	var body struct {
		Code         string `json:"code"`
		MaskedPhone  string `json:"maskedPhone"`
		MatchedField string `json:"matchedField"`
		Error        struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(second.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Code != "application_already_exists" {
		t.Fatalf("code = %q, want application_already_exists", body.Code)
	}
	if body.MatchedField != "email" {
		t.Fatalf("matchedField = %q, want email", body.MatchedField)
	}
	if !strings.Contains(body.Error.Message, "email") {
		t.Fatalf("error.message = %q, want it to name the email", body.Error.Message)
	}
	if body.MaskedPhone != "+91 98****0500" {
		t.Fatalf("maskedPhone = %q, want the existing application's number", body.MaskedPhone)
	}

	var rows int
	if err := pool.QueryRow(context.Background(), `
		select count(*) from sellers.sellers where lower(contact_email) = lower($1)`, email).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 1 {
		t.Fatalf("applications for one email = %d, want 1 (the guard must not insert a duplicate)", rows)
	}
}

// TestUnclaimedWebApplicationClaimedByPhone covers the join that makes the whole pipeline work: Super
// Admin asks a landing-page applicant for a document while the row has no account, the merchant then
// signs in on the app with that phone, and GET /sellers/me claims the row so the pending request is
// visible in the app.
func TestUnclaimedWebApplicationClaimedByPhone(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)
	const email = "claim-by-phone@example.com"
	cleanupMerchants(t, email)
	ctx := context.Background()

	created := do(t, h, http.MethodPost, "/public/sellers", publicBodyFor("9876500400", email, "Claim Store"), nil)
	if created.Code != http.StatusCreated {
		t.Fatalf("public create status = %d body=%s", created.Code, created.Body.String())
	}
	var application Seller
	if err := json.Unmarshal(created.Body.Bytes(), &application); err != nil {
		t.Fatal(err)
	}

	// Super Admin asks for a GSTIN document on the still-unclaimed row.
	adminHeaders := map[string]string{"X-Dev-User": "admin-claim", "X-Dev-Role": "SUPER_ADMIN", "X-Dev-State": "TN"}
	asked := do(t, h, http.MethodPost, fmt.Sprintf("/sellers/%s/document-requests", application.SellerID),
		`{"docType":"GSTIN","note":"Please upload a sharp photo of the certificate"}`, adminHeaders)
	if asked.Code != http.StatusCreated {
		t.Fatalf("document request status = %d body=%s", asked.Code, asked.Body.String())
	}
	var askedBody struct {
		DocumentRequestDelivery string `json:"documentRequestDelivery"`
		DocumentRequestPhone    string `json:"documentRequestPhone"`
	}
	if err := json.Unmarshal(asked.Body.Bytes(), &askedBody); err != nil {
		t.Fatal(err)
	}
	if askedBody.DocumentRequestDelivery != "queued_unclaimed" {
		t.Fatalf("delivery = %q, want queued_unclaimed (the row has no account yet)", askedBody.DocumentRequestDelivery)
	}
	if askedBody.DocumentRequestPhone == "" {
		t.Fatal("documentRequestPhone is empty: the portal cannot tell the admin which number to ask for")
	}

	var linkedBefore *string
	if err := pool.QueryRow(ctx, `select user_id from sellers.sellers where seller_id = $1`,
		application.SellerID).Scan(&linkedBefore); err != nil {
		t.Fatal(err)
	}
	if linkedBefore != nil {
		t.Fatalf("user_id = %q before the merchant signed in, want NULL", *linkedBefore)
	}

	// The merchant installs the app and signs in with the same number.
	applicant := map[string]string{"X-Dev-User": "app-user-claim", "X-Dev-Phone": "+919876500400"}
	me := do(t, h, http.MethodGet, "/sellers/me", "", applicant)
	if me.Code != http.StatusOK {
		t.Fatalf("GET /sellers/me status = %d body=%s", me.Code, me.Body.String())
	}
	var claimed Seller
	if err := json.Unmarshal(me.Body.Bytes(), &claimed); err != nil {
		t.Fatal(err)
	}
	if claimed.SellerID != application.SellerID {
		t.Fatalf("claimed seller = %q, want the web application %q", claimed.SellerID, application.SellerID)
	}
	if claimed.Status != "PENDING_REVIEW" {
		t.Fatalf("claimed status = %q, want PENDING_REVIEW", claimed.Status)
	}

	var linkedAfter string
	var otpVerified *bool
	if err := pool.QueryRow(ctx, `select coalesce(user_id,''), otp_verified from sellers.sellers where seller_id = $1`,
		application.SellerID).Scan(&linkedAfter, &otpVerified); err != nil {
		t.Fatal(err)
	}
	if linkedAfter != "app-user-claim" {
		t.Fatalf("user_id = %q after claim, want app-user-claim", linkedAfter)
	}
	if otpVerified == nil || !*otpVerified {
		t.Fatal("otp_verified should be true after a phone claim")
	}

	// The queued request is now the applicant's to fulfil.
	requests := do(t, h, http.MethodGet, "/sellers/me/document-requests", "", applicant)
	if requests.Code != http.StatusOK {
		t.Fatalf("document requests status = %d body=%s", requests.Code, requests.Body.String())
	}
	var pending []DocumentRequest
	if err := json.Unmarshal(requests.Body.Bytes(), &pending); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, req := range pending {
		if req.DocType == "GSTIN" && req.Status == "PENDING" {
			found = true
		}
	}
	if !found {
		t.Fatalf("pending GSTIN request not visible after the claim: %s", requests.Body.String())
	}

	// A different account that somehow presents the same number must not take the application over.
	other := do(t, h, http.MethodGet, "/sellers/me", "",
		map[string]string{"X-Dev-User": "app-user-other", "X-Dev-Phone": "+919876500400"})
	if other.Code != http.StatusNotFound {
		t.Fatalf("second account status = %d, want 404 (a claimed application is never re-claimed)", other.Code)
	}
}
