// Package cache is the Aiven Valkey (Redis-compatible) read-through layer.
// Key taxonomy + TTLs: docs/architecture/caching-cloudflare-valkey.md §4–§5.
// All values are plain JSON. A nil client is a no-op cache (cache disabled).
package cache

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
	"golang.org/x/sync/singleflight"
)

// Key builders — the frozen taxonomy (contract-freeze §4). AuthUser hashes the Supabase
// auth subject so no raw identifier is used as a key.
// SearchQuery builds the search cache key. The app is a fixed leading segment ("all" when unscoped)
// so a query string can never forge the app namespace: without the separator a `?q=MART:coffee`
// request would write the same key a legitimate `?q=coffee&app=MART` reads, letting an unscoped
// search poison the app-scoped result. limit is part of the key because the cached value is the
// limited slice — a `?limit=1` request must not shorten every later caller's result.
// `district` and `locale` are key segments too ("" → "all" / "en"): a district-scoped or
// language-scoped result list must never answer an unscoped, other-district or other-language read.
func SearchQuery(app, district, locale, q string, limit int) string {
	if app == "" {
		app = "all"
	}
	if district == "" {
		district = "all"
	}
	if locale == "" {
		locale = "en"
	}
	return fmt.Sprintf("faazio:v1:search:q:%s:%s:%s:%d:%s", app, district, locale, limit, q)
}

// VoiceQuery builds the voice-search cache key from the (already normalized)
// speech candidates. Candidates are joined then hashed so a long spoken phrase
// never becomes a huge key; the district, locale, app and limit lead the key like
// SearchQuery.
func VoiceQuery(district, locale string, candidates ...string) string {
	sum := sha256.Sum256([]byte(strings.Join(candidates, "\x00")))
	if district == "" {
		district = "all"
	}
	if locale == "" {
		locale = "en"
	}
	return fmt.Sprintf("faazio:v1:search:voice:%s:%s:%s", district, locale, hex.EncodeToString(sum[:12]))
}

// CategoryBrowseQuery builds the cache key for an id-based category drill-in
// (`?category_id=` / `?subcategory_id=`). The ids are fixed leading segments after the app,
// exactly like SearchQuery, so one id-scoped result can never answer another id's read.
func CategoryBrowseQuery(app, district, locale, categoryID, subcategoryID string, limit int) string {
	if app == "" {
		app = "all"
	}
	if district == "" {
		district = "all"
	}
	if locale == "" {
		locale = "en"
	}
	return fmt.Sprintf("faazio:v1:search:cat:%s:%s:%s:%d:%s:%s", app, district, locale, limit, categoryID, subcategoryID)
}

// VoiceMissKey is the hash of empty-result voice queries (field = query, value =
// count). Never PII: only the cleaned dish phrase is stored.
func VoiceMissKey() string { return "faazio:v1:search:voice:miss" }

// Transliteration is the debounced typing cache for GET /transliterate. The query is lowercased
// and hashed so a long product name never becomes a huge key, and lang leads the key so a future
// language can never read another's result. Not PII: the seller's draft name is the query.
func Transliteration(lang, q string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(q))))
	return fmt.Sprintf("faazio:v1:translit:%s:%s", lang, hex.EncodeToString(sum[:12]))
}
func Product(id string) string       { return fmt.Sprintf("faazio:v1:catalog:product:%s", id) }
func Store(id string) string         { return fmt.Sprintf("faazio:v1:directory:store:%s", id) }
func PickupPoints(key string) string { return fmt.Sprintf("faazio:v1:directory:pickup:%s", key) }
func Menu(venueID string) string     { return fmt.Sprintf("faazio:v1:directory:menu:%s", venueID) }
func Prescriptions(userID string) string {
	return fmt.Sprintf("faazio:v1:pharma:prescriptions:%s", userID)
}
func Notifications(userID string) string {
	return fmt.Sprintf("faazio:v1:notifications:inbox:%s", userID)
}

// NotificationsUnread is the unread badge count for one user's inbox. Separate from the inbox key so
// a badge poll never downloads the whole list; invalidated alongside the inbox on enqueue/read.
func NotificationsUnread(userID string) string {
	return fmt.Sprintf("faazio:v1:notifications:unread:%s", userID)
}
func Stock(id string) string { return fmt.Sprintf("faazio:v1:stock:%s", id) }
func StoreProducts(storeID string) string {
	return fmt.Sprintf("faazio:v1:catalog:store-products:%s", storeID)
}
func VendorReviews(id string) string  { return fmt.Sprintf("faazio:v1:reviews:vendor:%s", id) }
func ProductReviews(id string) string { return fmt.Sprintf("faazio:v1:reviews:product:%s", id) }

// ProductReviewSummary is the product rating histogram (average/count/5-star distribution) shown
// on the PDP. Separate from the review-list key so a page read never has to aggregate.
func ProductReviewSummary(id string) string {
	return fmt.Sprintf("faazio:v1:reviews:product-summary:%s", id)
}
func Orders(userID string) string     { return fmt.Sprintf("faazio:v1:checkout:orders:%s", userID) }
func Favourites(userID string) string { return fmt.Sprintf("faazio:v1:favourites:items:%s", userID) }
func Rewards(userID string) string    { return fmt.Sprintf("faazio:v1:rewards:view:%s", userID) }
func BloodRequests(key string) string { return fmt.Sprintf("faazio:v1:blood:requests:%s", key) }

// AdminCustomers is one page of the admin customer directory. key is built by the handler from the
// caller's role, resolved state/district scope, search term and page window — all of it, so two
// different scopes never share a cached page.
func AdminCustomers(key string) string {
	return fmt.Sprintf("faazio:v1:admins:customers:%s", key)
}

// BloodPostRate is the per-user daily counter for public blood-request posts. A post fans out a
// push to matching donors, so this cap is what stops one account amplifying notifications.
func BloodPostRate(userID, day string) string {
	return fmt.Sprintf("faazio:v1:blood:post:%s:%s", userID, day)
}

// BloodRequestsPrefix is the purge prefix for every cached board variant (see Cache.DelPrefix).
// A create/remove must drop filtered keys too — purging only `group=;city=` would leave a
// `group=O%2B;city=Chennai` reader on a stale board for its full 60 s TTL.
func BloodRequestsPrefix() string { return "faazio:v1:blood:requests:" }

