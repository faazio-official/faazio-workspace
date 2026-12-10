# Food menu structure — seller portal to customer page, forensic trace

**Subject:** how a restaurant's menu is structured, organized and rendered on the Restaurant Details /
Profile page, and what exact controls the Food seller has to manage that structure.
**Method:** strict read-only trace of `client/web/platform`, `server/gateway` and `client/mobile`. Every
claim carries a `file:line` citation. No file was changed to produce it.
**Date:** 2026-12-10 · **Scope:** `/seller/menus` + Inventory (seller), `GET /stores/{id}/menu`
(gateway), `RestaurantProfileScreen.tsx` / `RestaurantMenuScreen.tsx` (customer).

**Limits, stated up front:** nothing was built or run; the database was not queried; migration files were
not opened. Table and column names are exactly as the gateway SQL writes them
(`server/gateway/internal/directory/repo.go`).

---

## Verdict up front

| # | Question | Answer |
|---|---|---|
| 1 | Can a Food seller create / rename / reorder / delete **menu sections**? | **No.** Sections are Super Admin `taxonomy.categories` rows. The seller can only *pick* one. |
| 2 | Can the seller reorder dishes inside a section? | **No.** No dish-level `sort_order` exists; order is server-computed. |
| 3 | Can the seller mark a dish **Recommended / Bestseller / Offer**? | **No flag exists.** "Recommended & Offers" is auto-computed from `mrp > price`. |
| 4 | How does the customer group the menu? | **By the dish's free-text `cuisine`** — *not* by the section/sub-category the seller chose. |
| 5 | Does the seller's section choice reach the customer? | **Not on the Restaurant pages.** `toSpecialDish` drops `sectionId/sectionName/subCategoryId/subCategoryName` entirely. |

The single biggest disconnect: **the seller files dishes into a taxonomy tree the customer profile never
reads.** The console groups by section → sub-category
(`client/web/platform/app/seller/menus/page.client.tsx:623-640`); the phone groups by cuisine
(`client/mobile/src/features/food/utils/menuSections.ts:11-33`).

---

# 1. Seller portal — what actually manages the menu structure

## 1.1 Page anatomy (`client/web/platform/app/seller/menus/page.client.tsx`)

| Element | Behaviour | Lines |
|---|---|---|
| `HubHeader` "Add dish" | opens the dish `Sheet` (or switches to the Add-ons tab) | `:681-692` |
| `PillTabs` Dishes / Add-ons & Customizations | two independent surfaces | `:695-702` |
| Search box | filters by dish name, **sub-category name, or section name** | `:706-715`, filter `:315-323` |
| Filters button → Status `Sheet` | ALL / DRAFT / PENDING_REVIEW / ACTIVE / DELISTED — **status only, never section** | `:716-727`, `:1264-1278` |
| Dish list | grouped **section → sub-category**, matching the taxonomy the seller picked | `:739-813`, grouping `:624-640` |
| Per-row `Toggle` | "available" — see 1.4 | `:789-799` |
| Per-row "Edit" | reopens the dish `Sheet` | `:800-806` |

## 1.2 Menu sections: the seller can only choose one

The section list is not seller-authored. It is read from the taxonomy:

- `useFoodTaxonomy()` takes `useCategoryTree("FOOD")` and defines **sections = active rows with no
  parent** and sub-categories = their active children — `:153-166`.
- The form's section `<select>` is filled from that list, with the hint "A section is a header only — the
  dish is placed in a sub-category below it" — `:982-1002`.
- The sub-category `<select>` is disabled until a section is picked (`:1005-1021`) and lists only
  `subCategoriesFor(sectionId)` = `bySection.get(sectionId)` (`:615`), i.e. that section's children.
- An empty section is called out instead of silently failing: "This section has no sub-categories yet — ask
  the superadmin to add one" — `:1028-1032`.
- Section/sub-category creation, naming, ordering and deletion live only at **`/admin/super/categories`** —
  the `sortOrder` field is `app/admin/super/categories/page.client.tsx:1630` (save at `:585`), inline
  child rows take their index as `sortOrder` (`:555`), and ordering is rendered by `sortOrder` (`:859`,
  `:878`). No seller-side section CRUD exists anywhere in the portal.

So a seller's "Biryani" or "Beverages" header only exists if a Super Admin created that FOOD category
first.

## 1.3 Assigning a dish to a section

Inside the dish `Sheet`:

