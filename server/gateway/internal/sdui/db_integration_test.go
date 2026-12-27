//go:build integration

// Real-dependency suites for the SDUI control plane. They are compiled only under the `integration`
// tag (go test -tags integration ./internal/sdui/) and talk to a real Postgres (DATABASE_URL), so the
// hermetic `go test ./...` run stays green on a machine with no database. No test skips: with the
// tag on, a missing DSN is a failure, because a silently skipped integration run proves nothing.
package sdui

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/db"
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

// TestZeroItemProductRailPublishResolveRollback pins sdui-product-rail-zero-items: a productRail
// with no pinned products publishes and resolves as an empty rail (no synthetic fallback cards),
// an unpublished draft does not leak, and publish and rollback each advance the epoch.
func TestZeroItemProductRailPublishResolveRollback(t *testing.T) {
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Fatal("DATABASE_URL must be set for the integration suite")
	}
	ctx := context.Background()
	pool, err := db.Connect(ctx, url)
	if err != nil || pool == nil {
		t.Fatalf("connect: %v", err)
	}
	const vertical, screen = "mart", "category_landing"
	store := NewStore(pool)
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

	raw := `{"schema_version":"1.2","header_theme":{"background_hex":"#0B5FFF","search_bar_bg_hex":"#0B5FFF","status_bar_style":"light"},"widgets":[],"sections":[{"id":"zeroRail","title":"Zero rail","accent":"#111827","kind":"productRail","fillMode":"pinned","limit":4}]}`
	payload, verr := DecodePayload([]byte(raw))
	if verr != nil {
		t.Fatalf("zero-item product rail rejected: %v", verr.Errors)
	}
	if _, err := store.Resolve(ctx, vertical, screen, ""); !errors.Is(err, ErrVersionNotFound) {
		t.Fatalf("unpublished draft leaked: resolve err = %v", err)
	}

	v1, err := store.Publish(ctx, PublishInput{Vertical: vertical, Screen: screen, Payload: payload, Note: "zero-item rail", Actor: "test"})
	if err != nil {
		t.Fatalf("publish zero-item rail: %v", err)
	}
	live, err := store.Resolve(ctx, vertical, screen, "")
	if err != nil {
		t.Fatalf("resolve zero-item rail: %v", err)
	}
	if live.VersionID != v1.ID || live.Epoch != 1 || live.VersionNum != 1 {
		t.Fatalf("pointer after zero-item publish = %+v", live)
	}
	var served Payload
	if err := json.Unmarshal(live.Payload, &served); err != nil {
		t.Fatalf("served payload malformed: %v", err)
	}
	if len(served.Sections) != 1 || served.Sections[0].ID != "zeroRail" {
		t.Fatalf("served sections = %+v, want the zero-item rail", served.Sections)
	}
	if len(served.Sections[0].ProductIDs) != 0 {
		t.Fatalf("zero-item rail gained pinned products: %+v", served.Sections[0])
	}

	if _, err := store.Publish(ctx, PublishInput{Vertical: vertical, Screen: screen, Payload: payload, Note: "second", Actor: "test"}); err != nil {
		t.Fatalf("publish v2: %v", err)
	}
	ptr, err := store.Rollback(ctx, vertical, screen, "", v1.ID, "test")
	if err != nil {
		t.Fatalf("rollback: %v", err)
	}
	if ptr.VersionID != v1.ID || ptr.Epoch != 3 {
		t.Fatalf("rollback pointer = %+v, want v1 at epoch 3", ptr)
	}
	live, err = store.Resolve(ctx, vertical, screen, "")
	if err != nil || live.VersionNum != 1 || live.Epoch != 3 {
		t.Fatalf("resolve after rollback = %+v (%v)", live, err)
	}
}