// WeatherZone caches one zone's rain verdict for 30 minutes so a window costs at most one Weather
// Union call. WeatherCalls is the financial-year API budget counter; WeatherOverride is the
// super-admin manual rain flag (same 30-minute window). WeatherDegraded marks a zone whose provider
// just errored so subsequent checkouts fast-fail without re-hitting Weather Union (outage guard).
func WeatherZone(cellID string) string { return fmt.Sprintf("faazio:v1:weather:zone:%s", cellID) }
func WeatherCalls(fy string) string    { return fmt.Sprintf("faazio:v1:weather:calls:%s", fy) }
func WeatherOverride(cellID string) string {
	return fmt.Sprintf("faazio:v1:weather:override:%s", cellID)
}
func WeatherDegraded(cellID string) string {
	return fmt.Sprintf("faazio:v1:weather:degraded:%s", cellID)
}

// NearbyStores/NearbyProducts cache one geo read. Coordinates are rounded to 3 decimals (~110 m)
// by the handler so a still user keeps a warm key while walking; radius in km, app may be empty.
// NearbyStores lat/lng (3 dp), radius, app and district — a district change is a different list.
func NearbyStores(lat, lng string, radius int, app, district string) string {
	return fmt.Sprintf("faazio:v1:geo:nearby:stores:%s:%s:%d:%s:%s", lat, lng, radius, app, district)
}
func NearbyProducts(lat, lng string, radius int, app, district string) string {
	return fmt.Sprintf("faazio:v1:geo:nearby:products:%s:%s:%d:%s:%s", lat, lng, radius, app, district)
}

// NearbyStoresTilePrefixes returns DelPrefix patterns that purge every geo:nearby:stores key on
// the rounded 3-decimal tile around (lat,lng) plus its 8 immediate neighbours (~330 m block).
// The store live toggle deletes these so shoppers co-located with the store see the
// online/offline flip immediately; readers farther away stay bounded by TTLNearby.
func NearbyStoresTilePrefixes(lat, lng float64) []string {
	return nearbyTilePrefixes("stores", lat, lng)
}

// NearbyProductsTilePrefixes is NearbyStoresTilePrefixes for the geo:nearby:products keys.
func NearbyProductsTilePrefixes(lat, lng float64) []string {
	return nearbyTilePrefixes("products", lat, lng)
}

func nearbyTilePrefixes(kind string, lat, lng float64) []string {
	seen := make(map[string]struct{}, 9)
	out := make([]string, 0, 9)
	for dLat := -1; dLat <= 1; dLat++ {
		for dLng := -1; dLng <= 1; dLng++ {
			p := fmt.Sprintf("faazio:v1:geo:nearby:%s:%s:%s:",
				kind,
				strconv.FormatFloat(lat+float64(dLat)*0.001, 'f', 3, 64),
				strconv.FormatFloat(lng+float64(dLng)*0.001, 'f', 3, 64))
			if _, ok := seen[p]; ok {
				continue
			}
			seen[p] = struct{}{}
			out = append(out, p)
		}
	}
	return out
}

// SduiPrefix is the subtree every compiled feed lives under (locale + district variants). A layout
// publish writes around it for the surface it edited, so every district and every language of that
// surface recompiles instead of only the locale the admin happened to be browsing.
const SduiPrefix = "faazio:v1:gateway:sdui:"

// sduiKey is the one feed-key shape: faazio:v1:gateway:sdui:<locale>/<screen>:<district>. The
// district segment is what keeps a Trichy shopper's auto-filled rails out of the Chennai response —
// without it one shopper's district would leak into everyone's feed through the shared cache. An
// unresolved address caches under "all" (the nationwide fallback the compile pass builds).
func sduiKey(locale, screen, district string) string {
	district = strings.ToUpper(strings.TrimSpace(district))
	switch district {
	case "", "GLOBAL", "ALL", "PAN_INDIA", "PANINDIA", "INDIA":
		district = "all"
	}
	return fmt.Sprintf("%s%s/%s:%s", SduiPrefix, locale, screen, district)
}

func SduiHome(locale, district string) string { return sduiKey(locale, "home", district) }

// SduiMart caches the compiled Mart-only SDUI projection (martDeals/martEssentials) so the
// Mart screen never downloads or couples to the full Home feed. Same TTL as the Home feed; purged
// on layout publish (write-around), keyed per district like the Home feed.
func SduiMart(locale, district string) string { return sduiKey(locale, "mart", district) }

// SduiFood caches the compiled Food-only SDUI projection (foodSpecials/mostRatedVenues)
// so the Food screen never downloads or couples to the full Home feed. Same TTL as the Home feed;
// purged on layout publish (write-around), keyed per district like the Home feed.
func SduiFood(locale, district string) string { return sduiKey(locale, "food", district) }

// SduiPharma caches the compiled Pharma-only SDUI projection (pharmaPopular/pharmaEssentials,
// pharmaEssentials) so the Pharma screen never downloads or couples to the full Home feed. Same TTL
// as the other feeds; purged on layout publish (write-around).
func SduiPharma(locale, district string) string { return sduiKey(locale, "pharma", district) }

// SduiSurfacePrefix is the compiled-feed subtree of one surface in one language, every district of
// it: a layout publish for that surface drops exactly these keys (write-around). The segment is the
// surface's own feed — `SduiHome`/`SduiMart`/`SduiFood`/`SduiPharma` key by it — never the screen
// id, which is `home` for every surface a layout can target.
func SduiSurfacePrefix(locale, surface string) string {
	return fmt.Sprintf("%s%s/%s:", SduiPrefix, locale, surface)
}

// HomeCampaigns caches the compiled anon editorial-campaign list (Home "Deals of the day" drill-in).
// HomeCampaign caches one campaign by id. Both are purged write-around on layout publish via
// HomeCampaignsPrefix (the list is also the single-campaign source).
func HomeCampaigns(locale string) string {
	return fmt.Sprintf("faazio:v1:home:campaigns:%s", locale)
}
func HomeCampaign(locale, id string) string {
	return fmt.Sprintf("faazio:v1:home:campaigns:%s:%s", locale, id)
}
func HomeCampaignsPrefix() string { return "faazio:v1:home:campaigns:" }
func Reco(userIDHash, context string) string {
	return fmt.Sprintf("faazio:v1:reco:%s:%s", userIDHash, context)
}
func Idempotency(ref string) string  { return fmt.Sprintf("faazio:v1:checkout:idem:%s", ref) }
func PromoCampaign(id string) string { return fmt.Sprintf("faazio:v1:promo:campaign:%s", id) }
func AdSlot(id string) string        { return fmt.Sprintf("faazio:v1:ads:slot:%s", id) }
func MediaAsset(id string) string    { return fmt.Sprintf("faazio:v1:media:asset:%s", id) }

