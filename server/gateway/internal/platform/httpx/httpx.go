// Package httpx holds small HTTP/JSON helpers. Errors never leak system paths or
// internals — only a stable code + safe message (AGENTS.md security).
package httpx

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"strconv"
	"strings"

	"github.com/faazio/server/gateway/internal/platform/geo"
	"github.com/faazio/server/gateway/internal/platform/locale"
)

// Error is the JSON error envelope. Message mirrors Error: clients read either
// (`message` is the name the generated contract shared/generated/gateway-contracts.ts declares;
// `error` predates it and every existing consumer reads that), so neither may be dropped.
type Error struct {
	Error           string `json:"error"`
	Message         string `json:"message"`
	Code            string `json:"code"`
	ConflictingRole string `json:"conflictingRole,omitempty"`
	ConflictingID   string `json:"conflictingId,omitempty"`
	// Details carries machine-readable context for codes whose client copy needs a value the server
	// owns (for example which item closed and when it reopens). Display copy in Error stays complete
	// on its own, so a client that ignores Details still shows something correct.
	Details map[string]string `json:"details,omitempty"`
}

// JSON writes v as JSON with the given status.
func JSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if v == nil {
		return
	}
	_ = json.NewEncoder(w).Encode(v)
}

// ConditionalJSON writes v as JSON with a weak ETag derived from the body, and answers a matching
// If-None-Match with a bodyless 304. Dashboard clients poll these reads on SWR; a poll whose data
// has not moved costs one header exchange instead of a payload parse + React re-render.
// The body is serialised once: the hash and the response share the same bytes.
func ConditionalJSON(w http.ResponseWriter, r *http.Request, status int, v any) {
	body, err := json.Marshal(v)
	if err != nil {
		Fail(w, http.StatusInternalServerError, "encode_failed", "could not encode response")
		return
	}
	sum := sha256.Sum256(body)
	etag := `W/"` + hex.EncodeToString(sum[:16]) + `"`
	w.Header().Set("ETag", etag)
	// The read is auth-scoped: per-user caching stays in the browser's SWR store, never at the edge.
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("Vary", "Authorization, If-None-Match")
	if etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

// etagMatches reports whether an If-None-Match header covers etag. Handles the comma-separated
// list, the weak prefix and the `*` wildcard per RFC 9110 §13.1.2.
func etagMatches(header, etag string) bool {
	header = strings.TrimSpace(header)
	if header == "" {
		return false
	}
	if header == "*" {
		return true
	}
	want := strings.TrimPrefix(etag, "W/")
	for _, candidate := range strings.Split(header, ",") {
		if strings.TrimPrefix(strings.TrimSpace(candidate), "W/") == want {
			return true
		}
	}
	return false
}

// Fail writes a JSON error with a safe message.
func Fail(w http.ResponseWriter, status int, code, message string) {
	JSON(w, status, Error{Error: message, Message: message, Code: code})
}

// FailServer logs the underlying error (never to the client) and writes a safe 500. Use it wherever a
// repo/service error becomes an internal-server response so a failure is never debugged blind.
func FailServer(w http.ResponseWriter, r *http.Request, code, message string, err error) {
	slog.ErrorContext(r.Context(), "http 500",
		"code", code, "method", r.Method, "path", r.URL.Path, "err", err)
	JSON(w, http.StatusInternalServerError, Error{Error: message, Message: message, Code: code})
}

// FailConflict writes a 409 with a machine code and the offending identity (a role + id, never a
// secret or a password hash). The frontend maps the code to a field-level message and keeps the form.
func FailConflict(w http.ResponseWriter, code, message, conflictingRole, conflictingID string) {
	JSON(w, http.StatusConflict, Error{
		Error: message, Message: message, Code: code, ConflictingRole: conflictingRole, ConflictingID: conflictingID,
	})
}

// FailDetails writes an error with a machine code plus a small map of machine-readable context the
// client can use for localised copy (which item, when it reopens). The message alone must still read
// correctly, because Details is additive.
func FailDetails(w http.ResponseWriter, status int, code, message string, details map[string]string) {
	JSON(w, status, Error{Error: message, Message: message, Code: code, Details: details})
}

// Decode reads a JSON request body into dst (bounded by the server's MaxBytesReader).
func Decode(r *http.Request, dst any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
}

// DefaultMaxBodyBytes bounds every request body (body-DoS guard). The largest legitimate
// body is POST /products/batch (≤200 ids) so 1 MiB is generous.
const DefaultMaxBodyBytes int64 = 1 << 20

// MaxBytes wraps r.Body with http.MaxBytesReader so oversized bodies fail fast with
// 413 instead of being buffered. Applied globally in the composition root.
func MaxBytes(limit int64) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Body != nil {
				r.Body = http.MaxBytesReader(w, r.Body, limit)
			}
			next.ServeHTTP(w, r)
		})
	}
}

