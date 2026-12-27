// Package r2 mints Cloudflare R2 presigned URLs (AWS Signature V4, query-string presign) and builds
// public CDN URLs. It is domain-free platform code so every context (media registry, pharma Rx, seller
// KYC) can share one signing path without a cross-context import.
//
// Why a hand-rolled signer and not aws-sdk-go-v2/service/s3: the SDK's current release requires the Go
// 1.24 toolchain (this module pins go 1.22) and pulls ~10 modules into the gateway, against the
// AGENTS.md "lightweight / no unused deps" mandate. Query-string SigV4 is a small, well-specified
// algorithm; the HMAC chain is unit-tested against the AWS documentation vector.
//
// Secrets are read from the environment only and never logged. A nil *Signer (credentials unset) means
// "media disabled": callers return 503 instead of minting unsigned/broken URLs.
package r2

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ErrDisabled is returned when R2 credentials are not configured.
var ErrDisabled = errors.New("r2 not configured")

// httpClient is the shared client for server-initiated object operations (GC deletes). Bytes never
// proxy through the gateway in normal upload/read flows — only a server-side delete is initiated here.
var httpClient = &http.Client{Timeout: 15 * time.Second}

// Config holds R2 credentials + bucket/domain settings.
type Config struct {
	AccountID     string
	AccessKeyID   string
	SecretKey     string
	PublicBucket  string
	PrivateBucket string
	// Endpoint overrides the R2 origin (an S3-compatible server for tests/local runs). Empty means R2.
	Endpoint string
	// CDNBase is the custom domain in front of the public bucket, e.g. https://img.faazio.com. Optional:
	// when empty, public objects are served through PublicBase + /assets/{key}.
	CDNBase string
	// PublicBase is the gateway's own public origin (e.g. https://gateway.faazio.com). When CDNBase is
	// unset but this is set, public object URLs are built as PublicBase/assets/{key} and the gateway
	// 302-redirects them to a short-lived presigned GET.
	PublicBase string
	// LocalDir enables a local-only filesystem object store for the E2E harness. Never set in
	// production; when set it takes precedence over R2 credentials.
	LocalDir string
}

// Signer presigns R2 requests. Use New; a nil *Signer is a safe no-op that reports ErrDisabled.
type Signer struct {
	accountID     string
	accessKeyID   string
	secretKey     string
	publicBucket  string
	privateBucket string
	endpoint      string
	cdnBase       string
	publicBase    string
	localDir      string
	now           func() time.Time
	// cdnOnce resolves the configured CDN host once, so a custom domain that was planned but never
	// attached (DNS NXDOMAIN) degrades to the gateway's /assets path instead of emitting dead URLs.
	cdnOnce sync.Once
	cdnOK   bool
}

// New returns a Signer, or nil when account id/access key/secret are unset (media disabled).
func New(cfg Config) *Signer {
	cfg.AccountID = strings.TrimSpace(cfg.AccountID)
	cfg.AccessKeyID = strings.TrimSpace(cfg.AccessKeyID)
	cfg.SecretKey = strings.TrimSpace(cfg.SecretKey)
	localDir := strings.TrimSpace(cfg.LocalDir)
	if localDir != "" {
		s := &Signer{
			publicBucket:  cfg.PublicBucket,
			privateBucket: cfg.PrivateBucket,
			cdnBase:       strings.TrimRight(strings.TrimSpace(cfg.CDNBase), "/"),
			publicBase:    strings.TrimRight(strings.TrimSpace(cfg.PublicBase), "/"),
			localDir:      filepath.Clean(localDir),
			now:           time.Now,
		}
		return s
	}
	if cfg.AccountID == "" || cfg.AccessKeyID == "" || cfg.SecretKey == "" {
		return nil
	}
	if cfg.PublicBucket == "" {
		cfg.PublicBucket = "faazio-public"
	}
	if cfg.PrivateBucket == "" {
		cfg.PrivateBucket = "faazio-private"
	}
	return &Signer{
		accountID:     cfg.AccountID,
		accessKeyID:   cfg.AccessKeyID,
		secretKey:     cfg.SecretKey,
		publicBucket:  cfg.PublicBucket,
		privateBucket: cfg.PrivateBucket,
		endpoint:      strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/"),
		cdnBase:       strings.TrimRight(strings.TrimSpace(cfg.CDNBase), "/"),
		publicBase:    strings.TrimRight(strings.TrimSpace(cfg.PublicBase), "/"),
		now:           time.Now,
	}
}

