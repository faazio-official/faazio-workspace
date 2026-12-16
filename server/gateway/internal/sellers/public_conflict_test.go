package sellers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/media"
	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// mediaRouter mounts the seller routes with the REAL media registry as the photo claimer — exactly
// the edge internal/server (the composition root) wires in production. handler_test.go's fakePhotos
// accepts every id, so only this router exercises a photo whose asset row is really claimed.
func mediaRouter(t *testing.T, pool *pgxpool.Pool) http.Handler {
	t.Helper()
	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	NewHandler(New(pool), c, nil, nil).WithPhotos(media.New(pool)).Register(r)
	return r
}

// freshPhoto registers the DRAFT public AVIF row POST /media/avif leaves for one upload, and removes
// it when the test ends.
func freshPhoto(t *testing.T, pool *pgxpool.Pool, repo *media.Repo) contracts.MediaAsset {
	t.Helper()
	asset, err := repo.Create(context.Background(), contracts.MediaAsset{
		ID: "img-" + shortID(), Kind: "PUBLIC", Bucket: "faazio-public",
		Key: "media/test/" + shortID() + ".avif", Mime: "image/avif", Bytes: 64,
	})
	if err != nil {
		t.Fatalf("create photo: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from media.assets where id=$1`, asset.ID)
	})
	return asset
}

// publicBody is publicApplicationBody() for one merchant: the contact email, the phone (used as
// owner AND shop number) and the shop photo are what these tests vary. Sharing the shop phone across
// two merchants is what collides on the one-shop-phone identity (stores_phone_active_uniq, 0232).
func publicBody(email, phone, assetID string) string {
	body := strings.Replace(publicApplicationBody(),
		`"contactPhone":"9876500200"`, fmt.Sprintf(`"contactPhone":%q`, phone), 1)
	body = strings.Replace(body, `"contactEmail":"public-apply@example.com"`,
		fmt.Sprintf(`"contactEmail":%q`, email), 1)
	body = strings.Replace(body, `"phone":"+919876500200"`,
		fmt.Sprintf(`"phone":%q`, phone), 1)
	return strings.Replace(body, `"shopPhotoIds":["img_public1"]`,
		fmt.Sprintf(`"shopPhotoIds":[%q]`, assetID), 1)
}

// dropMerchant clears any application a previous run left for this merchant, and does the same when
// the test ends, so each test starts from "this merchant has no application".
func dropMerchant(t *testing.T, pool *pgxpool.Pool, email, phone string) {
	t.Helper()
	key := phoneMatchKey(phone)
	cleanup := func() {
		ctx := context.Background()
		for _, stmt := range []string{
			`delete from directory.stores where seller_id in
			   (select seller_id from sellers.sellers
			     where lower(contact_email)=lower($1)
			        or right(regexp_replace(coalesce(phone,''), '\D', '', 'g'), 10) = $2)`,
			`delete from sellers.sellers
			  where lower(contact_email)=lower($1)
			     or right(regexp_replace(coalesce(phone,''), '\D', '', 'g'), 10) = $2`,
		} {
			if _, err := pool.Exec(ctx, stmt, email, key); err != nil {
				t.Fatalf("clean %s: %v", email, err)
			}
		}
	}
	cleanup()
	t.Cleanup(cleanup)
}

