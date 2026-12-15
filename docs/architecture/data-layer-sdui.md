# Data Layer & SDUI Deep-Dive

> **Status:** LIVE (data) / PLANNED (server-driven SDUI) · **Scope:** root `data/` +
> `GatewayClient`.

## Why this exists

All product screens need typed, consistent data. Instead of scattering literals in each
screen, Faazio keeps a single **source of truth** in root `data/`, consumed via the
`@data/*` import alias. `data/DATA_CONTROL.md` is the **authoritative** ownership matrix —
this doc is a companion, not a duplicate.

## Status taxonomy

Every domain file carries a top-of-file banner tag:

| Tag | Meaning |
|---|---|
| `@mock` | Fixture retained for types/editorial seeds or an explicit offline/error shell; **never the online origin** (`GatewayClient` is server-only) |
| `@seed` | Bootstrap seed hydrated into client stores on first launch (cart / favourites / location) |
| `@static` | Immutable in-code config (e.g. Home section registry order) |
| `@unused` | Exported but not imported by mobile today — prune or wire up |
| `@aspirational` | Type-only contract not yet produced by any data file (e.g. `SDUINode`) |

## Data layout

```
data/
├── index.ts            # re-exports everything @data/* pulls from
├── types.ts            # shared entity types
├── schema.ts           # @aspirational SDUI contract types
├── DATA_CONTROL.md     # authoritative ownership matrix + known gaps
├── mart/ food/ pharma/   # per-sub-app products + stores (+ deals/specials, food menus, pharma recent orders)
├── explore/ categories/ productMeta/ reviews/
├── cart/ account/ accounts/ checkout/ inventory/
└── home/               # sections, rails, feeds, seeds, sdui
```

## Ownership highlights (per `DATA_CONTROL.md`)

| Domain | Owner | Status |
|---|---|---|
| `mart` | `features/ecommerce` | `@server` (fixtures are type/offline seeds) |
| `food` | `features/food` | `@server` (fixtures are type/offline seeds) |
| `pharma` | `features/pharma` + `services/categoryVendors` (via `storeId`) | `@server` (fixtures are type/offline seeds) |
| `explore`, `categories` | `features/catalog` | `@server` (taxonomy stays `@static`) |
| `cart` | `features/cart` | `@server` |
| `account` | `features/profile` | `@server` |
| `home` | `features/home` | `@server` + `@static` registry |

The category rail (`HeaderCategoryRail` via `usePagedRail`) is now **server-backed**: it reads the
superadmin-owned `taxonomy.categories` tree through `GatewayClient.fetchCategoryRail`
(`GET /categories/rail` — active rows tagged `MAIN_APP_HEADER` in `taxonomy.category_headers`
(`0115`), unbounded, Mart + Pharma combined, any tree level, FOOD excluded; the legacy
`show_on_home_rail` flag is retained as a fallback)
and projects rows to chips in `services/categoryRail.ts`. The former
`data/categories/railFeed.ts` + `masterCategories.ts` fixtures were removed — there is no category
fixture. The Mart/Pharma drill-in (`useCategoryTree` → `fetchCategories`) reads the same tree, and
the vendor query per leaf lives on the row (`taxonomy.categories.search_query`).

**Display-only translations.** Catalog rows and categories carry optional Tamil copy
(`catalog.products.name_ta`/`desc_text_ta`, `taxonomy.categories.name_ta`/`description_ta`, `0107`),
and the directory carries the same for stores, menu dishes and add-ons
(`directory.stores.name_ta`/`desc_text_ta`,
`directory.menus.name_ta`/`description_ta`, `directory.addons.name_ta`/`group_name_ta`, `0108`) —
authored in the portals and validated Tamil-only by the gateway. `src/lib/localizedText.ts`
(`localizedName`/`localizedDesc`, `localizedDishName`/`localizedDishDesc`,
`localizedAddonName`/`localizedAddonGroup`) picks it only when the shopper chose Tamil **and** a
translation exists; otherwise the English canonical value is shown. The same optional fields exist on
the `@data` types (`Product`, `CatalogEntry`, `MartDeal`, `StoreRecord`, `StoreProfile`,
`SpecialDish`, `FoodRestaurant`, Food/Pharma item models) so an offline shell and a live read share
one shape — but fixtures never carry Tamil copy. Product Tamil copy **is** searchable (client
predicates + server `search_vec`, `0108`); the Tantivy `search_tokens` source stays English.

