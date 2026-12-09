# Food vs Mart — forensic audit (read-only)

Scope: the Food seller onboarding pipeline compared side-by-side with Mart, the Food dish
creation flow and its exact DB writes, and the item-image / data-isolation audit across Main Home,
Mart and Food. Every claim carries a `file:line` citation.

**Method / limits:** every claim below is from reading source at the cited `file:line`. No database,
runtime or shell was available, so statements about *which rows exist* come from the SQL and migration
constraints, not from a live query. Where code cannot decide a question, the report says so.

## Verdict up front

| # | Finding | Severity |
|---|---|---|
| A1 | `directory.dining_venues` is **never created or updated by any Food approval**. Approval only writes `directory.stores` (`sellers/repo.go:1327-1339`). The venue feed is therefore static seed data; an approved Food seller never enters it. | P0 |
| A2 | `directory.dining_venues` has **no `is_live` and no `approval_status` column at all** (`0001_mvp_schemas.sql:56-59`; `0013_menus_venues.sql:10-17` adds only app/rating/cover/address/phone/hours/categories). `GET /venues` and `GET /venues/{id}` have no gate (`directory/repo.go:502-520`, `551-597`) — the 3rd and 4th layers of the invariant do not exist for dining venues. | P0 |
| A3 | **Food dishes skip admin review entirely.** `UpsertMenu` writes `status='DRAFT'` (`directory/repo.go:1574`), then the seller's own portal calls `setMenuStatus(..., "ACTIVE")` and the gateway allows it (`directory/handler.go:1400-1413`, `menus/page.client.tsx:505-508`). Mart items are born `PENDING_REVIEW` (`catalog/repo.go:1715`). Deliberate per the comment at `directory/handler.go:1394-1399`, but it is an asymmetry, not an equivalence. | P0 (governance) |
| A4 | **4 catalogue customer reads omit the store-liveness layer**, so an ACTIVE product of a suspended/pending shop still reaches shoppers: `ByID` (PDP) `catalog/repo.go:103`, `ByIDsScoped` (pinned rails) `:253-257`, `NewestApproved/NewestDiscounted` (auto rails) `:312-324`, `BrowseByCategory` `:484-498`, plus `Search`/`VoiceSearch` (same `productListSelect` + status filter, `:484-498`, `:587-599`). Only `Nearby` (`:170-172`) and `ByStorePage` (`:349-350`) gate `d.is_live` + `d.approval_status='ACTIVE'`. Suspension touches only `directory.stores` (`sellers/repo.go:1334-1339`) — never `catalog.products`. | P0 |
| A5 | Food dish writes require only that the venue store **belongs to the seller and is `app='FOOD'`** — not `is_live`, not `approval_status` (`directory/repo.go:1577-1579`, `:1588-1591`; `SellerOwnsVenue` `:1455-1459`). A PENDING_REVIEW Food shop can accumulate self-ACTIVE dishes that all go live the moment the shop is approved. | P1 |
| A6 | `/seller/products/new` is **not sector-gated** (`products/new/page.client.tsx:815`, sector taken from the active store) so a Food seller can write `catalog.products` rows that the Food menu can never show (`menus/page.client.tsx:638-646` blocks the reverse direction only). | P1 |
| B1 | Food dish images are stored **only as `image_key`** (`api/index.ts:4731`), never as `image`. `directory.menus.image` stays `''`, so resolution depends entirely on a media base existing at read time (`directory/repo.go:340-342`). | P1 |
| B2 | Inconsistent same-case behaviour: `Menu()` returns `''` when the media base is empty (`:340-342`), but `NewestDishes` returns the **bare object key** as if it were a URL (`menuImageURL` `:490-498`, used at `:422`). Mobile then fetches a non-URL and shows the bundled fallback. | P1 |
| B3 | Mart grid card renders a **grey `Package` placeholder** when `product.image` is empty (`ProductCardBase.tsx:113-137`); the bundled Mart fallback exists only in `mart-home/MartImage.tsx:13-25` (SDUI posters), not in the grid card. | P1 |

---

## 1. Food seller onboarding, side-by-side with Mart