// PromoPublicCoupons caches the anon-visible active-coupon projection for (app, state) — non-PII
// business data (caching doc §5). AdsLive caches the anon-visible LIVE ad projection per placement.
func PromoPublicCoupons(app, state string) string {
	return fmt.Sprintf("faazio:v1:promo:coupons:public:%s:%s", app, state)
}

// AdsLive caches the anon-visible servable-ad projection per placement, vertical and shopper district
// (empty placement/vertical = every one; empty district = unknown location, which serves nothing since
// 0208 — a campaign only serves in its store's registered district).
func AdsLive(placement, vertical, district string) string {
	return fmt.Sprintf("faazio:v1:ads:live:%s:%s:%s", placement, vertical, district)
}

// AdsSeen de-dupes an impression for (user, slot) within TTLAdSeen so a card re-render never
// inflates the count (set NX). Clicks are always counted, so this key is impressions-only.
func AdsSeen(userID, slotID string) string {
	return fmt.Sprintf("faazio:v1:ads:seen:%s:%s", userID, slotID)
}

// SellerApplicationRate is the per-IP counter for the public two-step seller application. It limits
// anonymous application spam without touching the authenticated mobile route.
func SellerApplicationRate(ipHash, day string) string {
	return fmt.Sprintf("faazio:v1:sellers:apply:%s:%s", ipHash, day)
}

// PublicKYCUploadRate is the per-IP counter for anonymous private KYC uploads (passbook/licence).
func PublicKYCUploadRate(ipHash, day string) string {
	return fmt.Sprintf("faazio:v1:media:kyc-public:%s:%s", ipHash, day)
}

// AVIFUploadRate is the per-IP counter for POST /media/avif (the server-side AVIF conversion). The
// endpoint does real CPU work, so an anonymous caller is capped per UTC day. Key holds an IP hash only.
func AVIFUploadRate(ipHash, day string) string {
	return fmt.Sprintf("faazio:v1:media:avif:%s:%s", ipHash, day)
}

// PromoActiveDiscount caches one product's active festival discount (LIVE campaign + APPROVED
// opt-in, sector-capped). A cached `none` sentinel means "checked, no active discount" so a
// catalog batch never re-queries absent products. Invalidated on opt-in/campaign status change
// (caching doc §5).
func PromoActiveDiscount(productID string) string {
	return fmt.Sprintf("faazio:v1:promo:active:%s", productID)
}
func Settlement(sellerID, cycle string) string {
	return fmt.Sprintf("faazio:v1:settlement:%s:%s", sellerID, cycle)
}

// DeliveryRiderLocation is the live rider coordinate (delivery:rider:{id}:location). It is the
// authoritative dispatch source and expires after TTLDeliveryRiderLocation, so a stopped heartbeat
// removes the rider from candidates. DeliveryRouteLeg caches one Routes API matrix leg for 5
// minutes; coordinates are rounded to ~11 m so nearby retries share the cached call.
func DeliveryRiderLocation(riderID string) string {
	return fmt.Sprintf("delivery:rider:%s:location", riderID)
}
func DeliveryRouteLeg(fromLat, fromLng, toLat, toLng float64) string {
	return fmt.Sprintf("delivery:route:%.4f,%.4f:%.4f,%.4f", fromLat, fromLng, toLat, toLng)
}

// DeliveryZoneLookup / DeliveryZoneLookupPrefix cache the H3 cell -> Zone resolution and the
// active zone snapshot read on every GPS fix / serviceability check. A zone edit, status change
// or boundary publish purges the whole subtree (DelPrefix) so the next fix sees the change.
func DeliveryZoneLookup(cell string) string {
	return "delivery:zone:cell:" + cell
}
func DeliveryZoneLookupPrefix() string { return "delivery:zone:cell:" }

// DeliveryZoneSnapshot caches one zone's dispatch-relevant snapshot (status, spillover, manual
// surge expiry, neighbour ids). Purged alongside the cell lookup on any zone write.
func DeliveryZoneSnapshot(zoneID string) string {
	return "delivery:zone:snapshot:" + zoneID
}
func DeliveryZoneSnapshotPrefix() string { return "delivery:zone:snapshot:" }

// DeliveryZoneUnserved buffers missed-demand hits per H3 cell before they are flushed to
// delivery.unserved_h3_demand, so an outside-polygon checkout never writes Postgres inline.
func DeliveryZoneUnserved(cell string) string {
	return "delivery:zone:unserved:" + cell
}
func DeliveryZoneUnservedPrefix() string { return "delivery:zone:unserved:" }

// DeliveryZonePricing caches one zone's validated pricing_override_json by H3 cell for checkout
// fee calculation (short TTL, purged with the zone lookup on any zone edit/status change).
func DeliveryZonePricing(cell string) string {
	return "delivery:zone:pricing:" + cell
}
func DeliveryZonePricingPrefix() string { return "delivery:zone:pricing:" }

// MapsBillingSettings / MapsBillingPricing cache the small config tables so the per-call cap
// guard reads Valkey, not Postgres, on the hot dispatch path. A settings save purges both.
func MapsBillingSettings() string { return "faazio:v1:maps:billing:settings" }
func MapsBillingPricing() string  { return "faazio:v1:maps:billing:pricing" }
func MapsBillingSummary(month string) string {
	return "faazio:v1:maps:billing:summary:" + month
}

// MapsUsageMonthCounter tracks one month's billed billable units per SKU so the cap guard and
// cache-stats stay in Valkey. TTL maps through the billing month plus 45 days.
func MapsUsageMonthCounter(month, skuKey, outcome string) string {
	return fmt.Sprintf("faazio:v1:maps:usage:%s:%s:%s", month, skuKey, outcome)
}
func MapsUsageSpendMicros(month string) string {
	return "faazio:v1:maps:usage:spend_micros:" + month
}
func MapsUsageSavedMicros(month string) string {
	return "faazio:v1:maps:usage:saved_micros:" + month
}

