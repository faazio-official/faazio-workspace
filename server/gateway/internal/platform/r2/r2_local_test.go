package r2

import (
	"context"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestLocalStoreRoundTrip(t *testing.T) {
	s := New(Config{PublicBucket: "pub", PrivateBucket: "priv", PublicBase: "http://127.0.0.1:28080", LocalDir: t.TempDir()})
	if s == nil || !s.Enabled() || !s.Local() {
		t.Fatal("local dir must enable the signer")
	}
	if err := s.PutObject(context.Background(), "pub", "a/b.txt", "text/plain", []byte("hello")); err != nil {
		t.Fatalf("put: %v", err)
	}
	got, err := s.LocalRead("pub", "a/b.txt")
	if err != nil || string(got) != "hello" {
		t.Fatalf("read: %q err=%v", got, err)
	}
	if err := s.PutObject(context.Background(), "pub", "../escape.txt", "text/plain", []byte("x")); err == nil {
		t.Fatal("expected traversal put to fail")
	}

	raw, err := (&Signer{localDir: s.localDir, publicBase: s.publicBase, now: s.now}).PresignGet(context.Background(), "pub", "a/b.txt", time.Minute)
	if err != nil {
		t.Fatalf("presign: %v", err)
	}
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if !strings.HasPrefix(u.Path, "/local-media/pub/a/b.txt") {
		t.Fatalf("unexpected local path %q", u.Path)
	}
	if !s.VerifyLocal("GET", "pub", "a/b.txt", u.Query()) {
		t.Fatal("presigned GET must verify")
	}
	if s.VerifyLocal("PUT", "pub", "a/b.txt", u.Query()) {
		t.Fatal("method must be bound into the signature")
	}
}
