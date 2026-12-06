package r2

import (
	"context"
	"encoding/hex"
	"errors"
	"strings"
	"testing"
	"time"
)

// TestDeriveSigningKeyAWSDocVector validates the SigV4 HMAC chain against the AWS documentation
// example (secret/date/region/service → signing key), so the signing math is not self-referential.
func TestDeriveSigningKeyAWSDocVector(t *testing.T) {
	key := deriveSigningKey("wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", "20150830", "us-east-1", "iam")
	got := hex.EncodeToString(key)
	want := "c4afb1cc5771d871763a393e44b703571b55cc28424d1a5e86da6ed3c154a4b9"
	if got != want {
		t.Fatalf("signing key = %s, want %s", got, want)
	}
}

func testSigner() *Signer {
	s := New(Config{
		AccountID:     "acct123",
		AccessKeyID:   "AKIAEXAMPLE",
		SecretKey:     "secret",
		PublicBucket:  "faazio-public",
		PrivateBucket: "faazio-private",
		CDNBase:       "https://img.faazio.com/",
	})
	s.now = func() time.Time { return time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC) }
	return s
}

func TestNewDisabledWithoutCredentials(t *testing.T) {
	if New(Config{AccountID: "a"}) != nil {
		t.Fatal("expected nil signer when secret is unset")
	}
	var nilSigner *Signer
	if nilSigner.Enabled() {
		t.Fatal("nil signer must be disabled")
	}
	if _, err := nilSigner.PresignGet(context.Background(), "b", "k", time.Minute); !errors.Is(err, ErrDisabled) {
		t.Fatalf("nil presign err = %v, want ErrDisabled", err)
	}
}

func TestPublicURL(t *testing.T) {
	s := testSigner()
	if got := s.PublicURL("/media/ab/abcd.jpg"); got != "https://img.faazio.com/media/ab/abcd.jpg" {
		t.Fatalf("PublicURL = %q", got)
	}
	if got := s.PublicURL(""); got != "" {
		t.Fatalf("empty key PublicURL = %q, want empty", got)
	}
	if got := s.MediaBase(); got != "https://img.faazio.com" {
		t.Fatalf("MediaBase = %q", got)
	}
	if got := s.PublicOrigin(); got != "https://img.faazio.com" {
		t.Fatalf("PublicOrigin = %q", got)
	}
}

// TestPublicURLGatewayBase covers the no-CDN path: with only PublicBase set, public objects resolve to
// the gateway's own /assets route (presigned redirect) instead of a custom domain.
func TestPublicURLGatewayBase(t *testing.T) {
	s := New(Config{
		AccountID:   "acct123",
		AccessKeyID: "AKIAEXAMPLE",
		SecretKey:   "secret",
		PublicBase:  "https://gateway.faazio.com/",
	})
	if got := s.PublicURL("media/ab/abcd.jpg"); got != "https://gateway.faazio.com/assets/media/ab/abcd.jpg" {
		t.Fatalf("PublicURL = %q", got)
	}
	if got := s.MediaBase(); got != "https://gateway.faazio.com/assets" {
		t.Fatalf("MediaBase = %q", got)
	}
	if got := s.PublicOrigin(); got != "https://gateway.faazio.com" {
		t.Fatalf("PublicOrigin = %q", got)
	}
}

// TestPublicURLDisabledWithoutOrigin covers media-enabled credentials with no public origin configured:
// keys still sign, but public URLs are empty (callers fall back to the legacy image_url / fixtures).
func TestPublicURLDisabledWithoutOrigin(t *testing.T) {
	s := New(Config{AccountID: "acct123", AccessKeyID: "AKIAEXAMPLE", SecretKey: "secret"})
	if got := s.PublicURL("media/ab/abcd.jpg"); got != "" {
		t.Fatalf("PublicURL = %q, want empty", got)
	}
	if got := s.MediaBase(); got != "" {
		t.Fatalf("MediaBase = %q, want empty", got)
	}
	if got := s.PublicOrigin(); got != "" {
		t.Fatalf("PublicOrigin = %q, want empty", got)
	}
	var nilSigner *Signer
	if nilSigner.MediaBase() != "" || nilSigner.PublicOrigin() != "" {
		t.Fatal("nil signer must return empty media base/origin")
	}
}

