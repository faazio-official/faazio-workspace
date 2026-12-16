# Faazio Caching — Cloudflare Edge + Aiven Valkey

> **Status:** Production code live. The Valkey read-through layer ships in
> `server/gateway/internal/platform/cache` (search/product/store/reviews/orders/sdui keys + checkout
> idempotency lock). The CDN purge worker (`LISTEN media_updated` → Cloudflare `purge_cache`) and the
> media GC sweeper are live in the gateway and enable when CF creds / R2 creds are set (see §6). The
> edge Cache Rules to apply in the Cloudflare zone are prescribed in §2a; the `pg_cron` scheduling
> alternative remains ops setup.
> Referenced by every table in `docs/architecture/db-schema.md` for cache-key → TTL → invalidation
> without re-explaining mechanics here.
> **Decision:** this plan supersedes the older **Upstash Redis** mentions in `server/README.md` /
> `docs/architecture/server-gateway-plan.md` — Aiven Valkey + Cloudflare is now the choice.

---

## 1. Two-layer architecture

| Layer | Where | What it caches | Who |
|---|---|---|---|
| **Edge (Cloudflare)** | CDN | public / anonymous GETs: compiled SDUI trees, search results, product images | HTTP(S) LB + CDN in front |
| **App cache (Aiven Valkey)** | origin side | per-key app cache: stock, sessions, idempotency, locks, precomputed recommendations | all services via gateway |

- The **gateway is the only public surface**; Cloudflare sits in front of it (WAF + DDoS + image
  caching, per AGENTS.md security posture — backend firewall accepts traffic only from Cloudflare IP
  ranges).
- Valkey is the **origin-side** per-key store (replaces Upstash Redis).

---

## 2. Cloudflare edge config

- **Cache-Control headers** (research-verified combinations):
  - `Cache-Control: public, max-age=300, stale-while-revalidate=60, stale-if-error=86400` — SDUI home
    (serve stale while revalidating; serve stale up to 24 h on origin error).
  - Search results: `public, max-age=600, stale-while-revalidate=60`.
  - Product detail: `public, max-age=86400, immutable` (24 h) with purge on edit.
- **Media images (R2 public bucket):** with the live custom domain (`img.faazio.com`), the object Cache Rule is
  `public, max-age=31536000, immutable` — keys are content-addressed (sha256), so the bytes at a URL never
  change; versioning is a new key. Without a custom domain, public objects use the gateway's stable
  `/assets/{key}` path, which 302-redirects to a 300 s presigned GET. The redirect is never cacheable
  (`Cache-Control: private, no-store, max-age=0` + `CDN-Cache-Control: no-store`): a cached 302 would
  replay an expired signature and render a broken image, so the edge always re-presigns. Records written
  in that era (`api.faazio.com/assets/{key}`) are rewritten on read onto `img.faazio.com/{key}` once the
  custom domain resolves, on both `/sdui/layout` and the `/sdui/home` feed's hero-carousel banners; cached
  JSON keeps the stored value. Cloudflare does compression/Polish at the
  edge (zero origin CPU); purge is by exact R2 key on `confirm`/status change/delete (§5 media row,
  migration `0025`).
- **Edge Cache TTL rules:** match on path/content-type; keep the negotiated format (JPEG `fm=jpg`,
  gzip/zstd) so Cloudflare does the compression — **no origin CPU cost**.
- **Never cache** responses with `Set-Cookie` or auth-scoped content (carts, orders, payments, PII).
- **Purge strategy:** by URL/prefix (e.g. `/sdui/home`, `/search?*`) + **event-triggered purge** from
  services (Pub/Sub → purge the affected keys).

### 2a. Active cache rules (production, apply in the Cloudflare zone)

The gateway is the only origin and is fronted by `api.faazio.com`. In the zone dashboard → Cache
Rules, apply these edge/browser TTLs (they mirror the Valkey matrix in §5 so public reads resolve at
the edge). Free allows 10 rules, so prefixes are combined; the Bypass rules below are extra rules
and must be placed after (below) these:

| Path pattern | Edge TTL | Browser TTL | Why |
|---|---|---|---|
| `/sdui/*` | 300 s | 300 s | Home/mart/food/pharma layouts; serve stale on origin error |
| `/search*` | 600 s | 60 s | Public, anonymous results |
| `/product/*` | 86400 s | 86400 s | Immutable by slug; purge on edit |
| `/stores`, `/store/*` | 86400 s | 86400 s | Directory data, versioned by slug |
| `/media/resolve*` | 300 s | 300 s | Image registry; purge on asset status change |
| `/coupons*`, `/promo/*`, `/ads/live*` | 300 s | 60 s | Public promo content |

`Eligible for cache` automatically enables Cache Everything (JSON included) and an Edge TTL set to a
duration is the override mode that ignores the origin's cache-control headers — deliberate for these
public paths, and the reason the Bypass list below (and its order) is the real guard.

**Never edge-cache (Bypass)** `/cart*`, `/orders*`, `/profile*`, `/checkout*`, `/favourites*`,
`/events`, `/app-config*`, `/admin/customers`, `/api/gateway/*` — auth-scoped or a live-control value.
`/api/gateway/*` is the portal proxy: the browser sends no `Authorization` header (the bearer token
lives in an HttpOnly cookie), so a bearer-only bypass never matches it and one seller's
`/api/gateway/seller/stores` body would be replayed to the next. `/admin/customers`
(the portal user directory) is PII-bearing and role-scoped per token, so a shared URL-keyed edge cache
would leak one admin's scope to another; it is cached one tier down instead (Valkey + portal memory).

**The Bypass Cache rule is the enforcement — origin headers do not beat an override-mode rule.**
An Edge TTL of "Ignore cache-control header and use this TTL" ignores the response's cache-control
header, `Cloudflare-CDN-Cache-Control` included, and Cloudflare ignores `Vary` unless the Cache Rules
Vary setting is configured. So a Cache Rule that caches JSON by TTL will cache an authenticated reply
no matter what the origin sends. Three requirements:
- every rule that can match an auth-scoped path (the list above) uses **Cache eligibility: Bypass
  cache**, or, if it must stay `Eligible for cache`, keeps Edge TTL on "Use cache-control header if
  present" so the origin's `no-store` still counts;
