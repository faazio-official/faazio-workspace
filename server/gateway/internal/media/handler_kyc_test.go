package media

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
)

// reuseRegistry answers Create with a row that already owns the content — exactly what Repo.Create
// does when media_assets_hash_uniq already holds those bytes. Confirm must never be reached for it.
type reuseRegistry struct {
	existing contracts.MediaAsset
	deletes  int
}

func (f *reuseRegistry) Create(context.Context, contracts.MediaAsset) (contracts.MediaAsset, error) {
	return f.existing, nil
}

func (f *reuseRegistry) Confirm(context.Context, string, string, string, string, bool) (contracts.MediaAsset, bool, error) {
	return contracts.MediaAsset{}, false, errors.New("confirm must not run for an already stored asset")
}

func (f *reuseRegistry) Delete(context.Context, string, string, bool) (bool, error) {
	f.deletes++
	return true, nil
}

// failingRegistry reproduces a registry write error (a database failure, not a duplicate).
type failingRegistry struct{ err error }

func (f *failingRegistry) Create(context.Context, contracts.MediaAsset) (contracts.MediaAsset, error) {
	return contracts.MediaAsset{}, f.err
}

func (f *failingRegistry) Confirm(context.Context, string, string, string, string, bool) (contracts.MediaAsset, bool, error) {
	return contracts.MediaAsset{}, false, nil
}

func (f *failingRegistry) Delete(context.Context, string, string, bool) (bool, error) {
	return false, nil
}

type kycResponse struct {
	AssetID string `json:"assetId"`
	Key     string `json:"key"`
	OwnerID string `json:"ownerId"`
	Status  string `json:"status"`
}

// TestKYCDuplicateBytesReuseStoredAsset is the regression test for the 500 a user hit by uploading the
// same document twice: the second upload must answer 201 with the stored asset, must not re-upload the
// bytes to R2, and must never delete the asset it did not mint.
func TestKYCDuplicateBytesReuseStoredAsset(t *testing.T) {
	stored := contracts.MediaAsset{
		ID: "img_stored", OwnerType: "KYC", OwnerID: "applicant_old", Kind: "PRIVATE",
		Bucket: "faazio-private", Key: "media/kyc/2026/11/img_stored.jpg",
		Mime: "image/jpeg", Status: "ACTIVE", CreatedBy: "anonymous",
	}
	reg := &reuseRegistry{existing: stored}
	store := &fakeObjectStore{}
	h := NewHandler(nil, nil, nil, nil, nil)
	rec := httptest.NewRecorder()

	h.serveKYC(rec, httptest.NewRequest(http.MethodPost, "/public/media/kyc", nil),
		reg, store, "applicant_new", "img_new", "media/kyc/2026/12/img_new.jpg", "image/jpeg",
		[]byte("same-bytes"))

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201: %s", rec.Code, rec.Body.String())
	}
	var resp kycResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("response is not JSON: %v", err)
	}
	if resp.AssetID != stored.ID || resp.Key != stored.Key || resp.Status != "ACTIVE" {
		t.Fatalf("response = %+v, want the stored asset", resp)
	}
	if len(store.puts) != 0 {
		t.Fatalf("reused upload wrote %d object(s) to R2, want 0", len(store.puts))
	}
	if reg.deletes != 0 {
		t.Fatalf("reused upload deleted %d asset(s), want 0", reg.deletes)
	}
}

// TestKYCNewBytesStoreAndConfirm covers the ordinary path: one R2 write, then DRAFT→ACTIVE.
func TestKYCNewBytesStoreAndConfirm(t *testing.T) {
	reg := newFakeRegistry()
	store := &fakeObjectStore{}
	h := NewHandler(nil, nil, nil, nil, nil)
	rec := httptest.NewRecorder()

	key := "media/kyc/2026/12/img_fresh.jpg"
	h.serveKYC(rec, httptest.NewRequest(http.MethodPost, "/public/media/kyc", nil),
		reg, store, "applicant_new", "img_fresh", key, "image/jpeg", []byte("new-bytes"))

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201: %s", rec.Code, rec.Body.String())
	}
	if len(store.puts) != 1 || store.puts[0].Key != key || store.puts[0].Bucket != "faazio-private" {
		t.Fatalf("puts = %+v, want one private write at %q", store.puts, key)
	}
	stored, ok := reg.assets["img_fresh"]
	if !ok || stored.Status != "ACTIVE" || stored.OwnerID != "applicant_new" {
		t.Fatalf("stored asset = %+v", stored)
	}
}

// TestKYCRegistryFailureIsLogged pins the logging gap: a 500 must leave the real error in slog, which
// is the only capture path that runs with OTEL_ENABLED off.
func TestKYCRegistryFailureIsLogged(t *testing.T) {
	var buf bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })

	boom := errors.New("pq: duplicate key value violates unique constraint")
	h := NewHandler(nil, nil, nil, nil, nil)
	rec := httptest.NewRecorder()

	h.serveKYC(rec, httptest.NewRequest(http.MethodPost, "/public/media/kyc", nil),
		&failingRegistry{err: boom}, &fakeObjectStore{}, "applicant_new", "img_x",
		"media/kyc/2026/12/img_x.jpg", "image/jpeg", []byte("bytes"))

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	if strings.Contains(rec.Body.String(), boom.Error()) {
		t.Fatalf("response leaks the database error: %s", rec.Body.String())
	}
	logged := buf.String()
	if !strings.Contains(logged, "http 500") || !strings.Contains(logged, `"code":"media_unavailable"`) {
		t.Fatalf("slog output = %q, want an http 500 line with the error code", logged)
	}
	if !strings.Contains(logged, boom.Error()) {
		t.Fatalf("slog output = %q, want the underlying cause", logged)
	}
}
