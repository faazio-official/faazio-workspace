package sellers

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/faazio/server/gateway/internal/portal"
)

// TestSubmitRefusesLoginEmailInUse pins the submission half of the 1:1 identity lock: an email
// that already owns a live portal login is refused BEFORE any seller row is written, on both the
// landing page and the app route, with 409 login_email_in_use that names the account and the
// credential holding the address (portalLoginExists, existingSellerId, existingUserId). No seller
// row nobody could ever sign in to is created.
//
// The holder's contact_email is rotated after approval (the login keeps the approved address), so
// the collision is the portal LOGIN the address owns — not the seller row it was filed with.
func TestSubmitRefusesLoginEmailInUse(t *testing.T) {
	pool := testenv.Pool(t)
	h := provisionRouter(t, pool)
	ctx := context.Background()
	const (
		loginEmail   = "lock-login@example.com"
		rotatedEmail = "lock-login-rotated@example.com"
		holderPhone  = "9876500410"
		ownerPhone   = "9876500411"
		shopPhone    = "9876500412"
		appPhone     = "9876500413"
	)
	cleanupMerchantAccounts(t, pool, loginEmail, rotatedEmail)

	holder := createTestSellerBody(t, h, "user-lock-holder", holderPhone,
		merchantBody(holderPhone, loginEmail, "Lock Holder"))
	if code, body := approveAsDistrictAdmin(t, h, holder.SellerID); code != http.StatusOK {
		t.Fatalf("holder approval = %d body=%s", code, body)
	}
	login, ok, err := portal.New(pool).BySellerID(ctx, holder.SellerID)
	if err != nil || !ok || !strings.EqualFold(login.Email, loginEmail) {
		t.Fatalf("holder login: ok=%v err=%v login=%+v", ok, err, login)
	}
	if _, err := pool.Exec(ctx, `update sellers.sellers set contact_email = $2 where seller_id = $1`,
		holder.SellerID, rotatedEmail); err != nil {
		t.Fatalf("rotate holder contact email: %v", err)
	}

	type conflictBody struct {
		Code               string `json:"code"`
		Message            string `json:"message"`
		MatchedField       string `json:"matchedField"`
		PortalLoginExists  bool   `json:"portalLoginExists"`
		ExistingSellerID   string `json:"existingSellerId"`
		ExistingUserID     string `json:"existingUserId"`
		Status             string `json:"status"`
		BusinessName       string `json:"businessName"`
		Error              struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}

	// Landing page: the address already owns a sign-in, so the submission is refused on it.
	rec := do(t, h, http.MethodPost, "/public/sellers",
		publicBodyForShop(ownerPhone, shopPhone, loginEmail, "Lock Applicant"), nil)
	if rec.Code != http.StatusConflict {
		t.Fatalf("public submit on a live login email = %d body=%s, want 409", rec.Code, rec.Body.String())
	}
	var got conflictBody
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode conflict %s: %v", rec.Body.String(), err)
	}
	if got.Code != LoginEmailTakenCode || got.Error.Code != LoginEmailTakenCode {
		t.Fatalf("code = %q / error.code = %q, want %q", got.Code, got.Error.Code, LoginEmailTakenCode)
	}
	if got.Message != LoginEmailTakenMessage || got.Error.Message != LoginEmailTakenMessage {
		t.Fatalf("message = %q / error.message = %q, want the login copy", got.Message, got.Error.Message)
	}
	if got.MatchedField != "login_email" || !got.PortalLoginExists {
		t.Fatalf("conflict = %+v, want matchedField login_email with portalLoginExists", got)
	}
	if got.ExistingSellerID != holder.SellerID || got.ExistingUserID != login.UserID {
		t.Fatalf("conflict names %q/%q, want the holder %q and its login %q",
			got.ExistingSellerID, got.ExistingUserID, holder.SellerID, login.UserID)
	}

	// App route: the same address is refused the same way, before any row is written.
	appRec := do(t, h, http.MethodPost, "/sellers",
		merchantBody(appPhone, loginEmail, "Lock App Applicant"),
		map[string]string{"X-Dev-User": "user-lock-applicant", "X-Dev-Phone": appPhone})
	if appRec.Code != http.StatusConflict {
		t.Fatalf("app submit on a live login email = %d body=%s, want 409", appRec.Code, appRec.Body.String())
	}
	got = conflictBody{}
	if err := json.Unmarshal(appRec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode app conflict %s: %v", appRec.Body.String(), err)
	}
	if got.Code != LoginEmailTakenCode || got.MatchedField != "login_email" || !got.PortalLoginExists {
		t.Fatalf("app conflict = %+v, want %q on login_email", got, LoginEmailTakenCode)
	}

	// Neither submission left a seller row behind.
	var rows int
	if err := pool.QueryRow(ctx, `
		select count(*) from sellers.sellers
		 where lower(contact_email) = lower($1)
		    or right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) in ($2, $3)`,
		loginEmail, ownerPhone, appPhone).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 0 {
		t.Fatalf("seller rows created for the refused submissions = %d, want 0", rows)
	}
}