**Blood Donor targeted Ask Blood** (`data/pharma/bloodRequests.ts` and
`data/pharma/bloodDonors.ts`) exports `DonorMatchRequest`, `DonorProfile`, `BLOOD_DONORS`,
and `ASK_BLOOD_COPY`. The mobile Ask form searches by city + blood group, selects one donor,
and persists a request containing both requester and recipient user IDs. The mock donor
directory is accessed through `services/donorDirectory.ts`; the future backend replaces that
seam and owns authorization, request status, secure contact disclosure, and notifications.

**Home ad campaigns** (`data/home/campaigns.ts`): the "Deals of the day" section's vendor campaigns
(`adCampaigns`, split into `carouselOneCampaigns` / `carouselTwoCampaigns` for the two stacked
auto-playing carousels). Each `AdCampaign` references a **real Mart vendor by `storeId`** (resolved
via `getCampaignStore` against the store directory) and its catalog products **by id only**
(`productIds`), resolved via `getProductById` (`getCampaignProducts`, which also keeps only rows
whose `storeId` matches the campaign vendor) — following the same SDUI "ID-only" rule as
`home/sdui.ts` and `data/catalog/products.ts`. `MartProduct.storeId` is a **required top-level**
field (drives campaign resolution, vendor drill-in, the product-detail store section, and
self-pickup); a dev-only guard in `campaigns.ts` warns if any campaign resolves <2 products.
**(W50)** the campaign defs now round-trip through the SDUI doc: `data/home/sdui.ts` maps
`adCampaigns` onto the `hotBrandDeals.campaigns[]` leaf, the gateway compiles them into the anon
`GET /home/campaigns(/{id})` projection (`GatewayClient.getHomeCampaigns`/`getHomeCampaign`, 600 s
cache), `BrandCampaignsSection` renders the feed-supplied defs and the `DealsLanding` `campaign` drill-in
reads the server-joined store + products. `data/home/campaigns.ts` remains a type/editorial seed,
never a runtime fallback.

**Per-venue menus** (`data/food/menus.ts`): exports `restaurantMenus`
(`Record<string, SpecialDish[]>` keyed by the 18 restaurant names, ~5 dishes each),
`storeMenus` (keyed by the 12 delivery-store names, derived from `foodProducts` via `storeId`)
and the flat pool `allRestaurantMenuDishes`. `menuForVenueName(name)`
resolves restaurant first then delivery; the shared `features/food/utils/menu.ts`
`getMenuForRestaurant()` reads it first; an unseeded venue shows an **honest empty menu** (the old
`TODAYS_SPECIALS` cuisine-match + padding fallback, which could leak other restaurants' dishes,
was removed in W45), so every restaurant **and delivery kitchen** has its
own menu (`RestaurantProfileScreen` + `RestaurantMenuScreen` consume it). Both pools are seeded
into `directory.menus` (88 dishes / 30 venues), so `GatewayClient.getMenu` serves durable rows
only (no fixture substitution).

**Product-keyed reviews** (`data/reviews/reviews.ts`): `PRODUCT_REVIEWS` maps real catalog
product ids (e.g. `fm-m1`, `gr-p1`, `sp-1`, `m-italian-margherita`, `ph-f1`) to 3-4 reviews
each; `getReviewsByProductId` returns the keyed rows or falls back to the app's representative
set (never empty). Representative ids: FOOD→`sp-1`, MART→`fm-m1`, PHARMA→`ph-f1`.

**Pharma recent orders** (`data/pharma/recentOrders.ts`): exports `PHARMA_RECENT_ORDERS`
(`PharmaRecentOrder[]`, 4 rows, each with an optional `productId` mapping to real pharma ids
`ph-f1`/`ph-t3`/`ph-d1`) + the `PharmaRecentOrder` type. `PharmaScreen` now imports it,
replacing its former inline `RECENT_ORDERS` copy (Phase 7 de-dup).

