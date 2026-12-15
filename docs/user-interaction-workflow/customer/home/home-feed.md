# Home feed (SDUI)

**App / route:** customer · `MainTabs` → `Home` (`src/features/home/HomeTabScreen.tsx`,
`HomeView.tsx`, `hooks/useHomeFeed.ts`)
**Status:** Shipped (server SDUI; rails are server-only while online)
**Trigger:** Authenticated app launch or Home tab focus.

## Steps

1. **Under the splash** (`App` mount, when JS starts under splash layer 2 — native layer 1 precedes
   it), `services/startupWarmup.ts` fires every first-frame read in parallel:
   `gateway.getHomeFeed()` (`GET /sdui/home`), `gateway.fetchCategoryRail()` (`GET /categories/rail`),
   and the Home hero SDUI layout (`GET /sdui/layout`, conditional on the disk-cached ETag) with the
   poster `Image.prefetch`. The location check and the serviceability read already start at the same
   moment (`useLiveLocation` mount + resume reconcile, `useServiceability` once the stored origin
   resolves). Results land in `useBootCache` (feed, raw rail rows) with timestamps; the hero layout
   lands in the persisted `sduiLayoutCache`. Nothing is awaited, so a slow read never lengthens the
   splash.
2. `HomeView` calls `useHomeFeed()`, which seeds from the boot cache: a warm feed younger than 60 s
   paints on the first frame and skips the duplicate mount request, and a warm read still in flight
   is adopted (`readHomeFeed` single-flights, so Home and the splash share one request). A pull to
   refresh or retry always forces a fresh read.
3. `gateway.getHomeFeed()` fetches `GET /sdui/home`.
4. The gateway reads the Home document (`admins.sdui_layout_versions.payload.sections`) and joins each section's `productIds` and
   `storeIds` through `contracts.ProductReader` / `contracts.StoreReader`.
5. The app maps each section to a `HomeRow` and renders the matching section component.
6. Section components may fire their own supporting reads (ads, discounts, ratings) and add to cart.
   **While such a read has no rows yet, the section renders a skeleton** (grey placeholder blocks at
   the real card size): the feed body via `features/home/components/HomeFeedSkeleton.tsx` (also used
   for the `feedLoading` row and the empty-feed loading state), the Deals-of-the-day rail, the Hot
   Brand Deals banner, and the Discover grid. No "Loading…" text or spinner is used on Home — the
   skeleton is the only loading affordance, and it collapses the instant rows arrive.
7. The Mart home category rail is a **stacked image grid under the hero banner** (`CategoryImageRail`,
   `0167`), drawn as the first section of the Mart home scroll body — it used to be a horizontal chip
   strip pinned in the search header, where chips scrolled out of reach. The grid follows the
   superadmin's `taxonomy.rail_layouts` row for `MART` (rows, tile size → 3/4/5 columns, how many
   curated categories show, labels on/off; defaults 3 rows / medium / 24 / on) and renders only the
   `show_on_home_rail` MART categories. Each tile draws its cropped 1:1 `railImageUrl` (uploaded in
   the portal with the banner cropper, 512×512 WebP); a category with no art yet draws its `iconUrl`
   and, failing that, a neutral glyph — the Food category treatment — so nothing is a blank or an
   untappable tile. Tapping a tile pushes `CategoryDrillIn`, exactly as the old chips did. A failed or
   empty read renders no rail (no fixture tiles). The old combined Mart + Pharma header rail
   (`HeaderCategoryRail`) is no longer mounted in the Mart header.