// DeliveryRiderMirror marks the rider whose last GPS ping was already mirrored to Postgres
// (TTL 2 minutes), so 5–10 s active-leg pings never write Postgres more than once per 2 min.
func DeliveryRiderMirror(riderID string) string {
	return "delivery:rider:" + riderID + ":mirrored"
}

// DeliveryRiderGeo is the per-zone rider position set for spatial lookup (GEOADD / GEOSEARCH).
func DeliveryRiderGeo(zoneID string) string {
	if zoneID == "" {
		zoneID = "all"
	}
	return "delivery:rider:geo:" + zoneID
}

// DeliverySellerETA caches one seller's rider-ETA projection for a short window so the seller
// order card poll never fans out to Postgres; the coordinate itself is read from Valkey and
// the ETA is a ₹0 haversine projection (no Routes API call).
func DeliverySellerETA(orderID string) string {
	return "delivery:seller:eta:" + orderID
}

// DeliverySellerETALock throttles the seller_eta maps-usage beacon to one event per window per
// (seller, order), so a poll every few seconds never floods ops.maps_usage_events.
func DeliverySellerETALock(sellerID, orderID string) string {
	return "delivery:seller:eta:lock:" + sellerID + ":" + orderID
}

// DeliveryRiderRejectStreak tracks consecutive explicit rider offer declines for the gentle
// 3-skip / 5-minute cooldown (Valkey transient state, mirrored to Postgres for audit).
func DeliveryRiderRejectStreak(riderID string) string {
	return "delivery:rider:" + riderID + ":reject_streak"
}

// RoutesCalls is the monthly hard counter for the checkout Google Routes Essentials client
// (India Essentials SKU, 70,000 free calls/month). RoutesFallbacks counts the H3 road
// estimates served when the key is missing, the cap is reached or the provider fails.
// CheckoutRouteQuote is the 15-minute checkout quote lock: the same rounded store pin +
// drop fix resolves to the same road distance with no second Google call (short-lived
// in-session lock, never a permanent route store).
func RoutesCalls(ym string) string {
	return fmt.Sprintf("faazio:v1:routes:calls:%s", ym)
}
func RoutesFallbacks(ym string) string {
	return fmt.Sprintf("faazio:v1:routes:fallbacks:%s", ym)
}
func CheckoutRouteQuote(hash string) string {
	return fmt.Sprintf("faazio:v1:checkout:route_quote:%s", hash)
}

// DeliveryShiftSince / DeliveryShiftOnline track the rider's in-progress worked day in Valkey so the
// shift-summary read never writes Postgres per request. `since` is the epoch second the rider went
// online (TTLDeliveryShiftSince); the per-day counter accumulates the offline segments
// (TTLDeliveryShiftOnline). A completed day is rolled up into delivery.rider_shift_days at the IST
// day boundary. PII-free: aggregate seconds only.
func DeliveryShiftSince(riderID string) string {
	return fmt.Sprintf("delivery:rider:%s:shift:since", riderID)
}
func DeliveryShiftOnline(riderID, day string) string {
	return fmt.Sprintf("delivery:rider:%s:shift:online:%s", riderID, day)
}

func AuthUser(authUID string) string {
	sum := sha256.Sum256([]byte(authUID))
	return "faazio:v1:auth:uid:" + hex.EncodeToString(sum[:])
}

// Portal login throttles are keyed by a short hash of the IP / email so no raw identifier (and no
// email PII) is stored in Valkey. The cache is shared by every Render instance, so the counters
// hold across the rolling deploy (DB lockout is the durable fallback).
func PortalLoginIP(ipHash string) string {
	return "faazio:v1:auth:login:ip:" + ipHash
}
func PortalLoginEmail(emailHash string) string {
	return "faazio:v1:auth:login:email:" + emailHash
}

// PortalDeny is the access-token jti denylist (logout/password change). The TTL is the token's
// remaining lifetime, so the key never outlives the token it blocks.
func PortalDeny(jti string) string { return "faazio:v1:auth:deny:" + jti }

// PortalSessionCutoff is the per-login tokens_valid_after cut-off (unix seconds). A password change
// writes it, and every verifier rejects an access token whose iat is older — including tokens
// already handed out on another browser or device.
func PortalSessionCutoff(userID string) string {
	return "faazio:v1:auth:cutoff:" + userID
}

// TTLPortalGrant bounds the live grant snapshot the auth middleware reads on every portal request
// (grant_version + active). 2 s is short enough that a missed invalidation still lands almost at
// once, and long enough that one page's parallel reads collapse to a single Postgres row. A
// hierarchy edit deletes the key outright, so a revoked capability blocks the very next call.
const TTLPortalGrant = 2 * time.Second

// PortalGrant is the live grant_version + active snapshot for one portal login. The access token
// carries the grant_version it was minted with; the middleware compares the two and answers 401
// token_stale when the live row moved, so the portal refreshes silently instead of trusting a
// token minted before the edit.
func PortalGrant(userID string) string {
	return "faazio:v1:auth:grant:" + userID
}

// QueryKey hashes a caller's query shape (a filter, a page parameter, an admin's scope) into one
// short key segment. The reads below are PII-bearing or auth-scoped, so the key has to distinguish
// every caller-visible variant without ever carrying a raw identifier or filter value.
func QueryKey(parts ...string) string {
	sum := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return hex.EncodeToString(sum[:12])
}

// Console read-through keys (egress cut). These wrap the hot console boards that used to hit
// Postgres on every poll — seller onboarding, the seller shop/menu console, the seller catalog
// boards and the order boards. Every key has a prefix companion because the traffic is asymmetric:
// a write is user-initiated and rare, a poll is not. The writer therefore purges the whole subtree
// (one SCAN, no key bookkeeping) and the poller pays one Valkey GET instead of a query, which is
// what keeps an approval/rejection/edit visible on the very next read rather than on the next TTL.

// SellerList is one page of the seller onboarding directory (filter-scoped).
func SellerList(key string) string { return "faazio:v1:sellers:list:" + key }

// SellerMe is one caller's own seller application (identity-scoped: a portal credential's seller id
// is a different caller from the customer-app user id of the same account).
func SellerMe(identity string) string { return "faazio:v1:sellers:me:" + identity }