**Vendor identity & ratings** (`data/directory/vendors.ts`, `data/food/diningVenues.ts`,
`data/reviews/vendorReviews.ts`): `resolveVendorForProduct(product)` is the single owner of
"which vendor does this product/order belong to", merging `directory/stores` with the
restaurant-venue identity table. Vendor identity is resolved once and snapshotted onto orders
(`MyOrder.storeId`, `OrderRow.vendorStoreIds`, `PlacedOrder.storeIds`), so an old order keeps
resolving to the same vendor. `hasPurchasedFromVendor(userId, vendorId)` is the **derived**
rating-eligibility gate (non-cancelled order; server later tightens to `DELIVERED`; stays true
once earned). `reviews/vendorReviews.ts` holds seeded public reviews (full name only); the
signed-in user's live rating is device-local (`state/vendorRatingStore.ts`), merged in by
`services/vendorRatings.ts` (which mirrors to the server and now surfaces the outcome — W49).

### Normalized microservice tables (new surface)

A parallel, microservice-shaped view of the same source data that **imports** from the
legacy fixtures (never hand-copied), so the two surfaces can't drift:

| Table | Simulates (scaling stage) | Consolidates | Production origin |
|---|---|---|---|
| `catalog/products.ts` | Rust + Tantivy search index | all product records, deduped by `id`; `getProductById` | Supabase `catalog` + Postgres FTS |
| `directory/stores.ts` | Go + PostgreSQL | mart + food + pharma stores; public FSSAI / PHARMA drug-licence display fields | Supabase `directory` |
| `storeGeo.ts` | (shared helper) | deterministic fixture coordinates (`approximateGeo`, `withStoreGeo`); live rows carry real `latitude`/`longitude` from `directory.stores` (0041) | — |
| `directory/vendors.ts` | Go + PostgreSQL | vendor identity view (stores + `food/diningVenues`) — `resolveVendorForProduct` | Supabase `directory` (derived view) |
| `food/diningVenues.ts` | Go + PostgreSQL | restaurant-venue ids/names only (identity; no booking fields; exports `restaurantVenues`) | Supabase `directory` (identity) |
| `reviews/reviews.ts` | Go + PostgreSQL | `productMeta/reviews` | Supabase `reviews` |
| `reviews/vendorReviews.ts` | Go + PostgreSQL | seeded public vendor reviews (full name only) | Supabase `reviews` |
| `inventory/stock.ts` | Go + DynamoDB | net-new stock rows | Supabase `inventory` |
| `checkout/orders.ts` | Go + CockroachDB | account/cart/addresses/coupons | Supabase `checkout` |
| `accounts/profile.ts` | Go + PostgreSQL | account profile/orders/nav/details | Supabase `accounts` |
| `home/sdui.ts` | Go + PostgreSQL | screen section structure — **IDs only** | `admins.sdui_layout_versions.payload.sections` |