1. **Menu section** `<select>` → writes `sectionId`, and **clears `subCategoryId`** plus all facet chips —
   `:986-989`.
2. **Sub-category** `<select>` (leaf only) → writes `subCategoryId`, resets facet chips — `:1009-1012`.
3. Facet chip groups reload per leaf: `useSubcategoryAttributes(form.subCategoryId)` `:293-296`, picker
   `:1035-1071`.
4. Save posts both ids: `sectionId: form.sectionId || undefined`, `subCategoryId` — `:485-486`; DTO
   `:464-466`.

Validation on save is strict about the leaf and silent about the section: "Pick a sub-category — a parent
category is a section header, not a dish target" (`:454-457`); there is **no** check that the section is
the leaf's real parent.

## 1.4 Every action available on an existing dish

| Action | Where | What it writes |
|---|---|---|
| **Toggle available** ("Available" / "Unavailable today") | row toggle `:791-799` → `toggleAvailability` `:586-593` | `setMenuStatus(venue, dish, next ? "ACTIVE" : "DELISTED")` `:588` — i.e. **delists**, it does not set `in_stock` |
| **Edit** | `:800-806` → `openEdit` `:402-415` | reopens the sheet prefilled (`toForm` `:132-150`), including facet chips and add-on ticks |
| **Save as Draft** (in sheet) | `:878-884` → `save("DRAFT")` | `upsertMenu` (creates as `DRAFT`), then no publish |
| **Publish Dish** (in sheet) | `:885-891` → `save("ACTIVE")` | `upsertMenu` + `setMenuStatus(..., "ACTIVE")` `:504-522` |
| **Delete dish** (in sheet, edit only) | `:869-877` → `removeDish` `:605-613` | `DELETE /seller/menus/{venue}/{dish}`, no confirmation dialog |
| **Add-ons checklist** (in sheet) | `:1172-1260` | diffed after save: link/unlink only the delta `:523-535` |
| **Create add-on inline** | `:1225-1259` → `createNewAddon` `:553-584` | `POST /seller/addons` then self-approve `:569-577` |

**Not on the row:** duplicate/copy, reorder (no drag handle anywhere), per-dish rating, a separate
unlist-vs-out-of-stock switch, bulk actions.

## 1.5 The second management surface — Inventory (where "out of stock" really lives)

`app/seller/inventory/page.client.tsx` routes a FOOD shop to `FoodInventoryView` (`:1-20`), which offers
two toggles per dish:

- **In stock / Out of stock** → `setMenuInStock`
  (`src/components/sellers/inventory/food-view.tsx:443-450`) — writes `directory.menus.in_stock`.
- **Listed / Delisted** → `setMenuStatus(..., v ? "ACTIVE" : "DELISTED")` (`:452-459`).

So the real in-stock flag is only editable from Inventory, while `/seller/menus` labels its own toggle
"Unavailable today" but writes `DELISTED`. Two controls, two columns, one ambiguous word.

## 1.6 The one dead end in this flow

The Food inventory banner says "Want to edit your dishes or prices? Edit now" and links to
`/seller/products` (`food-view.tsx:383-389`). A FOOD shop has no catalogue rows, so that page renders its
empty state (`app/seller/products/page.client.tsx:215-220` → "Add your first product" →
`/seller/products/new`), and `new/page.client.tsx:852-872` then bounces FOOD to `/seller/menus`. Three
taps to reach the editor, from a banner describing a screen that cannot show dishes.

---

# 2. Backend — schema, SQL and JSON

## 2.1 Routes

`GET /stores/{id}/menu` is canonical; **`/venues/{id}/menu` is an alias to the same handler** —
`server/gateway/internal/directory/handler.go:70-74`. The handler is cache-first (`cache.Menu(id)`, TTL
`cache.TTLStore`) and never pre-groups — `handler.go:274-291`.

## 2.2 `repo.Menu` — the exact query

`server/gateway/internal/directory/repo.go:289-313`:

- Selects dish fields plus **section and sub-category names resolved by join**:
  `left join taxonomy.categories sub on sub.id = m.sub_category_id`,
  `left join taxonomy.categories sec on sec.id = coalesce(m.section_id, sub.parent_id)` (`:307-308`).
- Aggregates facet option ids: `(select array_agg(a.option_id order by a.option_id) from
  directory.menu_item_attributes …)` (`:299-301`).