- the `/api/gateway/*` Bypass rule goes **last**: Cache Rules are stackable and the last match wins
  (unlike the old first-match Page Rules), so a Bypass rule placed above a broader
  `Eligible for cache` + Edge TTL rule loses to it;
- optional second lock: Cache Rules → **Vary** with `default: { action: "bypass" }` (or `cookie:
  bypass`), which makes any response carrying `Vary: Cookie` unstorable. Never configure
  `normalize`/`passthrough` for `cookie`: a Cookie cache key is Enterprise-only anyway, and a
  per-user key shards the cache.

Both layers also enforce it in code, for the respect-origin / browser tier only: the Next proxy stamps
every reply with `Cloudflare-CDN-Cache-Control: no-store` / `CDN-Cache-Control: no-store` /
`Vary: Authorization, Cookie, If-None-Match, Accept-Encoding`, and the gateway's auth middleware
stamps the same CDN headers on every authenticated request **outside** the public cacheable prefixes of
the table above (`/sdui*`, `/search*`, `/product*`, `/stores`, `/store/*`, `/media/resolve`,
`/coupons`, `/promo/*`, `/ads/live` — those stay edge-cacheable for a signed-in shopper, whose app
attaches its bearer to them too). One deliberate exception: `httpx.ConditionalJSON` sets its own
`Cache-Control: private, no-cache` for the console's conditional polls, which replaces the
middleware's `no-store` on the browser tier; `Cloudflare-CDN-Cache-Control: no-store` still stands,
and the portal's own clients read the proxy, which never forwards an upstream `Cache-Control`.
Proof it holds is `cf-cache-status: BYPASS` (or `DYNAMIC`) plus
`cloudflare-cdn-cache-control: no-store` on `curl -I -H "Authorization: Bearer <token>"
https://app.faazio.com/api/gateway/seller/stores`; the dashboard's Rules simulator shows the cache
key and cache parameters that applied.
Also bypass any request bearing an
`Authorization` header or returning `Set-Cookie`, plus lat/long-dependent reads
(`/stores/nearby*`, `/checkout/delivery-fee*`) that must reach the origin.

---

## 3. Aiven Valkey config

| Concern | Config |
|---|---|
| Eviction | `allkeys-lfu` + `maxmemory 80%` — eviction is the cache's **compression-free substitute for size** |
| TTL | every key gets a TTL (see matrix §5); no unbounded keys |
| Values | **plain JSON**, no app-layer compression/encryption (CPU-cheap reads) |
| Security | TLS + ACL + private network only (AGENTS.md posture); PII keys ACL-scoped; no PII at edge |
| HA | replica + 99.99% SLA |
| Cost | Aiven free tier → Startup ~$60/mo (research-verified, scales with needs) |

---

## 4. Key taxonomy

```
faazio:v{N}:{service}:{entity}:{id}
```

- `v{N}` = **version prefix** → bump the number to instantly invalidate a whole class of keys without
  scanning.
- `{service}` = `gateway` · `search` · `cart` · `stock` · `checkout` · `reco` · `directory` · `reviews`
  · `accounts` · `auth` · `delivery` · `weather`.
- `{entity}` = `sdui` · `q` (query) · `product` · `store` · `venues` · `stock` · `orders` · `reco` · `segment`.
- `{id}` = the stable slug / userIdHash / locale / path.

Examples: `faazio:v1:stock:fm-f1`, `faazio:v1:search:q:hoodie`, `faazio:v1:gateway:sdui:en/home:IN-TN-CHENNAI`,
`faazio:v1:reco:<sha256>:home`.

**District segment (0188).** Every shopper-facing discovery key that can be district-scoped carries
the district as its own segment, normalised to `all` when unscoped, so a scoped list can never be
served to another district: `search:q:{app}:{district}:{limit}:{q}`,
`search:cat:{app}:{district}:{limit}:{category}:{sub}`,
`search:voice:{district}:{sha256}`, `directory:venues:{app}:{district}`,
`geo:nearby:stores:{lat3}:{lng3}:{radius}:{app}:{district}`,
`geo:nearby:products:{lat3}:{lng3}:{radius}:{app}:{district}`. Keys built before this migration are
unreachable (the shape changed), which is intended: they were unscoped results.

---

## 5. TTL matrix

