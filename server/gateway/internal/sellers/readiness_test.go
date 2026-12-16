package sellers

import (
	"context"
	"errors"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// TestOwnerPhoneBlocksSecondAccount pins the 1:1 seller identity lock: one shop phone, one OWNER
// phone and one contact email each identify one account. The duplicate guard resolves a reused shop
// phone to the account that holds it ("shop_phone"), a reused contact email ("email") and a reused
// OWNER phone ("phone") to theirs — so a second application under the same owner number, even with
// a fresh shop phone and a fresh contact email, is never a second account. Only a submission whose
// three identifiers are all fresh is clear. Reusing the first account's shop phone is still refused
// by the database with ErrShopPhoneTaken.
func TestOwnerPhoneBlocksSecondAccount(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	const (
		emailA  = "truth-a@example.com"
		emailB  = "truth-b@example.com"
		emailC  = "truth-c@example.com"
		ownerNo = "9876510001"
		shopA   = "9876510010"
		shopC   = "9876510011"
	)
	dropMerchant(t, pool, emailA, ownerNo)
	dropMerchant(t, pool, emailB, ownerNo)
	dropMerchant(t, pool, emailC, ownerNo)
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from directory.stores where
			right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) in ($1,$2)`, shopA, shopC)
	})

	seed := func(email, shopPhone string) (Seller, error) {
		return repo.CreateExtended(ctx, "", Seller{
			OwnerName: "Owner " + email, PAN: "ABCDE1234F", GSTIN: "33ABCDE1234F1Z5",
			BusinessAddress: "1 Test Road", ContactPhone: ownerNo, ContactEmail: email,
			StateCode: "TN", DistrictCode: "TCH",
		}, nil, nil, []VendorSeed{{
			Name: "Shop " + email, App: "MART", StateCode: "TN", Address: "1 Test Road", Phone: shopPhone,
		}}, nil, nil)
	}

	first, err := seed(emailA, shopA)
	if err != nil {
		t.Fatalf("seed first account: %v", err)
	}
	// The same shop phone on a different email: one shop phone, one account (0232).
	if _, err := seed(emailB, shopA); !errors.Is(err, ErrShopPhoneTaken) {
		t.Fatalf("second account on the same shop phone = %v, want ErrShopPhoneTaken", err)
	}

	// The duplicate guard resolves a reused shop phone to the account that holds it and says so.
	app, found, err := repo.FindActiveConflict(ctx, shopA, "", "")
	if err != nil || !found {
		t.Fatalf("guard lookup found=%v err=%v, want the shop phone owner", found, err)
	}
	if app.MatchedField != "shop_phone" || app.SellerID != first.SellerID {
		t.Fatalf("guard = %+v, want the shop phone owner %q", app, first.SellerID)
	}
	// A submission reusing the contact email is refused on the email as well.
	app, found, err = repo.FindActiveConflict(ctx, "", "", emailA)
	if err != nil || !found || app.MatchedField != "email" {
		t.Fatalf("email guard = %+v found=%v err=%v, want the existing account on the email", app, found, err)
	}
	// A fresh shop phone and a fresh email do NOT collide — the OWNER phone is the identifier that
	// does now, so the second account is refused on the owner phone.
	app, found, err = repo.FindActiveConflict(ctx, shopC, ownerNo, emailC)
	if err != nil || !found {
		t.Fatalf("owner phone guard found=%v err=%v, want the existing account", found, err)
	}
	if app.MatchedField != "phone" || app.SellerID != first.SellerID {
		t.Fatalf("owner phone guard = %+v, want the owner phone owner %q", app, first.SellerID)
	}
	// A submission whose three identifiers are all fresh is clear.
	if _, found, err := repo.FindActiveConflict(ctx, "9876510012", "9876510013", "truth-new@example.com"); err != nil || found {
		t.Fatalf("fresh shop phone + owner phone + email guard found=%v err=%v, want no conflict", found, err)
	}
}

// TestReadinessComputesEveryMissingStep walks the computed "Set up your shop" verdict: a complete
// account is ready, and clearing the phone proof, an agreement or a document immediately reports the
// exact step that is missing (0232).
func TestReadinessComputesEveryMissingStep(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	sellerID := "sel-ready-" + shortID()
	storeID := "store-ready-" + shortID()
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers
		  (seller_id, owner_name, gstin, pan, address, phone, state_code, district_code, otp_verified, otp_verified_at)
		values ($1,'Ready Owner','33ABCDE1234F1Z5','ABCDE1234F','1 Test Road','+919876511111',
		        'TN','TCH', true, now())`, sellerID); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into sellers.bank_accounts (bank_account_id, seller_id, bank_name, account_number_masked, ifsc, beneficiary_name, upi_id)
		values ($1,$2,'Test Bank','********1234','HDFC0001234','Ready Owner','')`,
		"bank-"+shortID(), sellerID); err != nil {
		t.Fatalf("seed bank: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, state_code, address, phone, latitude, longitude, approval_status)
		values ($1,'MART','Ready Shop',$2,'TN','1 Test Road','9876511120',10.79,79.13,'ACTIVE')`,
		storeID, sellerID); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	for _, docType := range []string{"PASSBOOK", "SHOP_PHOTO"} {
		if _, err := pool.Exec(ctx, `
			insert into sellers.kyc_documents (kyc_id, seller_id, doc_type, file_key)
			values ($1,$2,$3::kyc_doc_type,$4)`,
			"kyc-"+shortID(), sellerID, docType, "kyc/test/"+shortID()+".pdf"); err != nil {
			t.Fatalf("seed kyc %s: %v", docType, err)
		}
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from sellers.kyc_documents where seller_id=$1`, sellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.bank_accounts where seller_id=$1`, sellerID)
		_, _ = pool.Exec(ctx, `delete from directory.stores where seller_id=$1`, sellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID)
	})

	// Sign every active SELLER/ALL document at its current version.
	rows, err := pool.Query(ctx, `
		select slug, version from admins.legal_documents where audience in ('SELLER','ALL')`)
	if err != nil {
		t.Fatalf("read legal documents: %v", err)
	}
	versions := map[string]int{}
	for rows.Next() {
		var (
			slug    string
			version int
		)
		if err := rows.Scan(&slug, &version); err != nil {
			rows.Close()
			t.Fatalf("scan legal document: %v", err)
		}
		versions[slug] = version
	}
	rows.Close()
	if len(versions) == 0 {
		t.Fatal("no SELLER legal documents seeded — run migration 0232")
	}
	if _, found, err := repo.SignAgreements(ctx, sellerID, versions, mapKeys(versions)); err != nil || !found {
		t.Fatalf("sign agreements: found=%v err=%v", found, err)
	}

	ready, err := repo.Readiness(ctx, sellerID)
	if err != nil {
		t.Fatalf("readiness: %v", err)
	}
	if !ready.SetupComplete {
		t.Fatalf("complete account reported incomplete: %+v", ready)
	}
	if !ready.CreationReady {
		t.Fatalf("complete account not creation ready: %+v", ready)
	}
	if len(ready.MissingFields) != 0 || len(ready.MissingDocuments) != 0 || len(ready.PendingAgreementSlugs) != 0 {
		t.Fatalf("complete account carries pending items: %+v", ready)
	}
	if ready.TargetPhone != "+919876511111" || !ready.PhoneVerified || !ready.AgreementsSigned {
		t.Fatalf("complete account readiness = %+v", ready)
	}

	// An unverified phone closes the gate again.
	if _, err := pool.Exec(ctx, `update sellers.sellers set otp_verified = null where seller_id=$1`, sellerID); err != nil {
		t.Fatalf("clear otp: %v", err)
	}
	noPhone, err := repo.Readiness(ctx, sellerID)
	if err != nil {
		t.Fatalf("readiness: %v", err)
	}
	if noPhone.PhoneVerified || noPhone.SetupComplete || noPhone.CreationReady {
		t.Fatalf("unverified phone still complete: %+v", noPhone)
	}

	// A stale agreement map re-opens signing with every slug listed.
	if _, err := pool.Exec(ctx, `update sellers.sellers set otp_verified = true,
		legal_versions_accepted = '{}'::jsonb where seller_id=$1`, sellerID); err != nil {
		t.Fatalf("clear agreements: %v", err)
	}
	stale, err := repo.Readiness(ctx, sellerID)
	if err != nil {
		t.Fatalf("readiness: %v", err)
	}
	if stale.AgreementsSigned || len(stale.PendingAgreementSlugs) != len(versions) {
		t.Fatalf("stale agreements = %+v, want all %d slug(s) pending", stale, len(versions))
	}

	// A missing document and a cleared GSTIN surface their own field names.
	if _, err := pool.Exec(ctx, `update sellers.sellers set legal_versions_accepted = $2::jsonb,
		gstin = '' where seller_id=$1`, sellerID, mustJSON(versions)); err != nil {
		t.Fatalf("reset agreements: %v", err)
	}
	if _, err := pool.Exec(ctx, `delete from sellers.kyc_documents where seller_id=$1 and doc_type='PASSBOOK'`, sellerID); err != nil {
		t.Fatalf("drop passbook: %v", err)
	}
	missing, err := repo.Readiness(ctx, sellerID)
	if err != nil {
		t.Fatalf("readiness: %v", err)
	}
	if missing.SetupComplete {
		t.Fatalf("missing items reported complete: %+v", missing)
	}
	if !missing.CreationReady {
		t.Fatalf("missing GSTIN + PASSBOOK blocked creation: %+v", missing)
	}
	if !contains(missing.MissingFields, "gstin") || !contains(missing.MissingDocuments, "PASSBOOK") {
		t.Fatalf("missing = %+v, want gstin + PASSBOOK", missing)
	}
}

func mapKeys(m map[string]int) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

func mustJSON(m map[string]int) string {
	// A tiny hand-rolled encoder keeps this test free of a second JSON import path.
	out := "{"
	first := true
	for k, v := range m {
		if !first {
			out += ","
		}
		first = false
		out += `"` + k + `":` + itoa(v)
	}
	return out + "}"
}

func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	digits := ""
	for v > 0 {
		digits = string(rune('0'+v%10)) + digits
		v /= 10
	}
	return digits
}

func contains(list []string, want string) bool {
	for _, item := range list {
		if item == want {
			return true
		}
	}
	return false
}
