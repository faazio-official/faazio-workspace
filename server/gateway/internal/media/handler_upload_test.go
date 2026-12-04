package media

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
)

// fakeRegistry is an in-memory media registry (Create/Confirm/Delete) for the byte-upload tests.
type fakeRegistry struct {
	assets map[string]contracts.MediaAsset
	byKey  map[string]string
}

func newFakeRegistry() *fakeRegistry {
	return &fakeRegistry{assets: map[string]contracts.MediaAsset{}, byKey: map[string]string{}}
}

func (f *fakeRegistry) Create(_ context.Context, a contracts.MediaAsset) (contracts.MediaAsset, error) {
	if id, dup := f.byKey[a.Key]; dup {
		return f.assets[id], nil
	}
	a.Status = "DRAFT"
	f.assets[a.ID] = a
	f.byKey[a.Key] = a.ID
	return a, nil
}

func (f *fakeRegistry) Confirm(_ context.Context, id, ownerType, ownerID, actor string, admin bool) (contracts.MediaAsset, bool, error) {
	a, ok := f.assets[id]
	if !ok || a.Status != "DRAFT" {
		return contracts.MediaAsset{}, false, nil
	}
	if a.CreatedBy != actor && !admin {
		return contracts.MediaAsset{}, false, nil
	}
	a.Status, a.OwnerType, a.OwnerID = "ACTIVE", ownerType, ownerID
	f.assets[id] = a
	return a, true, nil
}

func (f *fakeRegistry) ByID(_ context.Context, id string) (contracts.MediaAsset, bool, error) {
	a, ok := f.assets[id]
	return a, ok, nil
}

func (f *fakeRegistry) Delete(_ context.Context, id, _ string, _ bool) (bool, error) {
	a, ok := f.assets[id]
	if !ok {
		return false, nil
	}
	delete(f.byKey, a.Key)
	delete(f.assets, id)
	return true, nil
}

// fakeObjectStore records server-side puts instead of talking to R2.
type fakeObjectStore struct {
	puts []contracts.MediaAsset
	err  error
}

func (f *fakeObjectStore) Enabled() bool { return true }
func (f *fakeObjectStore) BucketFor(private bool) string {
	if private {
		return "faazio-private"
	}
	return "faazio-public"
}
func (f *fakeObjectStore) PublicURL(key string) string { return "https://img.test/" + key }
func (f *fakeObjectStore) PutObject(_ context.Context, bucket, key, contentType string, body []byte) error {
	if f.err != nil {
		return f.err
	}
	f.puts = append(f.puts, contracts.MediaAsset{Bucket: bucket, Key: key, Mime: contentType, Bytes: int64(len(body))})
	return nil
}

func uploadRequest(t *testing.T, contentType string, body []byte, query string) *http.Request {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/media/upload?"+query, bytes.NewReader(body))
	req.Header.Set("Content-Type", contentType)
	return withSeller(req, "u-1")
}

func confirmRequest(t *testing.T, body string) *http.Request {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/media/confirm", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	return req
}