**Surfaces.** One payload, three front doors, all mounted in `sellers/handler.go:158-264`:
`POST /sellers` (app, any authenticated applicant, `:160`), `POST /public/sellers` (anonymous
landing page, `:163`, rate-limited 5/IP/day `:480`, `:517-525`), `GET /sellers/me` (`:166`,
`auth.Require` on purpose — an applicant has no SELLER role yet). The seller console on mobile is a
WebView of the same web portal (`seller-partner/screens/SellerWebViewScreen.tsx:16-18,38`), so mobile
has **no native registration or item-create UI**; the phone's own screens are
`features/seller-onboarding/SellerRegistrationScreen.tsx` (application + add-a-shop) and its
`components/ShopCard.tsx`.

**Every field asked** (`createSellerRequest` `:439-475`, `vendorApplication` `:404-437`; mobile labels
`SellerRegistrationScreen.tsx:1360-1683`, `ShopCard.tsx:148-367`):

| Asked | JSON key | Validation (line) | Persisted to |
|---|---|---|---|
| Owner name | `ownerName` → `sellers.owner_name` | required `:576` | `sellers.sellers` |
| PAN | `pan` | `panPattern` `:789`, required `:785` | `sellers.sellers.pan` |
| GSTIN (optional) | `gstin` | 15 chars if present `:793`; mod-36 checksum `compliance.go:97-104,165-184` | `sellers.sellers.gstin` |
| Contact email | `contactEmail` | must contain `@` `:785`; unique `:949-951` | `sellers.sellers.contact_email` |
| Contact phone | `contactPhone` | normalised to `+91…` `:560-562`; app ⇒ `OTPVerified` + Firebase-signature check `:764-771`; web ⇒ format only `:773-782` | `sellers.sellers.phone`, `otp_verified…` |
| State + district | `stateCode`, `districtCode` | ISO-2 + active master `:580-594`; district required `:747`, `geo.IsValid` `:751`, must belong to state `:755` | `state_code`, `district_code` |
| Business address, owner geo | `businessAddress`, `latitude/longitude` | lat/lng required `:759` | `address`, `latitude/longitude` |
| Shop: name, app, address, phone, hours, open/close, lat/lng | `vendors[0].*` | exactly one vendor `:597-604`; hours HH:MM and ≠ `:620-637`; shop lat/lng `:646` | `directory.stores` |
| Shop category (+ sub-category) | `vendors[0].categoryId`, `subCategoryId` | Mart: root mandatory `:664-682`; any app: active category/sub-category pair `:683-710` | `directory.stores.seller_category_id/_subcategory_id` |
| Platform fee % | `vendors[0].platformFeePct` | default 10 `:639-641`, per-app range `:642` | `directory.stores.platform_fee_pct` |
| **Shop photos** | `vendors[0].shopPhotoIds` | ≥1 `:650-656`, ≤5 `:657`, deduped `:652`, claimed as DRAFT media (`claimShopPhotos` `repo.go:1106`) | `directory.stores.photo_keys`, `photo_asset_ids` |
| FSSAI (Food licence) | `fssaiNumber`, `fssaiFileKey`, `fssaiAssetId` | all-or-none `:715-721`; **format check only when the shop is FOOD** (`compliance.go:119-135`), empty ⇒ PENDING and *not* blocking (`:126`) | `directory.stores.fssai_*` |
| Drug licence (Pharma) | `drugLicense*` | all-or-none `:724-730` | `directory.stores.drug_license_*` |
| Account payout | `bankName/AccountNumber/Ifsc/Beneficiary` | all-or-none `:843-858`, IFSC `:850`, account **masked before Postgres** `:734-739`, `:845-853` | `sellers.bank_*` / `directory.stores.bank_*` |
| Passbook | `passbookFileKey` | required for a first application `:854` | `sellers.kyc_documents` (PASSBOOK) |
| Clickwrap ×3 | `termsAccepted`, `partnerAgreementAccepted`, `ipLicenseGranted` | all required `:797-803`; timestamps/IP/account written **server-observed** `:886-887`, `:925-937` | `sellers.sellers` acceptance columns |
| Contract tier | `contractTier` | must exist in `sellers.contract_tiers` `:804-813` | `contract_tier`, `rate_card_version`, `commission_pct`, `settlement_terms` |
| Source | `source` | `app`\|`web` only `:563-573` | `sellers.sellers.source` |

