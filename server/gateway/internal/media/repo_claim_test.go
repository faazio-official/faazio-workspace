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
	// The copy's key is the registry's own, scoped by the asset id: the caller's key is
	// content-addressed, so keeping it (or the claimed row's) collides on media_assets_r2_key_uniq.
	if second.Key == first.Key || second.Key == secondKey {
		t.Fatalf("re-upload key = %q, want an asset-scoped key of its own", second.Key)
	}
	if _, err := repo.Claim(ctx, pool, []string{second.ID}, "SHOP", "sel-create-owner-b"); err != nil {
		t.Fatalf("claim of the re-uploaded copy: %v", err)
	}
	// The claimed original must still belong to its own owner.
	if _, err := repo.Claim(ctx, pool, []string{first.ID}, "SHOP", "sel-create-owner-b"); !errors.Is(err, contracts.ErrPhotoNotClaimable) {
		t.Fatalf("claim of another seller's photo = %v, want ErrPhotoNotClaimable", err)
	}
}

// TestRepoCreateTwiceOnClaimedHashMintsOwnKey pins the re-upload exactly as POST /media/avif asks for
// it. The handler mints a content-addressed key (mintKey hashes the encoded bytes), so a second
// upload of the same bytes after the first row was claimed used to hand the copy that same key and the
// insert failed on media_assets_r2_key_uniq (0025) with a 23505 — the merchant retrying a submission
// could never get a photo through again. The copy must succeed as its own DRAFT with a distinct id and
// a distinct key, and be claimable by the merchant who uploaded it.
func TestRepoCreateTwiceOnClaimedHashMintsOwnKey(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	hash := strings.Repeat("e", 64)
	ids := []string{}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from media.assets where hash=$1`, hash)
		_, _ = pool.Exec(context.Background(), `delete from media.assets where id = any($1::text[])`, ids)
	})
	// One upload as the handler mints it: a fresh id and the content-addressed key over those bytes.
	upload := func(actor string) contracts.MediaAsset {
		t.Helper()
		id := mintID()
		ids = append(ids, id)
		asset, err := repo.Create(ctx, contracts.MediaAsset{
			ID: id, OwnerType: "SHOP", Kind: "PUBLIC", Bucket: "faazio-public",
			Key: mintKey(id, hash, "avif"), Mime: "image/avif", Bytes: 64,
			Hash: hash, CreatedBy: actor,
		})
		if err != nil {
			t.Fatalf("upload as %s: %v", actor, err)
		}
		return asset
	}

	first := upload("actor-first")
	if _, err := repo.Claim(ctx, pool, []string{first.ID}, "SHOP", "sel-twice-owner-a"); err != nil {
		t.Fatalf("claim first upload: %v", err)
	}

	// The same bytes again, after the first row was claimed: this is the merchant's retry.
	second := upload("actor-second")
	if second.ID == first.ID {
		t.Fatalf("re-upload returned the claimed row %s, want a DRAFT of its own", first.ID)
	}
	if second.Status != "DRAFT" {
		t.Fatalf("re-upload status = %q, want DRAFT", second.Status)
	}
	if second.Key == first.Key {
		t.Fatalf("re-upload key = %q, want a key of its own, not the claimed row's", second.Key)
	}
	if _, err := repo.Claim(ctx, pool, []string{second.ID}, "SHOP", "sel-twice-owner-b"); err != nil {
		t.Fatalf("claim of the re-uploaded copy: %v", err)
	}
	// The claimed original still belongs to the merchant who claimed it first.
	if _, err := repo.Claim(ctx, pool, []string{first.ID}, "SHOP", "sel-twice-owner-b"); !errors.Is(err, contracts.ErrPhotoNotClaimable) {
		t.Fatalf("claim of another seller's photo = %v, want ErrPhotoNotClaimable", err)
	}
}

// TestRepoCreateMintsClaimableDraftAfterRejectedRow is the upload half of the 409 loop: a REJECTED row
// still owns the bytes, so /media/avif handed its id back — and it is never claimable, while every
// re-upload of the same photo resolves to the same content hash and therefore to that same row. The
// merchant re-uploaded and resubmitted forever. Create must mint a fresh DRAFT the claim accepts.
func TestRepoCreateMintsClaimableDraftAfterRejectedRow(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	hash := strings.Repeat("f", 64)
	ids := []string{}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from media.assets where hash=$1`, hash)
		_, _ = pool.Exec(context.Background(), `delete from media.assets where id = any($1::text[])`, ids)
	})
	// One anonymous upload exactly as POST /media/avif asks for it: a fresh id over the
	// content-addressed key of those bytes.
	upload := func() contracts.MediaAsset {
		t.Helper()
		id := mintID()
		ids = append(ids, id)
		asset, err := repo.Create(ctx, contracts.MediaAsset{
			ID: id, OwnerType: "SHOP", Kind: "PUBLIC", Bucket: "faazio-public",
			Key: mintKey(id, hash, "avif"), Mime: "image/avif", Bytes: 64,
			Hash: hash, CreatedBy: "anonymous",
		})
		if err != nil {
			t.Fatalf("upload: %v", err)
		}
		return asset
	}

	first := upload()
	if first.Status != "DRAFT" {
		t.Fatalf("first upload status = %q, want DRAFT", first.Status)
	}
	// A Super Admin rejects the photo (PUT /media/{id}/status).
	if _, err := pool.Exec(ctx,
		`update media.assets set status='REJECTED'::asset_status where id=$1`, first.ID); err != nil {
		t.Fatalf("reject the photo: %v", err)
	}

	second := upload()
	if second.ID == first.ID {
		t.Fatalf("re-upload returned the REJECTED row %s, want a DRAFT of its own", first.ID)
	}
	if second.Status != "DRAFT" || second.Key == first.Key {
		t.Fatalf("re-upload = %s/%s, want its own DRAFT over its own key", second.Status, second.Key)
	}
	if _, err := repo.Claim(ctx, pool, []string{second.ID}, "SHOP", "sel-rejected-owner"); err != nil {
		t.Fatalf("claim of the re-uploaded draft: %v", err)
	}
	// The rejected row itself is never claimable, which is why it must not be handed back.
	if _, err := repo.Claim(ctx, pool, []string{first.ID}, "SHOP", "sel-rejected-owner"); !errors.Is(err, contracts.ErrPhotoNotClaimable) {
		t.Fatalf("claim of a REJECTED photo = %v, want ErrPhotoNotClaimable", err)
	}
}

