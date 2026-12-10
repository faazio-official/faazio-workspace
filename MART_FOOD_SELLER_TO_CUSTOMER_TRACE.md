# Mart & Food — seller item creation to customer card, end-to-end forensic trace

**Method:** strict read-only trace of `client/web/platform`, `server/gateway` and `client/mobile`.
Every claim below carries a `file:line` citation. No file was changed to produce it.
**Date:** 2026-12-10 · **Scope:** Mart product creation (seller portal → gateway → customer app)
and Food dish creation (seller portal → gateway → customer app), then an honest audit of what the
customer actually gets for options/customizations.

**Limits, stated up front:** the database was not queried. Table and column names are exactly as the
gateway SQL writes them (`internal/*/repo.go`), not as migrations define them — the migration files
were not opened for this trace. Nothing was built or run.

---

## Verdict up front

| # | Finding | Layer | Verdict |
|---|---|---|---|
| V1 | Mart listing is **never self-published**: created as `PENDING_REVIEW`, only an admin can set `ACTIVE` | seller portal + SQL | Working as designed |
| V2 | Food dish **is** self-published by the seller; no admin approval | seller portal + SQL | Working, intentionally asymmetric |
| V3 | Mart product options (packs/variants) are **fully wired** end to end | all three layers | Working |
| V4 | Food add-ons are **fully wired** end to end (sheet → cart → checkout) | all three layers | Working |
| V5 | Food facet attributes (patty, spice, cheese…) are **written and returned but never read by the phone** | customer app | **Dead end** (F1) |
| V6 | No dish card anywhere announces that a dish is customizable | customer app | **Missing** (F2) |
| V7 | Mart has **no SKU, barcode, batch, expiry or stock-count surface** | seller portal | **Missing** (F5, F6) |

---

# 1. Mart — seller item creation

## 1.1 Exact click path

| Step | Where |
|---|---|
| Seller → **Products**, "+ Add" | `client/web/platform/app/seller/products/page.client.tsx:129-131` |
| Empty state, "Add your first product" | same file `:216-218` |
| Per-card "Add another size" → `/seller/products/new?variantOf=<id>` | `:372-374` |
| A **FOOD** shop never sees this form — it is redirected to the menu builder | `app/seller/products/new/page.client.tsx:852-872` (🍽️ empty state + "Open Menu") |
| Form is one page, three numbered sections (no wizard gate) | `page.client.tsx:30-31`, pill row `:469-491` |

The three sections are `sec-category`, `sec-basics`, `sec-pricing` (`:30-31`), each rendering its own
`missing[]` list so the badge, the section footer and the submit button always agree (`:329-366`).

## 1.2 Every field the Mart seller touches