| Endpoint / entity | Valkey TTL | Edge TTL | Invalidation |
|---|---|---|---|
| Admin customer directory page (`GET /customers`, portal `/admin/super/users`) | 30 s (+120 s stale-while-error), key `faazio:v1:admins:customers:{role}:{scope}:{q-hash}:{limit}:{offset}` | **bypass** (`private, no-store` — PII, role-scoped per token) | TTL-bounded (30 s); a new sign-up tops page 1 within 30 s; portal memory tier busts on the freshness bus / refresh |
| SDUI home tree | 300 s | `public, max-age=300, swr=60` | `layout.updated` / version bump |
| SDUI Mart projection (`/sdui/mart`) | 300 s | `public, max-age=300, swr=60` | `layout.updated` / version bump (purged with home) |
| SDUI Food projection (`/sdui/food`) | 300 s | `public, max-age=300, swr=60` | `layout.updated` / version bump (purged with home) |
| SDUI Pharma projection (`/sdui/pharma`) | 300 s | `public, max-age=300, swr=60` | `layout.updated` / version bump (purged with home) |
| Editorial campaigns (`/home/campaigns(/{id})`) | 600 s | `public, max-age=600, swr=60` | `layout.updated` / version bump (namespace purged by prefix on publish) |
| SDUI control-plane layout (`/sdui/layout`, `0148`) | 60 s (+25 % expiry jitter) | device `no-cache` + version/epoch `ETag` (revalidated, bodyless 304); edge `Cloudflare-CDN-Cache-Control: public, max-age=30, swr=30, stale-if-error=86400` (edgecache package; 304 and errors are edge-`no-store`) | Valkey `DelPrefix(sdui:screen:)` (whole compiled-layout namespace) + `DelPrefix(faazio:v1:gateway:sdui:*)` (the feed compiled from the same layout) + campaigns namespace + Cloudflare URL purge (PAN_INDIA + every active district; `ControlOptions.Edge`) on every publish/rollback; cold-key reads collapse via `singleflight` |
| Search top-query results | 600 s | `public, max-age=600` | TTL-bounded (600 s); **not** purged per edit — a `search:q:*` namespace purge on every product edit would cold-start every query (the 600 s window is the accepted bound) |
| Voice search (`GET /search/voice?q1=&q2=&q3=`) | 3600 s (`TTLVoiceSearch`) | **never** (spoken phrase + up to 3 STT alternatives; not a public cacheable URL) | TTL-bounded (1 h). Key `faazio:v1:search:voice:{sha256(candidates\|app\|limit)[:24]}` (hashed, no raw phrase). Empty-result phrases increment the `faazio:v1:search:voice:miss` hash (`HINCRBY`, 30-day `TTLVoiceMiss`) for the admin miss report — no Postgres write |
| English→Tamil transliteration (`GET /transliterate?lang=ta&q=`) | 86400 s (`TTLTransliteration`) | **never** (the seller's in-progress draft name; not a public URL) | TTL-bounded (24 h). Key `faazio:v1:translit:{lang}:{sha256(lowercased, trimmed q)[:24]}` (`cache.Transliteration`) — the rule table and Aksharantar spellings are fixed in the binary, so a hit is permanent for the release; the write paths (`catalog`/`directory` create+update) call the same helper directly, no cache read |
| Product detail | 86400 s (24 h) | `public, max-age=86400, immutable` | `catalog.updated` · `order.placed` (product detail embeds stock, so a sale purges `product:{id}` too) |
| Stock (per product) | 30–60 s | — | stock decrement / reservation commit |
| Orders (per user, auth-scoped) | 60 s | **never** | order write |
| Favourites (per user, auth-scoped) | 60 s | **never** | favourite add/remove |
| Pickup points (public) | 86400 s (24 h) | — | pickup_point edit |
| Rewards (per user, auth-scoped) | 60 s | **never** | order earn / redeem |
| Venue menus (public, `directory:menu:{venueId}`, `cache.TTLStore`) | 86400 s (24 h) | — | menu edit |
| Restaurant venues list (public) | 86400 s (24 h) | — | venue edit |
| Prescriptions (per user, auth-scoped) | 60 s | **never** | Rx create / quote / READY (PII/health data) |
| Notifications inbox (per user, auth-scoped) | 30 s | **never** | `RX_READY` / order-status enqueue |
| Delivery rider live coordinate (`delivery:rider:{id}:location`, `POST /delivery/heartbeat`) | 300 s | **never** | auto-expire; deleted on explicit offline / suspend / blacklist. The dispatch authority (Postgres `rider_heartbeats` is a mirror) |
| Delivery Routes matrix leg (`delivery:route:{lat4,lng4}:{lat4,lng4}`, `POST /dispatch/assign`) | 300 s | **never** | auto-expire (caps Google Routes API spend; coordinates rounded to 4 dp) |
| Delivery shift online-start (`delivery:rider:{id}:shift:since`, `PUT /delivery/availability`) | 93600 s (26 h) | **never** | set on go-online (idempotent), deleted on go-offline / logout. Counts worked time without a Postgres write per heartbeat |
| Delivery shift worked time (`delivery:rider:{id}:shift:online:{YYYYMMDD}`, `PUT /delivery/availability`) | 172800 s (48 h) | **never** | `INCRBY` the offline segment; auto-expire outlives its day so the IST rollover still reads it. Aggregates only (no PII) |
| Weather per drop cell (`faazio:v1:weather:zone:{cell}`, checkout quote) | 1800 s | **never** | auto-expire (wet **and** dry verdicts last 30 min, so one provider call serves a cell). Only real verdicts are cached |
| Weather manual override (`faazio:v1:weather:override:{cell}`, super admin) | 1800 s | **never** | auto-expire; `PUT /admin/weather/override` sets wet **or** forced-dry and is checked before the provider |
| Weather degraded marker (`faazio:v1:weather:degraded:{cell}`, checkout quote) | 300 s | **never** | auto-expire (5 min). Set on a transient provider outage so subsequent checkouts fast-fail without re-hitting Weather Union (FY-budget guard); the marker lapses and the provider is retried. Checkout treats the outage as DEGRADED (weather surge waived, `degraded:true`) — never a fabricated dry verdict |
| Weather Union call budget (`faazio:v1:weather:calls:{FY}`) | until Apr 1 IST (`FY` = `2026-27`) | **never** | `INCR` per provider call; hard stop at 60,000/FY. A missing counter fails open (first call creates it); the Supabase daily trail still records every call |
| Blood requests board (public, redacted; auth callers bypass) | 60 s | **never** | request post / moderation removal purges the whole `blood:requests:` namespace by prefix (every `{bloodGroup};{city}` filter variant, so a filtered board cannot stay stale for its TTL); contact/address stripped for anon. A post also enqueues a PII-free `BLOOD_REQUEST_NEW` push (`Notifier.EnqueueMany`, one capped bulk insert to matching consented donors that hold a `push` token), so a board already open on another device refetches immediately instead of waiting out the TTL |
| Blood post rate counter (`blood:post:{userId}:{day}`) | 24 h (set on first INCR) | **never** | `POST /blood-requests` is capped per user per UTC day (`TTLBloodPostRate`, `maxBloodPostsPerDay`) because every post fans out a push. Fails open when Valkey is disabled — same documented degradation as the other `Incr` limits. |
| Recommendations (per userHash) | 3600 s (1 h) | — | `user_events` flush |
| Store directory / reviews | 86400 s (24 h) | — | edit event |
| Store products (anon `GET /stores/{id}/products`, ACTIVE first page) | 300 s | — | product edit / status change (purges `catalog:store-products:{storeId}`; later pages are not cached) |
| Nearby stores (`GET /stores/nearby`, anon public projection) | 120 s fresh (+ 300 s stale-while-revalidate) | key includes `lat`/`lng` rounded to 3 dp (~110 m), `radiusKm`, `app` | SWR (§7a): a lapsed TTL serves the previous list and refreshes once in the background (single-flight); the cached value is the **canonical max** (`limit` 200 for stores, 100 for products) and is sliced per request, so one tile key is shared across every `limit` variant (the first requester's `limit` never poisons the shared list); store live toggle purges the store's 3×3 tile prefixes (~330 m block) for `geo:nearby:stores:...` + `geo:nearby:products:...` + `directory:store:{id}` + `catalog:store-products:{id}` — readers beyond the tile block stay bounded by the 120 s fresh TTL |
| Nearby products (`GET /products/nearby`, anon ACTIVE rows) | 120 s fresh (+ 300 s stale-while-revalidate) | same key shape | same SWR + canonical-max limit + live-toggle tile purge (above); a product edit/status change (`catalog.updated`) also purges the store's 3×3 `geo:nearby:products:{lat3}:{lng3}:*` tile prefixes so a delist/re-price lands in nearby reads immediately |
| Single restaurant venue (anon `GET /venues/{id}`, PII-redacted) | 86400 s (24 h) | — | venue edit / store live toggle (authed reads bypass the cache) |
| Media asset (public `GET /media/resolve?ids=`, per asset identity) | 86400 s (24 h) | `public, max-age=31536000, immutable` via `img.faazio.com`; no CDN → stable `/assets/{key}` 302 with `private, no-store` | confirm / status change / delete (purges `faazio:v1:media:asset:{id}` + the exact CDN key) |
| Promo campaigns / coupons (partner) | 300 s | **never** | campaign/coupon write |
| Public coupons (anon `GET /coupons?app=&state=`) | 600 s | — | coupon write (TTL-bounded) |
| Active festival discounts (anon `GET /promo/active-discounts?ids=`, per product) | 300 s | — | opt-in approve/reject or campaign status change (invalidated per product; `none` sentinel cached) |
| Ad slots (partner) | 300 s | **never** | ad status/stat write |
| Live ads (anon `GET /ads/live?slot=&district=`) — key `faazio:v1:ads:live:{placement}:{district}` (`0165`) | 600 s | — | campaign status write (pause/resume/end) purges the whole `faazio:v1:ads:live:` prefix so every district permutation refreshes; the DB read additionally drops closed/out-of-stock/exhausted items and applies district targeting |
| Ad impression burst guard (`faazio:v1:ads:seen:{userId}:{slotId}`, `POST /ads/events`) | 300 s (`NX EX`) | **never** | auto-expire. The **durable** dedupe is now `ads.ad_views` (1 per subject/slot/IST-day) and `ads.ad_clicks` (1 billable per subject/order/product/IST-day), so the cache lock only trims redundant writes |
| Public seller-application rate counter (`faazio:v1:sellers:apply:{ipHash}:{yyyymmdd}`, `POST /public/sellers`) | 86400 s (`INCR`+`EXPIRE`) | **never** | auto-expire (≤5 anonymous applications per IP per UTC day; the key holds a 64-bit IP hash, never the address; fail-open when Valkey is off) |
| Public KYC-upload rate counter (`faazio:v1:media:kyc-public:{ipHash}:{yyyymmdd}`, `POST /public/media/kyc`) | 86400 s (`INCR`+`EXPIRE`) | **never** | auto-expire (≤40 anonymous private document uploads per IP per UTC day; hash-only; fail-open on a cache error) |
| Public AVIF upload rate counter (`faazio:v1:media:avif:{ipHash}:{yyyymmdd}`, `POST /media/avif`) | 86400 s (`INCR`+`EXPIRE`) | **never** | auto-expire (≤30 uploads per IP per UTC day — one application needs ≤5 shop photos plus retries; the key holds a 64-bit IP hash, never the address; fail-open when Valkey is off) |
| Manual payout cycles (per seller, `faazio:v1:settlement:{sellerId}:{cycle}`) — `internal/payouts` ledger reads via `cache.Settlement` | 600 s | **never** | payout write (mark-paid) |
| Idempotency locks (checkout) | 300 s | — | auto-expire |
| Auth subject → app user_id | 3600 s (1 h) | — | delete on profile merge (mapping is otherwise immutable) |
| Portal login counter per IP (`faazio:v1:auth:login:ip:{sha8}`, `POST /auth/portal/login`) | 60 s (`INCR`+`EXPIRE`) | **never** | auto-expire (10/min; shared across Render instances; fail-open when Valkey is off) |
| Portal login counter per email (`faazio:v1:auth:login:email:{sha8}`) | 60 s (`INCR`+`EXPIRE`) | **never** | auto-expire (5/min; hashed key, no email PII in Valkey) |
| Portal access-token denylist (`faazio:v1:auth:deny:{jti}`, logout / password change) | 900 s (15 min) | **never** | auto-expire at access-token expiry (no case-sensitivity: a missing Valkey leaves the token valid until `exp`, documented) |

### 5a. Ad placement → surface map

One closed-loop pipeline (`GET /ads/live?slot=` fill → `POST /ads/events` impression/click →
last-click attribution at checkout) serves every paid shelf. Since `0160` the fill is a prepaid CPC
campaign: views are free and deduped once per subject/slot/IST-day, a click debits the seller wallet
once per subject/order/product/IST-day, and a guest's day is merged onto the account on sign-in
(`POST /ads/events/claim`). The shared `components/shared/SponsoredRail` renders it; each sub-app
supplies its own card.

| Placement | Surface | Mobile entry | Owner |
|---|---|---|---|
| `HOME_TOP` | Home sponsored rail | `home/sections/SponsoredRailSection` → `SponsoredRail` | seller |
| `SPONSORED_SHOWCASE` | Mart home feed (below the hero) | `ecommerce/FaMartScreen` | seller |
| `SECTOR_RAIL` | Vendor "Discounted Products" landing | `ecommerce/DealsLandingScreen` (`discounts` mode) | seller |

### 5b. Banner heroes — the SDUI pipeline (no ad-server fill)

Banner heroes are **not** ad-server fill. Since `0153` they come from the SDUI control plane only
(`admins.sdui_layout_versions`, schema 1.2, a `HERO_PROMO_BANNER` widget), served by
`GET /sdui/layout?vertical=&screen=&district_id=` under `sdui:screen:{vertical}:{screen}:{district}`
(60 s). The old `GET /ads/hero` pipeline, its `faazio:v1:ads:hero:*` cache namespace and all
`/ads/campaigns*` routes are removed. Every surface renders through the same component,
`components/sdui/SduiHeroBand` → `SduiHeroCard`:

| Banner surface | Placement it replaces | Mobile entry |
|---|---|---|
| Home hub top | `HOME_HERO` (retired) | `home/sections/HomeHero` (`SduiHeroBand`) |
| Mart feed hero | `MART_HERO` (retired) | `components/SubAppWrapper` |
| Food feed hero | `FOOD_HERO` (retired) | `food/screens/FoodHomeScreen` |
| Pharma top band | `PHARMA_HERO` (retired) | `components/SubAppWrapper` |

No promo published for a surface → the band collapses; there is no editorial stand-in and no Mongo
layout store at all (the `(vertical, screen, district)` document in `admins.sdui_layout_versions` is
the only SDUI source for both the Studio and the customer feeds).

The read is **revalidated, not blindly cached — by the device; edge-cached with an explicit override**:
`GET /sdui/layout` sends the device `Cache-Control: no-cache` plus a version+epoch `ETag`, and answers
`If-None-Match` with a bodyless `304` that is itself marked `Cloudflare-CDN-Cache-Control: no-store`
(a cold client served a cached 304 would render a blank hero). The device-facing `no-cache` alone told
Cloudflare "store, but revalidate on every request", which made the §2a `/sdui/*` edge rule dead code
and sent every 30 s poll to the origin; the companion
`Cloudflare-CDN-Cache-Control: public, max-age=30, stale-while-revalidate=30, stale-if-error=86400`
(`internal/platform/edgecache`) lets the edge answer those polls instead. A publish/rollback flushes
Valkey **and** purges the Cloudflare URLs (PAN_INDIA + every active district — the edge key includes
`district_id`, and district-less reads fall back to PAN_INDIA), so the two tiers are dropped by the
same event, not by racing TTLs. The two SDUI planes share one document, so the purges cross them: a
Home layout publish (`POST /admin/sdui/layouts/publish` → `ControlHandler.flush`) purges the whole
compiled-layout namespace (`DelPrefix(sdui:screen:)` — every vertical, screen and district, because a
district read falls back to PAN_INDIA and a global publish reorders every district's projection) plus
`faazio:v1:gateway:sdui:*` and the campaigns namespace. Both publish paths also purge Cloudflare
URLs for `/sdui/layout` and the four customer feed routes (`/sdui/home|mart|food|pharma`) across the
global and active-district scopes: POST via `ControlHandler.flush`, PUT via `Handler.purgeFeedEdge`.
Thus a feed edge copy cannot survive a confirmed publish. A cold Valkey key under load compiles once via `singleflight`
(waiters share one Postgres compile; the flight runs on a cancellation-detached context), and Valkey
expiries carry a 25 % random spread so flushed layouts do not re-miss together. The app additionally
persists the last validated layout per scope (`services/api/sduiLayoutCache.ts`, 24 h max age) and
hydrates it on cold start before the network answer, so the poster paints on the first frame. Polls
run only while the screen is focused and the app is foregrounded (~30 s); every unchanged poll is a
304, and a publish lands on the next tick (or immediately on screen focus / foreground). The
`GET /sdui/epoch` probe remains the cheaper per-scope check for any client that wants it.

~~`CATEGORY_TOP`~~ and ~~`STORE_TOP`~~ were **removed on 2026-11-29** (migration `0152`): no customer
surface renders them, no seller or admin form offers them, the gateway `validHeroPlacement` allow-list
rejects them, and their `ads.placements` rows are inactive. Historical rows remain in `ads.campaigns`
with `status = 'REJECTED'`; see `db-schema.md` §12.14a for the retained dead columns.

The Super Admin **App layout** page (`/admin/super/sdui` → **Hero banner**) is the only authoring
surface: it publishes an image-only `HERO_PROMO_BANNER` widget through the schema-1.2 control plane,
into the same Postgres screen document as the rails — no Mongo fallback is written. Migration `0231`
retired the old section-plane `heroCarousel` sections and moved stored posters onto the canonical
hero widgets.

Seed (`0001_seed.sql`) carries one LIVE demo slot per rail placement only (`ad-demo-home-*`,
`ad-demo-showcase-1`, `ad-demo-sector-1`). Banner layouts are seeded by migration `0153`, not by the
seed generator. A rail with no LIVE fill collapses the shelf to `null` (never a fabricated ad).

---

## 6. Invalidation event map (Pub/Sub)

| Event | Valkey keys affected | Cloudflare purge |
|---|---|---|
| `catalog.updated` (product edit / status change / soft delete / restore) | `product:{id}`, `stock:{productId}`, `catalog:store-products:{storeId}`, `geo:nearby:products:{lat3}:{lng3}:*` tile prefixes around the product's store pin (3×3 block, all `radiusKm`/`app` variants) — `search:q:*` is TTL-bounded (600 s), deliberately not purged per edit. `DELETE /seller/products/{id}`, `DELETE /seller/products/{id}/permanent` and `POST /seller/products/{id}/restore` purge the same set so a trashed (or permanently deleted) listing leaves nearby/store reads immediately | `/search?*`, product URL |
| `stock.updated` | `stock:{productId}` | — |
| `order.placed` | `checkout:orders:{userId}`, `product:{id}` (embedded stock; purged per line item), `reco:{userIdHash}` | — |
| customer payment confirmed/failed (`POST /razorpay/customer/orders` when Razorpay reports `paid`, or the `POST /webhooks/razorpay/payments` webhook) | `checkout:orders:{userId}` (the cached order status reflects the payment) | — |
| `layout.updated` | `sdui:home:{version}` | `/sdui/home` |
| `user_events.flush` | `reco:{userIdHash}` | — |
| `store.customer_visibility` (superadmin `PUT /admin/seller-stores/{id}/customer-visibility`, `0169`) | `directory:store:{id}`, `catalog:store-products:{id}`, `directory:venue:{id}`, `directory:menu:{id}`, the whole `directory:venues:`, `gateway:sdui:`, `search:`, `geo:nearby:stores:` and `geo:nearby:products:` namespaces, and `catalog:product:` detail rows (the name/address are embedded in every one) | store/venue/search URLs |
| `store.updated` / store live toggle (portal `PUT /seller/stores/{id}/live`) / `review.moderated` | `directory:store:{id}`, `catalog:store-products:{id}`, `reviews:product:{id}`, `reviews:product-summary:{id}`, `geo:nearby:stores:{lat3}:{lng3}:*` + `geo:nearby:products:{lat3}:{lng3}:*` tile prefixes around the store's pin (3×3 block, all `radiusKm`/`app` variants; §5) | store/review URLs |
| profile merge | `auth:uid:{sha256}` (delete) | — |
| account deleted (`DELETE /users/me`) | `checkout:orders:{userId}`, `favourites:items:{userId}`, `rewards:view:{userId}`, `notifications:inbox:{userId}`, `notifications:unread:{userId}`, `pharma:prescriptions:{userId}`, `reviews:vendor:{vendorId}` for each vendor the user reviewed, `auth:uid:{sha256}` (delete) | — |
| user data deleted (`POST /users/me/data-deletion`) | `favourites:items:{userId}`, `pharma:prescriptions:{userId}` (delete) | — |

---

## 7. Per-service read/write patterns

- **Read-through:** gateway/search/recommendations read through Valkey (miss → origin → populate).
- **Write-through / write-around:** stock decrements update origin and invalidate the key.
- **Single-flight locks (checkout idempotency):** `SET faazio:v1:checkout:idem:{orderRef} 1 NX EX 300`
  prevents double-place of the same order; release on completion.

### 7a. Production implementation notes (live)

- **Stock read-through is live** (`GET /stock/:id` → `faazio:v1:stock:{id}`, TTL 45 s); every order
  decrement (`internal/checkout/service.go`) calls `Del(stock:{id})` after the `FOR UPDATE SKIP LOCKED`
  update, so the next read reflects the sale (write-around).
- **Orders** are cached per user for 60 s and invalidated on `POST /orders` (`Del(orders:{userId})`).
  The recurrence/recommendation key `faazio:v1:reco:{userIdHash}` is **not** invalidated on order for
  production — a ≤1 h staleness window on recommendations is accepted (recompute on the scaling-stage
  Python service / `user_events` flush).
- **SDUI layout publish (super-admin, implemented):** `POST /admin/sdui/layouts/publish`
  (`internal/sdui`) writes the whole screen document — header theme, widgets and `sections` — to
  `admins.sdui_layout_versions` in one transaction, moves the pointer and purges the edited
  surface's own keys — `sdui:screen:<vertical>:<screen>:*`, `faazio:v1:gateway:sdui:<lang>/home:*`
  for each shipped language, and (for Home) the campaign namespace — so the next
  `GET /sdui/<surface>` recompiles and the ETag changes (`{screen}-v{version}` → the app's
  `If-None-Match` no longer 304s). Each surface compiles from its own document, so publishing one
  never invalidates another's compiled feed. `POST /admin/sdui/layouts/reset` republishes the
  shipped document for a scope the same way. The Studio's own read (`GET /admin/sdui/layout`,
  SUPER_ADMIN) is `no-store`. A `pg_notify`/Pub/Sub automation is scaling-stage; the reply-level TTL
  (300 s) still bounds staleness if a purge is missed.
- **Geo reads are stale-while-revalidate (SWR), not empty-on-TTL:** `GET /stores/nearby` /
  `GET /products/nearby` read via `cache.ReadStale` (`internal/platform/cache`). Each value is stored
  for `fresh + stale` minutes alongside a `{key}:fresh` marker expiring at `fresh`. On a fresh hit the
  value decodes straight away; once the marker lapses the **stale** value is still served while one
  single-flight background refresh per key repopulates it (a lapsed TTL can never blank the list, and
  100 concurrent users in a tile share one DB refetch); if the refresh fails the stale value keeps
  serving until the stale window lapses, then a true miss refetches synchronously — mirroring
  Cloudflare's `stale-while-revalidate` / `stale-if-error`. A store's online/offline flip
  (`PUT /seller/stores/{id}/live`) additionally purges the current `geo:nearby:*` tile prefixes around
  its pin (immediate for co-located shoppers) and `catalog:store-products:{id}`; honesty for readers
  beyond the tile block is bounded by the 120 s fresh TTL. No separate per-seller availability key is
  used: a store's presence is `directory.stores.is_live` (the geographic list is never the availability
  authority).
- **Canonical cache size + catalog write purges:** each `geo:nearby:*` tile caches the max allowed
  `limit` and is sliced per request, so one key serves every caller (the first requester's `limit` never
  poisons the shared list). A product create (`POST /seller/products`), edit/status change (`internal/catalog`,
  `PUT /seller/products/{id}`, `PUT /seller/inventory/{productId}`, `PUT /seller/pricing/{productId}`
  and `/{id}/status`) purges the product's store-pin `geo:nearby:products:*` tile prefixes (via
  `Repo.StorePin`) so a delist/re-price lands immediately for co-located shoppers; an `order.placed`
  stock decrement also purges `product:{id}` per line item because product detail embeds stock;
  `rateVendor` purges `directory:store:{id}` because the store card embeds rating/reviews_count; and
  `submitProductReview` (`PUT /products/{id}/review`) purges `reviews:product:{id}` and
  `reviews:product-summary:{id}` (`0137`, PDP rating histogram) so the next PDP
  read includes the new review. `reviews.order_feedback` has no cache key (caller-scoped read).
