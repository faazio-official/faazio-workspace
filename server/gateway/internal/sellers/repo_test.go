package sellers

import (
	"context"
	"errors"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/jackc/pgx/v5"
)

func TestSellerLifecycle(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	s, err := repo.Create(ctx, "user-test-1", Seller{
		OwnerName: "A. Kaur",
		GSTIN:     "29ABCDE1234F1ZW", PAN: "ABCDE1234F", BusinessAddress: "1 Test St",
		ContactPhone: "+91 9000000000", ContactEmail: "test@example.com", StateCode: "KA",
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from directory.stores where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id = $1`, s.SellerID)
	})
	if s.Status != "PENDING_REVIEW" || s.SellerID == "" || s.StateCode != "KA" {
		t.Fatalf("unexpected created seller: %+v", s)
	}

	got, ok, err := repo.ByID(ctx, s.SellerID)
	if err != nil || !ok || got.OwnerName != "A. Kaur" {
		t.Fatalf("ByID: ok=%v err=%v seller=%+v", ok, err, got)
	}

	byUser, ok, err := repo.GetByUserID(ctx, "user-test-1")
	if err != nil || !ok || byUser.SellerID != s.SellerID {
		t.Fatalf("GetByUserID: ok=%v err=%v seller=%+v", ok, err, byUser)
	}
	if _, ok, _ := repo.GetByUserID(ctx, "user-does-not-exist"); ok {
		t.Fatal("GetByUserID returned a row for an unknown user")
	}

	rejected, ok, err := repo.SetStatus(ctx, s.SellerID, "REJECTED", "illegible passbook", "admin-test")
	if err != nil || !ok || rejected.Status != "REJECTED" || rejected.RejectionReason != "illegible passbook" {
		t.Fatalf("SetStatus(REJECTED): ok=%v err=%v seller=%+v", ok, err, rejected)
	}

	active, ok, err := repo.SetStatus(ctx, s.SellerID, "ACTIVE", "", "admin-test")
	if err != nil || !ok || active.Status != "ACTIVE" || active.RejectionReason != "" {
		t.Fatalf("SetStatus(ACTIVE): ok=%v err=%v seller=%+v", ok, err, active)
	}
	if _, ok, _ := repo.SetStatus(ctx, "sel-does-not-exist", "ACTIVE", "", "admin-test"); ok {
		t.Fatal("SetStatus on missing seller must report ok=false")
	}

	doc, err := repo.AddKYC(ctx, KycDocument{SellerID: s.SellerID, DocType: "GSTIN", FileKey: "kyc/" + s.SellerID + "/gstin.pdf"})
	if err != nil || doc.KycID == "" {
		t.Fatalf("AddKYC: err=%v doc=%+v", err, doc)
	}
	docs, err := repo.KYC(ctx, s.SellerID)
	if err != nil || len(docs) != 1 {
		t.Fatalf("KYC: err=%v docs=%d", err, len(docs))
	}

	if _, err := repo.UpsertBankAccount(ctx, BankAccount{SellerID: s.SellerID, AccountNumberMasked: "****1234", IFSC: "HDFC0001234", BeneficiaryName: "Test Traders"}); err != nil {
		t.Fatalf("UpsertBankAccount insert: %v", err)
	}
	b, err := repo.UpsertBankAccount(ctx, BankAccount{SellerID: s.SellerID, AccountNumberMasked: "****9999", IFSC: "HDFC0001234", BeneficiaryName: "Test Traders"})
	if err != nil {
		t.Fatalf("UpsertBankAccount update: %v", err)
	}
	if b.AccountNumberMasked != "****9999" {
		t.Fatalf("upsert must replace the masked number, got %q", b.AccountNumberMasked)
	}

	list, err := repo.List(ctx, ListFilter{StateCode: "KA", Status: "ACTIVE"})
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	found := false
	for _, item := range list {
		if item.SellerID == s.SellerID {
			found = true
		}
	}
	if !found {
		t.Fatalf("List(KA, ACTIVE) missing %s", s.SellerID)
	}
}

func TestSellerPersistenceErrorWrapsStage(t *testing.T) {
	wrapped := &sellerPersistenceError{stage: "write_store", err: errors.New("write failed")}
	var staged interface{ PersistenceStage() string }
	if !errors.As(wrapped, &staged) || staged.PersistenceStage() != "write_store" {
		t.Fatalf("stage not preserved: %v", wrapped)
	}
	if !errors.Is(wrapped, wrapped.err) {
		t.Fatal("underlying error not preserved")
	}
}

func strPtr(s string) *string { return &s }

func TestProfilePatchMergeAndKYCChange(t *testing.T) {
	before := Seller{
		OwnerName: "Owner", GSTIN: "29AAAAA0000A1Z5",
		PAN: "AAAAA0000A", BusinessAddress: "1 Old St", ContactPhone: "+91 9000000000",
		Status: "ACTIVE",
	}
	merged := ProfilePatch{ContactPhone: strPtr("+91 9111111111")}.apply(before)
	if merged.GSTIN != before.GSTIN {
		t.Fatalf("partial patch must leave untouched fields unchanged: %+v", merged)
	}
	// 0197: a profile edit writes the canonical merchant phone, so the stored value is the E.164 form
	// without the display spaces.
	if merged.ContactPhone != "+919111111111" {
		t.Fatalf("contact phone not applied: %q", merged.ContactPhone)
	}
	if kycChanged(before, merged) {
		t.Fatal("a phone-only edit must not count as a KYC change")
	}
	kyc := before
	kyc.GSTIN = "29BBBBB1111B1Z5"
	if !kycChanged(before, kyc) {
		t.Fatal("a GSTIN edit must count as a KYC change")
	}
}

func TestUpdateProfileRequeueSemantics(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	s, err := repo.Create(ctx, "user-profile-test", Seller{
		OwnerName: "P. Test",
		GSTIN:     "29ABCDE1234F1ZW", PAN: "ABCDE1234F", BusinessAddress: "1 Test St",
		ContactPhone: "+91 9000000000", ContactEmail: "profile-test@example.com", StateCode: "KA",
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from sellers.notification_preferences where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.sub_users where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.seller_request_history where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from directory.stores where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id = $1`, s.SellerID)
	})
	if _, ok, err := repo.SetStatus(ctx, s.SellerID, "ACTIVE", "", "admin-test"); err != nil || !ok {
		t.Fatalf("set active: ok=%v err=%v", ok, err)
	}

	// A phone-only edit keeps ACTIVE and does not require re-verification.
	after, ok, err := repo.UpdateProfile(ctx, s.SellerID, ProfilePatch{ContactPhone: strPtr("+91 9222222222")}, "seller-test", true)
	if err != nil || !ok {
		t.Fatalf("phone edit: ok=%v err=%v", ok, err)
	}
	if after.Status != "ACTIVE" {
		t.Fatalf("phone-only edit re-queued the seller: status=%s", after.Status)
	}
	if after.GSTIN != "29ABCDE1234F1ZW" || after.OwnerName != "P. Test" {
		t.Fatalf("partial edit wiped untouched fields: %+v", after)
	}

	// A real KYC change from ACTIVE re-enters review.
	after, ok, err = repo.UpdateProfile(ctx, s.SellerID, ProfilePatch{GSTIN: strPtr("29ZZZZZ9999Z1Z5")}, "seller-test", true)
	if err != nil || !ok {
		t.Fatalf("kyc edit: ok=%v err=%v", ok, err)
	}
	if after.Status != "PENDING_REVIEW" {
		t.Fatalf("KYC edit did not re-queue: status=%s", after.Status)
	}

	// A suspended seller cannot lift the suspension with a KYC edit.
	if _, ok, err := repo.SetStatus(ctx, s.SellerID, "SUSPENDED", "policy", "admin-test"); err != nil || !ok {
		t.Fatalf("suspend: ok=%v err=%v", ok, err)
	}
	after, ok, err = repo.UpdateProfile(ctx, s.SellerID, ProfilePatch{PAN: strPtr("ZZZZZ9999Z")}, "seller-test", true)
	if err != nil || !ok {
		t.Fatalf("suspended kyc edit: ok=%v err=%v", ok, err)
	}
	if after.Status != "SUSPENDED" {
		t.Fatalf("self-service edit lifted a suspension: status=%s", after.Status)
	}
}