8. The Home header is a collapsing overlay: while the feed scrolls, the **Mart/Food/Pharma sector
   row and the search bar stay pinned**; only the logo/location row and the
   notification bell on its right end (and the location nudge) above them slide up and fade out.
   **The Home hub renders no header category rail** — the `HeaderCategoryRail` chips that sat under
   the search bar are removed from the UI as of now. The component, `usePagedRail` and
   `GET /categories/rail` stay in place for a later reinstatement, and `expandedHeaderH` is called
   without the rail height, so nothing reserves its slot.
   The bell (`HomeTabScreen.tsx`) sits in the same row as the location, opens `Notifications`, and
   shows a red unread dot from `useNotificationsStore` (the unread count stays in the button's
   accessibility label), refreshed on every Home focus
   while signed in. The Mart/Food/Pharma **sector images** are shown
   only while the feed rests near the very top (visibility follows the real scroll offset, so
   scrolling part-way back up never re-shows them). Hide/show is a **latched, hysteretic toggle**:
   the images collapse once the feed passes a small scroll threshold and return only within a few px
   of the top, each animating once via `withTiming`, with a dead-band between the edges — so a
   slight or held scroll (micro-jitter) leaves them untouched and they never flicker. The sector
   labels reclaim the space in the same beat, and the feed closes the same art height inside its own
   **content** (a top spacer in `HomeView`) so its first row always meets the header's bottom edge
   instead of leaving a blank band below the sector row. The feed's frame never moves: translating
   the scroll view under a resting finger changes the touch coordinate Android's `RecyclerView`
   reads from, which returns as a phantom `onScroll` delta and re-triggers the art latch.
   On the same gesture the floating **bottom nav slides down on scroll-down and back in on
   scroll-up** (`hooks/useAutoHideNavBar.ts`); the sub-app (Mart/Pharma/Food) navs do the same, and
   every nav re-shows on mount/focus/tab change.
9. Pull-to-refresh (`AppRefreshControl`) on the body re-fetches the feed and bumps the shared
   `refreshStore` `home` counter. It only counts as a pull when the finger touched down
   with the feed already at the top (`usePullToRefreshGate`): a fling back to the top stops cleanly
   without a spinner. Stale rows stay visible while the spinner runs.
10. The header category rail (`HeaderCategoryRail`) is **not mounted on the Home hub as of now** —
   neither a curated-chips read, an availability callback nor a **Retry** chip exists there. The
   component, its `usePagedRail` paging and the `GET /categories/rail` endpoint are unchanged and
   still available should the rail be reinstated; only its header slot, its rising animation with the
   sector art, and its `HEADER_RAIL_H` contribution to the header height are gone.
11. The **header is server-owned** by the same widget plane as the hero: `useSduiScreenLayout('home',
    'home', districtCode)` supplies `header_theme` — the surface tint (`HubGradient` background), the
    search-bar tint (ink flips for contrast), the status-bar style, up to 6 rotating search hints (one
    every 4 s when at least two are authored) and the authored Mart / Food / Pharma sector tiles.
    With an absent theme — or a published theme that ships no enabled tile — the section falls back
    to `DEFAULT_SECTOR_TILES` (`src/theme/sectorArt.ts`), the app's own three core sectors **Mart**,
    **Food** and **Pharma**, each drawn with its local `SECTOR_ART` PNG, so the 3-column strip is
    always present in the blue header. That default is the app's own definition, not a `@data/*`
    fixture: `ExploreSectorsSection` imports no `@data/home/rails` and the call site carries no
    fallback array. The read is scoped to the shopper's resolved district. A published tile that
    carries a drawable `https://` `image_url` draws that artwork; without one it keeps its own
    `SECTOR_ART[app]` rather than a blank box.
    The compiled feed also drops
    sections (and hero slides) outside their IST `activeFrom`/`activeTo` window or outside the
    shopper's district scope, orders resolved rows by the section `sort`, prefers the Tamil `titleTa`
    on a `ta` locale, caps every section at its authored `limit` and renders the authored **See all**
    CTA only when a label is authored.
12. The **hero band** (`AdBannerSection`) prefers real authored slides: when the feed's `heroCarousel`
    section holds at least one `https://` poster that is not `images.unsplash.com` seed art, those
    slides render as the paged carousel; otherwise the band falls back to the published layout-plane
    `HERO_PROMO_BANNER` widget (`GET /sdui/layout`). A stale seed banner therefore never masks the
    studio's published hero, and no fixture or editorial art is ever drawn.
    A banner is an **image-only poster**: the card draws only `imageUrl` — no title above it, no
    headline/subtitle on a scrim, no "Ends in" countdown and no "Offer ended" overlay — and a tap
    follows the slide's authored `route` (a product/store/venue/coupon deep link, or the sub-app a
    section-level route names). A slide with no `route` is inert rather than a dead CTA.

