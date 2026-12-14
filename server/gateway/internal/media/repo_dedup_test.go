package media

import (
	"context"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// TestRepoCreateReusesRowForDuplicateHash is the database regression test for the 500 a repeat upload
// caused: media_assets_hash_uniq made the second insert fail with SQLSTATE 23505. The same uploader's
// identical bytes are one row — that row is still an unclaimed DRAFT of theirs, so it is ordinary
// deduplication — while another uploader of the same bytes gets its own DRAFT instead of that row.
func TestRepoCreateReusesRowForDuplicateHash(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	hash := strings.Repeat("a", 64)
	ids := []string{}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from media.assets where hash=$1`, hash)
		_, _ = pool.Exec(context.Background(), `delete from media.assets where id = any($1::text[])`, ids)
	})
	create := func(actor string) contracts.MediaAsset {
		t.Helper()
		id := mintID()
		ids = append(ids, id)
		asset, err := repo.Create(ctx, contracts.MediaAsset{
			ID: id, Kind: "PUBLIC", Bucket: "faazio-public",
			Key: "media/dedup/" + id + ".jpg", Mime: "image/jpeg", Bytes: 12,
			Hash: hash, CreatedBy: actor,
		})
		if err != nil {
			t.Fatalf("create as %s: %v", actor, err)
		}
		return asset
	}

	first := create("actor-1")

	// The same bytes from the same uploader: one row, and the stored key is reused.
	second := create("actor-1")
	if second.ID != first.ID || second.Key != first.Key {
		t.Fatalf("second create = %s/%s, want the stored %s/%s", second.ID, second.Key, first.ID, first.Key)
	}

	var rows int
	if err := pool.QueryRow(ctx, `select count(*) from media.assets where hash=$1`, hash).Scan(&rows); err != nil {
		t.Fatalf("count rows: %v", err)
	}
	if rows != 1 {
		t.Fatalf("rows for hash = %d, want 1", rows)
	}

	// Another uploader of those bytes is never handed that row: the id must be one it can claim.
	other := create("actor-2")
	if other.ID == first.ID || other.Key == first.Key {
		t.Fatalf("another uploader got %s/%s, want its own DRAFT", other.ID, other.Key)
	}
	if other.Status != "DRAFT" {
		t.Fatalf("another uploader's status = %q, want DRAFT", other.Status)
	}
}