// Enabled reports whether the signer has credentials (or a local object store).
func (s *Signer) Enabled() bool { return s != nil && (s.secretKey != "" || s.localDir != "") }

// Local reports whether the signer writes to the local-only filesystem store.
func (s *Signer) Local() bool { return s != nil && s.localDir != "" }

// PublicBucket returns the public bucket name (empty when disabled).
func (s *Signer) PublicBucket() string {
	if s == nil {
		return ""
	}
	return s.publicBucket
}

// PrivateBucket returns the private bucket name (empty when disabled).
func (s *Signer) PrivateBucket() string {
	if s == nil {
		return ""
	}
	return s.privateBucket
}

// BucketFor maps an asset kind to its bucket name.
func (s *Signer) BucketFor(private bool) string {
	if private {
		return s.PrivateBucket()
	}
	return s.PublicBucket()
}

// cdnUsable reports whether the configured CDN custom domain actually resolves. A domain that was
// planned but never attached to the bucket fails DNS, and emitting its URLs yields broken images; the
// check runs once and only matters when a gateway /assets fallback exists.
func (s *Signer) cdnUsable() bool {
	if s.cdnBase == "" || s.localDir != "" {
		return false
	}
	s.cdnOnce.Do(func() {
		if s.publicBase == "" {
			// No fallback to switch to — keep the configured base regardless.
			s.cdnOK = true
			return
		}
		host := s.cdnBase
		if u, err := url.Parse(s.cdnBase); err == nil && u.Host != "" {
			host = u.Hostname()
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		addrs, err := net.DefaultResolver.LookupHost(ctx, host)
		s.cdnOK = err == nil && len(addrs) > 0
	})
	return s.cdnOK
}

// PublicURL builds the browser-usable URL for a public object key. Returns "" when no public origin is
// configured or key is empty. With a resolvable CDN custom domain the URL is immutable and
// edge-cacheable; otherwise it is the gateway's stable /assets/{key} path, which 302-redirects to a
// short-lived presigned GET.
func (s *Signer) PublicURL(key string) string {
	key = strings.TrimLeft(strings.TrimSpace(key), "/")
	if s == nil || key == "" {
		return ""
	}
	switch {
	case s.cdnUsable():
		return s.cdnBase + "/" + uriEncode(key, false)
	case s.publicBase != "":
		return s.publicBase + "/assets/" + uriEncode(key, false)
	case s.cdnBase != "":
		return s.cdnBase + "/" + uriEncode(key, false)
	default:
		return ""
	}
}

// legacyAssetHost is the production gateway origin: records written before the CDN custom domain was
// configured hold absolute https://api.faazio.com/assets/{key} URLs.
const legacyAssetHost = "api.faazio.com"

// RewriteLegacyAssetURL moves a stored gateway /assets/{key} reference onto the CDN origin. It accepts
// a relative "/assets/{key}", or an absolute URL on legacyAssetHost or the given publicBase host; any
// other value is returned unchanged. When cdnBase is empty (or itself an /assets path) the value is
// returned unchanged, because /assets is then the only origin that can serve it.
func RewriteLegacyAssetURL(cdnBase, publicBase, value string) string {
	cdn := strings.TrimRight(strings.TrimSpace(cdnBase), "/")
	value = strings.TrimSpace(value)
	if cdn == "" || value == "" || strings.HasSuffix(cdn, "/assets") {
		return value
	}
	key, ok := legacyAssetKey(publicBase, value)
	if !ok {
		return value
	}
	return cdn + "/" + strings.TrimLeft(key, "/")
}

// legacyAssetKey extracts "{key}" when value is a gateway /assets/{key} reference, and reports
// whether it is one.
func legacyAssetKey(publicBase, value string) (string, bool) {
	if rest, ok := strings.CutPrefix(value, "/assets/"); ok {
		return rest, rest != ""
	}
	u, err := url.Parse(value)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return "", false
	}
	rest, ok := strings.CutPrefix(u.Path, "/assets/")
	if !ok || rest == "" {
		return "", false
	}
	if u.Hostname() != legacyAssetHost {
		base, err := url.Parse(strings.TrimSpace(publicBase))
		if err != nil || base.Hostname() == "" || base.Hostname() != u.Hostname() {
			return "", false
		}
	}
	return rest, true
}

