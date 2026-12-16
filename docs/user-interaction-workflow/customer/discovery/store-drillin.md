# Store / category drill-in

**App / route:** customer · `SubApp` (Mart/Pharma, `initialVendorStoreId` opens the vendor profile),
`FoodApp`, `CategoryDrillIn` (`features/catalog/CategoryDrillInScreen.tsx`)
**Status:** Shipped (server feeds; authored data is offline-shell only)
**Trigger:** Tapping a sub-app, category, store card, deal, or search result.

## Steps

1. Home launches `SubApp` (`FA_MART`/`PHARMA`) or `FoodApp` (`FoodStack`).
2. The surface loads its feed:
   - Mart: `getMartFeed` (`GET /sdui/mart`) for the published sections, plus the permanent
     **Nearby Shops** footer rail from `useNearbyMartStores` →
     `getStoresNearby(origin, {app:'MART', radiusKm:25, limit:10})`.
   - Food: `getFoodFeed` (`GET /sdui/food`) + `fetchStores('FOOD')` — the
     restaurant grid is the district's FOOD stores (the `/venues` leg went with
     `directory.dining_venues`, `0206`). The `FOOD_HERO` ad
   banner renders directly below the search-only `FoodHeader` (paid fill only — no house fallback
   when empty), then the centred **All / Veg / Non-Veg** pills row (`FoodDietBar`, with the green/red
   veg marks — moved out of the header on 2026-12-01), followed by the FOOD taxonomy root rail
   (`FoodCategoryRail`); there is no
   Top Rated rail. The header is **search only** (no district label) and that search is a live
   input: typing filters both the **Restaurants** grid (name/cuisine/address) and the
   **Today's Special Near You** dish rail (name/restaurant/cuisine/description, English and Tamil),
   with an **✕** to clear; the dish rail hides when nothing matches, and there is no separate search
   bar under the "Restaurants" title. Food chips open `FoodCategoryDrillIn`, not the
   Mart/Pharma `CategoryDrillIn` (see [`food-categories.md`](./food-categories.md)).
   - Pharma: `fetchPharmaSections` (`GET /sdui/pharma`) + `fetchStores('PHARMA')`.
2a. Mart home's permanent **Nearby Shops** rail (2026-12-15): below every published SDUI
   section — in the empty-document and failed-feed states too, since it is the feed
   `FlatList`'s footer — the screen lists the live Mart shops nearest-first within 25 km
   straight-line of the shopper's live origin (`useNearbyMartStores`). The headline carries no
   radius number and is translated in all five app languages (English "Nearby Shops", Tamil,
   Kannada, Hindi, Malayalam in `lib/i18n`). One read per fix
   (`GET /stores/nearby?app=MART&radius=25&limit=10`); `nearbyMartRows` then recomputes each
   shop's distance from the current fix device-side, drops rows past 25 km and re-sorts, so the
   distance badge moves as the shopper walks without refetching. A tap is the same
   `handleVendorPress` a published vendor rail uses: the real store id opens the vendor profile
   and its real products. The rail stays hidden with no location fix, a failed read, or no Mart
   store inside 25 km — no fixture substitute.

3. Mart/Pharma category tap → `CategoryDrillIn`; the hook `useCategoryVendors` groups server search
   results by `storeId` (`GET /search?q=&app=` + `GET /stores?app=`). Both reads carry the shopper's
   district when known (`?district=`, 0188), so a drill-in never lists another district's stores. Food category chips use the
   separate `FoodCategoryDrillIn` (leaf chips + dish FTS results).
4. Store tap → the one vendor profile: `SubApp` with `initialVendorStoreId`, which renders the
   in-wrapper `VendorProfileView` (`FaMartScreen.openVendorProfile(storeId)` uses the same view, so
   the chrome/cart scope follow). There is no second vendor page — the old pushed the `SubApp` vendor profile
   screen was removed (2026-12-02) because it duplicated the profile.
   Back from the drill-in returns to the feed (or the search results it was opened over).
   Store rating renders through `formatRating(store.rating)` (1 dp) — the gateway already rounds the
   value; no raw float is printed. The Mart in-wrapper drill-in (`VendorProfileView`) renders the same
   profile. **Neither surface carries an ad band** since `STORE_TOP` was removed (2026-11-29).
   The `RestaurantProfileScreen` highlights row now shows **rating + review count only** — the
   price-for-two tile (`₹{priceForTwo}` / "approx. for two") was removed (2026-11-30).
   The the `SubApp` vendor profile search page, `DealsLanding` `martEssentials` grid, vendor drill-in **All
   Products** grid, and Mart homepage rails (Deals of the Day, Daily Essentials, Sponsored Showcase)
   use the 4-up Mart grid (`MART_GRID_COLUMNS` / `MART_GRID_CARD_WIDTH`).