func TestNotificationPreferencesAndSubUsers(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	s, err := repo.Create(ctx, "user-settings-test", Seller{
		OwnerName: "S. Test", StateCode: "KA",
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from sellers.notification_preferences where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.sub_users where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.seller_request_history where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id = $1`, s.SellerID)
	})

	prefs, err := repo.GetNotificationPreferences(ctx, s.SellerID)
	if err != nil {
		t.Fatalf("get defaults: %v", err)
	}
	if !prefs.NewOrder || !prefs.LowStock || !prefs.SLABreach || !prefs.Campaigns {
		t.Fatalf("absent row must default all-on: %+v", prefs)
	}
	if _, err := repo.UpsertNotificationPreferences(ctx, s.SellerID, NotificationPreferences{NewOrder: false, LowStock: true, SLABreach: true, Campaigns: true}); err != nil {
		t.Fatalf("upsert: %v", err)
	}
	prefs, err = repo.GetNotificationPreferences(ctx, s.SellerID)
	if err != nil || prefs.NewOrder {
		t.Fatalf("preferences not persisted: %+v err=%v", prefs, err)
	}

	u, token, err := repo.InviteSubUser(ctx, s.SellerID, "Staff One", "staff@example.com", "STAFF", "owner-test")
	if err != nil || u.Status != "PENDING_INVITE" || u.SubUserID == "" || token == "" || u.InviteExpiresAt == "" {
		t.Fatalf("invite: %+v token=%q err=%v", u, token, err)
	}
	if _, _, err := repo.InviteSubUser(ctx, s.SellerID, "Dup", "STAFF@example.com", "VIEWER", "owner-test"); err != ErrSubUserExists {
		t.Fatalf("duplicate invite (case-insensitive) err=%v, want ErrSubUserExists", err)
	}
	rows, err := repo.ListSubUsers(ctx, s.SellerID)
	if err != nil || len(rows) != 1 {
		t.Fatalf("list: len=%d err=%v", len(rows), err)
	}
	if got, ok, err := repo.SubUserByInviteToken(ctx, token); err != nil || !ok || got.SubUserID != u.SubUserID {
		t.Fatalf("token lookup: ok=%v err=%v got=%+v", ok, err, got)
	}
	_, resendTok, err := repo.ResendSubUserInvite(ctx, s.SellerID, u.SubUserID)
	if err != nil || resendTok == "" || resendTok == token {
		t.Fatalf("resend must rotate the token: %q err=%v", resendTok, err)
	}
	if _, ok, _ := repo.SubUserByInviteToken(ctx, token); ok {
		t.Fatal("resending must invalidate the previous invite token")
	}
	token = resendTok
	// AcceptSubUserInvite links the roster row to a real admins.portal_users credential
	// (sub_users_portal_user_fk + portal_users_sub_role_check), so seed one for the sub-user.
	const portalUserID = "pu-test-sub"
	if _, err := pool.Exec(ctx, `
		insert into admins.portal_users
		  (user_id, email, display_name, password_hash, role, seller_id, sub_role, sub_user_id, active, must_change)
		values ($1, $2, 'Staff One', 'x', 'SELLER', $3, $4, $5, true, false)
		on conflict (user_id) do nothing`,
		portalUserID, "staff@example.com", s.SellerID, u.Role, u.SubUserID); err != nil {
		t.Fatalf("seed sub-user credential: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from admins.portal_users where user_id = $1`, portalUserID)
	})
	active, ok, err := repo.AcceptSubUserInvite(ctx, token, portalUserID)
	if err != nil || !ok || active.Status != "ACTIVE" || active.AcceptedAt == "" {
		t.Fatalf("accept: ok=%v err=%v row=%+v", ok, err, active)
	}
	// The accept link is single-use.
	if _, ok, _ := repo.SubUserByInviteToken(ctx, token); ok {
		t.Fatal("an accepted invite token must no longer resolve")
	}
	if _, ok, err := repo.RevokeSubUser(ctx, s.SellerID, u.SubUserID); err != nil || !ok {
		t.Fatalf("revoke: ok=%v err=%v", ok, err)
	}
	if _, ok, err := repo.RevokeSubUser(ctx, s.SellerID, u.SubUserID); err != nil || !ok {
		t.Fatalf("revoke must be idempotent: ok=%v err=%v", ok, err)
	}
	// After revoke the same email can be invited again.
	if _, _, err := repo.InviteSubUser(ctx, s.SellerID, "Staff One", "staff@example.com", "STAFF", "owner-test"); err != nil {
		t.Fatalf("re-invite after revoke: %v", err)
	}
}

