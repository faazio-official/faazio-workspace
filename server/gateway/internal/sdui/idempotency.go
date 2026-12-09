package sdui

import (
	"context"
	"time"

	"github.com/faazio/server/gateway/internal/platform/cache"
)

// IdempotencyHeader is the request header a publish click carries so a duplicate submission (a double
// click, a proxy retry, a resumed tab) cannot write the same scope twice.
const IdempotencyHeader = "X-Idempotency-Key"

// idempotencyTTL is the replay window for one click. It has to outlive a browser retry and a slow
// cold start, and stay short enough that a genuinely new click a minute later still writes.
const idempotencyTTL = 5 * time.Minute

// idempotencyPrefix namespaces the claims, so they never collide with compiled feeds or locks.
const idempotencyPrefix = "sdui:idem:"

// claimIdempotency reserves scope+key for idempotencyTTL and reports whether this request owns the
// write. A request without a key, or a deployment without Valkey, is never blocked: deduplication is
// an optimisation on top of the write, not a gate that can take publishing offline.
func claimIdempotency(ctx context.Context, c *cache.Cache, scope, key string) bool {
	if key == "" || c == nil || !c.Enabled() {
		return true
	}
	return c.AcquireLock(ctx, idempotencyPrefix+scope+":"+key, idempotencyTTL) == nil
}

// releaseIdempotency frees the claim after a write that did not land, so the operator's retry is a
// real retry instead of being swallowed as a duplicate for the rest of the TTL.
func releaseIdempotency(ctx context.Context, c *cache.Cache, scope, key string) {
	if key == "" || c == nil || !c.Enabled() {
		return
	}
	c.ReleaseLock(ctx, idempotencyPrefix+scope+":"+key)
}
