# Customer discovery — domain index

**Status:** Shipped (Mart/Food/Pharma read from the gateway; authored data is offline-shell only)
**Routes:** `SubApp` (Mart/Pharma), `FoodApp` (`FoodStack`), `CategoryDrillIn`, `SubApp` vendor profile,
`ProductDetail`, `Search`, `DealsLanding`, `MedicalShopDetails`
**Trigger:** Home launcher, search, category rail, deal card, or deep link.

## Flows

| Flow | Doc |
|---|---|
| Store/category drill-in | [store-drillin.md](./store-drillin.md) |
| Food category rail + drill-in | [food-categories.md](./food-categories.md) |
| Product detail | [product-detail.md](./product-detail.md) |
| Product review | [product-review.md](./product-review.md) |
| Food search | [food-search.md](./food-search.md) |
| SDUI banner hero (Home / Mart / Food / Pharma) | [food-sdui-hero.md](./food-sdui-hero.md) |

## Sub-app surfaces

| Sub-app | Entry | Primary screens |
|---|---|---|
| Mart | Home → `SubApp` `FA_MART` | `FaMartScreen`, `CategoryDrillIn`, `SubApp` vendor profile, `ProductDetail`, `DealsLanding` |
| Food | Home → `FoodApp` (`FoodStack`) | `FoodHome`, `Search`, `RestaurantProfile`, `RestaurantOffers`, `RestaurantMenu` |
| Pharma | Home → `SubApp` `PHARMA` | `PharmaScreen`, `MedicalShopDetails`, `PrescriptionFlow`, `ProductDetail` |

All three sub-app headers (and the Home hub) end their search row with the shared
**`FaazioCoinButton`** — a navy token tile with the gold ₹ coin that opens `FaazioRewards`.

## State

- `useCartStore` — add-to-cart.
- **Home-feed Add opens the store:** on the Home hub, Mart home, Food home (Today's Special) and
  Pharma home, tapping a card's **Add** increments the line to **1** and then opens that item's own
  `SubApp` vendor profile / `RestaurantProfile` / `MedicalShopDetails`, resolved from the row's `storeId`
  (`MartDeal`/`MartEssential`/`PharmaPopularMedicine` now carry it). Rows without a store id stay a
  safe no-op. In Mart only, that store opens as the same in-wrapper `VendorProfileView` drill-in a
  vendor card opens (2026-12-02): `FaMartScreen`'s `openVendorProfile` hands the nearby-vendors entry
  from the feed to the wrapper's `onVendorPress` when the rail carries that store; a store outside
  the rail pushes `SubApp` vendor profile directly, with `warmVendor(storeId)` prefetching its store row and
  inventory first so the page does not open empty. Deals of the Day, Daily Essentials and Sponsored
  Showcase adds all take that path.
- `useFavoriteStore` — favourites.
- `useFoodFilterStore` — Food veg/non-veg filter.
- `useSearchStore` — recent searches.
- `useLocationStore` — nearby origin.

## Data path

- Categories: `fetchCategories` / `fetchCategoryRail` → `GET /categories`, `/categories/rail` →
  `taxonomy.categories` (+ the `MAIN_APP_HEADER` label in `taxonomy.category_headers`, `0115`) — both
  behind `auth.Require`. The Home/Mart header rail (`HeaderCategoryRail`
  → `usePagedRail`) never blanks silently: a failed read keeps the chips already loaded for the
  current app scope and, when it has none, shows a **Retry** chip (dev logs the error, e.g.
  `GatewayHttpError status: 401`). Rail chips and drill-in titles render through
  `src/lib/localizedText.ts`: a Tamil session shows `taxonomy.categories.name_ta` when the
  super admin translated the category and the English `name` otherwise; the chip's `searchQuery`
  (the vendor/FTS query) always stays English. A chip whose row is a standalone `MAIN_APP_HEADER`
  category (e.g. "Electronics") carries `treeApp = MAIN_APP_HEADER`: the drill-in walks that
  header's own sub-categories while the vendor body still searches the Mart pool. Header-only
  sub-categories are excluded from the rail (`0119` rule) and are reached only through the parent's
  drill-in.
- Stores: `getStores`, `getStoresNearby`, `getStore` → `directory.stores`. Mart home ends with a
  permanent **Nearby Shops (25 km)** footer rail (`useNearbyMartStores` → `getStoresNearby` with
  `app=MART&radius=25`, distances recomputed device-side, nearest first); it renders below every
  published SDUI section and hides itself with no fix, a failed read or no shop in range. Details:
  [store-drillin.md](./store-drillin.md) step 2a.
- Products: `searchProducts`, `getStoreProducts`, `getProductsByIds`, `getProduct` →
  `catalog.products` / `inventory.stock`. The category drill-in reads by taxonomy **id**, not by
  name: each stacked sub-category section calls `searchProducts(query, app, { subcategoryId: leafId })`
  → `GET /search?subcategory_id=<leaf id>`, which `BrowseByCategory` matches exactly
  (`p.taxonomy_category_id = $3`) and orders by `variant_order`, so a variant group's packs sit
  together. The panel's horizontal pill rail scrolls to a section by its measured offset. The cache
  key carries the node id (`ROUTE_PREFETCH_KEYS.categorySearch(brand, query, nodeId)`), so two leaves
  with the same name under different parents never share a warmed read.
- Product reviews: `getProduct` (reviews leg) → `GET /product/{id}/reviews`; write
  `submitProductReview` → `PUT /products/{id}/review` → `reviews.reviews` (delivered purchase only,
  latest wins).
- Food restaurants: `fetchStores('FOOD')` → `directory.stores` (FOOD shops, `is_live`-filtered) — the
  restaurant grid's only source since `0206` dropped `directory.dining_venues`, so the old
  `fetchVenues('FOOD')` leg and its client-side union are gone. The feed carries `instantDelivery` /
  `acceptsScheduledOrders` / `scheduleLeadTimeMinutes` /
  `scheduleSlots` (`0142`) for display; the Food home no longer has a **Pre-order** filter chip.
- Menus: `fetchMenu(storeId)` → `directory.menus` by `venue_id` (a `directory.stores` id).
- Mart, Food and Pharma use no `@data/*` substitution on a failed live read: empty/error is honest.
  Pharma's category grid shows a retryable error instead of authored rows; Food's restaurant grid,
  top-rated and specials rails are server-derived (no server snack/category feed exists yet, so
  those online rails are omitted rather than fixture-filled).

## Success / error / empty

- **Success:** server stores/products/menus render; prices match checkout.
- **Error:** empty surface + retry/report-issue affordance; no stale fixture rows anywhere online.
- **Empty:** honest "no stores/products" state for Mart, Food and Pharma.

## Known gaps

- Root `Search` accepts `subApp: 'FOOD'` but `SearchRouteScreen` only branches Mart/Pharma and falls
  back to the Home config. Food uses its own `FoodStack` search. See
  [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).
- Some `services/categoryVendors.ts` fixture helpers are unused by the live drill-in.

## Linked docs

- `docs/architecture/mobile-app.md`
- `docs/architecture/monolith-breakdown.md` (catalog/directory/search rows)
- `data/DATA_CONTROL.md`