func SellerDrafts() string            { return "faazio:v1:sellers:drafts" }
func SellerActivity(key string) string { return "faazio:v1:sellers:activity:" + key }

// LegalDocuments is the public legal document list of one audience (0232). The whole subtree is one
// prefix so a Super Admin update at PUT /admin/legal/{slug} drops every audience's copy at once.
func LegalDocuments(key string) string { return "faazio:v1:legal:documents:" + key }

// LegalPrefix is the purge root for every cached legal read.
const LegalPrefix = "faazio:v1:legal:"

// SellersPrefix is the single purge root for every cached seller-console read (list, me, drafts,
// activity). One approval, rejection, profile edit, credential provisioning or draft save moves more
// than one of them, so dropping the subtree is cheaper than tracking which of the four reads moved.
const SellersPrefix = "faazio:v1:sellers:"

// SellerOrders / AdminOrders are the order boards (scope + filter hashed into the key suffix).
// Customer orders already cache under Orders(userID) with TTLOrders.
func SellerOrders(scope, key string) string {
	return "faazio:v1:checkout:seller-orders:" + scope + ":" + key
}
func SellerOrdersPrefix() string { return "faazio:v1:checkout:seller-orders:" }
func AdminOrders(key string) string {
	return "faazio:v1:checkout:admin-orders:" + key
}
func AdminOrdersPrefix() string { return "faazio:v1:checkout:admin-orders:" }

// OrdersPrefix is every cached customer order board. A write that moves an order from another context
// (a rider handover, a webhook) does not carry the order's user id, so the board is purged by prefix.
func OrdersPrefix() string { return "faazio:v1:checkout:orders:" }

// SellerStores / SellerMenus are the seller console's own shop and dish lists (scope-scoped).
// StoreStatus is the public four-flag pause projection a customer screen re-reads every 20 s.
func SellerStores(scope string) string { return "faazio:v1:directory:seller-stores:" + scope }
func SellerStoresPrefix() string       { return "faazio:v1:directory:seller-stores:" }
func SellerMenus(scope string) string  { return "faazio:v1:directory:seller-menus:" + scope }
func SellerMenusPrefix() string        { return "faazio:v1:directory:seller-menus:" }
func StoreStatus(id string) string     { return "faazio:v1:directory:store-status:" + id }
func StoreStatusPrefix() string        { return "faazio:v1:directory:store-status:" }

// MenuPrefix is every cached public menu (`Menu(venueID)`), purged when a dish is written.
func MenuPrefix() string { return "faazio:v1:directory:menu:" }

// SellerProducts is the seller console's product/inventory/pricing board (scope + filter hashed).
func SellerProducts(key string) string { return "faazio:v1:catalog:seller-products:" + key }
func SellerProductsPrefix() string    { return "faazio:v1:catalog:seller-products:" }

// TaxonomyCategories is one page of the category taxonomy (filter hashed: app, parent, header,
// trash and the rail rules all select a different list).
func TaxonomyCategories(key string) string { return "faazio:v1:tax:categories:" + key }
func TaxonomyCategoriesPrefix() string    { return "faazio:v1:tax:categories:" }

// PortalUserBoard is one page of the superadmin credentials board (search hashed).
func PortalUserBoard(key string) string { return "faazio:v1:portal:users:" + key }
func PortalUserBoardPrefix() string    { return "faazio:v1:portal:users:" }

// Purge cooldowns. A GET that reclaims expired rows (portal credential trash, category trash)
// holds this lock, so the sweep runs at most once per window instead of once per page load. A held
// lock means "another request already swept" — the read then just lists what is left.
func PortalPurgeCooldown() string     { return "faazio:v1:portal:purge-cooldown" }
func CategoriesPurgeCooldown() string { return "faazio:v1:tax:purge-cooldown" }