The SDUI doc is **web-editable** end to end and has **one store**: the sections of a screen live in
that screen's own Postgres document beside its header theme and widgets. `client/web/platform`'s
*App layout* page (`app/admin/super/sdui`) reads them from `GET /admin/sdui/layout`
(SUPER_ADMIN, `no-store`, with `sections_published:false` when the scope has no document and the
shipped layout is being served, and `sections_inherited:true` when a district read answers the
nationwide document because that district has none) and publishes edits via
`POST /admin/sdui/layouts/publish` (super-admin, `internal/sdui`: one transaction over the document,
the loaded version as its precondition, then that surface's cache purge); the section plane is never
served by the public `GET /sdui/layout`, because it names hidden rails, district targeting and
dayparting windows the feed withholds.
`POST /admin/sdui/layouts/reset` republishes the shipped document for that scope. The Mongo
`sdui_layouts` collection and the `GET/PUT /admin/sdui/home` pair are gone. A read-only
`POST /admin/sdui/preview` runs the same
compile pass over an unsaved draft (live catalog/store joins, no layout write, no cache write) so the
Studio's phone canvas shows the real rows an `auto` rail will ship. The app's `GET /sdui/home` then
recompiles on its next poll — no app release.

**Cutover.** Production moves over by publishing once from the Studio: after the cutover deploy a
SUPER_ADMIN opens **App layout** for each live `(surface, district)` scope and clicks **Publish Live**
once, which writes that scope's whole document. The retired Mongo document is deliberately not
imported (no `cmd/sdui-import`); until a scope is published it keeps serving the shipped
`default_layout.json`, and the Studio says so with `sections_published:false`.

**Widget contract (`kind` / `preset` / `taxonomyCategoryIds` / `hideWhenEmpty`).** Each section may
carry `kind` (`heroCarousel`, `adShelves`, `promoPair`, `productRail`, `adRail`, `storeRail`,
`recentRail`, `geoRail`, `audienceGrid`, `chipGrid`), a mobile-geometry `preset` (e.g.
`{"columns":3,"imageAspect":"1:1"}`, `{"ratio":"7:2"}`; the Studio authors `columns` and `radiusKm`), the `taxonomyCategoryIds` leaves an auto
fill expands in the shopper's district, and `hideWhenEmpty` (compiler default `true`) which drops a
dynamic rail whose server join returned nothing. `HomeView` dispatches on `kind` and falls back to
the legacy section `id` when an older document has none, so both shapes render. A section also carries
`titleTa` (Tamil headline, preferred on a `ta` locale), `seeAllLabel`/`seeAllRoute` (trailing CTA),
`sort` (row order: `newest`/`discount`/`top_rated`/`price_asc`), an IST `activeFrom`/`activeTo`
dayparting window and `districtIds` (district scope); a hero `banner` carries its own `route`,
`couponCode` and IST window. The compile pass normalizes legacy documents (`NormalizeKinds`), drops
out-of-window / out-of-district sections and banners, ranks resolved rows by `sort`, and fills an
auto rail authored with `sort: "discount"` (no id-keyed recipe) from the **discounted** feeder
(`mrp` above `price`) rather than ranking newest approved rows;
`default_layout.json` ships the Tamil headlines, see-all copy and per-section sort
(`applyDefaultMeta`).

**Legacy kinds are server-side, in all three layers.** `sdui.LegacySectionKinds`
(`server/gateway/internal/sdui/legacy.go`) maps a pre-`kind` section id to its widget — including the
Mart/Food/Pharma rails (`martHero`/`martDeals`/`martEssentials`, `foodHero`/`foodSpecials`,
`mostRatedVenues`, `pharmaHero`/`pharmaPopular`/`pharmaEssentials`) that were never part of the shipped
`MAIN_HOME` document and so travelled with an absent `kind`. `NormalizeKinds` keeps an authored kind
that is a known preset, otherwise stamps the id's kind, so `/sdui/{home,mart,food,pharma}` always ships
an explicit `kind` and a row with no kind can only be one no table knows. The same table is mirrored in
`client/mobile/src/features/home/HomeView.tsx` (`LEGACY_KIND`) and
`client/web/platform/src/lib/sdui/studio.ts` (`LEGACY_SECTION_KIND`) — keep the three identical; a
section the phone cannot dispatch on is reported once per id in a dev build instead of vanishing
silently (`warnUnrenderedSection`).

**Feed reads carry the shopper's scope.** `GET /sdui/{home,mart,food,pharma}` accept
`?district=` → `X-District-Code` → `X-District` (in that precedence; SDUI reads the header),
`?lat=&lng=` (the section distance filter; the compiled document is cached per locale+district, so a
coordinate never splits a cache) and `?locale=` (`en`/`ta`, default `en`). `GatewayClient` sends the
settled origin and the selected language on every feed read; omitting them silently disabled every
`maxDistanceKm` section and compiled for the default locale. Every Studio call is scoped by
`(vertical, screen, district)` and the district is canonicalised on both sides, so a publish under
`trichy` and a read under `TRICHY` address one document and one cache key; a scope with no published
document serves the shipped `default_layout.json` for that surface.

**Mart merchandising via its own document.** The Mart feed is server-controlled by three sections in
the Mart document (`vertical=mart, screen=home`), served on their own endpoint `GET /sdui/mart` (so the Mart screen never
downloads or couples to the full Home payload/ETag): `martHero` (an array of editorial `banners` with
image + copy), `martDeals` and `martEssentials` (real `catalog` product ids). Because the Home renderer
ignores unknown section ids, one doc drives both feeds. `martService.fetchMartFeed` reads them through
`gateway.getMartFeed()`; there is no bundled Mart feed fixture, so an offline/disabled read renders
the rails empty. A section present-but-empty renders empty (a portal typo is visible, not masked) and
an absent section renders the same honest empty. The read's *outcome* rides on the result
(`feedAuthoritative`/`feedErrorCode`): when `GET /sdui/mart` itself fails the screen says so and offers
a retry instead of showing two blank rails, and the copy keys on the gateway code (`sdui_unavailable`
is a server outage, not the shopper's connection). `banners` is the only non-ID leaf in the doc — it carries display copy + an image
URL, **never money** (prices are always joined from `catalog.products`), so the ID-only rule holds and
no per-rail SQL table is needed. Note (W41/W43, revised `0153`): the Mart hero is the SDUI
`hero_mart` banner widget (`components/sdui/SduiHeroBand` → `GET /sdui/layout?vertical=mart`), which
renders nothing when no promo is published (no house banner, no slot, never a fabricated ad — see
`caching-cloudflare-valkey.md` §5b). The **Home hub top hero** follows the same contract: the
`hero_home` widget or nothing. `martHero.banners` / `adBanner.banners` remain in the doc as data,
but the app no longer renders them.

**Food merchandising via the same doc.** Food has its own projection of the same doc, served on
`GET /sdui/food` (allowlist `foodHero`/`foodSpecials`/`mostRatedVenues`) with its own compiled
cache/ETag. `foodHero` is the Food house-hero fallback (`foodHero.banners`, same non-interactive
editorial contract as `martHero`, unrendered by the app since the fallback removal):
`restaurantFeedService.fetchRestaurantFeed` drops it. `foodSpecials.productIds` is the super-admin-editable order of the "Today's Special Near You"
dish rail (ID-only, money joined from `catalog.products`). Like Mart, the Food service reports each
failed leg (`feedAuthoritative`/`feedErrorCode`, `vendorsAuthoritative`/`vendorsErrorCode`), so an
empty specials rail caused by a failed feed renders a retry instead of "No specials available right
now". The Food home no longer renders a Top Rated
rail — the SDUI `hero_food` banner (`SduiHeroBand`) sits directly below `FoodHeader` — so
`mostRatedVenues` is retained only as the demo restaurant catalogue served on `GET /sdui/food`. It
ranks the district's `directory.stores` rows with `app = 'FOOD'` (`TopRatedStores`), exactly like
Home's `mostRatedDining`; until `0206` it was venue-scoped (`directory.dining_venues` ids), which is
why the two sections were kept apart. The Food grid reads one list now
(`GatewayClient.fetchStores('FOOD')`) — the venue leg and its client-side union are gone. The visible
Food offer is the
admin-owned coupon (`GET /coupons?app=FOOD`), not the decorative store `offer_tag`. The
`adBanner`/`martHero`/`foodHero`/`pharmaHero` `banners` leaf is the only non-ID leaf in the doc —
display copy + an image URL, **never money** (prices are joined from `catalog.products` / authored
as `directory.menus` MRP).

A Food restaurant is a live, approved FOOD `directory.stores` row (`app = 'FOOD'`) — the single
restaurant source since `0206` dropped `directory.dining_venues` — and it backs food discovery and
menu lookup (`GET /stores/{id}/menu`, with `/venues/{id}/menu` as an alias). There is no
dining/table-booking feature: no reservation tables, time slots, table counts, or
booking endpoints exist, and the Food flow is delivery or pickup only.

**Pharma merchandising + editorial campaigns via the same doc (W50).** Pharma has its own projection
served on `GET /sdui/pharma` (allowlist `pharmaHero`/`pharmaPopular`/`pharmaEssentials`, own compiled
cache/ETag). Only the SDUI `PHARMA_HERO` widget renders (no house-banner fallback), and
`pharmaPopular`/`pharmaEssentials` are the OTC product rails
(`pharmaService.fetchPharmaFeed` maps the joined products into the Pharma card shapes; fixture
fallback). Rx-gated products are deliberately excluded → none are referenced. The same doc's
`hotBrandDeals.campaigns[]` leaf (ID-only `{id,storeId,productIds,carousel}`) is the
super-admin-owned editorial-campaign source compiled into the anon `GET /home/campaigns(/{id})`
projection — distinct from the seller-scoped `ads.campaigns` hero control plane.

The **production** counterparts of every normalized table above (per-service DB schema, datatypes,
sample rows) are specified in `docs/architecture/db-schema.md` — traceability is 1:1 (mock table ↔
production table).

## Data flow: legacy vs production vs scaling stage

```
 TODAY (legacy)
 screen ──► @data/<domain>/* (typed arrays)          [@mock fixtures]

 PRODUCTION (Go Chi modular monolith — live)
 screen ──► GatewayClient (src/services/api/GatewayClient.ts)
                │ HTTP/JSON
                ▼
         Go Chi gateway ──► Supabase (Postgres) + MongoDB + Valkey
                │                          ▲
                └── Cloudflare edge ───────┘

 SCALING STAGE (server-driven target)
 screen ──► GatewayClient (src/services/api/GatewayClient.ts)
                │ joins the normalized tables above
                ▼
              Go Chi gateway ──► SDUI render tree (data/schema.ts)
                │ gRPC
                ▼
        search / cart / checkout / recommendations
```

`GatewayClient` is **wired to the real gateway** (`GATEWAY_URL` +
`USE_GATEWAY=true`, generated by `scripts/configure.js`) and is **server-only**: a failed or disabled
remote call throws (`GatewayHttpError` / `GatewayOfflineError`) and never substitutes an `@data/*`
fixture. Screens render their own honest offline/empty state. Wiring order (all methods implemented):

1. `searchProducts` → 2. `getProduct` → 3. `getHomeFeed` → 4. `getReviews` →
5. `getOrders` / `getProfile` (auth-scoped, last), plus `getStores`/`getStore`/`getStock`/
`getProductsByIds`/`getMembership`/`getOrderStatus`/`getAccountNav`/`getDetails`. The
`getOrders` read now feeds the `ordersStore.serverOrders` hydration (My Orders durable history,
server status wins) and `getVendorReviews` / `getVendorReviewSummary` back the `useVendorReviews`
hook (server list + `reviews.vendor_summary` aggregate).

**Write + vendor methods (server routes live; stores are server-authoritative):** `getVendorReviews` /
`getVendorReviewSummary` / `rateVendor` (derived purchase gate re-checked server-side), `getCart` / `addToCart` /
`updateCartItem` / `removeCartItem` (auth-scoped, never edge-cached; the client awaits the write and
rolls the optimistic UI back on failure), `placeOrder` (idempotency lock + `SELECT … FOR UPDATE SKIP
LOCKED` stock decrement; the returned `OrderRow` is adopted by `ordersStore`), `getFavourites` /
`addFavourite` / `removeFavourite` (auth-scoped durable shelf, never edge-cached; optimistic toggle
with rollback), `getPickupPoints`
(durable `inventory.pickup_points`, replaces the runtime `NEUTRAL_PICKUP` derivation), `payForOrder`
(server-derived payment ledger), `getRewards` (server-authoritative coins/streak/ledger — earned
in-process during `POST /orders`), `getMenu` (durable `directory.menus`), `createPrescription` /
`getPrescriptions` (durable Rx; images in Supabase Storage), `checkoutPrescription`
(`POST /prescriptions/{id}/checkout` — accepts a seller-quoted Rx by materialising a real checkout
order keyed to the Rx id, reusing the payment rail; idempotent, amount from the quote), `deleteAccount` (`DELETE /users/me` —
strict, server-only anonymising delete; local teardown follows only after the server confirms),
`requestDataDeletion` (`POST /users/me/data-deletion` — addresses/favourites/prescriptions while
keeping the account), and `trackEvent` (ID-only; mock fallback
is a silent no-op — the `search` event is anchored to the top result id since it has no product id
of its own). These unblock the `@mock` → `@server` per-module migration. Auth is real Firebase phone
OTP through the native SDK (`services/firebaseAuth.ts`) when the committed
`google-services.json` / `GoogleService-Info.plist` are present; the gateway verifies the Firebase ID
token and still runs `AUTH_DISABLED=true` for local dev without Firebase.

Every read/write goes through `gateway`; `@data/*` remains for shared types, static taxonomy and
seed rows. `GatewayClient` never substitutes fixtures. A few presentation surfaces keep an explicit
offline/error shell (Pharma category grid, PDP store/related blocks, search fallback); it renders
only when the server gave no answer and is never presented as live data (W69).

**Home SDUI cutover (W35).** `getHomeFeed` (`GET /sdui/home`) is now the single source of truth for
every Home section whose doc carries the data: the gateway joins each section's `productIds` **and**
`storeIds` (`HomeSection.stores`, via the previously unused `contracts.StoreReader`), and the app
threads `products`/`stores`/`chips[].productIds` into the rails; each `@data/home/*` fixture is the
**offline shell only** — online rails render server rows or an honest empty/error state. Only the paid `HOME_HERO` banner stayed fixture-owned until W42; **(W50)**
the vendor-campaign carousels are now server-owned too (`hotBrandDeals.campaigns[]` →
`BrandCampaignsSection` from `getHomeFeed`, `DealsLanding` `campaign` via `getHomeCampaign`).

**Public promo reads + editorial rails (W29).** `cart/coupons.ts` is now `@mock → @server`:
`GatewayClient.getCoupons(app?)` reads the anon `GET /coupons` projection, and the
cart coupon sheet hydrates from it. The fixture seeds `promo.coupons` (the table `GET /coupons`
reads); the legacy `checkout.coupons` is unseeded and unused by any repo. The brand-campaign rails
(`home/campaigns.ts`) are tagged **`@static-editorial`** and, as of W50, their long-term home is live:
the defs are mirrored onto the SDUI `hotBrandDeals.campaigns[]` leaf; `dealToProduct` remains a
shape helper (the `MART_DEALS` / `TOP_RATED_*` fixture arrays have no runtime use).
The gateway also exposes `GET /ads/live` (LIVE slots); the shared **`components/shared/SponsoredRail`**
(Home `SponsoredRailSection`, Mart `FaMartScreen`, vendor `DealsLandingScreen`) consumes it via
`GatewayClient.getLiveAds` (+ `getSponsoredProducts`, the catalog join) for `HOME_TOP`,
`SPONSORED_SHOWCASE` and `SECTOR_RAIL`. Paid placements have **no** fixture fallback — an empty/offline
result collapses the rail (never a fabricated sponsored shelf), and every card carries the AD
disclosure. Impressions/clicks post to `POST /ads/events` (`GatewayClient.recordAdEvent`, de-duped
per user) — W49 makes it return a **confirmed-only** boolean (no fabricated success) and the rails
mark an impression reported only on `true`, so a failed send (`401` / offline) can retry on remount.
The last tapped slot attributes the next order via `services/adsAttribution.ts`. All reads and writes are server-only, so a failed call can never masquerade as a local success and a
price/stock/discount/Rx status is never fabricated from a fixture. `getStore(id)` and
`getOrderTracking(orderId)` surface single-row reads.

**Shopper price + discount integrity (W31).** Discount percentage is always derived from an
authoritative source, never invented on-device. `data/food/menus.ts` dishes may carry an authored
`mrp` (`SpecialDish.mrp`) — only `mrp > price` shows a strike-through, and the Food
"Recommended & Offers" rail (`RestaurantProfileScreen`, `RestaurantOffersScreen`) no longer
synthesizes `price × 1.2`. Festival opt-ins reach the app via anon `GET /promo/active-discounts?ids=`
(`GatewayClient.getActiveDiscounts`); `services/pricing.ts` (`effectivePrice`, `applyActiveDiscount`,
`useActiveDiscounts`) overlays them on base prices in the Mart vendor rail and `DealsLanding`
(`discounts` mode). Offline mode returns no discounts — base prices stand. The Home `DealsOfDaySection` (daily
essentials) resolves its `md-*` ids through the catalog (`getProductsByIds`).

## Fail-safe contract

1. **Always** add/keep the status banner (`@mock`/`@seed`/...) at the top of a data file.
2. Update `data/DATA_CONTROL.md` when adding, removing, or re-owning a fixture.
3. Emit **typed entity arrays** — do **not** emit `SDUINode` trees (that contract is
   `@aspirational` only).
4. Data files may cross-link within `data/` (e.g. `getProductById`) but must not import
   `client/mobile` internals.
5. Prefer typed exports over `as` casts.
6. **Taxonomy ↔ catalog coverage:** every leaf taxonomy `searchQuery` (in
   `server/supabase/seed/lib/taxonomy.mjs`) must resolve ≥1 vendor in the matching app's product pool
   (the drill-in's `matchesQuery` per-token predicate). After editing that file or the mart/pharma
   product fixtures, run `npm run check:drillin` (fails on any unresolved title or duplicate product id).

## Honest limitations

- Live reads and writes are **server-only** through `GatewayClient`; `@data/*` fixtures remain as
  types, seed/editorial input and offline first paint — they are never substituted for a failed
  remote call.
- `schema.ts` `SDUINode` is `@aspirational` — not a live contract.
- Several screens keep inline copies of `@data` fixtures (marked `@unused`) — de-dup is a
  tracked priority (see `DATA_CONTROL.md` "Known Gaps").
- The production checkout records payments in `checkout.payments`; it does not yet capture a Razorpay
  payment id, so a seller rejection marks the ledger `REFUNDED` but cannot call the Razorpay refund
  API.

## Authoring new fixtures

Follow [RUNBOOKS/DATA_FIXTURES.md](../RUNBOOKS/DATA_FIXTURES.md).
