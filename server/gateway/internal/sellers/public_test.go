package sellers

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// catChickenRootID is the seeded FOOD root ("restaurant type") the test applications sell under:
// 0229 refuses a Food shop with no restaurant type, and this one is seeded as an active FOOD root
// (0139/0140) that the seeded stores already carry.
const catChickenRootID = "cat-chicken"

func publicApplicationBody() string {
	return `{"ownerName":"Public Owner","stateCode":"PY","districtCode":"PY1",` +
		`"pan":"ABCDE1234F","contactPhone":"9876500200","contactEmail":"public-apply@example.com",` +
		`"businessAddress":"12 Market Road, Karaikal","contractTier":"STANDARD",` +
		`"termsAccepted":true,"partnerAgreementAccepted":true,"ipLicenseGranted":true,` +
		`"bankName":"HDFC Bank","bankAccountNumber":"123456789012","bankIfsc":"HDFC0001234",` +
		`"bankBeneficiary":"Public Owner","passbookFileKey":"media/kyc/test/passbook.jpg",` +
		`"vendors":[{"name":"Public Store","app":"FOOD","categoryId":"` + catChickenRootID + `",` +
		`"platformFeePct":10,"phone":"+919876500200",` +
		`"address":"12 Market Road","latitude":10.9,"longitude":79.8,"shopPhotoIds":["img_public1"]}]}`
}

func TestPublicSellerCreate(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)

	cleanup := func() {
		ctx := context.Background()
		_, _ = pool.Exec(ctx, `delete from directory.stores where seller_id in (select seller_id from sellers.sellers where lower(contact_email)=lower($1))`, "public-apply@example.com")
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where lower(contact_email)=lower($1)`, "public-apply@example.com")
	}
	cleanup()
	t.Cleanup(cleanup)

	rec := do(t, h, http.MethodPost, "/public/sellers", publicApplicationBody(), nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("public create status = %d body=%s", rec.Code, rec.Body.String())
	}
	var created Seller
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Source != "web" {
		t.Fatalf("source = %q, want web", created.Source)
	}
	var userID *string
	if err := pool.QueryRow(context.Background(), `select user_id from sellers.sellers where seller_id=$1`, created.SellerID).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if userID != nil {
		t.Fatalf("user_id = %q, want NULL", *userID)
	}
}

func TestPublicSellerCreateValidatesPhone(t *testing.T) {
	pool := testenv.Pool(t)
	h := handlerRouter(t, pool)
	body := publicApplicationBody()
	body = strings.Replace(body, `"contactPhone":"9876500200"`, `"contactPhone":"123"`, 1)
	rec := do(t, h, http.MethodPost, "/public/sellers", body, nil)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid phone status = %d body=%s, want 400", rec.Code, rec.Body.String())
	}
}