// TTL helpers.
const (
	TTLSearch = 600 * time.Second
	// TTLTransliteration bounds one English→Tamil spelling of a seller-typed name. The rule table is
	// fixed at build time, so a day is safe and keeps typing costs at one map lookup per keystroke.
	TTLTransliteration = 24 * time.Hour
	// TTLVoiceSearch bounds one normalized voice-query result; a spoken phrase is
	// stable enough to serve for an hour and the miss counter lives 30 days.
	TTLVoiceSearch = 3600 * time.Second
	TTLVoiceMiss   = 30 * 24 * time.Hour
	// TTLNearby bounds public geo reads; short enough to pick up store/pin changes quickly.
	TTLNearby = 120 * time.Second

	// TTLNearbyStale is the stale-while-revalidate window for geo reads (see Cache.ReadStale).
	// An expired-but-present value keeps being served while one background refresh per key runs
	// (single-flight), so a TTL lapse never blanks a nearby list; if the refresh fails the stale
	// value keeps serving until this window lapses, then a true miss refetches synchronously.
	TTLNearbyStale = 300 * time.Second
	TTLProduct     = 24 * time.Hour
	TTLStore       = 24 * time.Hour
	TTLStock       = 45 * time.Second
	TTLReviews     = 24 * time.Hour
	TTLOrders      = 60 * time.Second
	TTLSdui        = 300 * time.Second
	TTLAuth        = 3600 * time.Second

	// TTLHomeCampaign bounds the anon editorial-campaign projection (Home "Deals of the day"
	// drill-in). Slower-moving merchandising than the SDUI feed, so 600s; purged on layout publish.
	TTLHomeCampaign = 600 * time.Second

	// TTLStoreProducts bounds the anon-visible first page of a store's ACTIVE product list
	// (vendor drill-in). Purged on product edit/status change (caching doc §4).
	TTLStoreProducts = 300 * time.Second

	// TTLFavourites bounds the auth-scoped favourites projection (mutable; invalidated on write).
	TTLFavourites = 60 * time.Second

	// TTLRewards bounds the auth-scoped rewards view (balance + ledger; mutable, invalidated on
	// earn/redeem/card-use/account change). Deliberately long: the balance is only written by
	// checkout's Earn inside the order transaction, which purges this key, so a 24h ceiling keeps
	// the hot Rewards screen off Postgres without ever serving a stale balance after a write.
	// Program rates/milestones are NOT cached here — GET /rewards layers them live on top.
	TTLRewards = 24 * time.Hour

	// TTLPrescriptions bounds the auth-scoped Rx list (mutable; invalidated on create).
	TTLPrescriptions = 60 * time.Second

	// TTLNotifications bounds the auth-scoped notification inbox (mutable; invalidated on enqueue).
	TTLNotifications = 30 * time.Second

	// TTLAdminCustomers bounds one page of the admin customer directory (portal /admin/super/users).
	// Auth-scoped and PII-bearing: the key carries the caller's role + resolved scope, so a scoped
	// admin never reads a super-admin page. Short TTL: a new sign-up must reach the top of the list
	// within half a minute, and there is no registration purge hook to invalidate on.
	TTLAdminCustomers = 30 * time.Second

	// TTLAdminCustomersStale is the stale-while-revalidate window behind TTLAdminCustomers: a
	// lapse serves the last page while one refresh runs, and the page survives a brief DB blip.
	TTLAdminCustomersStale = 120 * time.Second

	// TTLBloodRequests bounds the public (redacted) blood-requests board; auth callers bypass it.
	TTLBloodRequests = 60 * time.Second

	// TTLBloodPostRate bounds the per-user daily public blood-request post counter (posts/UTC day).
	TTLBloodPostRate = 24 * time.Hour

	// TTLReco bounds the per-userHash recommendation projection (caching doc §5).
	TTLReco = 3600 * time.Second

	// Partner control plane (0015). Seller records carry PII and are never cached; these keys
	// cover non-PII business data (campaigns, ad slots, settlement cycles).
	TTLPromo      = 300 * time.Second
	TTLAds        = 300 * time.Second
	TTLSettlement = 600 * time.Second

	// TTLPublicPromo bounds the anon-visible active-coupon projection (caching doc §5).
	TTLPublicPromo = 600 * time.Second

	// TTLAdSeen de-dupes a sponsored impression per (user, slot) — longer than any realistic
	// re-render storm, short enough to count a genuine re-view on a later session.
	TTLAdSeen = 300 * time.Second

	// TTLPublicSellerRate bounds the public seller application counter (applications/UTC day).
	TTLPublicSellerRate = 24 * time.Hour

	// TTLPublicKYCRate bounds anonymous private KYC uploads (uploads/UTC day).
	TTLPublicKYCRate = 24 * time.Hour

	// TTLAVIFUploadRate bounds the per-IP POST /media/avif counter (uploads/UTC day). Longer-lived
	// than TTLMediaAsset on purpose: the cap is per day, not per asset.
	TTLAVIFUploadRate = 24 * time.Hour

	// TTLPromoActive bounds the anon-visible active festival discount projection per product
	// (LIVE campaign + APPROVED opt-in, sector-capped); invalidated on opt-in/campaign change.
	TTLPromoActive = 300 * time.Second

	// TTLMediaAsset bounds one media.assets registry row (public identity + CDN URL). Long, because
	// keys are immutable; purged on confirm/status/delete (caching-cloudflare-valkey.md §5).
	TTLMediaAsset = 24 * time.Hour

	// Portal auth. Login counters are a rolling 60 s window; the access-token denylist only needs to
	// outlive the 15-minute access token; refresh sessions live in Postgres for 30 days.
	// Delivery: a rider heartbeat is authoritative for 5 minutes; the Routes matrix cache shares
	// the same window to cap Google API spend.
	TTLDeliveryRiderLocation = 300 * time.Second
	TTLDeliveryRoute         = 300 * time.Second
	// TTLDeliveryZone bounds the H3 cell -> zone lookup and the zone snapshot. A zone edit purges
	// the subtree, so the ceiling only covers a missed purge (a crashed process).
	TTLDeliveryZone = 120 * time.Second
	// TTLMapsBilling bounds the cached billing settings/pricing rows; a save purges them.
	TTLMapsBilling = 300 * time.Second
	// TTLMapsUsageCounter outlives a billing month (45 days) so the admin reconciliation can
	// still read the previous month after Google resets the free caps on the 1st (PT).
	TTLMapsUsageCounter = 45 * 24 * time.Hour
	// TTLDeliveryRiderMirror throttles the low-frequency Postgres location mirror to one write
	// per 2 minutes even while active-leg pings arrive every 5–10 seconds.
	TTLDeliveryRiderMirror = 2 * time.Minute
	// Checkout route quote lock: 15 minutes. A shopper's checkout quote is stable for the
	// session, and order placement inside the window reuses the locked road distance with no
	// second Google call. The monthly Routes counters outlive their billing month (45 days).
	TTLCheckoutRouteQuote = 15 * time.Minute
	TTLRoutesCalls        = 45 * 24 * time.Hour
	TTLRoutesFallbacks    = 45 * 24 * time.Hour

	// Seller board rider ETA: a short projection cache (the rider heartbeat read is a Valkey
	// GET, ₹0) and a throttle for the once-per-25s seller_eta usage beacon.
	TTLDeliverySellerETA     = 20 * time.Second
	TTLDeliverySellerETALock = 25 * time.Second

	// Shift worked-time markers. `since` only needs to outlive a long shift (>26 h guards a stale
	// marker that spans midnight); the per-day counter outlives its own day by ~2 days so the IST
	// rollover can still read yesterday's total before it expires.
	TTLDeliveryShiftSince  = 26 * time.Hour
	TTLDeliveryShiftOnline = 48 * time.Hour

	// Weather: one Weather Union call per zone per 30-minute window; the manual rain override
	// shares the same window. The annual call counter's TTL is computed to the financial-year end.
	// TTLWeatherDegraded bounds the fail-open marker: a transient provider outage is remembered for
	// only 5 minutes so checkouts don't re-hit Weather Union every time while it's down, but the
	// provider is retried once the window lapses.
	TTLWeatherZone     = 30 * time.Minute
	TTLWeatherOverride = 30 * time.Minute
	TTLWeatherDegraded = 5 * time.Minute

	TTLPortalLoginWindow = 60 * time.Second
	TTLPortalDeny        = 15 * time.Minute
	// TTLPortalCutoff keeps the tokens_valid_after marker for a full day (an access token lives
	// 15 minutes; the day window means a password change still stops a stale device).
	TTLPortalCutoff = 24 * time.Hour

	// Console read-through TTLs (egress cut). Each bounds how stale a console board may be if a
	// write's purge is missed (a background worker, a crashed request); a normal write purges the
	// subtree instead, so an edit is never hidden behind these. Order boards are the shortest
	// because an order moving is the change a seller acts on.
	TTLSellerOrders   = 15 * time.Second
	TTLAdminOrders    = 15 * time.Second
	TTLStoreStatus    = 20 * time.Second
	TTLSellerProducts = 30 * time.Second
	TTLSellerDrafts   = 30 * time.Second
	TTLSellerActivity = 30 * time.Second
	TTLSellerList     = 45 * time.Second
	TTLSellerMe       = 60 * time.Second
	TTLSellerStores   = 60 * time.Second
	TTLSellerMenus    = 60 * time.Second
	TTLPortalUsers    = 60 * time.Second
	TTLTaxonomyList   = 300 * time.Second
	// TTLLegal caches the public legal documents for a minute; an update purges the subtree, so the
	// new version is on the very next read (and the seller setup screen never signs a stale text).
	TTLLegal = 60 * time.Second

	// TTLPurgeCooldown is the "at most one sweep per window" lock for a GET that reclaims
	// expired rows (portal credential trash, category trash).
	TTLPurgeCooldown = time.Hour
)