- **PII never enters the cache:** `GET /store/:id` caches only the redacted projection; authenticated
  reads bypass the cache (see §8).
- **Slim values (no key/TTL change):** list/search reads cache the lean product projection
  (`productListSelect`), so `faazio:v1:search:q:*` values shrink ~5–6× versus shipping `desc_text` +
  `attributes` per row. `GET /sdui/home` emits `ETag: "home-v{version}"` and answers `If-None-Match`
  with `304`, turning repeat polls into ~50 B responses.
- **Auth subject cache:** the checkout resolver read-through caches `auth_uid → user_id` under
  `faazio:v1:auth:uid:{sha256}` for 1 h, removing one DB round-trip from every authenticated request.
  The key hashes the subject; the mapping is immutable, so only a profile merge (not yet implemented)
  would delete it. A first phone-OTP login (`ProvisionUserID` upsert, `0030`) writes the mapping and
  populates the same key — no new cache namespace/TTL.

---

## 8. What NOT to cache

- **Carts** — auth-scoped, per-user, mutable.
- **Payments / order PII** — never at the edge; only short-lived auth-scoped Valkey keys.
- **Seller records (`0015`)** — carry PII (phone/address) and are role-scoped, so `internal/sellers`
  reads bypass the cache entirely (no `faazio:v1:sellers:*` key exists).