// RewriteAssetOrigin moves any /assets/{key} reference — the relative form, the legacy gateway host, or
// any other host an earlier deployment wrote into the row — onto base, so an absolute origin stored in
// the database never outlives the deployment that wrote it. A value already on base, a CDN object URL, a
// data URL or an empty string is returned unchanged, and an empty base disables the rewrite (there is no
// origin to move the key onto).
func RewriteAssetOrigin(base, value string) string {
	base = strings.TrimRight(strings.TrimSpace(base), "/")
	value = strings.TrimSpace(value)
	if base == "" || value == "" {
		return value
	}
	key, ok := assetKeyOf(value)
	if !ok {
		return value
	}
	return base + "/" + strings.TrimLeft(key, "/")
}

// assetKeyOf extracts "{key}" from an /assets/{key} reference, relative or absolute, whatever its host.
func assetKeyOf(value string) (string, bool) {
	if rest, ok := strings.CutPrefix(value, "/assets/"); ok {
		return rest, rest != ""
	}
	u, err := url.Parse(value)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return "", false
	}
	rest, ok := strings.CutPrefix(u.Path, "/assets/")
	if !ok || rest == "" {
		return "", false
	}
	return rest, true
}

// NormalizePublicURL rewrites a stored legacy gateway /assets URL onto the resolvable CDN origin and
// leaves every other value untouched. Callers apply it on read, so old records heal without a
// republish and the cache keeps the value that was stored.
func (s *Signer) NormalizePublicURL(value string) string {
	if s == nil || !s.cdnUsable() {
		return value
	}
	return RewriteLegacyAssetURL(s.cdnBase, s.publicBase, value)
}

// MediaBase returns the prefix that readers append "/"+key to for public object URLs: the CDN custom
// domain when it resolves, else the gateway's own /assets route, else "" (public media unresolvable).
func (s *Signer) MediaBase() string {
	if s == nil {
		return ""
	}
	if s.cdnUsable() {
		return s.cdnBase
	}
	if s.publicBase != "" {
		return s.publicBase + "/assets"
	}
	if s.cdnBase != "" {
		return s.cdnBase
	}
	return ""
}

// PublicOrigin returns the origin used by the ads poster host allow-list: the resolvable CDN custom
// domain when configured, else the gateway's public base, else "" (any https host accepted — media
// disabled).
func (s *Signer) PublicOrigin() string {
	if s == nil {
		return ""
	}
	if s.cdnUsable() {
		return s.cdnBase
	}
	if s.publicBase != "" {
		return s.publicBase
	}
	return s.cdnBase
}

// PresignPut returns a short-lived presigned PUT URL for bucket/key. The client uploads the bytes
// directly to R2; binary never proxies through the gateway.
func (s *Signer) PresignPut(_ context.Context, bucket, key string, expires time.Duration) (string, error) {
	if s.Local() {
		return s.localURL(http.MethodPut, bucket, key, expires)
	}
	return s.presign("PUT", bucket, key, expires)
}