// DistrictParam reads the caller's customer district, if it scopes one. The mobile app's shared
// `GatewayClient` attaches `X-District-Code` to *every* request — the SDUI feeds read that same header
// (`sdui.districtOf`) — so this endpoint family must honour it too, or a district-scoped app would get
// a nationwide directory list from one screen and a district feed from the next. `?district=` wins,
// then `X-District-Code`, then the older `X-District`; portal callers rely on the token's own scope
// instead. An unknown code is ignored rather than rejected, so a stale cached app build cannot break
// browsing. Returns "" when unscoped.
func DistrictParam(r *http.Request) string {
	raw := strings.TrimSpace(r.URL.Query().Get("district"))
	if raw == "" {
		raw = strings.TrimSpace(r.Header.Get("X-District-Code"))
	}
	if raw == "" {
		raw = strings.TrimSpace(r.Header.Get("X-District"))
	}
	if raw == "" {
		return ""
	}
	code := geo.Normalise(raw)
	if !geo.IsValid(code) {
		return ""
	}
	return code
}

// LocaleParam reads the caller's requested UI language from `?locale=`, falling back to the first
// `Accept-Language` tag (the portal's browser sends one). Only the five shipped languages are
// accepted and anything else answers English: the platform always has English copy, so a stale app
// build or a hand-typed value can never blank a screen or land in a cache key nobody reads again.
func LocaleParam(r *http.Request) string {
	raw := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("locale")))
	if raw == "" {
		raw = strings.ToLower(strings.TrimSpace(r.Header.Get("Accept-Language")))
		if i := strings.IndexAny(raw, ",;"); i >= 0 {
			raw = strings.TrimSpace(raw[:i])
		}
		if i := strings.IndexByte(raw, '-'); i >= 0 {
			raw = raw[:i]
		}
	}
	if !locale.IsLanguage(raw) {
		return locale.English
	}
	return raw
}

// LimitParam reads a bounded `limit` query param. Falls back to def and never exceeds max
// (protects the origin from full-table scans as the seed grows).
func LimitParam(r *http.Request, def, max int) int {
	raw := strings.TrimSpace(r.URL.Query().Get("limit"))
	if raw == "" {
		return def
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		return def
	}
	if n > max {
		return max
	}
	return n
}

// LimitParamAtLeast is LimitParam with a floor: the discovery lists (/stores, /stores/nearby) must
// always hand the app enough entries to fill a rail, so a `limit=3` cannot shrink the board to a
// near-empty screen. Search and detail reads keep plain LimitParam — only those two discovery
// surfaces carry the floor.
func LimitParamAtLeast(r *http.Request, def, max, floor int) int {
	n := LimitParam(r, def, max)
	if n < floor {
		return floor
	}
	return n
}

// OffsetParam reads a non-negative `offset` query param. Malformed/negative values fall back to 0.
func OffsetParam(r *http.Request) int {
	n, err := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("offset")))
	if err != nil || n < 0 {
		return 0
	}
	return n
}

// EncodeCursor packs a keyset sort key into an opaque URL-safe string.
func EncodeCursor(parts ...string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(strings.Join(parts, "\x1f")))
}

// DecodeCursor unpacks an opaque cursor into exactly n parts. ok=false on any malformation.
func DecodeCursor(token string, n int) ([]string, bool) {
	if token == "" {
		return nil, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil {
		return nil, false
	}
	parts := strings.Split(string(raw), "\x1f")
	if len(parts) != n {
		return nil, false
	}
	return parts, true
}

// SetNextCursor advertises the cursor for the next page (header keeps the array body shape).
func SetNextCursor(w http.ResponseWriter, cursor string) {
	if cursor != "" {
		w.Header().Set("X-Next-Cursor", cursor)
	}
}