**Exact writes, `CreateExtended` (one transaction, `sellers/repo.go:958-1148`):** `sellers.sellers`
INSERT (`:1035-1058`) with `status='PENDING_REVIEW'` hard-coded at `:1047`;
`sellers.compliance_validations` (`:1070-1076`); `sellers.bank_accounts` (`:1081`);
`sellers.kyc_documents` (`:1085-1091`); shop-photo claim (`:1106`); **`directory.stores` INSERT**
(`:1119-1135`) with `is_live = false` literal (`:1126`) and `approval_status` left to the column
default `PENDING_REVIEW` (`0192_mart_store_category_binding.sql:21`), backed by the DB check
`stores_live_requires_active_approval` (`0201_store_approval_live_invariant.sql:13-25`). Adding a
*second* shop for an ACTIVE/PENDING account goes through `AddVendor` (`:1165-1229`), inserting
`approval_status='PENDING_REVIEW'` explicitly (`:1209`) and de-duplicating the Mart root (`:1175-1187`).

**Approval:** `PATCH /sellers/{id}/status` (`handler.go:961-1041`) → `Repo.SetStatus`
(`repo.go:1289-1345`): `ACTIVE` sets **every** `directory.stores` row of the account to
`approval_status='ACTIVE', is_live=true` (`:1329-1333`); `SUSPENDED`/`REJECTED` sets the shop rows to
that status with `is_live=false` (`:1334-1339`). `POST /sellers/{id}/verify-kyc` is a second activation
shortcut (`handler.go:1134-1177`), blocked from FAILED compliance.

**`directory.dining_venues`: is it created/synced on Food approval? No.** Evidence:

- The only runtime mentions are *reads* (`directory/repo.go:502-520`, `551-597`) and *deletes* on seller
  purge (`sellers/deletion.go:484`).
- The only inserts in the repository are seed/demo (`server/supabase/seed/0001_seed.sql:85`,
  `0146_food_demo_venue.sql:16`).
- The only sync is **by shared id**, availability only: `UpdateStore` mirrors open/close + slots into a
  venue row that already has the same id (`directory/repo.go:1190-1207`; same idea as `0142:48-57`,
  `0155:57-84`). A new seller's store id (`store-<random>`) has no venue row, so nothing is ever
  mirrored.
- Consequence: `Venue.cover_image`, `rating`, `categories` on the customer Food list come from
  `directory.dining_venues` (`venueListSelect`, `:503`) and are never written by a seller — not the cover
  (`setStoreCover` writes the store only, `handler.go:967-1016`) and not the category.

**4-layer invariant, exactly as it holds today:**

| Layer | `directory.stores` (Mart & Food shops) | `directory.dining_venues` |
|---|---|---|
| DB constraint | `is_live ⇒ approval_status='ACTIVE'` (`0201:23`) | **absent** — no columns to constrain |
| Approval cascade | `SetStatus` → all shops ACTIVE/live (`repo.go:1329-1333`) | **absent** — no cascade |
| Read filter | `/stores` (`:92-93`), `/stores/nearby` (`:200-201`), store rail (`:127-128`), pinned (`:232`) | **absent** in `Venues()` (`:517-520`) |
| Item-level | menus: `m.status='ACTIVE'` **and** store live/ACTIVE (`:308-312`); newest dishes (`:383-386`); cuisines (`:444-446`) | n/a (venue dishes are `directory.menus` rows keyed by venue id) |

So the invariant is enforced for Food **stores** (with the catalogue exceptions in A4/A5), and is
**entirely missing for dining venues** — the venue list will serve any row that exists, approved or not.
Practically, an unapproved Food seller cannot leak: they are not a venue row, and `/stores?app=FOOD`
gates liveness (`directory/repo.go:89-96`). The real defect is the inverse — approved Food sellers are
invisible on the venue surface, and the venue surface is ungoverned seed data.