// TestClaimByEmailLinksUnclaimedWebApplication pins the Customer App join by email: a landing-page
// application is written with user_id NULL, and a signed-in shopper whose verified email is that
// application's contact email claims that ONE seller_id on GET /sellers/me — audited as
// SELLER_CLAIM — instead of filing a second seller row. The email claim proves the login identity,
// so it never marks the phone as verified, and a second account presenting the same address can
// never take a claimed application over.
func TestClaimByEmailLinksUnclaimedWebApplication(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)
	ctx := context.Background()
	const (
		email = "claim-by-email@example.com"
		phone = "9876500420"
	)
	cleanupMerchantAccounts(t, pool, email)

	created := do(t, h, http.MethodPost, "/public/sellers",
		publicBodyFor("+91"+phone, email, "Claim Email Store"), nil)
	if created.Code != http.StatusCreated {
		t.Fatalf("public create status = %d body=%s", created.Code, created.Body.String())
	}
	var application Seller
	if err := json.Unmarshal(created.Body.Bytes(), &application); err != nil {
		t.Fatal(err)
	}

	var linkedBefore *string
	if err := pool.QueryRow(ctx, `select user_id from sellers.sellers where seller_id = $1`,
		application.SellerID).Scan(&linkedBefore); err != nil {
		t.Fatal(err)
	}
	if linkedBefore != nil {
		t.Fatalf("user_id = %q before the shopper signed in, want NULL", *linkedBefore)
	}

	// Signed in on the app with the verified email (and no phone claim): the row is claimed.
	shopper := map[string]string{"X-Dev-User": "app-user-email-claim", "X-Dev-Email": "Claim-By-Email@example.com"}
	me := do(t, h, http.MethodGet, "/sellers/me", "", shopper)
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

	var linkedAfter string
	var otpVerified *bool
	if err := pool.QueryRow(ctx, `
		select coalesce(user_id,''), otp_verified from sellers.sellers where seller_id = $1`,
		application.SellerID).Scan(&linkedAfter, &otpVerified); err != nil {
		t.Fatal(err)
	}
	if linkedAfter != "app-user-email-claim" {
		t.Fatalf("user_id = %q after claim, want app-user-email-claim", linkedAfter)
	}
	if otpVerified != nil && *otpVerified {
		t.Fatal("an email claim proves the login identity, never the phone: otp_verified must stay unset")
	}

	var rows int
	if err := pool.QueryRow(ctx, `
		select count(*) from sellers.sellers where lower(contact_email) = lower($1)`, email).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 1 {
		t.Fatalf("seller rows for one email = %d, want the single claimed row", rows)
	}

	// A different account presenting the same email must not take the claimed row over.
	other := do(t, h, http.MethodGet, "/sellers/me", "",
		map[string]string{"X-Dev-User": "app-user-email-other", "X-Dev-Email": email})
	if other.Code != http.StatusNotFound {
		t.Fatalf("second account status = %d, want 404 (a claimed row is never re-claimed)", other.Code)
	}
}

// TestClaimByPhoneLinksSingleSellerID pins the phone-side claim on the same 1:1 lock: a web
// application keyed by the verified phone is bound to the signed-in shopper (user_id plus
// otp_verified), and a second account presenting the same number is a 404.
func TestClaimByPhoneLinksSingleSellerID(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)
	ctx := context.Background()
	const (
		email = "claim-lock-phone@example.com"
		phone = "9876500430"
	)
	cleanupMerchantAccounts(t, pool, email)

	created := do(t, h, http.MethodPost, "/public/sellers",
		publicBodyFor("+91"+phone, email, "Claim Lock Phone Store"), nil)
	if created.Code != http.StatusCreated {
		t.Fatalf("public create status = %d body=%s", created.Code, created.Body.String())
	}
	var application Seller
	if err := json.Unmarshal(created.Body.Bytes(), &application); err != nil {
		t.Fatal(err)
	}

	shopper := map[string]string{"X-Dev-User": "app-user-phone-lock", "X-Dev-Phone": "+91" + phone}
	me := do(t, h, http.MethodGet, "/sellers/me", "", shopper)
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

	var linked string
	var otpVerified *bool
	if err := pool.QueryRow(ctx, `
		select coalesce(user_id,''), otp_verified from sellers.sellers where seller_id = $1`,
		application.SellerID).Scan(&linked, &otpVerified); err != nil {
		t.Fatal(err)
	}
	if linked != "app-user-phone-lock" {
		t.Fatalf("user_id = %q after claim, want app-user-phone-lock", linked)
	}
	if otpVerified == nil || !*otpVerified {
		t.Fatal("otp_verified should be true after a phone claim")
	}

	other := do(t, h, http.MethodGet, "/sellers/me", "",
		map[string]string{"X-Dev-User": "app-user-phone-other", "X-Dev-Phone": "+91" + phone})
	if other.Code != http.StatusNotFound {
		t.Fatalf("second account status = %d, want 404 (a claimed application is never re-claimed)", other.Code)
	}
}