## State

- `useLocationStore` — nearby origin for geo rails.
- Home product cards in the 3-up grids mount the shared `AddToCartControl`. Card body order:
  the pack size/unit sits on the left directly below the image, the **Add** pill on the right,
  the price row below those two, and the product name last.
- Every Home item card — 3-up grids, horizontal rails, the Hot Brand Deals ad cards
  (`AdProductCard`) and the sponsored rail alike — mounts the card-level **Add** control (white
  fill, Faazio Blue border and label, then the `− qty +` stepper). The card body stays unit →
  **Add** on one line, price, then name. Paid cards keep their **AD** pill.
- Tapping **Add** first asks for real options when the item has them: a food dish with add-ons
  opens the add-on sheet, a product whose sibling SKUs exist opens the size/option sheet; the
  chosen variant/extra is what reaches the cart. Options come from the gateway (dish add-ons,
  catalog detail) — a failed read adds the base item instead of inventing choices.
- Once the line is really in the cart, the same tap **opens that item's own store page**
  (`HomeTabScreen.handleAddOpenStore`): the restaurant profile for FOOD (resolved from the
  product's `storeId`, menu scrolled to that dish), the medical-shop page for PHARMA (sub-category
  search preselected), and the vendor page for MART (its category filter preselected). Rows with
  no `storeId` (authored copy) stay a safe no-op. The card tap still opens Product detail.
- Card Add runs through `useQuickAdd` (`src/hooks/useQuickAdd.tsx`), which owns the two option
  sheets and the post-add open. The pill beside **Add** shows a caret when the card reports
  `hasVariants`.
- Home grids (Men/Women/Kids, Hair & Skin Care, Discover) render as a compact **3-column** layout
  with square images; every Home section uses two-line product names (`nameLines={2}`) and hides
  the card rating (`showRating={false}`).
- `useRefreshStore` — cross-component pull signal (`home` counter) shared by the feed, the header
  rail and the widget plane. `HomeTabScreen` watches the counter and calls the SDUI layout's
  `reload()`, which fetches with `force = true` (ETag bypassed), so a pull re-reads the header/hero
  widgets instead of waiting for the next poll or focus.
- `useBootCache` (`src/state/bootCacheStore.ts`) — session-scoped, in-memory (!) results of the
  splash warm reads: `homeFeed`/`homeFeedAt` (60 s reuse window) and `categoryRail`/`categoryRailAt`
  (5 min; raw rows, so a language switch re-maps without a request). Cleared on sign-out and on
  session expiry, so one account's rows are never painted for the next.
- `useHomeFeed` returns `{ feed, loading, error, refreshing, refresh, reload }`; the feed seeds from
  `useBootCache` (so a warm launch shows no skeleton), `refresh` sets `refreshing` and bumps the
  store, `reload` retries from the empty/error state. The skeleton is shown only when there is no
  warm feed and the read is still in flight.
- Local section state for carousels and pagination.

## Vertical rhythm

- **One owner per boundary.** A `SectionHeader` owns its top gap (`SPACE.SECTION`, 16) and its gap
  to its own content (`SPACE.BLOCK`, 8); no section adds its own `paddingTop`/`marginTop` for the
  same boundary and no grid adds a trailing `paddingBottom`.
- **Rail cards carry no vertical margin.** `ProductCardBase` sets `marginBottom: 0` for
  `variant="rail"`/`"flash"` and keeps `vs(12)` only for grid cards, so a horizontal rail's height is
  the card itself instead of card + 12dp of empty tail.
- **Section headers are 32dp rows**, not 44 — the "View all" control keeps a 44dp target via
  `hitSlop` instead of inflating the row and pushing the whole feed apart.
