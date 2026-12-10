# `dining_venues` vs `/venues` — Forensic Trace

> **Status: the recommendation below is implemented.** Migration `0206` drops
> `directory.dining_venues`, deletes the menu rows whose `venue_id` has no store row, rebuilds
> `directory.vendors` over `directory.stores`, and removes the `/venues` list/detail endpoints and the
> store→venue mirror. Every restaurant is a live, approved FOOD `directory.stores` row, read through
> `GET /stores?app=FOOD` / `GET /store/{id}` with its menu at `GET /stores/{id}/menu`
> (`/venues/{id}/menu` is kept as an alias). The trace is kept as the dated snapshot it is: the
> `file:line` citations describe the tree as it was before `0206`.
>
> Read-only trace of `directory.dining_venues` and every `/venues` endpoint across
> `client/mobile` and `server/gateway`. No files were modified to produce it: every claim
> below is a `file:line` citation.
>
> Authority for the domain rules: `docs/architecture/db-schema.md` §12.4,
> `docs/architecture/data-layer-sdui.md`, `docs/architecture/mobile-app.md`,
> `docs/architecture/monolith-breakdown.md`.

---

## 1. What `directory.dining_venues` actually is (delivery restaurants vs dine-in)

**It is not a dine-in / table-booking feature. It is a second, older restaurant table that
today only holds a shadow copy of FOOD `directory.stores` rows.**

- The table was born as an identity stub:
  `create table directory.dining_venues (id text primary key, name text not null)` —
  `server/supabase/migrations/0001_mvp_schemas.sql:55-59`, with the honest comment
  "Identity-only dining venues (feature mocks). Full venue-data migration is a separate task."
- It was then padded with restaurant display columns (app, rating, cover_image, address,
  phone, hours, categories) — `server/supabase/migrations/0013_menus_venues.sql:10-17`.