// TestFeeChangeRequestLifecycle drives the admin review path over a real fee-change row: read it back
// through the seller history, approve it (which must carry seller_note through its RETURNING list), then
// seed a second request and reject that one. This is the only test that runs the real column lists — a
// mismatch between scanFeeRequest's destinations and any RETURNING clause only fails here.
func TestFeeChangeRequestLifecycle(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	s, err := repo.Create(ctx, "user-fee-test", Seller{
		OwnerName: "F. Test",
		GSTIN:     "29ABCDE1234F1ZW", PAN: "ABCDE1234F", BusinessAddress: "1 Test St",
		ContactPhone: "+91 9000000000", ContactEmail: "fee-test@example.com",
		StateCode: "PY", DistrictCode: "PY0",
	})
	if err != nil {
		t.Fatalf("create seller: %v", err)
	}
	storeID := "store-fee-test-1"
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from sellers.seller_fee_change_requests where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from directory.stores where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id = $1`, s.SellerID)
	})
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, platform_fee_pct, approval_status, fssai_number)
		values ($1, 'FOOD'::app_brand, 'Fee Test Kitchen', $2, 8, 'ACTIVE', '12345678901234')`, storeID, s.SellerID); err != nil {
		t.Fatalf("insert store: %v", err)
	}

	const note = "Rent and packaging costs went up"
	// Sellers no longer file fee-change requests, so the row is seeded directly: only the admin review
	// path (read history → approve → reject) is left to exercise.
	var requestID string
	if err := pool.QueryRow(ctx, `
		insert into sellers.seller_fee_change_requests
		  (request_id, seller_id, store_id, district_code, current_fee_pct, requested_fee_pct, seller_note)
		values ($1,$2,$3,$4,$5,$6,$7)
		returning request_id`,
		"fee-"+shortID(), s.SellerID, storeID, s.DistrictCode, 8, 6, note).Scan(&requestID); err != nil {
		t.Fatalf("insert fee request: %v", err)
	}

	history, err := repo.ListSellerFeeChangeRequests(ctx, s.SellerID)
	if err != nil || len(history) != 1 {
		t.Fatalf("history: len=%d err=%v", len(history), err)
	}
	if history[0].SellerNote != note || history[0].CurrentFeePct != 8 || history[0].RequestedFeePct != 6 {
		t.Fatalf("history lost the seller note or fees: %+v", history[0])
	}
	if history[0].Status != "PENDING" || history[0].StoreID != storeID {
		t.Fatalf("history row has the wrong status/store: %+v", history[0])
	}

	// Approval rewrites the store fee and must return seller_note without a column mismatch.
	_, approved, ok, err := repo.ApproveFeeChangeRequest(ctx, requestID, "admin-test", "looks fine")
	if err != nil || !ok {
		t.Fatalf("approve: ok=%v err=%v", ok, err)
	}
	if approved.Status != "APPROVED" || approved.SellerNote != note {
		t.Fatalf("approved row lost the seller note: %+v", approved)
	}
	var liveFee int
	if err := pool.QueryRow(ctx, `select platform_fee_pct from directory.stores where id = $1`, storeID).Scan(&liveFee); err != nil {
		t.Fatalf("read live fee: %v", err)
	}
	if liveFee != 6 {
		t.Fatalf("approval did not apply the requested fee: got %d want 6", liveFee)
	}

	// A fresh request after approval, then reject it (the second RETURNING list).
	var secondID string
	if err := pool.QueryRow(ctx, `
		insert into sellers.seller_fee_change_requests
		  (request_id, seller_id, store_id, district_code, current_fee_pct, requested_fee_pct)
		values ($1,$2,$3,$4,$5,$6)
		returning request_id`,
		"fee-"+shortID(), s.SellerID, storeID, s.DistrictCode, 6, 9).Scan(&secondID); err != nil {
		t.Fatalf("second request after approval: %v", err)
	}
	rejected, ok, err := repo.RejectFeeChangeRequest(ctx, secondID, "admin-test", "too high")
	if err != nil || !ok {
		t.Fatalf("reject: ok=%v err=%v", ok, err)
	}
	if rejected.Status != "REJECTED" || rejected.ReviewReason != "too high" {
		t.Fatalf("rejected row is wrong: %+v", rejected)
	}
}