// Cache is a JSON read-through cache. A nil/disabled cache (no Valkey client) is safe to call.
type Cache struct {
	rdb *redis.Client
	g   singleflight.Group
}

// Connect opens Valkey. Returns a no-op cache when url is empty.
func Connect(ctx context.Context, url string) (*Cache, error) {
	if url == "" {
		return &Cache{}, nil
	}
	opts, err := redis.ParseURL(url)
	if err != nil {
		return nil, fmt.Errorf("parse VALKEY_URL: %w", err)
	}
	rdb := redis.NewClient(opts)
	pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := rdb.Ping(pingCtx).Err(); err != nil {
		_ = rdb.Close()
		return nil, fmt.Errorf("ping valkey: %w", err)
	}
	return &Cache{rdb: rdb}, nil
}

// Enabled reports whether a Valkey client is attached.
func (c *Cache) Enabled() bool { return c != nil && c.rdb != nil }

// Client exposes the underlying Redis client for admin/test operations only.
func (c *Cache) Client() *redis.Client { return c.rdb }

// Ping is the /health dependency probe. Returns nil for a disabled cache (not a failure — the
// gateway is designed to run without Valkey; it just skips read-through).
func (c *Cache) Ping(ctx context.Context) error {
	if c == nil || c.rdb == nil {
		return nil
	}
	return c.rdb.Ping(ctx).Err()
}

// Close releases the client.
func (c *Cache) Close() error {
	if c == nil || c.rdb == nil {
		return nil
	}
	return c.rdb.Close()
}

// GetJSON unmarshals a cached value into dst. Returns false on miss/disabled/error.
func (c *Cache) GetJSON(ctx context.Context, key string, dst any) bool {
	if !c.Enabled() {
		return false
	}
	b, err := c.rdb.Get(ctx, key).Bytes()
	if err != nil {
		return false
	}
	return json.Unmarshal(b, dst) == nil
}

// SetJSON caches v under key for ttl (plain JSON, no compression).
func (c *Cache) SetJSON(ctx context.Context, key string, v any, ttl time.Duration) {
	if !c.Enabled() {
		return
	}
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	_ = c.rdb.Set(ctx, key, b, ttl).Err()
}

// ReadStale is the stale-while-revalidate read-through for geo reads that must never return an
// empty list just because a TTL lapsed. Behaviour:
//
//   - fresh cache hit (within freshTTL): decode and return;
//   - expired-but-present value (within freshTTL+staleIfError): serve the stale value immediately
//     and refresh the key once in the background, coalesced with single-flight so concurrent
//     requests share one DB refetch;
//   - full miss: load synchronously behind single-flight and store a fresh entry;
//   - load error on a full miss: returned as-is (callers keep their existing error path); a load
//     error during a background refresh is a no-op — the stale value keeps being served until the
//     stale window lapses (stale-if-error), then a true miss refetches.
//
// Freshness is tracked with a sibling {key}:fresh marker expiring at freshTTL while the value is
// stored for freshTTL+staleIfError, so "how fresh is it" is answerable in one GET.
func (c *Cache) ReadStale(ctx context.Context, key string, dst any, freshTTL, staleIfError time.Duration, load func(context.Context) (any, error)) error {
	if !c.Enabled() {
		v, err := load(ctx)
		if err != nil {
			return err
		}
		return assignJSON(dst, v)
	}
	b, err := c.rdb.Get(ctx, key).Bytes()
	switch {
	case errors.Is(err, redis.Nil):
		return c.loadSync(ctx, key, dst, freshTTL, staleIfError, load)
	case err != nil:
		// Valkey error: fail safe to a synchronous load (no store attempted).
		v, lerr := load(ctx)
		if lerr != nil {
			return lerr
		}
		return assignJSON(dst, v)
	}
	if n, _ := c.rdb.Exists(ctx, key+":fresh").Result(); n > 0 {
		if json.Unmarshal(b, dst) == nil {
			return nil
		}
		// Corrupt payload inside the fresh window: rebuild synchronously (same fallback as the
		// stale-corrupt path below) instead of surfacing a 500 from an out-of-band Valkey write.
		return c.loadSync(ctx, key, dst, freshTTL, staleIfError, load)
	}
	if json.Unmarshal(b, dst) != nil {
		// Corrupt payload: treat as a miss and rebuild synchronously.
		return c.loadSync(ctx, key, dst, freshTTL, staleIfError, load)
	}
	// Stale but present: serve it now, refresh exactly once behind single-flight.
	go c.g.Do(key, func() (any, error) {
		ctx := context.WithoutCancel(ctx)
		v, lerr := load(ctx)
		if lerr != nil {
			return nil, lerr
		}
		c.setFresh(ctx, key, v, freshTTL, staleIfError)
		return nil, nil
	})
	return nil
}

// loadSync performs a true miss behind single-flight so one DB push serves every concurrent
// waiter, then stores a fresh entry.
func (c *Cache) loadSync(ctx context.Context, key string, dst any, freshTTL, staleIfError time.Duration, load func(context.Context) (any, error)) error {
	v, err, _ := c.g.Do(key, func() (any, error) {
		ctx := context.WithoutCancel(ctx)
		val, lerr := load(ctx)
		if lerr != nil {
			return nil, lerr
		}
		c.setFresh(ctx, key, val, freshTTL, staleIfError)
		return val, nil
	})
	if err != nil {
		return err
	}
	return assignJSON(dst, v)
}