---

## 2. Food "add item / dish" creation — every field and every write

**UI (web portal, which is what mobile shows in a WebView):** `app/seller/menus/page.client.tsx`,
guarded to Food shops (`:266`, `:638-646`). Form state `:92-110`, fields `:934-1134`:

`Dish name` (`:934`) · `Tamil name` (`:950`, live transliteration `:172-175`) · `Description` (`:961`)
· `Tamil description` (`:1134`) · section / leaf **sub-category** (mandatory, parent rejected
`:454-457`) · `cuisine` (`CUISINE_SUGGESTIONS` `:80-90`) · `dietaryType` VEG/NON_VEG/EGG (`:74-78`) ·
`price` (`:1101`) · `MRP` optional but ≥ price (`:1110`, `:465-468`) · **square photo** (`:1122-1133`;
cropped client-side `:426-442`, validated `:421-425`) · `availabilitySlots` (`:108`) · facet tags →
`attributeOptionIds` (`:497`) · publish **or** save-as-draft intent (`:506`). There is **no**
preparation-time field, no packaging charge, and no add-on creation inside the dish form (add-ons are a
separate drawer/API, `:539-570`).

**Endpoint and handler:** `POST /seller/menus` and `PUT /seller/menus/{venueId}/{dishId}`
(`directory/handler.go:87-88`) → `upsertMenu` (`:1116-1242`): name + non-negative price required
(`:1134`), MRP ≥ price (`:1141`), Tamil-only fields (`:1145`), dietary enum (`:1149`), **leaf
sub-category required and verified active with a parent in `taxonomy.categories`** (`:1156-1168`), slots
normalised (`:1169`), venue ownership (`:1176-1188`), dish id derived `slug+sha1[:6]` (never typed)
(`:1195-1197`, `:1246-1270`), image asset must be ACTIVE/PUBLIC and owned (`:1022-1054`, called
`:1207-1214`). Status changes go through `PUT …/status` → `setMenuStatus` (`:1272-1321`), deletes
through `DELETE` (`:1323-1346`).

**Storage — the single most important structural fact:** Food items live in **`directory.menus`, not
`catalog.products`**. There is no `app` column on `directory.menus`; Food-ness is implied by the venue
store and enforced inside the statement: the `leaf` CTE requires `c.app='FOOD'` (`directory/repo.go:1566-1568`)
and both the insert and the ON CONFLICT guard require `directory.stores.seller_id = $13 and
st.app::text='FOOD'` (`:1577-1579`, `:1588-1591`). Written columns: `venue_id, dish_id, name, name_ta,
description_ta, description, section_id, sub_category_id, dietary_type, price_paisa, mrp_paisa, is_veg,
cuisine, rating, image, image_key, image_asset_id, status, phonetic_aliases, in_stock,
availability_slots`, with `status='DRAFT'` (`:1569-1574`), plus `directory.menu_item_attributes`
(`:1615-1623`). Mart/Pharma items are `catalog.products` + `inventory.stock`
(`catalog/repo.go:1706-1734`), with `app` **derived from the store row** (`:1572-1573`) and
`status='PENDING_REVIEW'` (`:1715`).

**Gaps vs Mart item creation:**

1. **No review gate** (A3) — Food is seller-published, Mart is admin-approved.
2. **No live-shop requirement** (A5) — Mart refuses unless `is_live and approval_status='ACTIVE'`
   (`catalog/repo.go:1587`); Food accepts any owned FOOD store.
3. **No variant/multi-pack, no GST-by-leaf deduction card, no batch/expiry, no `netQty/netUnit`
   vocabulary** in dishes — those exist only in the catalogue path (`ProductCreateInput`,
   `catalog/handler.go:799-845`).
4. **No packaging charge and no preparation time anywhere in either vertical** — nothing in
   `menuRequest` (`:1081-1106`) or `ProductCreateInput` models them.
5. **Currency split:** dishes take rupees and the repo multiplies by 100 (`directory/repo.go:1598`);
   catalogue takes rupees and multiplies at each option (`:1695`). Consistent, but two paths to keep in
   sync.