- **Public seller applications** — a landing-page application is a `sellers.sellers` row and carries
  contact phone/email, so neither the row nor any application read is cached. The only Valkey keys in
  this namespace are the per-IP daily counters (TTL matrix §5) for `POST /public/sellers`,
  `POST /public/media/kyc` and the AVIF ingest, which hold an IP hash and no application content.
- **District-admin roster + credential writes (`0036`)** — roster rows carry email/phone PII and portal
  users carry credentials; the unified `POST /district-admins` never reads/writes a cache key (same rule
  as seller PII). The roster is a portal-only read with no cache.
- **District master (`admins.district_master`, `0046`/`0127`)** — `GET /geo/districts` (`internal/districts`)
  is a tiny indexed master read (partial index `district_master_state_idx`) that changes ~never; no
  `faazio:v1:geo:districts` key exists (a TTL/purge would add obligations for zero gain). `0127` grew
  the table to 777 rows (all 36 states/UTs, TN+PY active) with a `google_place_id` index, still a
  trivial read. The in-process `geo` snapshot (not Valkey) is the hot cache and is reloaded on every
  write. Since `0178` each row also carries `verticals` (mart/food/pharma availability, read from
  `admins.district_admins` in the same query); the key set and TTL are unchanged — a roster write is
  visible on the next read, and the customer app re-check is the app's only delay (60 s client TTL).