4a. Customer-facing store identity is server-controlled (migration `0169`): when a Super Admin turns
   a store's **Customer visibility** off in the seller ledger, every list card and detail read above
   returns **"Faazio store"** as the store/restaurant name and omits the registered address; the
   Food/Venue feed (`GET /stores`, `GET /venues`) and `getStore` all apply the same rule. The app
   renders the server value as-is — it never re-substitutes the real name from a local fixture.

4b. Menu (restaurant profile): the horizontal category chip rail is gone. The page lists the menu as
   cuisine sections — title, dish count, then that section's dish rows — and a black **Menu** disc
   pinned bottom-right above the cart pill opens `MenuJumpSheet`: header X, a search box over the
   menu, and one row per visible section. Tapping a row closes the sheet and scrolls the page to that
   section. The top bar carries only the back button (the header search icon was removed 2026-12-01).
   The **Search in {restaurant name}** box and the **All / Veg / Non-Veg** pills sit below the **Menu**
   title, the pills under the box. That bar is sticky: once the page scrolls past it, it pins directly
   beneath the back bar — the store card, offers and store info scroll away underneath — and scrolling
   back to the top returns it to its in-page position (2026-12-01). A `MenuJumpSheet` tap scrolls each
   section title just clear of the pinned bar. A **FOOD** card tapped on the Home feed opens this page
   directly (no Product detail, no Food home) with `focusDish`, and the menu scrolls to that dish once
   its row lays out — matched by dish id first, then dish name, since the Home row is a catalog product
   id. The focus request seeds the diet pills to **All** so the dish is on screen; without a store id
   or a readable store row the tap falls back to Product detail.
   `RestaurantMenu` (the full-menu page) renders the same sections under a sticky bar — the
   **Search in {restaurant name}** box plus the **All / Veg / Non-Veg** pills — that pins to the top
   while the restaurant name and dishes scroll beneath it; its header carries only the back button.
   Sections come from `getMenuSections` (`features/food/utils/menuSections.ts`) — empty-cuisine dishes
   appear in a trailing **Other dishes** section. The sections are the *filtered* list, so the sheet
   only offers sections that still have dishes.
4c. Restaurant profile footer (2026-12-01): below the menu the page ends with a **Disclaimer** block
   — "Restaurant decides all menu and pricing details", "Nutritional info (if any) is approximate and
   can vary", "Some assets are AI-generated to improve clarity" — then the seller's **FSSAI Licence
   No** (beside the drawn `FssaiMark` — the label's official orange/blue/green/brown mark, not a
   grey word mark) and its registered pickup address under the restaurant name. Both come
   from the seller's own store record (`GET /store/{id}` → `stores.fssai_number`, `stores.address`);
   the list projection still nulls the address as PII, so the profile reads the single-store record.
   A seller with no licence or address on file renders the block without those lines (no placeholder
   text).
4d. Medical-shop footer: the details page ends with a Pharma-specific disclaimer (availability and
   pricing are set by the medical store; prescription medicines require a valid prescription; product
   copy is not medical advice), then the store's **Drug License No** when supplied and its registered
   name/address. The drug-licence number is returned by the public `GET /store/{id}` and `GET /stores`
   projections only for PHARMA stores; if none is on file, no licence line is shown.
5. Mart vendor search mirrors the restaurant menu search: the drill-in's header search icon and the
   "Search in {vendor name}" box under **All Products** are buttons (not inline inputs) that push
   the `SubApp` vendor profile with `autoFocusSearch: true`, so a dedicated store-search page opens with the
   field autofocused and the vendor's products filtered live (`matchesQuery`). `VendorDetailScreen`
   focuses through a ref after the transition (Android ignores `autoFocus` here). The same
   store-name placeholder is used on the dedicated the `SubApp` vendor profile page.
5. Product tap → `ProductDetail`.
6. Pull-to-refresh is available on the drill-in body (`AppRefreshControl`): one pull re-runs both
   `useCategoryTree` (taxonomy/chips) and `useCategoryVendors` (store-grouped body). A pull only
   counts when the drag began at the top (`usePullToRefreshGate`). Category chips
   are not server-cached, so they update instantly. Stale rows stay visible while the spinner runs.

## State

- `useLocationStore` — nearby distance.
- `useCartStore` — add-to-cart.
- `useFavoriteStore` — favourites.
- `useFoodFilterStore` — Food diet filter.

## Data path