// TestUploadBytesStoresServerSide is the regression test for the CORS failure: a browser image upload
// must complete through the gateway (no presigned cross-origin PUT, so no bucket CORS rule is
// needed) and the asset must come back already ACTIVE.
func TestUploadBytesStoresServerSide(t *testing.T) {
	reg := newFakeRegistry()
	store := &fakeObjectStore{}
	h := NewHandler(nil, nil, nil, nil, nil)

	image := []byte("fake-jpeg-bytes")
	req := uploadRequest(t, "image/jpeg", image, "ownerType=PRODUCT")
	rec := httptest.NewRecorder()
	asset, ok := h.serveUploadBytes(rec, req, reg, store)
	if !ok {
		t.Fatalf("serveUploadBytes failed: %d %s", rec.Code, rec.Body.String())
	}
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201", rec.Code)
	}

	var resp struct {
		AssetID string `json:"assetId"`
		Key     string `json:"key"`
		URL     string `json:"url"`
		Status  string `json:"status"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("response is not JSON: %v", err)
	}
	// The CORS-dependent contract must never reappear: no presigned upload URL in the response.
	if strings.Contains(rec.Body.String(), "uploadUrl") {
		t.Fatalf("response leaks a presigned upload URL: %s", rec.Body.String())
	}
	wantKey := "media/" + sha256Hex(image)[:2] + "/" + sha256Hex(image) + ".jpg"
	if resp.Key != wantKey || asset.Key != wantKey {
		t.Fatalf("key = %q, want %q", resp.Key, wantKey)
	}
	if resp.URL != "https://img.test/"+wantKey || resp.Status != "ACTIVE" {
		t.Fatalf("url/status = %q/%q", resp.URL, resp.Status)
	}
	if len(store.puts) != 1 || store.puts[0].Bucket != "faazio-public" || store.puts[0].Key != wantKey {
		t.Fatalf("server-side puts = %+v", store.puts)
	}
	if store.puts[0].Bytes != int64(len(image)) || store.puts[0].Mime != "image/jpeg" {
		t.Fatalf("stored bytes/mime = %d/%q", store.puts[0].Bytes, store.puts[0].Mime)
	}
	stored := reg.assets[resp.AssetID]
	if stored.Status != "ACTIVE" || stored.OwnerType != "PRODUCT" || stored.CreatedBy != "u-1" {
		t.Fatalf("registry asset = %+v", stored)
	}
}

func TestUploadBytesRollsBackRowWhenStoreFails(t *testing.T) {
	reg := newFakeRegistry()
	store := &fakeObjectStore{err: errors.New("r2 down")}
	h := NewHandler(nil, nil, nil, nil, nil)

	rec := httptest.NewRecorder()
	if _, ok := h.serveUploadBytes(rec, uploadRequest(t, "image/png", []byte("png-bytes"), "ownerType=MENU"), reg, store); ok {
		t.Fatal("expected failure")
	}
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502", rec.Code)
	}
	if len(reg.assets) != 0 {
		t.Fatalf("draft rows leaked on object-store failure: %+v", reg.assets)
	}
}

// Identical bytes are already registered to another owner: the content-addressed key must not be
// handed out again (it would expose another owner's object id).
func TestUploadBytesRefusesForeignDuplicate(t *testing.T) {
	reg := newFakeRegistry()
	store := &fakeObjectStore{}
	h := NewHandler(nil, nil, nil, nil, nil)

	image := []byte("someone-elses-photo")
	req := uploadRequest(t, "image/jpeg", image, "ownerType=PRODUCT")
	req = req.WithContext(auth.WithIdentity(req.Context(), auth.Identity{UserID: "u-other", Role: auth.RoleSeller}))
	rec := httptest.NewRecorder()
	if _, ok := h.serveUploadBytes(rec, req, reg, store); !ok {
		t.Fatalf("seed upload failed: %d %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	if _, ok := h.serveUploadBytes(rec, uploadRequest(t, "image/jpeg", image, "ownerType=PRODUCT"), reg, store); ok {
		t.Fatal("expected duplicate rejection")
	}
	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409", rec.Code)
	}
	if len(store.puts) != 1 {
		t.Fatalf("foreign duplicate was written to the bucket: %+v", store.puts)
	}
}

func TestUploadBytesRejectsOversize(t *testing.T) {
	h := NewHandler(nil, nil, nil, nil, nil)
	body := bytes.Repeat([]byte("x"), maxMediaBytes+1)
	rec := httptest.NewRecorder()
	if _, ok := h.serveUploadBytes(rec, uploadRequest(t, "image/jpeg", body, "ownerType=PRODUCT"), newFakeRegistry(), &fakeObjectStore{}); ok {
		t.Fatal("expected rejection")
	}
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status = %d, want 413", rec.Code)
	}
}

func TestUploadBytesRejectsUnknownMime(t *testing.T) {
	h := NewHandler(nil, nil, nil, nil, nil)
	rec := httptest.NewRecorder()
	if _, ok := h.serveUploadBytes(rec, uploadRequest(t, "text/html", []byte("<html/>"), "ownerType=PRODUCT"), newFakeRegistry(), &fakeObjectStore{}); ok {
		t.Fatal("expected rejection")
	}
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
}

func TestUploadBytesRequiresObjectStore(t *testing.T) {
	h := NewHandler(nil, nil, nil, nil, nil)
	rec := httptest.NewRecorder()
	if _, ok := h.serveUploadBytes(rec, uploadRequest(t, "image/jpeg", []byte("x"), "ownerType=PRODUCT"), newFakeRegistry(), nil); ok {
		t.Fatal("expected rejection")
	}
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", rec.Code)
	}
}

// A cropped square declares both dimensions; the asset record must keep them so /media/confirm can
// enforce the 1:1 contract from stored metadata.
func TestUploadBytesRecordsSquareDimensions(t *testing.T) {
	reg := newFakeRegistry()
	h := NewHandler(nil, nil, nil, nil, nil)

	req := uploadRequest(t, "image/webp", []byte("webp-bytes"), "ownerType=PRODUCT&width=1024&height=1024")
	rec := httptest.NewRecorder()
	asset, ok := h.serveUploadBytes(rec, req, reg, &fakeObjectStore{})
	if !ok {
		t.Fatalf("serveUploadBytes failed: %d %s", rec.Code, rec.Body.String())
	}
	if asset.Width == nil || asset.Height == nil || *asset.Width != 1024 || *asset.Height != 1024 {
		t.Fatalf("stored dimensions = %v x %v, want 1024 x 1024", asset.Width, asset.Height)
	}
}

// The portal cropper is the only client, but a non-square photo must not be storable as a product or
// dish image even if another client posts one directly.
func TestUploadBytesRejectsNonSquareProductPhoto(t *testing.T) {
	h := NewHandler(nil, nil, nil, nil, nil)
	rec := httptest.NewRecorder()
	req := uploadRequest(t, "image/jpeg", []byte("photo"), "ownerType=PRODUCT&width=1600&height=1200")
	if _, ok := h.serveUploadBytes(rec, req, newFakeRegistry(), &fakeObjectStore{}); ok {
		t.Fatal("expected a 4:3 photo to be rejected for a product")
	}
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "not_square") {
		t.Fatalf("status/body = %d %s, want 400 not_square", rec.Code, rec.Body.String())
	}
}

// 1–2px rounding from a re-encode is tolerated; the same tolerance applies to every square owner type.
func TestUploadBytesAllowsRoundingTolerance(t *testing.T) {
	h := NewHandler(nil, nil, nil, nil, nil)
	rec := httptest.NewRecorder()
	req := uploadRequest(t, "image/webp", []byte("dish"), "ownerType=MENU&width=1024&height=1022")
	if _, ok := h.serveUploadBytes(rec, req, newFakeRegistry(), &fakeObjectStore{}); !ok {
		t.Fatalf("serveUploadBytes failed: %d %s", rec.Code, rec.Body.String())
	}
}

// Server-side guard in /media/confirm: an asset stored without square dimensions cannot be published
// as a product or dish photo. Dimensions remain optional for every other owner type.
func TestConfirmRejectsNonSquareProductAsset(t *testing.T) {
	reg := newFakeRegistry()
	wide, tall := 1600, 1200
	reg.assets["a-wide"] = contracts.MediaAsset{ID: "a-wide", Status: "DRAFT", OwnerType: "PRODUCT", CreatedBy: "u-1", Width: &wide, Height: &tall}
	h := NewHandler(nil, nil, nil, nil, nil)

	rec := httptest.NewRecorder()
	req := withSeller(confirmRequest(t, `{"assetId":"a-wide","ownerType":"PRODUCT"}`), "u-1")
	if _, ok := h.serveConfirm(rec, req, reg); ok {
		t.Fatal("expected a non-square product asset to be refused")
	}
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "not_square") {
		t.Fatalf("status/body = %d %s, want 400 not_square", rec.Code, rec.Body.String())
	}
	if reg.assets["a-wide"].Status != "DRAFT" {
		t.Fatal("refused asset was published anyway")
	}
}

func TestConfirmAcceptsSquareProductAsset(t *testing.T) {
	reg := newFakeRegistry()
	side := 1024
	reg.assets["a-square"] = contracts.MediaAsset{ID: "a-square", Status: "DRAFT", OwnerType: "PRODUCT", CreatedBy: "u-1", Width: &side, Height: &side}
	h := NewHandler(nil, nil, nil, nil, nil)

	rec := httptest.NewRecorder()
	req := withSeller(confirmRequest(t, `{"assetId":"a-square","ownerType":"PRODUCT","ownerId":"p-1"}`), "u-1")
	asset, ok := h.serveConfirm(rec, req, reg)
	if !ok {
		t.Fatalf("serveConfirm failed: %d %s", rec.Code, rec.Body.String())
	}
	if asset.Status != "ACTIVE" {
		t.Fatalf("status = %q, want ACTIVE", asset.Status)
	}
}