- Filters: `m.venue_id = $1 and m.status = 'ACTIVE'`, `st.app = 'FOOD'`, `st.is_live`,
  `st.approval_status = 'ACTIVE'` (`:309-312`).
- **`order by coalesce(sec.sort_order, 0) asc, coalesce(sub.sort_order, 0) asc, m.rating desc nulls last,
  m.name asc`** (`:313`).

There is **no `is_recommended`, no dish `sort_order`, and no `sold_out` column** in the read. The only
`sort_order` in the whole directory package is on `taxonomy.categories` (`:313`, and `:1364` for the seller
read); a search for `bestseller|isRecommended` across `server/gateway` returns one unrelated comment
(`internal/catalog/repo.go:527`).

Availability windows are evaluated per row at read time: `dishAvailability(openTime, closeTime, slotsRaw)`
(`:340`).

## 2.3 The JSON shape — a flat list, never grouped

`httpx.JSON(w, http.StatusOK, dishes)` (`handler.go:290`) where `dishes` is `[]contracts.MenuDish` —
`contracts/contracts.go:320-351`:

| JSON field | Meaning |
|---|---|
| `id`, `name`, `price`, `mrp?`, `isVeg?`, `cuisine?`, `rating?`, `image?`, `description?`, `emoji?`, `deliveryTime?` | dish card fields |
| `sectionId?`, `subCategoryId?`, **`sectionName?`**, **`subCategoryName?`**, `dietaryType?` | taxonomy placement, resolved server-side (`:332-338`) |
| `nameTa?`, `descTa?` | Tamil copy |
| `availabilitySlots`, `isAvailableNow`, `nextAvailableAt?` | IST windows evaluated at read (`:342-345`) |
| `attributeOptionIds?` | facet tags (`:346-348`) |
| `inStock` | the Inventory toggle (`:349-350`) |

**A flat array carrying `sectionId`/`sectionName` on each dish. The server does not pre-group.** The seller
console groups client-side by `sectionName → subCategoryName` (`menus/page.client.tsx:624-640`), using the
taxonomy names the seller read returns — `SellerMenu` carries `sectionName`/`subCategoryName`
(`directory/repo.go:1264-1266`), selected from the same join (`:1290-1304`) and ordered
`venue, sec.sort_order, sub.sort_order, m.name` (`:1364`).

## 2.4 Two integrity gaps in the write path

- `upsertMenu` validates the leaf (`TaxonomyLeafCategory`, `handler.go:1102-1114`) and store ownership
  (`:1122-1152`), but **never checks that `sectionId` is the leaf's parent**. The insert stores
  `section_id` verbatim (`repo.go:1460`, `$17`), and the read prefers it over the leaf's real parent
  (`coalesce(m.section_id, sub.parent_id)`). A client could file a dish under a section it does not belong
  to.
- The `subCategoryIDs` scope in `NewestDishes` (`repo.go:370`, `:393`) is **never used in production**: the
  only caller passes `nil` (`internal/sdui/service.go:1178`); the only non-nil caller is a dbcheck probe
  (`cmd/dbcheck/repo_probes.go:35`). So a "Today's Special" rail cannot be scoped to sections today.

---

# 3. Customer app rendering

## 3.1 The mapping that throws the taxonomy away

`features/food/hooks/useRestaurantMenu.ts:8-24` maps each `MenuDish` onto `SpecialDish` and copies only:
`id, name, nameTa, descTa, restaurant, restaurantId, price, mrp, image, isVeg, description, cuisine,
rating` + availability fields.

**It does not copy `sectionId`, `sectionName`, `subCategoryId`, `subCategoryName`, `dietaryType`,
`attributeOptionIds`, or `inStock`.** Confirmed by a repo-wide search: `sectionName`/`subCategoryName` never
appear under `client/mobile/src` in any food screen (the only hits are seller-onboarding shop categories).

Consequence: from the customer app's point of view the section tree does not exist. Whatever grouping it
shows is derived locally.

## 3.2 Grouping — by `cuisine`, not by section

`features/food/utils/menuSections.ts:11-33`:

- Iterates the flat menu and buckets on `(dish.cuisine ?? '').trim()` (`:17`).
- Sections appear in **first-seen order of the dish list** (`:22-27`), i.e. the server's `ORDER BY`, not the
  taxonomy order.
- Dishes with no cuisine are collected into a trailing **"Other dishes"** section instead of being dropped
  (`:14`, `:31`).