- **Audit logs (`admins.audit_logs`, `0015`/`0037`)** — still **never cached** (no `faazio:v1:audit:*`
  key exists). The 7-day retention purge is an **origin DELETE** (gateway worker calling
  `admins.purge_audit_logs()` at 00:00 IST), not a cache TTL — authorities:
  `db-schema.md` §12.9/§12.20, `monolith-breakdown.md` §1.
- **Anything auth-scoped or PII-bearing** (addresses, phone, prescriptions, blood-donor health data).

> Partner management writes purge the affected public keys: a product status change invalidates
> `catalog:product:{id}`, a store live toggle invalidates `directory:store:{id}`, an order status change
> invalidates the owning user's `checkout:orders:{userId}`, and a prescription status change invalidates
> `pharma:prescriptions:{userId}`. Seller lists are never cached.
>
> **Mart vendor inventory (`0024`):** `GET /stores/{id}/products` caches the store's first ACTIVE page
> under `faazio:v1:catalog:store-products:{storeId}` (300 s); a price/MRP/stock edit
> (`PUT /seller/products/{id}`), a create (`POST /seller/products`) or a status change
> (`PUT /seller/products/{id}/status`) purges that key alongside `catalog:product:{id}` / `stock:{id}`.
>
> **Media registry (`0025`):** public image identity is cached per asset under
> `faazio:v1:media:asset:{id}` (24 h) and read in batch by `GET /media/resolve?ids=`. `confirm`
> (DRAFT→ACTIVE), an admin status change, or a delete purges that key; the R2 object is served from the
> edge under an immutable 1-year TTL and is purged by exact key. PRIVATE assets (Rx/KYC) never carry a
> public URL and are **never** cached — they resolve only through a 300 s presigned GET
> (`GET /media/private/{id}`, creator/admin-scoped). A store cover change
> (`PUT /seller/stores/{id}/cover`) purges `directory:store:{id}`; a product image edit purges
> `catalog:product:{id}` + `catalog:store-products:{storeId}` (same path as a price edit).
>
> **Media GC + CDN purge (Phase 8, `0026`):** a **purge worker** `LISTEN`s on the `media_updated`
> `pg_notify` (emitted by `0025` on insert/update and by `0026` on delete) and invalidates the affected
> `faazio:v1:media:asset:{id}` + purges the exact CDN URL (`img.faazio.com/{key}`, when a CDN domain is
> configured) via the Cloudflare `purge_cache` API (`CF_ZONE_ID` + `CF_API_TOKEN`; ≤30 files/request;
> best-effort, disabled without creds). Without a CDN domain the `/assets/{key}` redirect simply
> re-presigns on the next request, so no purge is needed. This lets an immutable-key object still be
> invalidated on moderation/removal. A **GC sweeper**
> runs every 6 h (and on admin `POST /media/gc`) deleting orphaned DRAFT assets past the 24 h draft TTL
> (R2 object + row) — DRAFT assets are never cached, so no purge is needed for them.
>
> **Pharma quote + notify (W24, `0018`):** a quote save (`POST /seller/prescriptions/{id}/quotes`) or a
> `READY` status change invalidates the owning user's `pharma:prescriptions:{userId}`. The notification
> inbox key `faazio:v1:notifications:inbox:{userId}` (30 s) and the badge key
> `faazio:v1:notifications:unread:{userId}` (30 s, `GET /notifications/unread-count`) are invalidated
> together when the outbox enqueues (`RX_READY`, order status, seller onboarding approval/rejection,
> delivery `ORDER_DELIVERED`) or a notification is marked read; the vendor projection is never cached
> (auth-scoped + PII-gated), and `notifications.push_tokens` is never cached.
>
> **Partner completion (v3, `0017`):** a food-menu edit (`/seller/menus`) invalidates
> `directory:menu:{venueId}`. Customer monitoring (`/customers`) reads the `checkout.users_admin`
> projection and keeps exactly one key, `faazio:v1:admins:customers:{role}:{scope}:{q-hash}:{limit}:{offset}`
> (30 s + 120 s stale-while-error, `cache.TTLAdminCustomers`; `0180` adds `users_created_idx` for the
> newest-joined-first ordering). The key carries the caller's role and resolved scope, so a district
> admin can never read a super-admin page; the portal browser tier adds an in-memory 30 s SWR copy
> keyed the same way. **Cloudflare edge stays bypassed** for this path: the body is PII-bearing and
> role-scoped per token, and a shared edge cache keyed only by URL would leak one scope's directory
> to another (per-token cache keys need an Enterprise rule or a Worker). `rewards.rates` is a single
> admin-editable
> row read live (no key); the rewards *view* keeps `faazio:v1:rewards:view:{userId}` 24 h and the ledger
> stays append-only under the server-only writer. On `GET /rewards`, an expired streak is reset in
> `rewards.balances` and this per-user view key is invalidated before the response is served. The state
> support queue is auth-scoped, never cached.