func TestPresignPutShapeAndDeterminism(t *testing.T) {
	s := testSigner()
	got, err := s.PresignPut(context.Background(), "faazio-public", "media/ab/abcd.jpg", time.Minute)
	if err != nil {
		t.Fatalf("PresignPut: %v", err)
	}
	for _, want := range []string{
		"https://acct123.r2.cloudflarestorage.com/faazio-public/media/ab/abcd.jpg?",
		"X-Amz-Algorithm=AWS4-HMAC-SHA256",
		"X-Amz-Credential=AKIAEXAMPLE%2F20260102%2Fauto%2Fs3%2Faws4_request",
		"X-Amz-Date=20260102T030405Z",
		"X-Amz-Expires=60",
		"X-Amz-SignedHeaders=host",
		"&X-Amz-Signature=",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("presigned URL missing %q:\n%s", want, got)
		}
	}
	again, _ := s.PresignPut(context.Background(), "faazio-public", "media/ab/abcd.jpg", time.Minute)
	if got != again {
		t.Fatalf("presign not deterministic for fixed clock:\n%s\n%s", got, again)
	}
}

// TestPresignCanonicalRequestSignature pins the exact X-Amz-Signature for a fixed clock/credential.
// The sig must include the HTTP method on the first line of the canonical request; a regression that
// drops it (the bug that made every presigned upload 403 SignatureDoesNotMatch) changes this value.
func TestPresignCanonicalRequestSignature(t *testing.T) {
	s := testSigner()
	got, err := s.PresignPut(context.Background(), "faazio-public", "media/ab/abcd.jpg", time.Minute)
	if err != nil {
		t.Fatalf("PresignPut: %v", err)
	}
	const want = "X-Amz-Signature=ca367f817600ed342f852c60068d1ffd6be90ba9de2917dbfa819f1b74003800"
	if !strings.HasSuffix(got, want) {
		t.Fatalf("presign signature changed (canonical request regression?)\n got: %s\nwant suffix: %s", got, want)
	}
}

func TestPresignExpiryCap(t *testing.T) {
	s := testSigner()
	got, _ := s.PresignGet(context.Background(), "faazio-private", "rx/1.jpg", time.Hour)
	if !strings.Contains(got, "X-Amz-Expires=300") {
		t.Fatalf("expected expiry capped at 300:\n%s", got)
	}
	if Expiry(0) != 300 || Expiry(-time.Second) != 300 || Expiry(45*time.Second) != 45 {
		t.Fatalf("Expiry caps wrong: %d %d %d", Expiry(0), Expiry(-time.Second), Expiry(45*time.Second))
	}
}

func TestURIEncode(t *testing.T) {
	if got := uriEncode("a b/c~-_.", true); got != "a%20b%2Fc~-_." {
		t.Fatalf("uriEncode encodeSlash = %q", got)
	}
	if got := uriEncode("a/b", false); got != "a/b" {
		t.Fatalf("uriEncode keepSlash = %q", got)
	}
}

func TestPresignDeleteShape(t *testing.T) {
	s := testSigner()
	got, err := s.PresignDelete(context.Background(), "faazio-public", "media/ab/abcd.jpg", time.Minute)
	if err != nil {
		t.Fatalf("PresignDelete: %v", err)
	}
	for _, want := range []string{
		"https://acct123.r2.cloudflarestorage.com/faazio-public/media/ab/abcd.jpg?",
		"X-Amz-Credential=AKIAEXAMPLE%2F20260102%2Fauto%2Fs3%2Faws4_request",
		"&X-Amz-Signature=",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("presigned DELETE missing %q:\n%s", want, got)
		}
	}
}