- The grouping key is **case-sensitive** (`byTitle.get(cuisine)` — no lowercasing), so `Biryani` and
  `biryani` from two dishes become two separate headings.
- There are **no collapsible sections** anywhere: every section renders all its dishes.

Both screens use it: profile `RestaurantProfileScreen.tsx:139` (`sections = getMenuSections(menu)`), full menu
`RestaurantMenuScreen.tsx:91` (`getMenuSections(filteredMenu)`).

## 3.3 What the profile actually renders, in order

`RestaurantProfileScreen.tsx`: header/cover `:270-320` → rating + review count `:322-337` → coupon banner or
`offerTag` `:339-357` → `VendorReviewsSection` `:359-364` → **Recommended & Offers rail** `:366-407` →
"Menu" title `:409-411` → **sticky bar** `:414-433` → **cuisine sections** `:435-494` → disclaimer + FSSAI +
address `:496-528` → menu disc `:530-550` → cart pill `:552-555`.

Each section header shows the title and the dish count (`:451-454`); every dish renders as a `MenuItemRow`
(`:465-472`).

## 3.4 "Recommended & Offers" — auto-computed, not seller-curated

- `offerDishes = getOfferDishes(menu)` (`:137`), and `getOfferDishes` is literally
  `dishes.filter(d => d.mrp !== undefined && d.mrp > d.price)` (`utils/menu.ts:12-17`).
- The rail hides when nothing is discounted (`:367`), shows struck MRP over price (`:397-401`), and "View all"
  opens `RestaurantOffers` with those same dishes (`:372`).
- **Nothing seller-controlled selects it.** There is no "recommend" flag in the form, the DTO
  (`src/lib/api/index.ts:4652-4692`), the request struct (`directory/handler.go:1027-1052`) or the read
  contract. The only lever a seller has is to raise MRP above the selling price.
- Dish `rating` is displayed (`MenuItemRow.tsx` renders none; `SearchDishCard.tsx:106-111` does) but is
  **not** used by the offers rail and has **no seller input field** — the DTO accepts `rating`, the form
  never sends it.

## 3.5 Sticky search, diet filter, menu disc — how they interact with sections

| Control | Behaviour | Lines |
|---|---|---|
| Profile sticky search | **Does not filter in place** — it opens the full menu screen, carrying the current diet filter | `RestaurantProfileScreen.tsx:194-196`, `:421-429` |
| Profile `DietToggle` | screen-local, seeded from the house filter once; **overrides it to "all" when a dish is focused** so the tapped dish is visible; never writes back | `:70-77`, `:430-432` |
| Filtering order | diet filter runs **before** grouping (`menu` → `sections`), so a section with no surviving dishes simply disappears | `:131-139` |
| Menu disc → `MenuJumpSheet` | section index built from the **same cuisine sections**, with its own search over dish name / Tamil name / description | `:530-550`, `:559-564`; sheet `components/MenuJumpSheet.tsx:35-45`, `:84-102` |
| Jump | `jumpToSection` scrolls to the y captured by that section's `onLayout`, offset by `listY` and the sticky bar height | `:200-209`, `:447-449`, `:417-419` |
| Full menu screen | has **no jump sheet**; instead an in-place search input filtering dish name / Tamil name / description / Tamil description only — **not cuisine, not section** | `RestaurantMenuScreen.tsx:79-89`, `:167-194` |
| Full menu `DietToggle` | screen-local, seeded from route params | `:46`, `:191-193` |

Note the sticky search placeholder says "Search in {restaurant}" but taps through to another screen; and the
search matches dish/description text, never cuisine or section names — so searching "Biryani" finds a dish only
if the word is in its name or description, not because its section is called Biryani.

## 3.6 Cache

`useRestaurantMenu` is a plain effect keyed on `restaurant.id`/`name` with no cache; the gateway caches the
menu JSON for `cache.TTLStore` and busts it on every menu write (`directory/handler.go:1185`, `:1263`, `:1296`).

---

# 4. Disconnects, ranked

