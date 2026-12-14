package media

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/jackc/pgx/v5/pgxpool"
)

// draftAsset registers a fresh DRAFT PUBLIC AVIF row, the state POST /media/avif leaves an upload in,
// and removes it (and any row over the same bytes) when the test ends.
func draftAsset(t *testing.T, pool *pgxpool.Pool, repo *Repo, hash string) contracts.MediaAsset {
	t.Helper()
	asset, err := repo.Create(context.Background(), contracts.MediaAsset{
		ID: mintID(), Kind: "PUBLIC", Bucket: "faazio-public",
		Key: "media/claim/" + mintID() + ".avif", Mime: "image/avif", Bytes: 64,
		Hash: hash, CreatedBy: "actor-claim",
	})
	if err != nil {
		t.Fatalf("create %s: %v", hash, err)
	}
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = pool.Exec(ctx, `delete from media.assets where hash=$1`, hash)
		_, _ = pool.Exec(ctx, `delete from media.assets where id=$1`, asset.ID)
	})
	return asset
}

// TestRepoClaimReclaimsOwnActivePhoto is the regression test for the 500 a resubmission hit. A shop
// photo is claimed (DRAFT → ACTIVE, owned by the seller) the first time an application is written;
// resubmitting that same application — a rejected merchant fixing their details — attaches the same
// photo again, and the claim must accept a public image the SAME owner already holds instead of
// failing the caller's transaction.
func TestRepoClaimReclaimsOwnActivePhoto(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	asset := draftAsset(t, pool, repo, strings.Repeat("b", 64))

	keys, err := repo.Claim(ctx, pool, []string{asset.ID}, "SHOP", "sel-claim-owner-a")
	if err != nil {
		t.Fatalf("first claim: %v", err)
	}
	if len(keys) != 1 || keys[0] != asset.Key {
		t.Fatalf("first claim keys = %v, want [%s]", keys, asset.Key)
	}

	keys, err = repo.Claim(ctx, pool, []string{asset.ID}, "SHOP", "sel-claim-owner-a")
	if err != nil {
		t.Fatalf("re-claim of the owner's own ACTIVE photo: %v", err)
	}
	if len(keys) != 1 || keys[0] != asset.Key {
		t.Fatalf("re-claim keys = %v, want [%s]", keys, asset.Key)
	}

	// Another seller must never be handed this blob by guessing its asset id — and the refusal is the
	// typed sentinel the seller handler turns into "re-upload the photos", not a 500.
	if _, err := repo.Claim(ctx, pool, []string{asset.ID}, "SHOP", "sel-claim-owner-b"); !errors.Is(err, contracts.ErrPhotoNotClaimable) {
		t.Fatalf("a foreign ACTIVE photo claim = %v, want ErrPhotoNotClaimable", err)
	}
}

// TestRepoCreateMintsDraftCopyForClaimedHash pins the upload half. media_assets_hash_uniq makes the
// blob the identity, so identical bytes are stored once — but once that row is ACTIVE it belongs to
// whoever claimed it, and returning it to a new uploader would both hand them an unclaimable asset
// (the 500 above) and point a new shop at another merchant's photo. The uploader gets its own DRAFT
// row instead — over its own object key, because media_assets_r2_key_uniq makes the key part of the
// identity too — so the claim that follows is theirs and nobody else's.
func TestRepoCreateMintsDraftCopyForClaimedHash(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	hash := strings.Repeat("d", 64)
	first := draftAsset(t, pool, repo, hash)

	if _, err := repo.Claim(ctx, pool, []string{first.ID}, "SHOP", "sel-create-owner-a"); err != nil {
		t.Fatalf("claim first upload: %v", err)
	}

	secondKey := "media/claim/" + mintID() + ".avif"
	second, err := repo.Create(ctx, contracts.MediaAsset{
		ID: mintID(), Kind: "PUBLIC", Bucket: "faazio-public",
		Key: secondKey, Mime: "image/avif", Bytes: 64,
		Hash: hash, CreatedBy: "actor-create-b",
	})
	if err != nil {
		t.Fatalf("re-upload of already-claimed bytes: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from media.assets where id=$1`, second.ID)
	})
	if second.ID == first.ID {
		t.Fatalf("re-upload returned the ACTIVE row %s, want a DRAFT copy", first.ID)
	}
	if second.Status != "DRAFT" {
		t.Fatalf("re-upload status = %q, want DRAFT", second.Status)
	}
	if second.Key != secondKey {
		t.Fatalf("re-upload key = %q, want its own %q", second.Key, secondKey)
	}
	if _, err := repo.Claim(ctx, pool, []string{second.ID}, "SHOP", "sel-create-owner-b"); err != nil {
		t.Fatalf("claim of the re-uploaded copy: %v", err)
	}
	// The claimed original must still belong to its own owner.
	if _, err := repo.Claim(ctx, pool, []string{first.ID}, "SHOP", "sel-create-owner-b"); !errors.Is(err, contracts.ErrPhotoNotClaimable) {
		t.Fatalf("claim of another seller's photo = %v, want ErrPhotoNotClaimable", err)
	}
}