- Net effect: the gap between two rails is ~24dp (`SECTION` + `BLOCK`) rather than ~36dp, so the
  viewport stays filled on the Y axis without scrolling through dead space.
- **Coins token in the header** (`components/shared/FaazioCoinButton`, 44dp): a deep-navy rounded
  tile with the gold ₹ coin sits at the right end of the search row, so the wallet is one tap from
  the top of the app. It opens `FaazioRewards` through the parent stack
  (`navigation.getParent().navigate('FaazioRewards')`); the search pill keeps its full width
  behaviour (`flex: 1` in `searchRow`). Accessibility label "Faazio Coins", hint "Opens your Faazio
  Coins and rewards".
- **Coins promo banner pair** (`components/shared/CoinsPromoBanners`) renders once above the
  `dealsOfDay` ("Daily Essentials") section — and therefore above `nearbyOffers` too — and above
  Mart's "Daily essentials" rail and Pharma's "Health essentials" rail. It is a static, always-on
  promo (no network read): a deep-navy plate with gold coins, title + subline
  ("Earn Faazio Coins / Get food offers", "Win Streak / Get offers"), and both cards navigate to
  the `You` tab's streak page (`navigation.navigate('You')`).

## Data path

- `gateway.getHomeFeed()` → `GET /sdui/home` → Postgres `admins.sdui_layout_versions` + `catalog.products`,
  `directory.stores`. The gateway now **owns rail membership**: every product rail is re-filled from
  the shopper's district (`catalog.products` / `directory.menus` rows scoped by
  `district_scope`, approved only) filtered by explicit `taxonomy.categories` leaves —
  `dealsOfDay`/`martEssentials` = the `dailyEssentialsLeafIDs` set, `martDeals` = discounted rows,
  Discover chips map to leaves, `nearbyOffers` = the geo read. The seeded `md-*`/`gr-p*`/`tr-*`
  pins in the Mongo doc are **replaced, not appended**, so no demo id can render.
- Cache: `faazio:v1:gateway:sdui:{locale}:/home` (300 s). Save, publish and rollback delete the
  whole compiled-layout namespace (`sdui:screen:`, every vertical/screen/district) plus this feed
  subtree (`cache.SduiPrefix`) and the Home campaign keys, then purge the edge copy — the purge is
  deliberately not scoped to the edited district, because a district read falls back to the global
  (`PAN_INDIA`) projection.
- District scope: a section-plane read/write canonicalises the district to uppercase (`TRICHY`) at
  the boundary (`adminDistrict`, `layoutID`), and a blank scope is the global document — so the
  studio's `district: ''` saves as the global layout and resolves for every shopper, while
  `home:TRICHY` overrides it only in that district.
- Supporting: `getProductsByIds` (`POST /products/batch`), `getActiveDiscounts`
  (`GET /promo/active-discounts`), `fetchCategoryRail` (`GET /categories/rail` — active rows tagged
  `MAIN_APP_HEADER` in `taxonomy.category_headers` (`0115`), with the legacy `show_on_home_rail`
  column still honoured as a fallback; unbounded Mart + Pharma combined, any tree level; FOOD is
  not eligible). Nothing on the Home hub calls it as of now — Mart's `CategoryImageRail` and the
  startup warm-up do. The rail endpoint sits behind the same `auth.Require` middleware as the rest of
  the app, so an unauthenticated/expired session gets a `401 authentication required`, not an empty
  server list.
- Offline shell: `@data/home/sections` registry, used only when the gateway is disabled. The
  product rails no longer carry authored fallback arrays — `dealsOfDay` (`MART_DEALS`),
  `nearbyOffers` (`data/home/nearbyOffers`), Discover (`filterFeedPools`, and the chip row that used
  to come from `data/home/filterFeed`) and the `recentlyViewed*` rails render server rows or
  nothing. Online rails render server rows or an honest empty/error state.