| # | Disconnect | Evidence | Severity |
|---|---|---|---|
| **D1** | **Sections/sub-categories never reach the customer.** The seller files dishes into a taxonomy; the phone groups by free-text `cuisine`. A "Biryani" section is invisible unless every dish's Cuisine field says Biryani. | seller `menus/page.client.tsx:982-1033`, `:624-640` vs `useRestaurantMenu.ts:8-24` (fields dropped) + `menuSections.ts:17-27` | **P0** |
| **D2** | **Section order is discarded.** The server sorts by `sec.sort_order`/`sub.sort_order`; the app re-sorts by first-seen cuisine, so the admin's section order only survives *inside* one cuisine bucket. | `directory/repo.go:313` vs `menuSections.ts:22-27` | **P1** |
| **D3** | **No dish-level order.** There is no dish `sort_order`; within a bucket the order is rating desc then name asc, and the seller cannot change it. | `directory/repo.go:313`; no `sortOrder` in `MenuDto` (`src/lib/api/index.ts:4652-4692`) | **P1** |
| **D4** | **"Recommended & Offers" is a discount bucket, not a recommendation.** Only `mrp > price` qualifies; no recommended/bestseller flag exists in code. | `RestaurantProfileScreen.tsx:137`, `utils/menu.ts:12-17`; zero `isRecommended` in gateway/mobile | **P1** |
| **D5** | **Two different "availability" switches.** `/seller/menus` "Unavailable today" writes `DELISTED` (the dish vanishes from the read entirely); the real `in_stock` toggle lives on Inventory. | `menus/page.client.tsx:586-593` vs `inventory/food-view.tsx:443-450`; read requires `status='ACTIVE'` (`repo.go:309`) | **P1** |
| **D6** | **Cuisine is unstructured free text and the grouping is case-sensitive**, so `Biryani` / `biryani` / `Biryani ` create separate sections, and a blank cuisine lands under "Other dishes". | `menuSections.ts:14-27`; no validation on `cuisine` (`directory/handler.go:1076-1098`) | **P2** |
| **D7** | **`sectionId` is not validated against the leaf's parent** on the server, yet the read prefers it over the leaf's real parent. | `directory/handler.go:1102-1152` (leaf check only), `repo.go:1460`, `repo.go:308` | **P2** |
| **D8** | **Dish rating cannot be set by the seller** (no field in the sheet) although the API accepts it and every menu read sorts by it. | `menus/page.client.tsx` (no rating input) vs `MenuDto.rating` (`src/lib/api/index.ts:4675`) | **P2** |
| **D9** | **The section/sub-category scope parameter is dead in production** — `NewestDishes` always gets `nil`, so no rail can be scoped to a section. | `sdui/service.go:1178`; `repo.go:370`, `:393` | **P2** |
| **D10** | **Food inventory "Edit now" points at the catalogue Products page**, which is empty for a FOOD shop and bounces back to Menu. | `inventory/food-view.tsx:383-389` → `products/page.client.tsx:215-220` → `products/new/page.client.tsx:852-872` | **P2** |
| **D11** | **No "sold out" state on the profile row.** Delisted dishes are simply absent; in-stock dishes are absent too (`NewestDishes` filters `in_stock`), so a shopper never sees "currently unavailable" for them. | `repo.go:369-370`, `:391`; `MenuItemRow.tsx` has no sold-out branch | **P3** |

**One-line summary:** the seller is maintaining a *taxonomy* (section → sub-category) that only the seller
console and an unused "Today's Special" parameter consume; the customer profile is driven by two free-text
inputs (`cuisine`, and MRP vs price), so every structural thing the seller sets — section name, section order,
sub-category, "recommended" — has no effect on the Restaurant Details page.

---

## Source index

| Area | Files |
|---|---|
| Seller portal | `client/web/platform/app/seller/menus/page.client.tsx`, `app/seller/inventory/page.client.tsx`, `src/components/sellers/inventory/food-view.tsx`, `app/seller/products/page.client.tsx`, `app/seller/products/new/page.client.tsx`, `src/lib/api/index.ts` |
| Taxonomy admin | `client/web/platform/app/admin/super/categories/page.client.tsx` |
| Gateway | `server/gateway/internal/directory/handler.go`, `internal/directory/repo.go`, `internal/contracts/contracts.go`, `internal/sdui/service.go` |
| Customer | `client/mobile/src/features/food/hooks/useRestaurantMenu.ts`, `utils/menuSections.ts`, `utils/menu.ts`, `screens/RestaurantProfileScreen.tsx`, `screens/RestaurantMenuScreen.tsx`, `components/MenuItemRow.tsx`, `components/MenuJumpSheet.tsx`, `components/DietToggle.tsx`, `components/SearchDishCard.tsx` |