// TestVendorsProjectShopLocation guards the admin detail read: a shop's own address and map pin are
// written to directory.stores at onboarding and must come back from DetailByID (the review page
// previously showed only the fee, so an operator could not verify where a shop actually is).
func TestFulfilLicenceSyncsStoreColumns(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	s, err := repo.CreateExtended(ctx, "user-licence-sync-1", Seller{
		OwnerName: "C. Menon",
		GSTIN:     "32ABCDE1234F1Z9", PAN: "ABCDE1234F", BusinessAddress: "4 Licence St",
		ContactPhone: "+91 9000000077", ContactEmail: "licence-sync@example.com", StateCode: "KL",
	}, nil, nil, []VendorSeed{
		{Name: "Food Shop", App: "FOOD", StateCode: "KL", Address: "1 Food St", Phone: "+91 9000000001", Hours: "9-9", PlatformFeePct: 10},
		{Name: "Mart Shop", App: "MART", StateCode: "KL", Address: "2 Mart St", Phone: "+91 9000000002", Hours: "9-9", PlatformFeePct: 10},
		{Name: "Pharma Shop", App: "PHARMA", StateCode: "KL", Address: "3 Pill St", Phone: "+91 9000000003", Hours: "9-9", PlatformFeePct: 10},
	}, nil, nil)
	if err != nil {
		t.Fatalf("create with vendors: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from sellers.document_requests where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.kyc_documents where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from directory.stores where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id = $1`, s.SellerID)
	})

	d, ok, err := repo.DetailByID(ctx, s.SellerID)
	if err != nil || !ok || len(d.Vendors) != 3 {
		t.Fatalf("detail: ok=%v err=%v vendors=%d", ok, err, len(d.Vendors))
	}
	storeByApp := map[string]string{}
	for _, v := range d.Vendors {
		storeByApp[v.App] = v.StoreID
	}

	// Each licence class must reach the shop row the admin card renders (fssai_* for FOOD/MART,
	// drug_license_* for PHARMA) in the same transaction as the KYC history row.
	cases := []struct {
		docType, app, wantKey, wantAsset string
		wantDrugKey, wantDrugAsset       string
	}{
		{"FSSAI", "FOOD", "kyc/fssai.pdf", "asset-fssai", "", ""},
		{"SHOP_LICENSE", "MART", "kyc/shop-registration.pdf", "asset-shop", "", ""},
		{"DRUG_LICENSE", "PHARMA", "", "", "kyc/drug-licence.pdf", "asset-drug"},
	}
	for _, c := range cases {
		req, err := repo.CreateDocumentRequest(ctx, s.SellerID, c.docType, "", "admin-test", storeByApp[c.app])
		if err != nil {
			t.Fatalf("%s: create request: %v", c.docType, err)
		}
		if req.StoreID != storeByApp[c.app] {
			t.Fatalf("%s: request did not keep store_id: %+v", c.docType, req)
		}
		fileKey, assetID := c.wantKey, c.wantAsset
		if c.docType == "DRUG_LICENSE" {
			fileKey, assetID = c.wantDrugKey, c.wantDrugAsset
		}
		fulfilled, err := repo.FulfillDocumentRequest(ctx, req.RequestID, s.SellerID, fileKey, assetID)
		if err != nil {
			t.Fatalf("%s: fulfil: %v", c.docType, err)
		}
		if fulfilled.Status != "FULFILLED" {
			t.Fatalf("%s: request not fulfilled: %+v", c.docType, fulfilled)
		}

		var kycKey, kycAsset string
		if err := pool.QueryRow(ctx, `
			select file_key, coalesce(asset_id, '') from sellers.kyc_documents
			 where seller_id = $1 and doc_type = $2::kyc_doc_type
			 order by uploaded_at desc limit 1`, s.SellerID, c.docType).Scan(&kycKey, &kycAsset); err != nil {
			t.Fatalf("%s: kyc row missing: %v", c.docType, err)
		}
		if kycKey != fileKey || kycAsset != assetID {
			t.Fatalf("%s: kyc row = (%q,%q), want (%q,%q)", c.docType, kycKey, kycAsset, fileKey, assetID)
		}

		var gotKey, gotAsset, drugKey, drugAsset string
		if err := pool.QueryRow(ctx, `
			select coalesce(fssai_cert_key, ''), coalesce(fssai_cert_asset_id, ''),
			       coalesce(drug_license_cert_key, ''), coalesce(drug_license_cert_asset_id, '')
			  from directory.stores where id = $1`, storeByApp[c.app]).Scan(&gotKey, &gotAsset, &drugKey, &drugAsset); err != nil {
			t.Fatalf("%s: store row missing: %v", c.docType, err)
		}
		wantKey, wantAsset := c.wantKey, c.wantAsset
		if c.docType == "DRUG_LICENSE" {
			wantKey, wantAsset = c.wantDrugKey, c.wantDrugAsset
			// The fssai_* pair of a pharmacy shop must stay untouched by a drug-licence fulfilment.
			if gotKey != "" || gotAsset != "" {
				t.Fatalf("%s: pharmacy fssai_* pair was written: (%q,%q)", c.docType, gotKey, gotAsset)
			}
			gotKey, gotAsset = drugKey, drugAsset
		} else if drugKey != "" || drugAsset != "" {
			t.Fatalf("%s: drug_license_* pair was written by a non-pharmacy document: (%q,%q)", c.docType, drugKey, drugAsset)
		}
		if gotKey != wantKey || gotAsset != wantAsset {
			t.Fatalf("%s: shop %s = (%q,%q), want (%q,%q)", c.docType, c.app, gotKey, gotAsset, wantKey, wantAsset)
		}
	}

	// An account-level licence request (no shop named, as older admin asks were) still has to reach a
	// shop of the document's own brand rather than failing silently.
	req, err := repo.CreateDocumentRequest(ctx, s.SellerID, "DRUG_LICENSE", "", "admin-test", "")
	if err != nil {
		t.Fatalf("legacy request: %v", err)
	}
	if _, err := repo.FulfillDocumentRequest(ctx, req.RequestID, s.SellerID, "kyc/drug-licence-2.pdf", "asset-drug-2"); err != nil {
		t.Fatalf("legacy fulfil: %v", err)
	}
	var drugKey, drugAsset string
	if err := pool.QueryRow(ctx, `
		select coalesce(drug_license_cert_key, ''), coalesce(drug_license_cert_asset_id, '')
		  from directory.stores where id = $1`, storeByApp["PHARMA"]).Scan(&drugKey, &drugAsset); err != nil {
		t.Fatalf("legacy store read: %v", err)
	}
	if drugKey != "kyc/drug-licence-2.pdf" || drugAsset != "asset-drug-2" {
		t.Fatalf("legacy request did not sync the pharmacy row: (%q,%q)", drugKey, drugAsset)
	}
	if _, err := repo.FulfillDocumentRequest(ctx, req.RequestID, s.SellerID, "kyc/again.pdf", "asset-again"); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("second fulfil must be rejected, got %v", err)
	}
}