// setFresh stores v under key for freshTTL+staleIfError and arms a {key}:fresh marker for
// freshTTL. ReadStale reads the marker to distinguish the fresh window from the stale window.
func (c *Cache) setFresh(ctx context.Context, key string, v any, freshTTL, staleIfError time.Duration) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	ttl := freshTTL
	if staleIfError > 0 {
		ttl = freshTTL + staleIfError
	}
	_ = c.rdb.Set(ctx, key, b, ttl).Err()
	if freshTTL > 0 {
		_ = c.rdb.Set(ctx, key+":fresh", "1", freshTTL).Err()
	}
}

// assignJSON mirrors a cache round-trip so a cache hit and a fresh load decode dst identically.
func assignJSON(dst, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, dst)
}

// Del invalidates keys (write-around).
func (c *Cache) Del(ctx context.Context, keys ...string) {
	if !c.Enabled() || len(keys) == 0 {
		return
	}
	_ = c.rdb.Del(ctx, keys...).Err()
}

// DelPrefix invalidates every key under a namespace using SCAN (never KEYS). Bounded by a small
// keyspace (hero contexts); used write-around on moderation changes.
func (c *Cache) DelPrefix(ctx context.Context, prefix string) {
	if !c.Enabled() || prefix == "" {
		return
	}
	var cursor uint64
	for {
		keys, next, err := c.rdb.Scan(ctx, cursor, prefix+"*", 100).Result()
		if err != nil {
			return
		}
		if len(keys) > 0 {
			_ = c.rdb.Del(ctx, keys...).Err()
		}
		cursor = next
		if cursor == 0 {
			return
		}
	}
}

// Set stores a small value under key with ttl. Used for the portal access-token denylist.
func (c *Cache) Set(ctx context.Context, key, value string, ttl time.Duration) {
	if !c.Enabled() || key == "" {
		return
	}
	_ = c.rdb.Set(ctx, key, value, ttl).Err()
}

// GeoAdd stores one rider's live coordinate in the zone's spatial set (GEOADD), so dispatch
// can find nearby riders without scanning every key. Valkey only; Postgres never sees a 5–10 s
// active-leg ping.
func (c *Cache) GeoAdd(ctx context.Context, key string, lat, lng float64, member string) error {
	if !c.Enabled() || key == "" || member == "" {
		return nil
	}
	return c.rdb.GeoAdd(ctx, key, &redis.GeoLocation{
		Name: member, Longitude: lng, Latitude: lat,
	}).Err()
}

// GeoRemove drops a rider from the zone spatial set (going offline).
func (c *Cache) GeoRemove(ctx context.Context, key, member string) {
	if !c.Enabled() || key == "" || member == "" {
		return
	}
	_ = c.rdb.ZRem(ctx, key, member).Err()
}

// Exists reports whether key is present. A disabled cache always reports false (the documented
// degradation: a logout cannot revoke an already-issued access token without Valkey).
func (c *Cache) Exists(ctx context.Context, key string) bool {
	if !c.Enabled() || key == "" {
		return false
	}
	n, err := c.rdb.Exists(ctx, key).Result()
	return err == nil && n > 0
}

// ErrLockHeld is returned when an idempotency lock is already held.
var ErrLockHeld = errors.New("lock already held")

// AcquireLock sets key NX EX ttl (checkout idempotency, caching doc §7).
// Returns ErrLockHeld if the lock exists. If cache is disabled, it always succeeds
// (single-flight is unavailable without Valkey — documented limitation).
func (c *Cache) AcquireLock(ctx context.Context, key string, ttl time.Duration) error {
	if !c.Enabled() {
		return nil
	}
	ok, err := c.rdb.SetNX(ctx, key, "1", ttl).Result()
	if err != nil {
		return err
	}
	if !ok {
		return ErrLockHeld
	}
	return nil
}

// ReleaseLock removes an idempotency lock.
func (c *Cache) ReleaseLock(ctx context.Context, key string) {
	c.Del(ctx, key)
}

// Incr increments a counter key and returns the new value. The TTL is applied only when the counter
// is first created (so a rolling window expires). If cache is disabled it returns 0, which callers
// treat as "unlimited" — the same documented single-node limitation as AcquireLock.
func (c *Cache) Incr(ctx context.Context, key string, ttl time.Duration) (int64, error) {
	if !c.Enabled() {
		return 0, nil
	}
	n, err := c.rdb.Incr(ctx, key).Result()
	if err != nil {
		return 0, err
	}
	if n == 1 && ttl > 0 {
		_ = c.rdb.Expire(ctx, key, ttl).Err()
	}
	return n, nil
}

// IncrBy adds delta to a counter key and returns the new value. Like Incr, the TTL is applied only
// when the counter is first created. A disabled cache returns 0 (the documented single-node
// degradation).
func (c *Cache) IncrBy(ctx context.Context, key string, delta int64, ttl time.Duration) (int64, error) {
	if !c.Enabled() || key == "" {
		return 0, nil
	}
	n, err := c.rdb.IncrBy(ctx, key, delta).Result()
	if err != nil {
		return 0, err
	}
	if n-delta == 0 && ttl > 0 {
		_ = c.rdb.Expire(ctx, key, ttl).Err()
	}
	return n, nil
}

// HIncrBy increments one field of a Redis hash and returns the new value. The TTL is applied only
// when the hash key is created. Used by the voice-search miss log; a disabled cache is a no-op.
func (c *Cache) HIncrBy(ctx context.Context, key, field string, ttl time.Duration) int64 {
	if !c.Enabled() || key == "" || field == "" {
		return 0
	}
	n, err := c.rdb.HIncrBy(ctx, key, field, 1).Result()
	if err != nil {
		return 0
	}
	if n == 1 && ttl > 0 {
		_ = c.rdb.Expire(ctx, key, ttl).Err()
	}
	return n
}

// GetInt reads an integer counter. The second result is false on a miss, a disabled cache or a
// non-numeric value, so callers can distinguish "no budget used yet" from a real zero.
func (c *Cache) GetInt(ctx context.Context, key string) (int64, bool) {
	if !c.Enabled() || key == "" {
		return 0, false
	}
	n, err := c.rdb.Get(ctx, key).Int64()
	if err != nil {
		return 0, false
	}
	return n, true
}