func TestDeleteObjectDisabledSigner(t *testing.T) {
	var nilSigner *Signer
	if err := nilSigner.DeleteObject(context.Background(), "b", "k"); !errors.Is(err, ErrDisabled) {
		t.Fatalf("nil DeleteObject err = %v, want ErrDisabled", err)
	}
}

// TestRewriteLegacyAssetURL covers moving a stored gateway /assets reference onto the CDN origin: the
// rewrite that heals records written before the custom domain existed without a republish.
func TestRewriteLegacyAssetURL(t *testing.T) {
	const cdn = "https://img.faazio.com"
	cases := []struct {
		name       string
		publicBase string
		value      string
		want       string
	}{
		{"relative", "", "/assets/media/ab/x.webp", "https://img.faazio.com/media/ab/x.webp"},
		{"legacy production host", "", "https://api.faazio.com/assets/media/ab/x.webp", "https://img.faazio.com/media/ab/x.webp"},
		{"configured public base", "https://gateway.faazio.com", "https://gateway.faazio.com/assets/media/ab/x.webp", "https://img.faazio.com/media/ab/x.webp"},
		{"already on the cdn", "", "https://img.faazio.com/media/ab/x.webp", "https://img.faazio.com/media/ab/x.webp"},
		{"foreign host", "", "https://images.example.com/assets/x.webp", "https://images.example.com/assets/x.webp"},
		{"asset path without a key", "", "/assets/", "/assets/"},
		{"empty", "", "", ""},
	}
	for _, tc := range cases {
		if got := RewriteLegacyAssetURL(cdn, tc.publicBase, tc.value); got != tc.want {
			t.Fatalf("%s: RewriteLegacyAssetURL = %q, want %q", tc.name, got, tc.want)
		}
	}
	// No CDN origin, or one that is itself an /assets route: the stored value is the only working URL.
	if got := RewriteLegacyAssetURL("", "", "/assets/media/ab/x.webp"); got != "/assets/media/ab/x.webp" {
		t.Fatalf("no cdn: got %q, want the value unchanged", got)
	}
	if got := RewriteLegacyAssetURL("https://api.faazio.com/assets", "", "/assets/media/ab/x.webp"); got != "/assets/media/ab/x.webp" {
		t.Fatalf("assets cdn: got %q, want the value unchanged", got)
	}
}

// TestNormalizePublicURL pins the read-time rewrite on the signer: a legacy /assets record resolves to
// the CDN custom domain, and every other value (or a disabled signer) passes through untouched.
func TestNormalizePublicURL(t *testing.T) {
	s := testSigner()
	for _, value := range []string{
		"/assets/media/ab/x.webp",
		"https://api.faazio.com/assets/media/ab/x.webp",
	} {
		if got := s.NormalizePublicURL(value); got != "https://img.faazio.com/media/ab/x.webp" {
			t.Fatalf("NormalizePublicURL(%q) = %q", value, got)
		}
	}
	if got := s.NormalizePublicURL("https://images.example.com/x.webp"); got != "https://images.example.com/x.webp" {
		t.Fatalf("foreign url rewritten: %q", got)
	}
	var nilSigner *Signer
	if got := nilSigner.NormalizePublicURL("/assets/media/ab/x.webp"); got != "/assets/media/ab/x.webp" {
		t.Fatalf("nil signer rewrite = %q", got)
	}
	gatewayOnly := New(Config{
		AccountID:   "acct123",
		AccessKeyID: "AKIAEXAMPLE",
		SecretKey:   "secret",
		PublicBase:  "https://api.faazio.com",
	})
	if got := gatewayOnly.NormalizePublicURL("/assets/media/ab/x.webp"); got != "/assets/media/ab/x.webp" {
		t.Fatalf("gateway-only rewrite = %q, want the value unchanged", got)
	}
}
