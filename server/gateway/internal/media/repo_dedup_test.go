package media

import (
	"context"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// TestRepoCreateReusesRowForDuplicateHash is the database regression test for the 500 a repeat upload
// caused: media_assets_hash_uniq made the second insert fail with SQLSTATE 23505. Create must instead
// return the row that already owns those bytes, leaving exactly one row per distinct hash.
func TestRepoCreateReusesRowForDuplicateHash(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	hash := strings.Repeat("a", 64)

	first, err := repo.Create(ctx, contracts.MediaAsset{
		ID: mintID(), Kind: "PUBLIC", Bucket: "faazio-public",
		Key: "media/dedup/" + mintID() + ".jpg", Mime: "image/jpeg", Bytes: 12,
		Hash: hash, CreatedBy: "actor-1",
	})
	if err != nil {
		t.Fatalf("first create: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from media.assets where hash=$1`, hash)
	})

	secondKey := "media/dedup/" + mintID() + ".jpg"
	second, err := repo.Create(ctx, contracts.MediaAsset{
		ID: mintID(), Kind: "PUBLIC", Bucket: "faazio-public",
		Key: secondKey, Mime: "image/jpeg", Bytes: 12, Hash: hash, CreatedBy: "actor-2",
	})
	if err != nil {
		t.Fatalf("second create of identical bytes: %v", err)
	}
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
}