// TestRepoCreateMintsOwnDraftForAnonymousUpload pins the other half: two anonymous uploads of the same
// bytes are two merchants' photos (the AVIF bytes of one stock shop front are identical), so neither
// may be handed the other's row — each gets its own DRAFT and claims it as its own shop photo.
func TestRepoCreateMintsOwnDraftForAnonymousUpload(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	hash := strings.Repeat("c", 64)
	ids := []string{}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from media.assets where hash=$1`, hash)
		_, _ = pool.Exec(context.Background(), `delete from media.assets where id = any($1::text[])`, ids)
	})
	upload := func() contracts.MediaAsset {
		t.Helper()
		id := mintID()
		ids = append(ids, id)
		asset, err := repo.Create(ctx, contracts.MediaAsset{
			ID: id, OwnerType: "SHOP", Kind: "PUBLIC", Bucket: "faazio-public",
			Key: mintKey(id, hash, "avif"), Mime: "image/avif", Bytes: 64,
			Hash: hash, CreatedBy: "anonymous",
		})
		if err != nil {
			t.Fatalf("upload: %v", err)
		}
		return asset
	}

	first := upload()
	second := upload()
	if second.ID == first.ID {
		t.Fatalf("the second anonymous upload got %s, want its own DRAFT", first.ID)
	}
	if first.Status != "DRAFT" || second.Status != "DRAFT" {
		t.Fatalf("statuses = %q / %q, want DRAFT", first.Status, second.Status)
	}
	if second.Key == first.Key {
		t.Fatalf("both uploads keyed %q, want one key each", second.Key)
	}
	// Whoever submits first must not take the other merchant's photo with them.
	if _, err := repo.Claim(ctx, pool, []string{first.ID}, "SHOP", "sel-anon-owner-a"); err != nil {
		t.Fatalf("claim of the first anonymous upload: %v", err)
	}
	if _, err := repo.Claim(ctx, pool, []string{second.ID}, "SHOP", "sel-anon-owner-b"); err != nil {
		t.Fatalf("claim of the second anonymous upload: %v", err)
	}
}
