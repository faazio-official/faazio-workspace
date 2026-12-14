package sellers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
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

// publicBody is publicApplicationBody() for one merchant: the contact email, the owner phone and the
// shop photo are the three fields these tests vary.
func publicBody(email, phone, assetID string) string {
	body := strings.Replace(publicApplicationBody(),
		`"contactPhone":"9876500200"`, fmt.Sprintf(`"contactPhone":%q`, phone), 1)
	body = strings.Replace(body, `"contactEmail":"public-apply@example.com"`,
		fmt.Sprintf(`"contactEmail":%q`, email), 1)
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