func TestVendorsProjectShopLocation(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	lat, lng := 10.7905, 78.7047
	s, err := repo.CreateExtended(ctx, "user-loc-1", Seller{
		OwnerName: "B. Kumar",
		GSTIN:     "33ABCDE1234F1Z5", PAN: "ABCDE1234F", BusinessAddress: "9 Test Rd",
		ContactPhone: "+91 9000000099", ContactEmail: "loc-projection@example.com", StateCode: "TN",
	}, nil, nil, []VendorSeed{{
		Name: "Pinned Shop", App: "MART", StateCode: "TN",
		Address: "12 Shop St", Phone: "+91 9000000098", Hours: "9 AM – 9 PM",
		Latitude: &lat, Longitude: &lng, PlatformFeePct: 12,
	}}, nil, nil)
	if err != nil {
		t.Fatalf("create with vendor: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from directory.stores where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id = $1`, s.SellerID)
	})

	d, ok, err := repo.DetailByID(ctx, s.SellerID)
	if err != nil || !ok {
		t.Fatalf("detail: ok=%v err=%v", ok, err)
	}
	if len(d.Vendors) != 1 {
		t.Fatalf("want 1 vendor, got %d", len(d.Vendors))
	}
	v := d.Vendors[0]
	if v.Address != "12 Shop St" || v.Phone != "+91 9000000098" || v.Hours != "9 AM – 9 PM" {
		t.Fatalf("vendor identity not projected: %+v", v)
	}
	if v.Latitude == nil || *v.Latitude != lat || v.Longitude == nil || *v.Longitude != lng {
		t.Fatalf("vendor pin not projected: %+v", v)
	}
}

