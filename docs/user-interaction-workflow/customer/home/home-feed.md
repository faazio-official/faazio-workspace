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
4. The gateway compiles the Mongo layout (`sdui_layouts`) and joins each section's `productIds` and
   `storeIds` through `contracts.ProductReader` / `contracts.StoreReader`.
5. The app maps each section to a `HomeRow` and renders the matching section component.
6. Section components may fire their own supporting reads (ads, discounts, ratings) and add to cart.
   **While such a read has no rows yet, the section renders a skeleton** (grey placeholder blocks at
   the real card size): the feed body via `features/home/components/HomeFeedSkeleton.tsx` (also used
   for the `feedLoading` row and the empty-feed loading state), the Deals-of-the-day rail, the Hot
   Brand Deals banner, and the Discover grid. No "Loading…" text or spinner is used on Home — the
   skeleton is the only loading affordance, and it collapses the instant rows arrive.
7. The header category rail (`HeaderCategoryRail` → `usePagedRail`) renders every curated Mart +
   Pharma chip (unbounded, any tree level, FOOD excluded) in a horizontal ScrollView. It pages in more
   chips as the strip nears its right edge **and** whenever a page does not fill the viewport width,
   so nothing past page 1 is stranded. Tapping a chip pushes `CategoryDrillIn` for that category's
   app; a child chip opens that node's subtree. A standalone `MAIN_APP_HEADER` chip (e.g.
   "Electronics") carries `treeApp: 'MAIN_APP_HEADER'`: the drill-in walks that header's own
   sub-categories while the vendor body searches the Mart pool. Header-only sub-categories are never
   chips themselves — they are reached through the parent's drill-in.
8. The Home header is a collapsing overlay: while the feed scrolls, the **Mart/Food/Pharma sector
   row, the search bar and the category rail stay pinned**; only the logo/location row and the
   notification bell on its right end (and the location nudge) above them slide up and fade out.
   The bell (`HomeTabScreen.tsx`) sits in the same row as the location, opens `Notifications`, and
   shows a red unread dot from `useNotificationsStore` (the unread count stays in the button's
   accessibility label), refreshed on every Home focus
   while signed in. The Mart/Food/Pharma **sector images** are shown
   only while the feed rests near the very top (visibility follows the real scroll offset, so
   scrolling part-way back up never re-shows them). Hide/show is a **latched, hysteretic toggle**:
   the images collapse once the feed passes a small scroll threshold and return only within a few px
   of the top, each animating once via `withTiming`, with a dead-band between the edges — so a
   slight or held scroll (micro-jitter) leaves them untouched and they never flicker. The labels and
   rail reclaim the space in the same beat, and the feed closes the same art height inside its own
   **content** (a top spacer in `HomeView`) so its first row always meets the header's bottom edge
   instead of leaving a blank band below the sector row. The feed's frame never moves: translating
   the scroll view under a resting finger changes the touch coordinate Android's `RecyclerView`
   reads from, which returns as a phantom `onScroll` delta and re-triggers the art latch.
   The Mart sub-app header pins its rail the same
   way. On the same gesture the floating **bottom nav slides down on scroll-down and back in on
   scroll-up** (`hooks/useAutoHideNavBar.ts`); the sub-app (Mart/Pharma/Food) navs do the same, and
   every nav re-shows on mount/focus/tab change.
9. The rail's slot is **not** reserved when the superadmin has curated zero chips: after the first
   fetch settles with no chips, `HeaderCategoryRail` renders nothing and reports
   `onAvailabilityChange(false)`, so the Home header (and the Mart sub-app header) closes the rail
   band instead of leaving a blank strip. During the first fetch the slot is reserved to avoid a
   layout jump when chips arrive.
10. Pull-to-refresh (`AppRefreshControl`) on the body re-fetches the feed and bumps the shared
   `refreshStore` `home` counter, which also re-fetches the sibling header category rail
   (`HeaderCategoryRail` → `usePagedRail`). It only counts as a pull when the finger touched down
   with the feed already at the top (`usePullToRefreshGate`): a fling back to the top stops cleanly
   without a spinner. Stale rows stay visible while the spinner runs; a failed
   rail fetch keeps the already-loaded chips (only an `app` scope change clears them) and logs the
   failure in dev.
11. If the rail has never loaded and the fetch fails, `HeaderCategoryRail` renders a single **Retry**
    chip (instead of a silent blank strip) that re-runs `usePagedRail().refresh`; the rail slot stays
    reserved while the retry affordance is shown.

## State