// PresignGet returns a short-lived presigned GET URL. Used for private objects (Rx/KYC) and, when no
// CDN custom domain is configured, for public objects served through the gateway's /assets redirect.
func (s *Signer) PresignGet(_ context.Context, bucket, key string, expires time.Duration) (string, error) {
	if s.Local() {
		return s.localURL(http.MethodGet, bucket, key, expires)
	}
	return s.presign("GET", bucket, key, expires)
}

// PresignDelete returns a short-lived presigned DELETE URL (GC of orphaned objects).
func (s *Signer) PresignDelete(_ context.Context, bucket, key string, expires time.Duration) (string, error) {
	if s.Local() {
		return s.localURL(http.MethodDelete, bucket, key, expires)
	}
	return s.presign("DELETE", bucket, key, expires)
}

// PutError is a failed object write. Status is the upstream HTTP status (0 when the request never
// reached R2, e.g. DNS/TLS/transport). Callers surface the status so an operator can tell a rejected
// credential (401/403) from a bad bucket name (404) and a real outage, instead of a bare 502.
type PutError struct {
	Status int
	Err    error
}

func (e *PutError) Error() string { return e.Err.Error() }

func (e *PutError) Unwrap() error { return e.Err }

// PutObject writes bytes to bucket/key through a presigned PUT. It is the second server-initiated
// object write (the first is the GC delete), and it exists only for the AVIF conversion path: an
// anonymous landing-page enquiry and a mobile shop photo upload bytes to the gateway because the
// gateway is the only place a pure-Go/WASM AVIF encoder exists, so the bytes cannot go client→R2.
// Normal product/KYC uploads still presign and stream straight to R2.
//
// A nil signer returns ErrDisabled. The object is written with the supplied content type.
func (s *Signer) PutObject(ctx context.Context, bucket, key, contentType string, body []byte) error {
	if s.Local() {
		return s.LocalPut(bucket, key, body)
	}
	url, err := s.PresignPut(ctx, bucket, key, time.Minute)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	req.ContentLength = int64(len(body))
	res, err := httpClient.Do(req)
	if err != nil {
		return &PutError{Status: 0, Err: err}
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return &PutError{Status: res.StatusCode, Err: fmt.Errorf("r2: put object returned %d", res.StatusCode)}
	}
	return nil
}

// DeleteObject removes an object from R2 by issuing a presigned DELETE. It is the one server-initiated
// object write (the media GC sweeper); a nil signer returns ErrDisabled. A 404 is treated as success
// (idempotent — the object is already gone).
func (s *Signer) DeleteObject(ctx context.Context, bucket, key string) error {
	if s.Local() {
		full, err := s.localPath(bucket, key)
		if err != nil {
			return err
		}
		if err := os.Remove(full); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	url, err := s.PresignDelete(ctx, bucket, key, time.Minute)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, url, nil)
	if err != nil {
		return err
	}
	res, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode == http.StatusNotFound {
		return nil
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("r2: delete object returned %d", res.StatusCode)
	}
	return nil
}

// Expiry caps a requested TTL to (0, 300s] and applies the 300s default — presigned URLs are always
// short-lived (AGENTS.md security).
func Expiry(d time.Duration) int {
	secs := int(d / time.Second)
	if secs <= 0 || secs > 300 {
		return 300
	}
	return secs
}