// TestFoodStoreActivationRequiresFssai guards 0207 from the account side: activating a seller
// publishes every shop it owns, so the check refuses the activation while a Food shop carries no
// valid 14-digit FSSAI number — on the account verdict and on the per-shop approval alike — and
// lets it through once the licence is recorded.
func TestFoodStoreActivationRequiresFssai(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	s, err := repo.Create(ctx, "user-fssai-gate-1", Seller{
		OwnerName: "G. Gate",
		GSTIN:     "33ABCDE1234F1Z5", PAN: "ABCDE1234F", BusinessAddress: "1 Gate St",
		ContactPhone: "+91 9000000010", ContactEmail: "fssai-gate@example.com", StateCode: "TN",
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	storeID := "store-fssai-gate-1"
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from directory.stores where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id = $1`, s.SellerID)
	})
	// A Food shop filed for review: no licence yet (every insert stores an absent number as NULL) and
	// deliberately unpublished, because `is_live` defaults to true and 0207 refuses that without one.
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, platform_fee_pct, approval_status, is_live)
		values ($1, 'FOOD'::app_brand, 'Gate Kitchen', $2, 8, 'PENDING_REVIEW', false)`, storeID, s.SellerID); err != nil {
		t.Fatalf("insert store: %v", err)
	}

	if _, ok, err := repo.SetStatus(ctx, s.SellerID, "ACTIVE", "", "admin-test"); !isFoodFssaiViolation(err) || ok {
		t.Fatalf("activation without an FSSAI must hit the check: ok=%v err=%v", ok, err)
	}
	if _, ok, err := repo.UpdateStoreApplication(ctx, s.SellerID, storeID, StoreApplicationUpdate{ApprovalStatus: "ACTIVE"}); !isFoodFssaiViolation(err) || ok {
		t.Fatalf("approving a Food shop without an FSSAI must hit the check: ok=%v err=%v", ok, err)
	}

	// The admin corrects the licence on the same per-shop write the console uses, and the verdict
	// stays as it was because it was not sent.
	if _, ok, err := repo.UpdateStoreApplication(ctx, s.SellerID, storeID, StoreApplicationUpdate{
		FSSAINumber: "12345678901234", FSSAIFileKey: "kyc/fssai.pdf", FSSAIAssetID: "asset-fssai",
	}); err != nil || !ok {
		t.Fatalf("admin licence write: ok=%v err=%v", ok, err)
	}
	var number, key string
	if err := pool.QueryRow(ctx,
		`select fssai_number, coalesce(fssai_cert_key,'') from directory.stores where id = $1`, storeID).
		Scan(&number, &key); err != nil || number != "12345678901234" || key != "kyc/fssai.pdf" {
		t.Fatalf("the licence was not stored: number=%q key=%q err=%v", number, key, err)
	}
	if _, ok, err := repo.SetStatus(ctx, s.SellerID, "ACTIVE", "", "admin-test"); err != nil || !ok {
		t.Fatalf("activation with a valid FSSAI: ok=%v err=%v", ok, err)
	}
	var live bool
	if err := pool.QueryRow(ctx, `select is_live from directory.stores where id = $1`, storeID).Scan(&live); err != nil || !live {
		t.Fatalf("the food shop was not published: live=%v err=%v", live, err)
	}
}

// TestStoreApplicationLicenceOtherBrands guards the Super Admin's licence correction on a shop that is
// not FOOD (0207): a MART shop keeps its registration certificate in the fssai_* pair, so its own
// number shape is a valid write there, a PHARMA shop's licence lands in the drug_license_* pair, and a
// certificate-only correction leaves the number that is already stored in place.
func TestStoreApplicationLicenceOtherBrands(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	s, err := repo.Create(ctx, "user-licence-brands-1", Seller{
		OwnerName: "L. Brands",
		GSTIN:     "33ABCDE1234F1Z5", PAN: "ABCDE1234F", BusinessAddress: "2 Brands St",
		ContactPhone: "+91 9000000011", ContactEmail: "licence-brands@example.com", StateCode: "TN",
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	storeIDs := map[string]string{"MART": "store-licence-brands-mart", "PHARMA": "store-licence-brands-pharma"}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from directory.stores where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id = $1`, s.SellerID)
	})
	for app, storeID := range storeIDs {
		if _, err := pool.Exec(ctx, `
			insert into directory.stores (id, app, name, seller_id, platform_fee_pct, approval_status, is_live)
			values ($1, $2::app_brand, $3, $4, 8, 'PENDING_REVIEW', false)`,
			storeID, app, app+" Shop", s.SellerID); err != nil {
			t.Fatalf("insert %s store: %v", app, err)
		}
	}

	// A Mart shop's registration certificate carries the state's own shape, not an FSSAI's 14 digits.
	if _, ok, err := repo.UpdateStoreApplication(ctx, s.SellerID, storeIDs["MART"], StoreApplicationUpdate{
		FSSAINumber: "TN/12/3456/2024", FSSAIFileKey: "kyc/mart.pdf", FSSAIAssetID: "asset-mart",
	}); err != nil || !ok {
		t.Fatalf("mart licence write: ok=%v err=%v", ok, err)
	}
	// The admin replaces an unreadable drug licence with the number it keeps: a certificate-only
	// correction must leave the stored number in place rather than clear it.
	if _, ok, err := repo.UpdateStoreApplication(ctx, s.SellerID, storeIDs["PHARMA"], StoreApplicationUpdate{
		DrugLicenseNumber: "TN-PH-12345", DrugLicenseFileKey: "kyc/drug.pdf", DrugLicenseAssetID: "asset-drug",
	}); err != nil || !ok {
		t.Fatalf("drug licence write: ok=%v err=%v", ok, err)
	}
	if _, ok, err := repo.UpdateStoreApplication(ctx, s.SellerID, storeIDs["PHARMA"], StoreApplicationUpdate{
		DrugLicenseFileKey: "kyc/drug-2.pdf", DrugLicenseAssetID: "asset-drug-2",
	}); err != nil || !ok {
		t.Fatalf("drug certificate-only write: ok=%v err=%v", ok, err)
	}

	var martNumber, martKey, drugNumber, drugKey, drugAsset string
	if err := pool.QueryRow(ctx, `
		select fssai_number, coalesce(fssai_cert_key,''),
		       drug_license_number, coalesce(drug_license_cert_key,''), coalesce(drug_license_cert_asset_id,'')
		  from directory.stores where id = $1`, storeIDs["PHARMA"]).
		Scan(&martNumber, &martKey, &drugNumber, &drugKey, &drugAsset); err != nil {
		t.Fatalf("read pharma store: %v", err)
	}
	if drugNumber != "TN-PH-12345" || drugKey != "kyc/drug-2.pdf" || drugAsset != "asset-drug-2" {
		t.Fatalf("the drug licence was not corrected: number=%q key=%q asset=%q", drugNumber, drugKey, drugAsset)
	}
	if martNumber != "" || martKey != "" {
		t.Fatalf("the pharma write reached the fssai pair: number=%q key=%q", martNumber, martKey)
	}

	if err := pool.QueryRow(ctx, `
		select fssai_number, coalesce(fssai_cert_key,'') from directory.stores where id = $1`,
		storeIDs["MART"]).Scan(&martNumber, &martKey); err != nil {
		t.Fatalf("read mart store: %v", err)
	}
	if martNumber != "TN/12/3456/2024" || martKey != "kyc/mart.pdf" {
		t.Fatalf("the mart licence was not stored: number=%q key=%q", martNumber, martKey)
	}
}
