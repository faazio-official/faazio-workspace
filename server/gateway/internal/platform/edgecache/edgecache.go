// Package edgecache writes the two-tier cache contract for public, non-personalised reads
// (SDUI layouts, app configs): the device revalidates on every read and gets a bodyless 304, while
// Cloudflare keeps a short copy and refreshes it in the background.
//
// Why two headers instead of one: on Free/Pro/Business plans Cloudflare always honours the origin
// Cache-Control, and `no-cache` means "store, but revalidate on every request" — so a single
// `Cache-Control: no-cache` gives every device poll to the origin and an edge cache that never
// answers. `Cloudflare-CDN-Cache-Control` takes precedence at the edge while the Cache-Control
// value still reaches the device unchanged (Cloudflare docs, Cache-Control: "a header only used to
// control Cloudflare").
//
// Invalidation is purge-driven, never TTL-driven: a publish purges the affected URLs, so the short
// edge TTL is only a safety net for a missed purge. That is what keeps the two tiers from
// disagreeing — the origin's Valkey entry is the single source of truth and both caches are dropped
// on the same event.
package edgecache

import (
	"fmt"
	"net/http"
	"time"
)

// StaleIfErrorSeconds is how long the edge may keep serving a copy when the origin is unavailable
// (deploy, 5xx, Valkey+Mongo blip). Serving a day-old poster beats a blank hero.
const StaleIfErrorSeconds = 86400

// Public marks a response as storeable at the edge for edgeTTL, with a background refresh window
// and a stale-on-error window. The device-facing directive stays `no-cache` so an app that holds an
// ETag still turns its poll into a 304 instead of trusting a local body forever.
//
// Call this only on a 200 with a fully built body, never on a 304 or an error.
func Public(w http.ResponseWriter, edgeTTL, staleWhileRevalidate time.Duration) {
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Cloudflare-CDN-Cache-Control", fmt.Sprintf(
		"public, max-age=%d, stale-while-revalidate=%d, stale-if-error=%d",
		int(edgeTTL.Seconds()), int(staleWhileRevalidate.Seconds()), StaleIfErrorSeconds,
	))
}

// NotModified marks a 304. The edge must not store it: a cold client (no ETag, no body) that got a
// cached 304 would keep an empty layout and render a blank hero, so the 304 is origin-only.
func NotModified(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Cloudflare-CDN-Cache-Control", "no-store")
}

// NoStore marks a response that must never be cached by the edge or the device: validation errors,
// 404s and 5xx, so a transient failure cannot be pinned at the edge for the stale-if-error window.
func NoStore(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Cloudflare-CDN-Cache-Control", "no-store")
}