func (s *Signer) presign(method, bucket, key string, expires time.Duration) (string, error) {
	if !s.Enabled() {
		return "", ErrDisabled
	}
	bucket = strings.Trim(strings.TrimSpace(bucket), "/")
	key = strings.TrimLeft(strings.TrimSpace(key), "/")
	if bucket == "" || key == "" {
		return "", errors.New("r2: bucket and key are required")
	}
	host := s.accountID + ".r2.cloudflarestorage.com"
	scheme := "https"
	if s.endpoint != "" {
		if parsed, err := url.Parse(s.endpoint); err == nil && parsed.Host != "" && parsed.Scheme != "" {
			host, scheme = parsed.Host, parsed.Scheme
		}
	}
	now := s.now().UTC()
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")
	scope := dateStamp + "/auto/s3/aws4_request"

	canonicalURI := "/" + bucket + "/" + canonicalPath(key)

	params := map[string]string{
		"X-Amz-Algorithm":     "AWS4-HMAC-SHA256",
		"X-Amz-Credential":    s.accessKeyID + "/" + scope,
		"X-Amz-Date":          amzDate,
		"X-Amz-Expires":       strconv.Itoa(Expiry(expires)),
		"X-Amz-SignedHeaders": "host",
	}
	canonicalQuery := canonicalQueryString(params)

	canonicalHeaders := "host:" + host + "\n"
	// CanonicalRequest is METHOD \n URI \n QUERY \n canonical-headers \n signed-headers \n payload-hash.
	// The HTTP method is the FIRST line — omitting it (a previous bug) makes every presigned URL fail
	// with 403 SignatureDoesNotMatch, since R2 recomputes the signature over the full canonical request.
	canonicalRequest := strings.Join([]string{
		method,
		canonicalURI,
		canonicalQuery,
		canonicalHeaders,
		"host",
		"UNSIGNED-PAYLOAD",
	}, "\n")
	stringToSign := strings.Join([]string{
		"AWS4-HMAC-SHA256",
		amzDate,
		scope,
		hashHex([]byte(canonicalRequest)),
	}, "\n")

	signature := hex.EncodeToString(hmacSHA256(s.signingKey(dateStamp), []byte(stringToSign)))

	return scheme + "://" + host + canonicalURI + "?" + canonicalQuery + "&X-Amz-Signature=" + signature, nil
}

// signingKey derives the SigV4 signing key (HMAC chain) for R2's `auto` region and the S3 service.
func (s *Signer) signingKey(dateStamp string) []byte {
	return deriveSigningKey(s.secretKey, dateStamp, "auto", "s3")
}

// deriveSigningKey is the generic SigV4 HMAC chain (exposed for the AWS documentation vector test).
func deriveSigningKey(secret, dateStamp, region, service string) []byte {
	kDate := hmacSHA256([]byte("AWS4"+secret), []byte(dateStamp))
	kRegion := hmacSHA256(kDate, []byte(region))
	kService := hmacSHA256(kRegion, []byte(service))
	return hmacSHA256(kService, []byte("aws4_request"))
}

func canonicalQueryString(params map[string]string) string {
	keys := make([]string, 0, len(params))
	for k := range params {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, uriEncode(k, true)+"="+uriEncode(params[k], true))
	}
	return strings.Join(parts, "&")
}

// canonicalPath URI-encodes each segment of an object key but preserves the separating slashes.
func canonicalPath(key string) string {
	segs := strings.Split(key, "/")
	for i, seg := range segs {
		segs[i] = uriEncode(seg, true)
	}
	return strings.Join(segs, "/")
}

// uriEncode implements the AWS SigV4 RFC 3986 percent-encoding. Unreserved bytes [A-Za-z0-9-_.~] pass
// through; when encodeSlash is false a '/' passes through too.
func uriEncode(s string, encodeSlash bool) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= 'A' && c <= 'Z', c >= 'a' && c <= 'z', c >= '0' && c <= '9', c == '-', c == '_', c == '.', c == '~':
			b.WriteByte(c)
		case c == '/' && !encodeSlash:
			b.WriteByte(c)
		default:
			b.WriteString("%")
			b.WriteString(strings.ToUpper(hex.EncodeToString([]byte{c})))
		}
	}
	return b.String()
}

func hmacSHA256(key, data []byte) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write(data)
	return mac.Sum(nil)
}

func hashHex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