- `useLocationStore` — nearby origin for geo rails.
- Home product cards in the 3-up grids mount the shared `AddToCartControl`. Card body order:
  the pack size/unit sits on the left directly below the image, the **Add** pill on the right,
  the price row below those two, and the product name last.
- Every Home item card — 3-up grids, horizontal rails, the Hot Brand Deals ad cards
  (`AdProductCard`) and the sponsored rail alike — mounts the card-level **Add** control (white
  fill, Faazio Blue border and label, then the `− qty +` stepper). The card body stays unit →
  **Add** on one line, price, then name. Paid cards keep their **AD** pill.
- Tapping **Add** increments the line to **1** and, in the same tap, **opens that item's own store
  page** (`HomeTabScreen.handleAddOpenStore`): the restaurant profile for FOOD (resolved from the
  product's `storeId`), the medical-shop page for PHARMA, and the vendor page for MART. Rows with
  no `storeId` (authored copy) stay a safe no-op. The card tap still opens Product detail.
- Home grids (Men/Women/Kids, Hair & Skin Care, Discover) render as a compact **3-column** layout
  with square images; every Home section uses two-line product names (`nameLines={2}`) and hides
  the card rating (`showRating={false}`).
- `useRefreshStore` — cross-component pull signal (`home` counter) shared by the feed and the
  header rail, which are siblings in the collapsing header.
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
- **Coins promo banner pair** (`components/shared/CoinsPromoBanners`) renders once above the
  `dealsOfDay` ("Daily Essentials") section — and therefore above `nearbyOffers` too — and above
  Mart's "Daily essentials" rail and Pharma's "Health essentials" rail. It is a static, always-on
  promo (no network read): a deep-navy plate with gold coins, title + subline
  ("Earn Faazio Coins / Get food offers", "Win Streak / Get offers"), and both cards navigate to
  the `You` tab's streak page (`navigation.navigate('You')`).

## Data path

- `gateway.getHomeFeed()` → `GET /sdui/home` → Mongo `sdui_layouts` + Postgres `catalog.products`,
  `directory.stores`.
- Cache: `faazio:v1:gateway:sdui:{locale}:/home` (300 s), purged on SDUI publish.
- Supporting: `getProductsByIds` (`POST /products/batch`), `getActiveDiscounts`
  (`GET /promo/active-discounts`), `fetchCategoryRail` (`GET /categories/rail` — active rows tagged
  `MAIN_APP_HEADER` in `taxonomy.category_headers` (`0115`), with the legacy `show_on_home_rail`
  column still honoured as a fallback; unbounded Mart + Pharma combined, any tree level; FOOD is
  not eligible). The rail endpoint sits behind the same `auth.Require` middleware as the rest of the
  app, so an unauthenticated/expired session gets a `401 authentication required` (surfaced by the
  Retry chip), not an empty server list.
- Offline shell: `@data/home/sections` registry + section fixtures, used only when the gateway is
  disabled. Online rails render server rows or an honest empty/error state.

## Success / error / empty

- **Success:** server section order and joined rows.
- **Loading:** honest "Loading your feed..." until the SDUI read answers.
- **Refreshing:** `refreshing` true drives the branded spinner; existing rows stay on screen. A
  failed pull keeps the rows, stops the spinner and flips `error` — it never blanks or fabricates.
- **Error/offline:** online error → retry; gateway disabled → static registry + fixtures.
- **Rail error:** the header rail never silently blanks. On failure it keeps the chips already
  loaded for the current scope (the shared `home` pull does not clear them) and, when it has no
  chips, renders a Retry chip. The failure is logged in dev with the error (e.g.
  `GatewayHttpError 401 unauthorized`).
- **Rail empty:** zero curated chips (superadmin deactivated every rail category) collapse the rail
  slot entirely — the header shrinks and no blank band/margin is left. Only a failed fetch keeps the
  slot (Retry chip).
- **Empty:** a section with no rows is omitted or shows an honest empty note.
- **Closed shop (0155):** the gateway's store/venue rows carry `openTime`/`closeTime` (IST window).
  The API client registers them in `state/storeHoursStore`; when a shop is outside its window its
  vendor card and every item card greys (`filter: [{grayscale: 1}]`), shows a **Closed** chip and a
  `Closed · 09:00 – 21:00` note, and the add control is hidden. `CreateOrder` still enforces the
  window server-side (`409 store_closed`).

## Known gaps

- A pull re-reads the same 300 s Valkey-cached SDUI doc, so it can return identical content until
  the key lapses — see [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md). No fixture substitution.

## Linked docs

- `docs/architecture/data-layer-sdui.md`
- `docs/architecture/monolith-breakdown.md` (recommendations/SDUI row)
- `data/DATA_CONTROL.md` (`@data/home`)