- It carries **no booking surface at all**: no reservation table, no time slots, no table
  counts, no `/book-table` endpoint. Stated in `docs/architecture/db-schema.md:1329-1331`
  ("restaurant identity only — it has no booking/reservation fields, time slots, or table
  counts; Food fulfillment is DELIVERY or PICKUP only") and
  `docs/architecture/mobile-app.md:1979-1983` ("**No dining/table-booking feature exists** …
  the Food workflow is discover → menu → cart → checkout, with only two fulfillment modes").
- A repo-wide search for `reservation|book a table|table booking|dine-in|dineIn|tableBooking`
  inside `client/mobile/src` returns **zero matches**, and
  `checkout.orders.fulfillment_mode` is `DELIVERY | PICKUP` only
  (`docs/architecture/monolith-breakdown.md:119-122`).

### How the two tables relate today

`directory.dining_venues` now mirrors `directory.stores` by shared id:

- `0205_dining_venues_governance.sql:22-24` adds `is_live` + `approval_status`, and `:48-52`
  backfills them from "the FOOD store that shares a venue's id".
- The gateway keeps the mirror on every write:
  `server/gateway/internal/directory/repo.go:618-674` (`syncFoodVenue` / `foodVenueUpsert`,
  one FOOD store → one venue row), called from live-toggle `repo.go:963-968`, cover
  `repo.go:1071-1076`, and seller edit `repo.go:1285-1290`; account approval does the same in
  `server/gateway/internal/sellers/repo.go:1341-1345`.
- The venue endpoints are `GET /venues`, `GET /venues/{id}`, `GET /venues/{id}/menu` —
  `server/gateway/internal/directory/handler.go:69-72`.

### Every difference between a `Venue` and a FOOD `Store`

| Capability | `directory.stores` (app='FOOD') | `directory.dining_venues` |
|---|---|---|
| Seller owner (`seller_id`), fee, category binding, payout identity | Yes — `contracts.go:252-303` store row, `sellers.repo` governance | **None.** No seller_id at all ("dining_venues carries no seller_id of its own", `server/gateway/internal/sellers/deletion.go:110-111`) |
| Review count | `ReviewsCount` — `contracts.go:260` | **Absent**; app hardcodes `ratingCount: 0` — `client/mobile/src/features/food/services/restaurantFeedService.ts:85`, so the profile says "No reviews yet" (`RestaurantProfileScreen.tsx:329-334`) |
| Coordinates / distance | `latitude, longitude, distanceKm` (`contracts.go:293-295`), filled for `/stores/nearby` (`repo.go:722-724`) | Columns exist in SQL and in the struct (`contracts.go:369-371`) but **neither `venueListSelect` (`repo.go:513-520`) nor `venueSelect` (`repo.go:567-573`) selects them**, and `DistanceKm` is never assigned — so the phone always receives 0. Effect: no km on the card (`RestaurantCard.tsx:90`), and the "Nearest" sort puts every venue at the top (`RestaurantGrid.tsx:79`) |
| ETA / description / emoji / offer tag / veg flag / FSSAI | `DeliveryTime, Desc, Emoji, OfferTag, IsVeg, FSSAINumber` — `contracts.go:261-276` | **Absent** from the venue contract entirely |
| Cover photo, rating, categories, hours, Tamil name | Yes | Yes (`contracts.go:362-368`) — same fields, mirrored |
| Manual close / rush mode, photo gallery, state code | Yes (`0199_store_manual_status.sql:8-11`, `0129_merge_seller_leads.sql:99-101`) | **Absent** |
| PII handling | address/phone redacted for anonymous reads (`handler.go:224-228`) | Same redaction (`handler.go:339-341`), plus `applyCustomerVenueView` forces "Faazio store" when visibility is off (`repo.go:758-768`) |
| Can it take an order? | Yes | **No.** Checkout only builds a payout identity from `left join directory.stores st on st.id = m.venue_id`; a pure dining venue leaves `StoreID` nil and "fails the 'no vendor store' check in CreateOrder" (`server/gateway/internal/checkout/repo.go:1221-1225`, `:1264-1268`), which throws `checkout: product %q has no vendor store` (`server/gateway/internal/checkout/service.go:501-503`) |

The one thing a venue can do that a store cannot: **exist with no seller at all** — the seeded
`tr-1…tr-3` restaurants (`server/supabase/seed/0001_seed.sql:85-88`; the generator
deliberately skips any venue whose id is also a store id,
`server/supabase/seed/generate.mjs:303-308`) and the `venue-food-lab` demo venue with 15
dishes and no store row
(`server/supabase/migrations/0146_food_demo_venue.sql:8-9`, `:16-24`). Those are
customer-visible, browsable… and unbillable.

---

## 2. Exact customer journey for venues in the FOOD app

### Entry

Main Home → the Food sector tile launches the FOOD sub-app
(`client/mobile/src/features/home/sections/ExploreSectorsSection.tsx:69`;
`seeAll.ts:36` maps `food` → `subApp 'FOOD'`), which opens `FoodStack`
(`client/mobile/src/navigation/FoodStack.tsx:24-29`: `FoodHome`, `Search`,
`RestaurantProfile`, `RestaurantOffers`, `RestaurantMenu`, `FoodCategoryDrillIn`).

### Food Home, top to bottom

`client/mobile/src/features/food/screens/FoodHomeScreen.tsx`:

1. `FoodHeader` with "Search dishes or restaurants…" (`:238-245`, `FoodHeader.tsx:82-91`).
2. SDUI hero band (`:248-264`) — a hero widget pointing at a venue id resolves through
   `gateway.getVenue` (`client/mobile/src/components/sdui/SduiHeroBand.tsx:86-87`) and opens
   the profile via `openVenue` (`FoodHomeScreen.tsx:119-124`, `:263`).
3. `FoodDietBar` — All / Veg / Non-Veg (`:266-267`).
4. Cuisine pills rail from the district's ACTIVE dishes (`:268-269`).
5. `FoodCategoryRail` (`:272-274`).
6. "Today's Special Near You" dish carousel (`:275-316`).
7. "What's on your mind?" grid (`:317-322`).
8. **"Restaurants" grid** as the scroll body (`:400-412`, header `RestaurantGrid.tsx:104`).

**Where venues appear: only in that single "Restaurants" grid.** There is no Delivery/Dining
toggle, no separate "dine-in" tab, no badge marking a card as a venue.
`fetchRestaurantFeed` merges both sources into one list
(`restaurantFeedService.ts:269-283`) and `FoodHomeScreen` renders it as one grid (`:375`,
`:401-411`).

### Card

`RestaurantCard.tsx:45-105`: square cover left, name, cuisine, rating badge or a "New" chip
when rating is 0, distance only when > 0, one-line address, greyscale + "Closed" badge
outside the IST window (`:64-68`, `:106-109`). For a venue the rating badge is usually
replaced by "New" (ratingCount 0, `restaurantFeedService.ts:85`) and the distance line never
renders (distance 0).

### Search / sort inside the grid

`RestaurantGrid.tsx:66-83`, sort chip `:100-128`: filters on name and cuisine; sorts by
nearest / rating / price. Price sorts on `priceForTwo`, which is 0 for venues *and* stores
(`restaurantFeedService.ts:87`, `:120`), so that sort is a no-op for both.

### Tap → profile

`FoodHomeScreen.tsx:100-104` — `navigation.navigate('RestaurantProfile', { restaurant,
focusDish })`, identical for a store and a venue; the restaurant object carries only `id`, so
nothing downstream knows which table it came from.

`RestaurantProfileScreen` sections
(`client/mobile/src/features/food/screens/RestaurantProfileScreen.tsx`):

- cover + name + verified tick + cuisine + "neighborhood • N km away" (`:305-317`)
- rating/reviews highlight block (`:322-337`)
- live coupon banner or decorative `offerTag` (`:339-357`)
- `VendorReviewsSection` with a rate CTA (`:359-364`)
- "Recommended & Offers" MRP-struck dish rail + "View all" (`:366-407`)
- "Menu" title (`:409-411`)
- sticky "Search in <restaurant>" bar + diet toggle (`:414-433`)
- menu grouped by cuisine section with `MenuItemRow` add/stepper (`:443-476`)
- sticky restaurant-scoped cart pill once this restaurant has lines (`:552-554`)

The seller address/FSSAI footer is filled by a second `gateway.getStore(restaurant.id)` call
that silently fails for a venue-only row and leaves the footer blank (`:86-100`).

### Menu

`useRestaurantMenu` calls `gateway.fetchMenu(restaurant.id)`
(`client/mobile/src/features/food/hooks/useRestaurantMenu.ts:44-68`), i.e.
`GET /venues/{id}/menu`, which reads `directory.menus` by `venue_id` and serves a venue with
no store row unchanged (`server/gateway/internal/directory/repo.go:286-313`).

### Into the cart → checkout

Add → local cart store scoped to `restaurant.id` (`RestaurantProfileScreen.tsx:105-111`,
`:467-470`); the cart pill navigates to the root `Cart` with `restaurantId` +
`restaurantName` (`:177-181`). `CartView` runs `BAG` → auth gate → `FULFILLMENT`
(`CartView.tsx:1141`, `:953`) → `FulfillmentChoiceScreen` with **delivery address vs pickup
point only, nothing pre-selected, no table/reservation branch**
(`client/mobile/src/features/cart/FulfillmentChoiceScreen.tsx:12-18`, `:71`) → `PAYMENT` →
`PaymentOptionsScreen` (UPI/COD, `CartView.tsx:1245-1248`) → `PAYMENT_STATUS` / `RECEIPT`.

So the *visual* journey is complete for a venue. **The order is not**: checkout resolves the
line's store from `directory.menus ⋈ directory.stores` and a pure dining venue has none, so
`CreateOrder` fails with "no vendor store" (`checkout/repo.go:1264-1268`,
`checkout/service.go:501-503`). A venue-only restaurant is a dead-end storefront.

---

## 3. Why both tables exist today, and what unioning buys

**Why they exist: history, not design.** `directory.stores` is the seller-owned shop (all
three verticals); `directory.dining_venues` predates it as a FOOD "restaurant" identity
(`0001:55-59`), was padded into a restaurant profile (`0013:10-17`), and only in `0205` was
made a governed mirror of the FOOD store (`0205:22-24`, `:48-52`). The two reads stay
separate because `GET /stores?app=FOOD` returns shops and `GET /venues?app=FOOD` returns
dining rooms — `restaurantFeedService.ts:240-261` fires both in parallel, `:269-283` appends
stores first then venues "de-duplicated by id and ordered by rating, then name", and `:302`
reports `vendorsAuthoritative` only if **both** legs answered.

What that produces:

- **No duplicate cards for a mirrored shop** — a synced FOOD store and its venue row share the
  id, so the `seen` set (`:271-281`) drops the second copy and the richer store projection
  wins.
- **Duplicate cards as soon as the ids diverge** — a venue row written before its shop is
  mirrored (or a shop whose venue sync failed) enters the grid twice: once with a
  rating/distance/review count from `/stores`, once with rating 0 / distance 0 / "New" from
  `/venues`. Same restaurant, two cards, different sort positions.
- **Same tap, different data.** Tapping a store card or a venue card both land on
  `RestaurantProfile` (`FoodHomeScreen.tsx:100-104`), but the profile behind a venue is thinner
  (no km, no review count, no FSSAI/address footer) and its dishes cannot be ordered (§1
  table).
- **No split menus.** Menus are shared: `directory.menus.venue_id` is deliberately not FK'd so
  a menu resolves to either table (`0013_menus_venues.sql:5-8`), and `GET /venues/{id}/menu`
  serves both (`repo.go:286-313`). But the *dish* feeds do split: "Today's Special" is
  `catalog.products` joined by store, and the category drill-in resolves a restaurant only
  through `gateway.getStore(storeId)` (`FoodCategoryDrillInScreen.tsx:178-185`) — a venue-only
  restaurant is unreachable from those dish surfaces.
- **Cost of the split:** two cache namespaces with a forced full purge on every FOOD shop write
  (`handler.go:851-857`, called at `:723-725`, `:903`, `:1033-1035`), two governance code
  paths (`repo.go:618-674` plus `sellers/repo.go:1341-1345`), two error codes for one grid
  (`restaurantFeedService.ts:302-306`), and dual-write drift as the only failure mode.

---

## 4. Recommendation: consolidate into `directory.stores`, retire `dining_venues`

`directory.dining_venues` provides **no unique customer feature** that
`directory.stores (app='FOOD')` cannot handle:

- Its column set is a **strict subset** of the store projection — it has no field a store lacks
  (`contracts.go:353-381` vs `:252-303`).
- It has no booking/reservation semantics (docs above), so nothing dine-in would be lost.
- It cannot complete an order at all (`checkout/repo.go:1264-1268`), so its only distinct
  capability — a seller-less restaurant profile with a menu — is a storefront that dead-ends at
  payment. Keeping it in the customer feed is worse than not having it.
- Every FOOD shop already exists in both tables with the same id, so `stores` already carries
  the full restaurant data.

The only thing to decide is the handful of venue-only rows (`tr-1…tr-3` seed and
`venue-food-lab` demo). Either give each a real demo FOOD store (or a real seller shop) so it
becomes orderable, or demote them to `DRAFT`/delete them so they stop being advertised.

Then:

1. Point `restaurantFeedService` at `/stores?app=FOOD` only, keeping the existing
   `storeToRestaurant` mapping (`:110-138`) and dropping the venue leg and the `seen` de-dup
   (`:269-283`).
2. Keep the `/venues` handlers as thin aliases over the store repo for one release (so
   installed apps do not break), then remove `handler.go:69-70`, `repo.go:513-616` and
   `syncFoodVenue`/`foodVenueUpsert` (`repo.go:618-674`), plus the venue-cache purge
   (`handler.go:851-857`).
3. `directory.menus` needs no schema change — `venue_id` is already a vendor id with no FK
   (`0013:5-8`), and checkout already resolves it through `stores`
   (`checkout/repo.go:1235-1240`).
4. Retarget the `mostRatedVenues` SDUI section to store ids or retire it; today it is
   scheduled for a store join it cannot satisfy with venue ids
   (`server/gateway/internal/sdui/service.go:121-129`,
   `docs/architecture/data-layer-sdui.md:237-241`).

**Net:** one table, one projection, one cache namespace, one governance path, and no more
"restaurant you can browse but can't order from".

---

## Source index

| Area | File |
|---|---|
| Schema | `server/supabase/migrations/0001_mvp_schemas.sql`, `0013_menus_venues.sql`, `0146_food_demo_venue.sql`, `0155_store_active_hours.sql`, `0205_dining_venues_governance.sql` |
| Seed | `server/supabase/seed/0001_seed.sql`, `server/supabase/seed/generate.mjs` |
| Gateway | `server/gateway/internal/directory/handler.go`, `server/gateway/internal/directory/repo.go`, `server/gateway/internal/contracts/contracts.go`, `server/gateway/internal/sellers/repo.go`, `server/gateway/internal/sellers/deletion.go`, `server/gateway/internal/sdui/service.go`, `server/gateway/internal/checkout/repo.go`, `server/gateway/internal/checkout/service.go` |
| Mobile | `client/mobile/src/features/food/services/restaurantFeedService.ts`, `client/mobile/src/features/food/hooks/useRestaurantMenu.ts`, `client/mobile/src/features/food/screens/FoodHomeScreen.tsx`, `client/mobile/src/features/food/screens/RestaurantProfileScreen.tsx`, `client/mobile/src/features/food/components/RestaurantCard.tsx`, `client/mobile/src/features/food/components/RestaurantGrid.tsx`, `client/mobile/src/features/food/utils/dietFilter.ts`, `client/mobile/src/features/cart/CartView.tsx`, `client/mobile/src/features/cart/FulfillmentChoiceScreen.tsx`, `client/mobile/src/services/api/GatewayClient.ts`, `client/mobile/src/components/sdui/SduiHeroBand.tsx`, `client/mobile/src/navigation/FoodStack.tsx` |
| Docs | `docs/architecture/db-schema.md` §12.4, `docs/architecture/data-layer-sdui.md`, `docs/architecture/mobile-app.md`, `docs/architecture/monolith-breakdown.md`, `docs/architecture/mvp-backend.md` |
