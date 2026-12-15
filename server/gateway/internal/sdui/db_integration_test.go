//go:build integration

// Real-dependency suites for the SDUI control plane. They are compiled only under the `integration`
// tag (go test -tags integration -run 'Integration|Mongo' ./internal/sdui/) and talk to a real
// Postgres (DATABASE_URL) and a real MongoDB (MONGO_TEST_URI), so the hermetic `go test ./...` run
// stays green on a machine with neither. Neither test skips: with the tag on, a missing DSN is a
// failure, because a silently skipped integration run proves nothing.
package sdui

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/faazio/server/gateway/internal/reco"
	"github.com/go-chi/chi/v5"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
)

// TestControlStorePublishResolveRollback exercises the real Postgres tables (migration 0148).
func TestControlStorePublishResolveRollback(t *testing.T) {
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Fatal("DATABASE_URL must be set for the integration suite")
	}
	ctx := context.Background()
	pool, err := db.Connect(ctx, url)
	if err != nil || pool == nil {
		t.Fatalf("connect: %v", err)
	}

	const vertical, screen = "pharma", "category_landing"
	store := NewStore(pool)
	// Cleanups run LIFO after the test body, so the close must be registered first: a deferred
	// pool.Close() would run before these deletes and silently leave the scope populated, making
	// the version_num assertions below fail on every run after the first.
	clearScope := func(when string) {
		if _, err := pool.Exec(ctx, `delete from admins.sdui_layout_pointers where vertical = $1 and screen = $2`, vertical, screen); err != nil {
			t.Errorf("%s: delete pointers: %v", when, err)
		}
		if _, err := pool.Exec(ctx, `delete from admins.sdui_layout_versions where vertical = $1 and screen = $2`, vertical, screen); err != nil {
			t.Errorf("%s: delete versions: %v", when, err)
		}
	}
	t.Cleanup(func() { pool.Close() })
	t.Cleanup(func() { clearScope("cleanup") })
	clearScope("setup")

	payload, verr := DecodePayload([]byte(seedLayoutJSON))
	if verr != nil {
		t.Fatalf("seed payload rejected: %v", verr.Errors)
	}

	v1, err := store.Publish(ctx, PublishInput{Vertical: vertical, Screen: screen, Payload: payload, Note: "first", Actor: "test"})
	if err != nil {
		t.Fatalf("publish v1: %v", err)
	}
	if v1.VersionNum != 1 {
		t.Fatalf("version_num = %d, want 1", v1.VersionNum)
	}
	live, err := store.Resolve(ctx, vertical, screen, "")
	if err != nil {
		t.Fatalf("resolve after publish: %v", err)
	}
	if live.VersionID != v1.ID || live.Epoch != 1 {
		t.Fatalf("pointer did not move to v1: %+v", live)
	}

	v2, err := store.Publish(ctx, PublishInput{Vertical: vertical, Screen: screen, Payload: payload, Note: "second", Actor: "test"})
	if err != nil {
		t.Fatalf("publish v2: %v", err)
	}
	if v2.VersionNum != 2 {
		t.Fatalf("version_num = %d, want 2", v2.VersionNum)
	}
	// A document loaded before v2 must not overwrite it: the store refuses the stale base and names
	// the live version, so the Studio reloads instead of erasing another admin's publish.
	staleBase, liveBase := 1, 2
	if _, err := store.Publish(ctx, PublishInput{
		Vertical: vertical, Screen: screen, Payload: payload, Note: "stale", Actor: "test", BaseVersionNum: &staleBase,
	}); err == nil {
		t.Fatal("a publish from a stale base version was accepted")
	} else {
		var conflict *VersionConflict
		if !errors.As(err, &conflict) || conflict.Current != 2 {
			t.Fatalf("stale publish err = %v, want VersionConflict{Current: 2}", err)
		}
	}
	// The same edit at the live base publishes, so the precondition never blocks a correct save.
	v3, err := store.Publish(ctx, PublishInput{
		Vertical: vertical, Screen: screen, Payload: payload, Note: "third", Actor: "test", BaseVersionNum: &liveBase,
	})
	if err != nil || v3.VersionNum != 3 {
		t.Fatalf("publish v3 at base 2 = %+v (%v)", v3, err)
	}
	// A district with no override must still answer from the PAN_INDIA row.
	var code string
	if err := pool.QueryRow(ctx, `select district_code from admins.district_master where is_active limit 1`).Scan(&code); err == nil {
		fallback, ferr := store.Resolve(ctx, vertical, screen, code)
		if ferr != nil {
			t.Fatalf("district fallback: %v", ferr)
		}
		if fallback.VersionID != v3.ID || fallback.DistrictSet {
			t.Fatalf("district %s should fall back to PAN_INDIA v3: %+v", code, fallback)
		}
	}

	versions, err := store.Versions(ctx, vertical, screen, "", 10)
	if err != nil || len(versions) != 3 || !versions[0].IsLive || versions[0].VersionNum != 3 {
		t.Fatalf("history wrong: %+v (%v)", versions, err)
	}

	ptr, err := store.Rollback(ctx, vertical, screen, "", v1.ID, "test")
	if err != nil {
		t.Fatalf("rollback: %v", err)
	}
	if ptr.VersionID != v1.ID || ptr.Epoch != 4 {
		t.Fatalf("rollback pointer wrong: %+v", ptr)
	}
	live, err = store.Resolve(ctx, vertical, screen, "")
	if err != nil || live.VersionID != v1.ID || live.VersionNum != 1 {
		t.Fatalf("rollback did not take effect: %+v (%v)", live, err)
	}
	if _, err := store.Rollback(ctx, vertical, screen, "", "00000000-0000-0000-0000-000000000000", "test"); err != ErrVersionNotFound {
		t.Fatalf("foreign rollback err = %v, want ErrVersionNotFound", err)
	}
}

// TestAdminHomeMongoRoundTrip drives the Studio read/write path against a real MongoDB.
func TestAdminHomeMongoRoundTrip(t *testing.T) {
	verifyInspectorRoundTrip(t, newMongoRoundTripRouter(t))
}

func newMongoRoundTripRouter(t *testing.T) http.Handler {
	t.Helper()
	uri := os.Getenv("MONGO_TEST_URI")
	if uri == "" {
		t.Fatal("MONGO_TEST_URI must be set for the integration suite")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	client, err := mongo.Connect(ctx, options.Client().ApplyURI(uri))
	if err != nil {
		t.Fatal(err)
	}
	dbName := fmt.Sprintf("faazio_sdui_http_test_%d", time.Now().UnixNano())
	database := client.Database(dbName)
	t.Cleanup(func() {
		_ = database.Drop(context.Background())
		_ = client.Disconnect(context.Background())
	})
	repo := reco.New(database)
	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	NewHandler(NewService(NewLayouts(repo), fakeProducts{}, fakeStores{}, c), nil).Register(r)
	return r
}