6. **A6 split-brain:** a Food seller can create `catalog.products` rows through
   `/seller/products/new`, which no Food screen reads (`restaurantFeedService.ts:145-160` maps food
   specials from `catalog.products` but the venue menu from `directory.menus`).

---

## 3. Item image lifecycle and data isolation

### 3.1 Upload and storage

- Browser/RN → `POST /media/upload?kind=PUBLIC&ownerType=PRODUCT|MENU&width&height`
  (`media/handler.go:104-105`; owner types `:69-74`; PRODUCT and MENU **must be square** `:56-58`).
  The gateway mints the key and writes to R2 — no browser PUT, no R2 credentials on the client
  (`productImages.ts:88-116`).
- Portal keeps `r2:<key>` in UI state (`productImages.ts:41,116`) and strips the prefix before sending
  (`api/index.ts:4709-4714`).
- Catalogue write: `image_key` + `image_asset_id`, **and** `image_url = base + "/" + key` when a media
  base exists (`catalog/repo.go:1719`, `imageURLForWrite` `:632-638`). Image edits rewrite `image_url`
  the same way (`:2057-2060`) — but when `base == ''` the old `image_url` is kept while `image_key`
  changes, so the two columns diverge.
- Dish write: **`image_key` only**, `image` is never sent (`api/index.ts:4716-4731`; server fields
  `directory/handler.go:1096-1098`, repo `:1598-1603`).
- Store cover: `PUT /seller/stores/{id}/cover` → `cover_image_key` on `directory.stores` only
  (`handler.go:967-1016`); **never** to `directory.dining_venues.cover_image`, which is what the venue
  list actually reads (`repo.go:503`).

### 3.2 Resolution: `R2_CDN_BASE` set vs unset

`mediaBase` is resolved once (`server/router.go:109-118`): CDN custom domain if usable, else
`PublicBaseURL + "/assets"`, else `""`. Behaviour:

| Case | Stored | Reader gets | Render |
|---|---|---|---|
| CDN domain set | key (+ url) | `CDN/key` (`r2.go:157-172,228-244`) | direct, edge-cacheable |
| CDN unset, `PublicBaseURL` set | key (+ url) | `PublicBaseURL/assets/key` → 302 to a 5-min presigned GET, `no-store` (`router.go:319-347`) | works, one extra hop |
| both unset | key only, `image_url=''` | catalogue: `''` → placeholder; Food `Menu()`: `''`; Food `NewestDishes`: **the bare key** (B2); legacy rows heal via `0202:11` hard-coded `https://api.faazio.com/assets/` | fallbacks only |

### 3.3 Per-surface render audit

**Main Home (`GET /sdui/home`)** — `sdui/service.go:303-309`, rails filled at `:836-930`:

- `productRail`, `chipGrid`, `audienceGrid`: rows from `catalog.NewestApproved/NewestDiscounted`
  (`:1115-1117`) and pins from `ByIDsScoped` (`:1230`), JSON field `products[].image`
  (`contracts.go:123`), rendered by `ProductCardBase.tsx:113-125` → **grey `Package` box when `image`
  is empty** (`:126-137`).
- `geoRail`: client-side rail mapped at `HomeView.tsx:146,415` over `ProductView`, same card.
- `recentRail`: served from the same product rows; no separate image field.

**Mart (`GET /sdui/mart`, `/stores/{id}/products`, PDP, search, cart)** — `Mart` compile
`sdui/service.go:314-316`; store page gated (`catalog/repo.go:345-350`); JSON `image`; grid card =
`MartProductCard.tsx:44-58` → `ProductCardBase` (**grey box when empty**); SDUI posters use `MartImage`
with a bundled fallback (`MartImage.tsx:13-33`). So: an uploaded Mart photo resolves on every Mart
surface **provided the media base exists**; a key-only row with no base shows a grey tile in the grid.