// TestPublicSellerResubmitReclaimsClaimedPhoto is the regression test for the 500 a resubmission hit.
// The first application claims its shop photo (DRAFT → ACTIVE, owned by that seller); a rejected
// merchant resubmitting THAT application presents the very same photo, and the claim must accept a
// public image the same owner already holds instead of rolling the whole submission back.
func TestPublicSellerResubmitReclaimsClaimedPhoto(t *testing.T) {
	pool := testenv.Pool(t)
	h := mediaRouter(t, pool)
	repo := media.New(pool)
	ctx := context.Background()
	dropMerchant(t, pool, "photo-retry@example.com", "9876500200")

	photo := freshPhoto(t, pool, repo)
	body := publicBody("photo-retry@example.com", "9876500200", photo.ID)

	first := do(t, h, http.MethodPost, "/public/sellers", body, nil)
	if first.Code != http.StatusCreated {
		t.Fatalf("first submit = %d body=%s", first.Code, first.Body.String())
	}
	var created Seller
	if err := json.Unmarshal(first.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	// A Super Admin rejection is what sends the merchant back to the form: matchRejectedApplication
	// promotes THIS row, so the photo it already claimed is presented again.
	if _, err := pool.Exec(ctx,
		`update sellers.sellers set status='REJECTED'::seller_status where seller_id=$1`,
		created.SellerID); err != nil {
		t.Fatalf("reject: %v", err)
	}

	second := do(t, h, http.MethodPost, "/public/sellers", body, nil)
	if second.Code != http.StatusCreated {
		t.Fatalf("resubmit with the already-claimed photo = %d body=%s", second.Code, second.Body.String())
	}
	var promoted Seller
	if err := json.Unmarshal(second.Body.Bytes(), &promoted); err != nil {
		t.Fatal(err)
	}
	if promoted.SellerID != created.SellerID {
		t.Fatalf("resubmit created %s, want the promoted %s", promoted.SellerID, created.SellerID)
	}
}

// TestPublicSellerHeldApplicationAnswersConflictCard covers the other 409. PENDING_DELETION is the
// one status the duplicate guard does not read while the contact-email index still covers it, so the
// INSERT collides after the guard answered "no" — and that conflict must reach the merchant as the
// same duplicate card, naming the email, instead of a bare error the form cannot act on.
func TestPublicSellerHeldApplicationAnswersConflictCard(t *testing.T) {
	const email = "photo-held@example.com"
	pool := testenv.Pool(t)
	h := mediaRouter(t, pool)
	repo := media.New(pool)
	ctx := context.Background()
	dropMerchant(t, pool, email, "9876500200")

	held := freshPhoto(t, pool, repo)
	if seed := do(t, h, http.MethodPost, "/public/sellers", publicBody(email, "9876500200", held.ID), nil); seed.Code != http.StatusCreated {
		t.Fatalf("seed submit = %d body=%s", seed.Code, seed.Body.String())
	}
	if _, err := pool.Exec(ctx,
		`update sellers.sellers set status='PENDING_DELETION'::seller_status where lower(contact_email)=lower($1)`,
		email); err != nil {
		t.Fatalf("hold: %v", err)
	}

	photo := freshPhoto(t, pool, repo)
	second := do(t, h, http.MethodPost, "/public/sellers", publicBody(email, "9876500201", photo.ID), nil)
	if second.Code != http.StatusConflict {
		t.Fatalf("re-apply on a held application = %d body=%s", second.Code, second.Body.String())
	}
	var conflict struct {
		Code         string `json:"code"`
		Status       string `json:"status"`
		BusinessName string `json:"businessName"`
		MaskedPhone  string `json:"maskedPhone"`
		MatchedField string `json:"matchedField"`
	}
	if err := json.Unmarshal(second.Body.Bytes(), &conflict); err != nil {
		t.Fatal(err)
	}
	if conflict.Code != "application_already_exists" {
		t.Fatalf("conflict code = %q, want application_already_exists (body=%s)", conflict.Code, second.Body.String())
	}
	if conflict.MatchedField != "email" {
		t.Fatalf("matchedField = %q, want email", conflict.MatchedField)
	}
	if conflict.BusinessName == "" || conflict.MaskedPhone == "" {
		t.Fatalf("conflict = %+v, want the held application's shop name and masked phone", conflict)
	}
}


// TestCreateExtendedClassifiesShopPhoneConflict pins the classifier after 0233: the one-active-
// application-per-owner-phone index is gone, so a second account on the same owner number with a
// fresh email is a new application — while a second account reusing the first account's shop phone
// is still refused, and the refusal must name the shop phone (ErrShopPhoneTaken). Before the phone
// was classified every 23505 became ErrEmailTaken and the merchant was told to change a free field.
func TestCreateExtendedClassifiesShopPhoneConflict(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	dropMerchant(t, pool, "classify-a@example.com", "9876500300")
	dropMerchant(t, pool, "classify-b@example.com", "9876500300")
	dropMerchant(t, pool, "classify-c@example.com", "9876500300")
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from directory.stores where
			right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) in ('9876500300','9876500310')`)
	})

	seed := func(email, shopPhone string) (Seller, error) {
		return repo.CreateExtended(ctx, "", Seller{
			OwnerName: "Classifier", PAN: "ABCDE1234F", BusinessAddress: "1 Test Road",
			ContactPhone: "+91 98765 00300", ContactEmail: email,
			StateCode: "PY", DistrictCode: "PY1",
		}, nil, nil, []VendorSeed{{
			Name: "Shop " + email, App: "MART", StateCode: "PY", Address: "1 Test Road", Phone: shopPhone,
		}}, nil, nil)
	}
	first, err := seed("classify-a@example.com", "9876500300")
	if err != nil {
		t.Fatalf("seed application: %v", err)
	}
	// The same owner number typed differently, a different email and a fresh shop phone: a second
	// account, not a conflict (0233).
	second, err := seed("classify-b@example.com", "9876500310")
	if err != nil {
		t.Fatalf("second application on the same owner phone = %v, want a new account", err)
	}
	if second.SellerID == first.SellerID {
		t.Fatalf("second application reused %q, want a new account", first.SellerID)
	}
	// The first account's shop phone, a fresh email and the same owner number: only the shop phone
	// index can refuse this write, and the refusal has to name the shop phone.
	if _, err := seed("classify-c@example.com", "9876500300"); !errors.Is(err, ErrShopPhoneTaken) {
		t.Fatalf("second application on the same shop phone = %v, want ErrShopPhoneTaken", err)
	}
}

// TestFindConflictCoversNonGuardStatuses pins the lookup a 23505 uses. The duplicate guard reads
// three statuses; the contact-email index also covers PENDING_DELETION and REJECTED, so a conflict
// the guard could not see still names the row and the field the merchant must change.
func TestFindConflictCoversNonGuardStatuses(t *testing.T) {
	const email = "held-lookup@example.com"
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	dropMerchant(t, pool, email, "9876500500")

	if _, err := repo.CreateExtended(ctx, "", Seller{
		OwnerName: "Held Lookup", PAN: "ABCDE1234F", BusinessAddress: "3 Test Road",
		ContactPhone: "+919876500500", ContactEmail: email, StateCode: "PY", DistrictCode: "PY1",
	}, nil, nil, nil, nil, nil); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`update sellers.sellers set status='PENDING_DELETION'::seller_status
		  where lower(contact_email)=lower($1)`, email); err != nil {
		t.Fatalf("hold: %v", err)
	}

	if _, found, err := repo.FindActiveConflict(ctx, "9876500501", "9876500500", email); err != nil || found {
		t.Fatalf("guard found=%v err=%v, want the held row invisible to it", found, err)
	}
	byEmail, found, err := repo.FindConflictByEmail(ctx, strings.ToUpper(email))
	if err != nil || !found || byEmail.MatchedField != "email" {
		t.Fatalf("email conflict lookup = %+v found=%v err=%v", byEmail, found, err)
	}
	if byEmail.BusinessName == "" {
		t.Fatalf("conflict lookup lost the business name: %+v", byEmail)
	}
}

// TestPublicSellerConcurrentSubmitAnswersShopPhoneConflict pins the race behind "a 409 and a 500 on
// one attempt": two tabs (or a double submit) POST the same shop number with different emails. One
// wins; the other is answered as the duplicate on the SHOP PHONE — whichever check caught the
// committed row — instead of a 500 or an email collision.
func TestPublicSellerConcurrentSubmitAnswersShopPhoneConflict(t *testing.T) {
	pool := testenv.Pool(t)
	h := mediaRouter(t, pool)
	repo := media.New(pool)
	dropMerchant(t, pool, "race-a@example.com", "9876500400")
	dropMerchant(t, pool, "race-b@example.com", "9876500400")
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from directory.stores where
			right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) = '9876500400'`)
	})

	bodies := []string{
		publicBody("race-a@example.com", "9876500400", freshPhoto(t, pool, repo).ID),
		publicBody("race-b@example.com", "9876500400", freshPhoto(t, pool, repo).ID),
	}
	results := make([]*httptest.ResponseRecorder, len(bodies))
	var wg sync.WaitGroup
	for i, body := range bodies {
		wg.Add(1)
		go func(i int, body string) {
			defer wg.Done()
			results[i] = do(t, h, http.MethodPost, "/public/sellers", body, nil)
		}(i, body)
	}
	wg.Wait()

	var conflict *httptest.ResponseRecorder
	created := 0
	for _, rec := range results {
		switch rec.Code {
		case http.StatusCreated:
			created++
		case http.StatusConflict:
			conflict = rec
		}
	}
	if created != 1 || conflict == nil {
		t.Fatalf("statuses = %d then %d, want one 201 and one 409",
			results[0].Code, results[1].Code)
	}
	var body struct {
		Code         string `json:"code"`
		MatchedField string `json:"matchedField"`
	}
	if err := json.Unmarshal(conflict.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Code != "application_already_exists" || body.MatchedField != "shop_phone" {
		t.Fatalf("conflict = %+v (body=%s), want application_already_exists on the shop phone",
			body, conflict.Body.String())
	}
}