---

## 9. Honest limitations

- **Valkey read-through is built** (`internal/platform/cache`, JSON values, TTL matrix §5);
  a nil client is a safe no-op. The **event-triggered CDN purge worker is wired** (§6) and enables
  when `CF_ZONE_ID` + `CF_API_TOKEN` are set; the **edge Cache Rules are dashboard config** — the
  exact rules to apply are in §2a. Without CF creds, stale content still expires via the Cache Rule
  TTLs (best-effort, never broken).
- **TTLs are starting points** — tune from real traffic (hit ratio, origin load).
- **Production unchanged:** Aiven Valkey + Cloudflare are kept exactly as specified; only the **origin**
  swapped from `@mock` fixtures to Supabase/Mongo (`docs/architecture/mvp-backend.md`) — **no key or TTL
  change**.
- The **Upstash Redis** supersession is recorded here and in `server/README.md` /
  `server-gateway-plan.md`; the old mentions stay as history notes, not active config.

## Feed ETag now varies with the shopper's coordinate (2026-12-08)

`GET /sdui/home|mart|food` accept optional `lat`/`lng` and apply each section's `maxDistanceKm` after
the cache read. The cache key is unchanged (`SduiHome/SduiMart/SduiFood(locale, district)`, `TTLSdui`
= 300s) — a shopper's coordinate must never key the cache. The **ETag** gains a `-@lat,lng` suffix
(`internal/sdui/handler.go` `geoTag`, rounded to 4dp) so an `If-None-Match` from a located request can
never be answered with the unlocated body, or the reverse. Dayparting is re-evaluated on every cached
read (`revalidateCached`), which is what makes a section appear or disappear at the exact minute its
window opens or closes rather than up to `TTLSdui` later.