| UI element | Behaviour | Lines |
|---|---|---|
| Store card | only rendered when `liveStores.length !== 1`; the sheet lists live stores only; picking a non-live store blocks section 1 | `:299`, `:506-520`, `:734-765` |
| Sub-category card → searchable sheet | **leaf only**. When the shop is bound to a root, leaves are filtered to `parentId === store.sellerCategoryId`; the gateway refuses the rest with 403 | `:295-317`, `:521-531`, `:767-808` |
| Product name | required, ≥ 3 characters | `:544-550`; gate `:343` |
| Tamil name + `TamilSuggestions` chips | live English→Tamil transliteration fills until the seller edits the box | `:169-175`, `:553-573`, limit `:183` |
| Description (+ Tamil description) | ≥ 6 chars English; Tamil limits 4000 | `:574-595`, `:344` |
| Photo (`ImageUploader`) | **required** (blocks section 2); sends an `r2:` key, a raw `data:` URL is rejected | `:596-608`, `:345`; reject at `src/lib/api/index.ts:1162-1166` |
| "Prescription required" toggle | PHARMA sector only | `:609-614` |
| **Packs & prices** (`PackRows`) | row 1 is the listing; rows 2+ become **one variant group** → "Choose an option" in the app. Per row: qty, unit (chips limited to the leaf's `allowedUnits`), selling price, MRP, In-stock toggle | `:188-189`, `:238-290`, `:632-641`, `:404-438` |
| MRP strike preview | "Shoppers see ₹X struck through, ₹Y and N% OFF" | `:648-653` |
| GST rate | **read-only**, from the leaf (`selectedLeaf.gstRatePct ?? 5`), labelled "Not selectable — the category leaf sets it" | `:244`, `:654-664` |
| `DeductionsCard` | customer price, taxable value, product GST, platform fee %, GST on the fee, TCS 1 %, TDS 0.1 %, net payout | `:319-327`, `:665-677`, `:899-944` |
| `AvailabilitySlotsEditor` | item's own IST windows; empty inherits the store hours | `:190-191`, `:680-689` |
| Multi-pack explainer card | static copy | `:691-698` |

**Not in the form at all:** SKU, barcode, batch number, expiry date, and a numeric stock quantity.
Stock is only a boolean per pack row, and `inventory.stock` is inserted with `available = true`
(`server/gateway/internal/catalog/repo.go:1753-1757`); the ETA is hard-coded to `30` minutes by the
portal (`src/lib/api/index.ts:1229`). This is a verified absence, not an assumption: no
`batchNo` / `expiry` / `barcode` / `SKU` occurrence exists under `client/web/platform/app/` (the only
"expiry" hits are session-expiry strings in the auth routes), even though the API accepts them
(`catalog/handler.go:1109-1114`).

## 1.3 Validation and submit

- `missing[]` is recomputed on every render; the section badge, the inline list and the footer count all
  read the same array (`:329-366`).
- Submitting with gaps opens the error state, smooth-scrolls to the first failing section and toasts its
  first reason (`:372-384`).
- The footer says "Nothing is saved until you submit" and "N required fields left" (`:709-731`).
- Client checks mirror server rules: duplicate pack label (`:266-290`), MRP ≥ price (`:356-359`), and an
  MRP for every pack (`:359`).
- The submit payload always ends with `status: "PENDING_REVIEW"` (`:447`).

## 1.4 API → database

| Hop | Evidence |
|---|---|
| `createProduct()` → `POST /seller/products`, money in **rupees** | `src/lib/api/index.ts:1152-1220` (body `:1174-1219`) |
| `options[]` is sent only when 2+ rows exist | `:1204-1218` |
| Created status adopted from the server, defaulting to `PENDING_REVIEW` | `:1222` |
| Per-option stock + ETA written for every created option | `:1225-1230` |
| Route registration | `server/gateway/internal/catalog/handler.go:61` |
| Handler validation: price ≤ 1e7, `mrp ≥ price`, pack type/unit lock, variant label ≤ 60, Tamil-only Tamil fields, tenant scope, image-key registry check | `handler.go:850-958` |
| `repo.CreateProduct` | `server/gateway/internal/catalog/repo.go:1561` |
| Store must be **owned by the caller and live**; admins scoped by district | `:1590-1612` |
| A FOOD store is refused: `ErrFoodStoreUsesMenu` → 409 `food_shop_uses_menu` | `:1617-1619`; handler `:993-997` |
| One row per pack, shared `variant_group_id`, labels unique per group | `:1664-1678`, `:1680-1727` |
| **Write 1:** `insert into catalog.products (…) values (…, 'PENDING_REVIEW'::product_status, …)` — every row in one transaction | `:1731-1752` |
| **Write 2:** `insert into inventory.stock (product_id, available, price_paisa, eta, is_prescription) values ($1, true, $2, '', $3)` | `:1753-1759` |
| `?variantOf=` adopts a pre-group base row into the group | `:1764-1772` |

## 1.5 The approval gate

- The portal says it outright: "the listing goes to **PENDING_REVIEW** — an admin approves it before
  shoppers see it" (`app/seller/products/new/page.client.tsx:701-706`).
- A seller may only set `DRAFT | PENDING_REVIEW | DELISTED`; **`ACTIVE` is admin-only**
  (`catalog/handler.go:1445-1449` vs admin `:1436-1443`).
- The admin transition writes the **whole variant group** and stamps `approved_at`
  (`catalog/repo.go:1155-1176`, notably `:1171`); a reason is stored only for blocking states
  (`:1169`).
- Admin surface: `/admin/super/products` opens `ProductReviewDialog`
  (`app/admin/super/products/page.client.tsx:48`, `:1156`; dialog
  `src/components/admin/ProductReviewDialog.tsx:60`, loading through `GET /seller/products/{id}` at
  `:91-138`, decision gate at `:155-172`).
- Notifications: supers are notified on create (`catalog/handler.go:1010`), the seller on the moderation
  decision (`:1323-1358`, deep link `/seller/products/{id}/edit`).

## 1.6 Where the Mart item lands in the customer app

Every shopper read filters `p.status='ACTIVE' and d.is_live and d.approval_status='ACTIVE'`: detail
`catalog/repo.go:106-107`, nearby `:172-175`, batch `:223-224`, newest `:319-321`, search `:409-419`,
category `:457-458` and `:495-497`, store page `:354-367`. `Variants` is populated **only on the
detail read** (`:120-124`).

| Surface | Renderer | Data |
|---|---|---|
| Mart Home rails (`productRail`, `geoRail`, `audienceGrid`, `chipGrid`, `storeRail`) | `client/mobile/src/features/ecommerce/FaMartScreen.tsx:269-342`; feed from one `GET /sdui/mart` (`services/martService.ts:123-145`) | rails arrive pre-joined; `dealFromProduct` maps id/store/brand/size/price/originalPrice/badge/rating/image/`hasVariants` (`martService.ts:64-83`) |
| Rail card anatomy | `components/mart-home/MartDealCard.tsx:59-75` → `components/shared/ProductCardBase.tsx` | pack pill (`:90-92`, `:193-197`), struck MRP over price (`:228-232`), **"Add ⌃"** when `product.variants?.length \|\| product.hasVariants` (`:213`, `:298-315`), closed/item-window badges (`:150-161`), image fallback to a package tile (`:74-79`, `:133-143`) |
| Category drill-in | `components/catalog/…` → `features/catalog/components/StoreProductSection.tsx:58-62` → `components/shared/SearchProductRowCard.tsx` | pack pill, "Add ⌃", closed Add |
| Store products page | `components/vendor/VendorProfileView.tsx:100-113` (grid) and `:215-233` (offers rail) using `cards/MartProductCard.tsx` | same anatomy |
| Search | `features/search/configs/martSearchConfig.tsx` → `components/SearchMartProductCard.tsx:22-48` → `SearchProductRowCard` | facets are free-text `attributes` only (`martSearchConfig.tsx:28-42`), schema `:64-67` |
| Product detail | `features/product/CommonProductDetailView.tsx:449-450`, chips `:534-556`; a chip navigates to the sibling product (`onSelectVariant` `:542`, wired at `ProductDetailScreen.tsx:196`) | |
| Pack/variant sheet | `services/quickAdd.ts:131-156` → `components/shared/VariantPickerSheet.tsx` "Choose an option" (`:70`), confirm adds one line per SKU (`:168-186`) | |
| Cart | one line per chosen pack, scope passed at `quickAdd.ts:64-80` | |

---

# 2. Food — seller dish creation

## 2.1 Exact click path

`/seller/menus` → `HubHeader` "Add dish" (`app/seller/menus/page.client.tsx:681-692`); tabs
"Dishes" / "Add-ons & Customizations" (`:695-702`); status filter sheet (`:1264-1278`). The editor is a
`Sheet` titled "Add dish" whose footer holds Delete / **Save as Draft** / **Publish Dish**
(`:863-894`, `:878-891`).

## 2.2 Every field in the dish sheet

| Element | Behaviour | Lines |
|---|---|---|
| Photo dropzone | one file, JPG/PNG/WebP/AVIF ≤ 8 MB, `assertUploadableImage` first | `:417-429`, `:896-945` |
| `SquareImageCropModal` | **locked 1:1 crop before anything is kept**; the upload is deferred until save, so an abandoned form leaves no orphan asset | `:426-441`, `:1280-1284` |
| Dish name | required | `:947-952`; gate `:450-453` |
| Tamil name + suggestions | live transliteration until the seller types their own | `:277-284`, `:954-972` |
| Description | optional | `:974-979` |
| **Menu section** (parent) → **Sub-category** (leaf) | two `<select>`s; the leaf select is disabled until a section is picked; changing either resets the facet chips; hint: "A section is a header only" | `:982-1033` |
| Facet chips ("Dish details & filter tags") | groups from the superadmin definition for the picked leaf; `single_select` = pick one, otherwise any; optional; name-based auto-tagging with "Auto-detected — tap to adjust"; a removed chip is suppressed until re-picked | `:291-306`, `:193-262`, `:1035-1071`, `:353-389` |
| Cuisine | free text + `datalist` of 9 suggestions | `:80-90`, `:1073-1088` |
| Dietary VEG / NON-VEG / EGG | three buttons | `:74-78`, `:1090-1110` |
| Price (₹) / MRP (₹, optional) | MRP must be ≥ price | `:1112-1134`, `:463-468` |
| Tamil description | collapsible, "Leave blank to show the English copy" | `:1136-1158` |
| IST availability slots | item windows, inherit shop hours when empty | `:1160-1170` |
| **Add-ons (optional)** | collapsible checklist grouped by `groupName`, each row a tick; plus an inline "Create a new add-on" (name, price, group) | `:1172-1260` |

## 2.3 Save Draft vs Publish — the semantics differ from Mart

- `upsertMenu` always writes the row as **`DRAFT`** (`directory/repo.go:1463`); `intent === "ACTIVE"`
  then fires a **second** call, `setMenuStatus(... 'ACTIVE')` (`page.client.tsx:504-522`).
- Save as Draft → stays `DRAFT`; toast "saved as draft" (`:536-542`).
- Publish → if the shop is not live/approved the gateway answers 409 `store_not_live`, and the portal
  keeps the dish as a draft while telling the seller why (`:509-521`; gateway `directory/handler.go:1251-1255`).
- Add-on links are diffed after save: link/unlink only the delta, then refresh (`:523-535`).
- A newly created add-on is **auto-approved by the seller** immediately (`:569-577` →
  `POST /seller/addons/{id}/approve`), which the gateway allows on the seller's own venue
  (`server/gateway/internal/catalog/addons.go:664-690`).

## 2.4 API → database

| Hop | Evidence |
|---|---|
| `POST /seller/menus` (create) / `PUT /seller/menus/{venue}/{dish}` (edit) | `src/lib/api/index.ts:4740-4749` |
| Photo uploaded first; only `r2:<key>` travels | `:4709-4714` |
| `PUT /seller/menus/{venue}/{dish}/status` | `:4801-4825` (optimistic write + rollback `:4812-4823`) |
| `POST /seller/addons`, approve, delist, link/unlink | `:4901-4911`, `:4943-4945`, `:4938-4940`, `:4959-4967` |
| Routes | `server/gateway/internal/directory/handler.go:88-92` |
| Handler validation: name + price ≥ 0, MRP ≥ price, Tamil-only, dietary enum, **`subCategoryId` required**, leaf check, slot normalisation, seller must own the venue | `handler.go:1080-1138` |
| Dish id is **derived**, never typed (`slugDishID(name)` + 6-hex hash) | `handler.go:1139-1143`, `:1192-1216` |
| `repo.UpsertMenu`, ownership re-checked in SQL | `repo.go:1414-1429` |
| **Write 1:** `insert into directory.menus (…) select … status 'DRAFT' … where (select count(*) from leaf) = 1` — the `leaf` CTE requires an **active FOOD category that has a parent**, so a section header can never receive a dish | `:1454-1468` |
| `on conflict (venue_id, dish_id) do update` — **status untouched**, so an edit never resets review state | `:1469-1476` |
| **Write 2:** `delete from directory.menu_item_attributes …` then `insert … select $1,$2,unnest($3)`; every option must belong to the dish's own sub-category | `:1502-1508`, `:1545-1573` |
| **Write 3 (status):** `update directory.menus set status=…, approved_at = case when $4='ACTIVE' then now() end`, and, only for `ACTIVE`, `exists(… st.is_live and st.approval_status='ACTIVE')` | `repo.go:1620-1639` |
| Publish refusal mapped to `ErrMenuNotPublishable` | `:1648-1661`; handler 409 `:1251-1255` |
| Add-on writes (`directory.addons`, DRAFT → PENDING_REVIEW → ACTIVE) | `catalog/addons.go:539-589`, `:643-690`, `:786-804` |

**Status ladder:** a seller may set `ACTIVE | DRAFT | PENDING_REVIEW | DELISTED` on their own dish —
deliberately **no super-admin approval** (`directory/handler.go:1348-1367`; the comment at `:1352`
reads "This deliberately differs from catalog.products, where a new listing queues for review").
Admins keep `ACTIVE/REJECTED/DELISTED` (`:1353-1359`).

## 2.5 Where the Food dish lands in the customer app

`repo.Menu` — `where m.status='ACTIVE' and st.app='FOOD' and st.is_live and st.approval_status='ACTIVE'`,
with `attributeOptionIds` aggregated from `directory.menu_item_attributes` (`directory/repo.go:289-313`,
aggregate `:299-301`).

| Surface | Renderer | Notes |
|---|---|---|
| Food Home "Today's Special" rail | `features/food/screens/FoodHomeScreen.tsx:162-180` → `requestQuickAdd`; rows built at `services/restaurantFeedService.ts:52-69` and `:111-120` | rail rows come from `/sdui/food` (`DishCard`) |
| Restaurant Profile menu list | `RestaurantProfileScreen.tsx:465-472` → `components/MenuItemRow.tsx` | |
| Full menu page | `RestaurantMenuScreen.tsx:203-216` → `MenuItemRow`; search `:79-89`; diet toggle `:74-77` | |
| Category drill-in | `FoodCategoryDrillInScreen.tsx:211-216` → `SearchDishCard` | |
| Search | `FoodSearchScreen` → `components/SearchDishCard.tsx:57-70` | |
| Offers page | `RestaurantOffersScreen.tsx:122-128` (`oldPrice` only here) | |
| Cart | `state/cartStore.ts:29-34` (`addonIds` / `addonPrice` / `addonSummary`), write `:183-206` | |
| Add-ons sheet | `RestaurantMenuScreen.tsx:102-148` + `components/AddonPickerSheet.tsx:76-149`; shared path `services/quickAdd.ts:148-156` | |

`SpecialDish` is assembled by `toSpecialDish` (`features/food/hooks/useRestaurantMenu.ts:8-24`): id,
name, nameTa, descTa, restaurant, restaurantId, price, mrp, image, isVeg, description, cuisine, rating
plus availability fields. **It drops `attributeOptionIds`.**

---

# 3. Honest audit — Mart options vs Food add-ons vs Food facets

| Layer | Mart product options (variants) | Food add-ons / customizations | Food facet attributes (patty, spice…) |
|---|---|---|---|
| **Seller portal UI** | **Working:** `PackRows` multi-pack with per-pack price/MRP/unit/In-stock (`products/new/page.client.tsx:632-641`), unit chips from the leaf (`:247-260`), duplicate-label guard (`:266-290`) | **Working:** inline checklist per dish plus create/approve/delist add-ons (`menus/page.client.tsx:1172-1260`, `:553-603`, add-ons tab `:816-860`) | **Working but seller-only:** chips per leaf group, auto-tag, suppression (`:193-262`, `:1035-1071`, `:353-389`) |
| **Gateway / schema** | **Working:** `variant_group_id`, `variant_label`, `variant_order`, unique label enforced in SQL (`catalog/repo.go:1675-1727`); list rows expose only `has_variants` (`:59`, `:88`), the payload only on detail (`:120-124`) | **Working, thinner:** an add-on is `{venueId, name, groupName, price, isVeg, Tamil copy}` only — **no required, no min/max, no single-vs-multi select** (`catalog/addons.go:539-548`) | **Working:** `taxonomy.attribute_options` + `directory.menu_item_attributes`, scoped to the dish's sub-category (`directory/repo.go:1545-1573`), returned by `GET /stores/{id}/menu` (`:299-301`) |
| **Customer app UI** | **Fully wired:** "Add ⌃" caret on list cards, "Choose an option" sheet with per-SKU steppers, multi-SKU in one pass, one cart line per pack | **Fully wired, but only after the tap:** the sheet opens by *fetching* add-ons on Add; nothing on the card announces it | **Not implemented at all** — see F1 |

Verdicts:

- **Mart options: fully working, end to end** (portal → `catalog.products` group → sheet → cart), with
  the caveat that list reads carry only a boolean.
- **Food add-ons: fully working, end to end** (sheet → cart line → checkout re-price), but semantically
  flat: `groupName` is a label, not a rule group.
- **Food customizations/portion/spice facets: DB and seller UI exist, the customer app ignores them.**

---

# 4. Every element of the Food item card, and what is behind it

`components/MenuItemRow.tsx` (used by the profile page and the full menu) renders exactly: veg mark
(`:60-63`), name (`:64-65`), restaurant line when present (`:66-68`), description (`:69-71`), struck
MRP + price (`:72-77`), a window pill from the server's `nextAvailableAt` (`:78-82`), the image with
grayscale when the shop is closed (`:84-89`), and the Add/stepper (`:90-103`).
`components/SearchDishCard.tsx` adds a rating chip (`:106-111`) and "By {restaurant}" (`:101-103`).

| Element | Status |
|---|---|
| Veg mark | Real (`dish.isVeg`, defaulted `true` at `hooks/useRestaurantMenu.ts:19`) |
| Rating chip | Real when the row carries one; **absent on `MenuItemRow`** (it never renders a rating) |
| Review count | **Never rendered** on any dish card |
| Prep / delivery time | **Not rendered** — the pill is a *window* pill, not a prep time (`MenuItemRow.tsx:78-82`) |
| "Customizable" / "Add-ons available" badge | **Does not exist**; the string does not occur anywhere under `client/mobile/src` |
| Add → extras sheet | Real, but discovered only on tap (add-ons are fetched per dish: `RestaurantMenuScreen.tsx:109`, `RestaurantProfileScreen.tsx:222`) |
| Facet chips (patty, cheese, spice) | **Nothing renders them** (F1) |
| Portion / size choice on a dish | **Absent** — `directory.menus` has no variant group; only Mart has options |
| Image fallback | Real (`components/RemoteImage.tsx`) at `:84-89` |
| Out-of-stock badge | **N/A** — the read already excludes out-of-stock dishes (`directory/repo.go:369-370` comment) |

---

# 5. Findings, ranked

1. **F1 — Food dish facet attributes are dead in the customer app.** The seller writes them
   (`directory/repo.go:1545-1573`), the gateway returns them (`contracts/contracts.go:346-348`), and the
   phone never reads them: `attributeOptionIds` has **zero occurrences** under `client/mobile/src`,
   `toSpecialDish` drops them (`hooks/useRestaurantMenu.ts:8-24`), and the rail contract `DishCard` has
   no such field at all (`contracts/contracts.go:612-633`). No customer filter can be built on
   patty/spice today.
2. **F2 — No "customizable" affordance on Food cards.** A shopper cannot tell which dish has add-ons
   without tapping Add; both `MenuItemRow` and `SearchDishCard` keep it invisible.
3. **F3 — `RestaurantMenuScreen`'s offline fallback loses the cart scope.** The success path passes
   `{app:'FOOD', storeId}` (`:111-114`); the `catch` calls
   `addToCart(dish.id, dish.dishName, dish.price, 'dining', restaurant.id)` with no scope
   (`:118-120`) — the one branch that can land a FOOD line without its scope.
4. **F4 — Food add-on groups carry no rules.** `directory.addons` stores a `groupName` string only
   (`catalog/addons.go:539-548`); there is no required / single-select / max-per-group, and the sheet is
   a flat multi-select with steppers (`AddonPickerSheet.tsx:94-148`). Seller intent ("pick one sauce")
   cannot be expressed.
5. **F5 — Mart batch/expiry and SKU/barcode have no seller surface.** The API accepts
   `batchNo` / `expiryDate` (`catalog/handler.go:1109-1114`), the contract carries them
   (`contracts/contracts.go:104-108`), and a past expiry hides the row from shoppers — but no portal
   field writes them, and no SKU/barcode column or field exists anywhere.
6. **F6 — Mart "stock quantity" is a boolean.** `inventory.stock` gets `available = true` and an empty
   ETA at create (`catalog/repo.go:1753-1757`); the portal then posts a hard-coded `30`-minute ETA per
   option (`src/lib/api/index.ts:1229`). There is no unit count and no low-stock state.
7. **F7 — `MartDealCard` fabricates a product id from the name.** `id: name` at
   `components/mart-home/MartDealCard.tsx:44`; harmless only because the parent passes `quantity`
   explicitly — any consumer relying on `useCartLineQuantity(product.id)` (as
   `cards/MartProductCard.tsx:43` does) reads 0 on those cards.
8. **F8 — The Mart rail caret needs a second read.** List rows carry `has_variants` but no variant
   payload (`catalog/repo.go:59`, `:88`; payload only at `:120-124`), so `requestQuickAdd` must
   `GET /product/{id}` first (`services/quickAdd.ts:132-140`) and, if that read fails, diverts the
   shopper to the vendor page (`:144-147`).
9. **F9 — Intentional divergence, confirmed in code:** Mart needs Super Admin approval to go live
   (`catalog/handler.go:1445-1449`, `ProductReviewDialog`), Food does not
   (`directory/handler.go:1348-1367`). Both are enforced in SQL, not only in the UI.

---

## Source index

| Area | Files |
|---|---|
| Mart seller portal | `client/web/platform/app/seller/products/page.client.tsx`, `app/seller/products/new/page.client.tsx`, `src/lib/api/index.ts`, `src/components/admin/ProductReviewDialog.tsx`, `app/admin/super/products/page.client.tsx` |
| Food seller portal | `client/web/platform/app/seller/menus/page.client.tsx`, `app/seller/inventory/page.client.tsx`, `src/lib/api/index.ts` |
| Gateway catalog | `server/gateway/internal/catalog/handler.go`, `repo.go`, `addons.go` |
| Gateway directory | `server/gateway/internal/directory/handler.go`, `repo.go` |
| Gateway contracts | `server/gateway/internal/contracts/contracts.go` |
| Gateway SDUI feeds | `server/gateway/internal/sdui/handler.go` |
| Customer — Mart | `client/mobile/src/features/ecommerce/FaMartScreen.tsx`, `cards/MartProductCard.tsx`, `components/mart-home/*`, `components/vendor/VendorProfileView.tsx`, `components/shared/ProductCardBase.tsx`, `components/shared/SearchProductRowCard.tsx`, `features/search/configs/martSearchConfig.tsx` |
| Customer — Food | `client/mobile/src/features/food/screens/*`, `components/MenuItemRow.tsx`, `components/SearchDishCard.tsx`, `components/AddonPickerSheet.tsx`, `hooks/useRestaurantMenu.ts`, `services/restaurantFeedService.ts` |
| Customer — shared | `client/mobile/src/services/quickAdd.ts`, `components/shared/VariantPickerSheet.tsx`, `features/product/CommonProductDetailView.tsx`, `state/cartStore.ts` |