- `gateway.fetchCategories(app?, parentId?)` → `GET /categories` → `taxonomy.categories`.
- `gateway.getStores(app?)` / `getStoresNearby(origin)` → `GET /stores`, `/stores/nearby` →
  `directory.stores`. The Mart nearby rail reads `/stores/nearby` with `app=MART&radius=25`
  (Valkey tile key, 120 s fresh + 300 s stale-while-revalidate) and shows the device-recomputed
  distance, not the cached `distanceKm`.
- `gateway.searchProducts(query, app?)` → `GET /search` → `catalog.products` FTS. Only `status =
  'ACTIVE'` (and non-deleted) rows surface, so a seller listing still in `PENDING_REVIEW` never
  reaches the drill-in before an admin approves it.
- `gateway.getStore(id)` → `GET /store/{id}` → `directory.stores`.
- `gateway.getStoreProducts(storeId)` → `GET /stores/{id}/products` → `catalog.products` +
  `inventory.stock`.
- ~~Store page paid band~~ — **removed 2026-11-29** (`0152`). `VendorDetailScreen`,
  `VendorProfileView`, `MedicalShopDetailsScreen` and `RestaurantProfileScreen` no longer mount a hero
  band; no `STORE_TOP` read happens, and `0153` removed `GET /ads/hero` entirely. Historical
  `ads.campaigns` rows keep `status = 'REJECTED'`; the columns (`category`, `store_id`, `sort_order`)
  are dead — `db-schema.md` §12.14a.
- `gateway.fetchStores('FOOD')` → `GET /stores?app=FOOD` → `directory.stores` (FOOD shops,
  `is_live`-filtered) — the Food grid's only vendor source (`0206` dropped the venue table).
- `gateway.fetchMenu(storeId)` → `GET /stores/{id}/menu` (`/venues/{id}/menu` is kept as an alias) →
  `directory.menus`, keyed by the store id in `venue_id`.
- Food home banner: `gateway.getSduiLayout('food','home',district)` → `GET /sdui/layout` →
  `admins.sdui_layout_versions` (`HERO_PROMO_BANNER`); no renderable hero renders nothing
  (the retired `foodHero` section is gone since `0231`).
- ~~Category banner~~ (`CATEGORY_TOP`) — **removed 2026-11-29** (`0152`) from `CategoryDrillInPanel` and
  the gateway allow-list; the drill-in body starts directly with the sub-category sections. All four
  remaining banners are super-admin authored in the App layout page (`/admin/super/sdui` → **Hero
  banner**), not seller-bought.
- Cache: catalog/store-products/geo keys per `monolith-breakdown.md`.
- No local fallback in `useCategoryVendors`: a failed or empty server read leaves the drill-in empty
  and offers "Report issue".

## Success / error / empty

- **Success:** server stores/products render; prices match checkout.
- **Refreshing:** `refreshing` from both drill-in hooks drives the branded spinner; a failed pull
  keeps the current rows and only sets `failed` (a category/query change still clears, so another
  category's vendors are never shown under the new chip).
- **Error:** empty surface + report-issue affordance; no stale fixture grouping.
- **Empty:** honest "no stores/products" state.

## Known gaps

- A pull re-reads the upstream 300 s cache for the server-backed lists (feed/taxonomy), so it can
  return identical content until the key lapses — see [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).
- `services/categoryVendors.ts` still exports unused fixture-backed `getVendorsForApp` /
  `getVendorsWithProducts` / `getVendorProducts`. The live drill-in (`useCategoryVendors`) uses the
  gateway directly and does not call these helpers or the `matchesQuery` / `isDiscounted` predicates
  (those are used by `VendorDetailScreen`, `MedicalShopDetailsScreen`, and `DealsLandingScreen`).

## Linked docs

- [`food-categories.md`](./food-categories.md)
- `docs/architecture/mobile-app.md`
- `docs/architecture/monolith-breakdown.md` (catalog/directory rows)
- `docs/architecture/caching-cloudflare-valkey.md`

## Store sections, dish variants & modifiers (0234)

- A FOOD restaurant's sections come from the seller's `store_menu_sections` (`storeSectionName` on the
  dish wins over the taxonomy heading in `getMenuSections`).
- Tapping **Add** on a dish that has variant groups (Half / Full) or modifier groups (paid extras)
  opens the **dish options sheet** (`DishOptionsSheet`): single-choice variant, bounded multi-choice
  modifiers, required groups block confirm, each option shows its `+₹` delta and the button totals
  base + deltas. Confirming adds the line with the chosen options as its add-on summary and price
  delta, in both the restaurant profile/menu and the quick-add overlay (which reads
  `GET /stores/{id}/menu/{dishId}/options`).