- Dispatch: `HomeView` renders `feed` in the returned order and picks the widget from
  `section.kind`, falling back to `section.id` / `LEGACY_KIND` for pre-`kind` documents. Every
  authored field travels with the row — `title`, `subtitle`, `accent`, `seeAllLabel`/`seeAllRoute`,
  `preset`, `layout`, `fillMode`, `limit`, `sort`, `districtIds` — and the renderers draw exactly
  that copy: no component substitutes a default title ("Hot Brand Deals", "Daily Essentials",
  "Nearby Offers", "Men", …) or a "View all" CTA. The Discover chip row (`chips[]`:
  id/label/accent/productIds) is server data too; a dynamic rail whose join is empty drops out
  unless the section sets `hideWhenEmpty: false`.
- Loading: while the feed is in flight the list paints the section ids/order of the last compiled
  feed in `useBootCache`, so a cold start keeps the admin's order instead of a made-up skeleton.

## Success / error / empty

- **Success:** server section order and joined rows.
- **Loading:** honest "Loading your feed..." until the SDUI read answers.
- **Refreshing:** `refreshing` true drives the branded spinner; existing rows stay on screen. A
  failed pull keeps the rows, stops the spinner and flips `error` — it never blanks or fabricates.
- **Error/offline:** online error → retry; gateway disabled → static registry shell (product
  rails render no tiles).
- **Rail error:** the Home hub no longer mounts the header rail, so Home shows no rail state at
  all. Where the rail is still mounted (Mart's `CategoryImageRail` reads the same endpoint) a failed
  read renders no grid rather than fixture tiles; the failure is logged in dev with the error (e.g.
  `GatewayHttpError 401 unauthorized`).
- **Rail empty:** zero curated rows means the header rail is simply not rendered on Home; a
  superadmin deactivating every rail category leaves no blank band, because the slot is not reserved
  at all.
- **Empty:** a section with no rows is omitted or shows an honest empty note. An **auto-filled rail
  is not dayparted by the selling shops' hours**: it serves the rows it would show once the shops
  open, so a saved rail never empties at 21:00 and reappear at 09:00 — outside the window its cards
  carry the closed state below instead.
- **Closed shop (0155):** the gateway's store/venue rows carry `openTime`/`closeTime` (IST window),
  and every product row now mirrors its selling store's window too. The API client registers both in
  `state/storeHoursStore`; when a shop is outside its window its vendor card and every item card
  greys (`filter: [{grayscale: 1}]`), shows a **Closed** chip naming the window
  (`Closed · 09:00 – 21:00`), and every **Add** renders as a black, disabled pill — never hidden,
  including the Home/Mart rail and grid cards. Applies to Home, Mart, Food, Pharma, search,
  favourites and the product-detail footer. `CreateOrder` still enforces the window server-side
  (`409 store_closed`).
- **Item selling windows (0195):** a listing with its own IST windows carries
  `availabilitySlots`/`isAvailableNow`/`nextAvailableAt` from the gateway (dishes inherit the shop's
  window when the list is empty). When `isAvailableNow` is `false` the product-detail footer reads
  `Available Today, 4:00 PM` (or **Not available now**) with Add disabled, and the hero greys.
  `CreateOrder` refuses an out-of-window item with `409 item_unavailable`. The product card pill
  still keys on the shop window — the item flag is only wired on the PDP so far (see
  [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md)).

## Known gaps

- A publish reaches an app that is already on Home on its next read, not by push: the widget plane
  polls every 30 s (`REFRESH_MS` in `useSduiScreenLayout`), re-reads on focus/foreground, and a pull
  forces an ETag bypass — so the worst case is one poll interval, not a 300 s cache wait.
- Reads behind the same pull that are not SDUI (`useCategoryVendors`, `useCategoryTree`, vendor
  feeds) still re-read their own gateway cache (300 s) and can return identical rows — see
  [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md). No fixture substitution either way.

## Linked docs

- `docs/architecture/data-layer-sdui.md`
- `docs/architecture/monolith-breakdown.md` (recommendations/SDUI row)
- `data/DATA_CONTROL.md` (`@data/home`)
