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
	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// hashPhoto registers one DRAFT public AVIF row carrying a content hash, like POST /media/avif leaves
// behind for one upload, and removes it when the test ends. Unlike freshPhoto it sets Hash, so a
// second Create with the same bytes exercises the content-addressed dedup path against real rows.
func hashPhoto(t *testing.T, repo *media.Repo, hash string) contracts.MediaAsset {
	t.Helper()
	asset, err := repo.Create(context.Background(), contracts.MediaAsset{
		ID: "img-" + shortID(), Kind: "PUBLIC", Bucket: "faazio-public",
		Key: "media/test/" + shortID() + ".avif", Mime: "image/avif", Bytes: 64, Hash: hash,
	})
	if err != nil {
		t.Fatalf("create photo: %v", err)
	}
	return asset
}

// TestPublicSellerStalePhotoReplayAnswersShopPhotoUnavailable is the stale client state replay of the
// four-scenario matrix: the form still holds a shop-photo id from an earlier session, but that asset
// has since been claimed by a DIFFERENT seller (ACTIVE, foreign owner). The submission must answer
// the typed 409 shop_photo_unavailable card — never a 500 — and must leave no seller row behind, so
// the merchant can drop the dead reference and retry from a clean state.
func TestPublicSellerStalePhotoReplayAnswersShopPhotoUnavailable(t *testing.T) {
	pool := testenv.Pool(t)
	h := mediaRouter(t, pool)
	repo := media.New(pool)
	ctx := context.Background()

	const email = "stale-replay@example.com"
	dropMerchant(t, pool, email, "9876500201")

	photo := freshPhoto(t, pool, repo)
	// Another merchant's application claimed this draft first — the exact state a stale form cannot
	// see when it replays its saved draft.
	if _, err := repo.Claim(ctx, pool, []string{photo.ID}, "SHOP", "foreign-"+shortID()); err != nil {
		t.Fatalf("claim for foreign owner: %v", err)
	}

	replay := do(t, h, http.MethodPost, "/public/sellers", publicBody(email, "9876500201", photo.ID), nil)
	if replay.Code != http.StatusConflict {
		t.Fatalf("stale replay = %d body=%s, want 409 shop_photo_unavailable", replay.Code, replay.Body.String())
	}
	if !strings.Contains(replay.Body.String(), "shop_photo_unavailable") {
		t.Fatalf("stale replay body = %s, want the shop_photo_unavailable code", replay.Body.String())
	}
	var n int
	if err := pool.QueryRow(ctx,
		`select count(*) from sellers.sellers where lower(contact_email)=lower($1)`, email).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("stale replay created %d seller row(s), want 0", n)
	}
}

// TestPublicSellerReuploadIdenticalBytesAfterActive pins the retry half of the matrix: a merchant
// whose first application is already ACTIVE re-uploads the byte-identical shop photo (same SHA-256,
// r2_key collision with the ACTIVE row). The registry must hand back a fresh DRAFT row under a new
// content-scoped key — never a 23505 — and a second merchant attaching that row must go live 201.
func TestPublicSellerReuploadIdenticalBytesAfterActive(t *testing.T) {
	pool := testenv.Pool(t)
	h := mediaRouter(t, pool)
	repo := media.New(pool)
	ctx := context.Background()

	const (
		emailA = "reupload-active-a@example.com"
		emailB = "reupload-active-b@example.com"
	)
	dropMerchant(t, pool, emailA, "9876500210")
	dropMerchant(t, pool, emailB, "9876500211")

	original := hashPhoto(t, repo, "sha256-reupload-active")

	first := do(t, h, http.MethodPost, "/public/sellers", publicBody(emailA, "9876500210", original.ID), nil)
	if first.Code != http.StatusCreated {
		t.Fatalf("first submit = %d body=%s", first.Code, first.Body.String())
	}

	// The retry uploads the same bytes: Create collides on hash with the now-ACTIVE row and must
	// still return a claimable DRAFT copy under its own key.
	retried, err := repo.Create(ctx, contracts.MediaAsset{
		ID: "img-" + shortID(), Kind: "PUBLIC", Bucket: "faazio-public",
		Key: "media/test/" + shortID() + ".avif", Mime: "image/avif", Bytes: 64, Hash: "sha256-reupload-active",
	})
	if err != nil {
		t.Fatalf("re-upload identical bytes: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from media.assets where id=$1`, retried.ID)
	})
	if retried.ID == original.ID {
		t.Fatal("re-upload reused the ACTIVE row id, want a fresh DRAFT copy")
	}
	if retried.Status != "DRAFT" {
		t.Fatalf("re-upload status = %s, want DRAFT", retried.Status)
	}
	if retried.Key == original.Key {
		t.Fatalf("re-upload key %q collides with the ACTIVE row", retried.Key)
	}

	second := do(t, h, http.MethodPost, "/public/sellers", publicBody(emailB, "9876500211", retried.ID), nil)
	if second.Code != http.StatusCreated {
		t.Fatalf("submit with re-uploaded photo = %d body=%s", second.Code, second.Body.String())
	}
}

// TestPublicSellerApprovalVisibleInAdminDetail closes the operator loop of the matrix: a clean 201
// application approved with SetStatus must read back through DetailByID — the exact call the super
// admin detail screen and its E2E spec depend on — as ACTIVE for the same seller id.
func TestPublicSellerApprovalVisibleInAdminDetail(t *testing.T) {
	pool := testenv.Pool(t)
	h := mediaRouter(t, pool)
	repo := New(pool)
	photos := media.New(pool)
	ctx := context.Background()

	const email = "approve-detail@example.com"
	dropMerchant(t, pool, email, "9876500212")

	photo := freshPhoto(t, pool, photos)
	// A live FOOD store may only activate with a 14-digit FSSAI number (0207), so the application
	// carries the licence the review flow collects before approval.
	body := strings.Replace(publicBody(email, "9876500212", photo.ID),
		`"shopPhotoIds":[`+
			fmt.Sprintf("%q", photo.ID)+`]`,
		`"shopPhotoIds":[`+fmt.Sprintf("%q", photo.ID)+`],"fssaiNumber":"12345678901234",`+
			`"fssaiFileKey":"media/kyc/test/fssai.pdf","fssaiAssetId":"media/kyc/test/fssai.pdf"`, 1)
	created := do(t, h, http.MethodPost, "/public/sellers", body, nil)
	if created.Code != http.StatusCreated {
		t.Fatalf("submit = %d body=%s", created.Code, created.Body.String())
	}
	var app Seller
	if err := json.Unmarshal(created.Body.Bytes(), &app); err != nil {
		t.Fatal(err)
	}

	if _, ok, err := repo.SetStatus(ctx, app.SellerID, "ACTIVE", "", "admin-e2e"); err != nil || !ok {
		t.Fatalf("approve: ok=%v err=%v", ok, err)
	}
	detail, ok, err := repo.DetailByID(ctx, app.SellerID)
	if err != nil || !ok {
		t.Fatalf("DetailByID: ok=%v err=%v", ok, err)
	}
	if detail.SellerID != app.SellerID {
		t.Fatalf("detail seller = %s, want %s", detail.SellerID, app.SellerID)
	}
	if detail.Status != "ACTIVE" {
		t.Fatalf("detail status = %s, want ACTIVE", detail.Status)
	}
}