**Food (`GET /sdui/food`, venue list, `GET /venues/{id}/menu`, dish detail, search, cart)** — feed
`sdui/service.go:318-322`; `foodSpecials` dishes from `NewestDishes` (`:1177-1188`), venues from
`TopRatedStores` (`:1189-1201`); mobile unions `/stores?app=FOOD` + `/venues?app=FOOD`
(`restaurantFeedService.ts:240-283`). Rendering: `RemoteImage.tsx:15-28` → bundled `FALLBACK_DISH_IMAGE`
/ `FALLBACK_RESTAURANT_IMAGE` on empty **or** on `onError`; used by `MenuItemRow.tsx:84-89`,
`SearchDishCard.tsx`, restaurant cards. So Food never shows a grey box — but B1/B2 mean a real dish photo
silently becomes the shared generic dish image whenever the media base is absent.

### 3.4 Leakage and visibility checks

- **`catalog.products` status:** public reads require `p.status='ACTIVE'` and `deleted_at is null`
  (`repo.go:103,168,255,313,347,485,589`) — drafts/rejected/delisted do not surface. Seller-scoped reads
  are correctly scoped (`:1110-1117`).
- **`directory.menus` status:** `Menu()` (`:308`), `NewestDishes` (`:383`), cuisines (`:444`) all
  require `ACTIVE`; the seller read is seller-scoped (`:1472-1478`).
- **Store liveness:** enforced in `ByAppPage` (`:92-93`), `TopRatedStores` (`:127-128`), `ByIDs`
  (`:232`), `Nearby` (`:200-201`), `ByStorePage` (`:349-350`), add-ons (`catalog/addons.go:442,475`) —
  **missing** in the five catalogue reads listed in A4, i.e. PDP, search, voice search, category drill-in,
  auto rails and pinned rails. This is the concrete "layer 4" hole: suspend a shop
  (`sellers/repo.go:1334-1339`) and its ACTIVE products still render on Main Home auto rails, Mart rails
  and search results until each product is delisted individually.
- **Cross-vertical:** well contained. Dish writes are forced to FOOD
  (`repo.go:1567,1577-1579,1588-1591`); catalogue `app` is derived from the store, never from the client
  (`:1572-1573`); `storeRail` on Food ranks Food shops only (`sdui/service.go:246-255`);
  `directory.vendors` is the union view only (`0001:61-65`). The one hole is A6 (a Food shop can own
  `catalog.products`), which is a modelling leak rather than a rendering leak.

---

## 4. Smallest set of fixes, in order

1. Gate every catalogue customer read on the store: add the
   `exists (… d.is_live and d.approval_status='ACTIVE')` predicate to `ByID`, `ByIDs`/`ByIDsScoped`,
   `newestActive`, `BrowseByCategory`, `Search`/`VoiceSearch`
   (`catalog/repo.go:103, 253-257, 312-324, 484-498, 587-599`).
2. Decide the venue model: either give `directory.dining_venues` `is_live` + `approval_status` and
   create/update the venue row from the same `SetStatus` transaction, or delete the venue surface and read
   Food shops only. Today it is seed-only data with no governance (`repo.go:502-520`).
3. Mirror the store's cover/category into the venue row on write if the venue surface stays
   (`setStoreCover`, with `UpdateStore`'s availability sync as the template, `repo.go:1190-1207`).
4. Align dish publication with Mart, or state the exception in one place:
   `directory/handler.go:1400-1413` lets a seller self-ACTIVATE; Mart queues (`catalog/repo.go:1715`).
   Add the `is_live`/`approval_status` condition to `UpsertMenu`'s guard (`:1577-1579`) so dishes
   cannot pile up ACTIVE on an unapproved shop.
5. Make media empty-state uniform: resolve `NewestDishes` through `menuImageURL` (`:490-498`) only when a
   base exists (same rule as `Menu()` `:340-342`), and give `ProductCardBase` the same bundled fallback
   `MartImage` already has (`MartImage.tsx:13-33`).
6. Re-prefix `0202`'s hard-coded `https://api.faazio.com/assets/` (`0202:11`) at read time via
   `RewriteLegacyAssetURL` (`r2.go:182-226`) instead of freezing one host into rows.

---

Nothing here was verified against a running database (no shell or DB access), so the row-level
consequences are inferred from the SQL and constraints cited above.