## 0214 — the language is a key segment and an ETag segment (2026-12-14)

The five shipped languages (`en`/`ta`/`kn`/`hi`/`ml`) are exposed on every read that answers
translated copy, so the language is part of the key everywhere it changes the body:

- **Feeds.** `GET /sdui/home|mart|food|pharma` already took `?locale=` and already keyed
  `SduiHome/SduiMart/SduiFood/SduiPharma(locale, district)`; the **ETag** now carries it too
  (`internal/sdui/handler.go` `localeTag`, `-l:kn`), because the compiled body resolves the
  `*_i18n` maps for one language. English adds no segment, so a pre-`0214` ETag keeps its shape.
  `GET /sdui/layout` gains the same segment (an `en` read is unchanged), and its `sector_tiles_i18n`
  / `search_placeholders_i18n` maps are resolved per request — the cached compile stays
  language-neutral, like the CDN rewrite beside it.
- **Search.** `cache.SearchQuery(app, district, locale, q, limit)`,
  `cache.VoiceQuery(district, locale, candidates…)` and
  `cache.CategoryBrowseQuery(app, district, locale, categoryId, subCategoryId, limit)` take the
  language as a fixed segment ("" → `en`). A body that resolved the five-language blob for one
  locale must never answer another locale's read; the frozen key test
  (`internal/platform/cache/cache_test.go`) pins the new shape in the same commit.
- **Taxonomy.** The category list is cached per filter *and* language
  (`cache.TaxonomyCategories`), because each row carries its resolved `localizedName`. A category
  write purges the whole subtree prefix exactly as before, so a rename in any language still clears
  every page.
- **Voice index.** `voice` seeds a Kannada spelling for every dictionary entry it can (curated dish
  spellings first, then the deterministic syllable rules), so the in-memory index has no key or TTL of
  its own to change — the `/search/voice` Valkey key above is the only cached artifact.

## 0212 — approving a seller detail change

`PATCH /admin/seller-change-requests/{requestId}/approve` writes the value and the verdict in one
transaction, then drops `cache.SellersPrefix` (`faazio:v1:sellers:*` — the onboarding list, the
caller's application, drafts, activity) and `cache.SellerStoresPrefix()`
(`faazio:v1:directory:seller-stores:*` — every scope of the console shop list), plus
`cache.Store(id)` and `cache.StoreStatus(id)` for the shop the request names. A payout account change
moves the seller reads only; a COD or shop-detail change moves the shop list and the public status
projection, so both subtrees are always purged and the very next read answers from the applied value.
