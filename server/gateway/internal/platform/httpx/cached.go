package httpx

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/faazio/server/gateway/internal/platform/cache"
)

// CachedValue resolves one JSON read through Valkey into dst. It exists so a handler that must
// post-process a row (money units, status projection, a role filter) can cache the underlying read
// once and still build its own response per caller.
//
//   - hit: decode the stored bytes into dst, no database round trip;
//   - miss (or a corrupt/undecodable entry): call load, store its JSON under key for ttl, then
//     decode the same bytes into dst — so a hit and a fresh load always produce one shape;
//   - a disabled cache (noVALKEY_URL, or Valkey down) simply skips both steps, which is the
//     documented degradation: the read still answers, it just costs the query.
//
// The stored value is the payload's own JSON (see ServeCachedJSON), never a Go struct, so a
// deploy that changes a field's type reads as a miss instead of a decode failure.
func CachedValue(ctx context.Context, c *cache.Cache, key string, ttl time.Duration, load func(context.Context) (any, error), dst any) error {
	storable := c != nil && c.Enabled() && key != ""
	if storable {
		var raw json.RawMessage
		if c.GetJSON(ctx, key, &raw) && len(raw) > 0 && json.Unmarshal(raw, dst) == nil {
			return nil
		}
	}
	payload, err := load(ctx)
	if err != nil {
		return err
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	if storable {
		c.SetJSON(ctx, key, json.RawMessage(body), ttl)
	}
	return json.Unmarshal(body, dst)
}

// ServeCachedJSON serves one JSON read through the Valkey read-through cache and revalidates it by
// ETag: a poll whose data has not moved costs one Valkey GET plus a bodyless 304 instead of a
// Postgres query plus the full payload. It is the generic form of ServeCachedJSONCode (code
// read_unavailable); the console endpoints pass their own code so the clients keep mapping it.
func ServeCachedJSON(w http.ResponseWriter, r *http.Request, c *cache.Cache, key string, ttl time.Duration, load func(context.Context) (any, error)) {
	ServeCachedJSONCode(w, r, c, key, ttl, "read_unavailable", "read unavailable", load)
}

// ServeCachedJSONCode is ServeCachedJSON with the endpoint's own safe error envelope, so a failing
// read keeps the machine code its clients already switch on (sellers_unavailable, orders_unavailable,
// …) instead of the generic one. Nothing from load's error reaches the response: FailServer logs it
// and writes the code + message only.
func ServeCachedJSONCode(w http.ResponseWriter, r *http.Request, c *cache.Cache, key string, ttl time.Duration, code, message string, load func(context.Context) (any, error)) {
	var raw json.RawMessage
	if err := CachedValue(r.Context(), c, key, ttl, load, &raw); err != nil {
		FailServer(w, r, code, message, err)
		return
	}
	ConditionalJSON(w, r, http.StatusOK, raw)
}
