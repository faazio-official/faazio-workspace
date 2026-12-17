# Forensic trace: item creation → Super Admin review → customer listing (Food / Mart / Pharma)

Strictly read-only audit. Every claim cites `path:line`.

## 1. Database schema & approval-status columns

### Shared enums (one workflow model, three verticals)
- `app_brand as enum ('MART','FOOD','PHARMA')` — `server/supabase/migrations/0001_mvp_schemas.sql:28`
- `seller_status as enum ('PENDING_REVIEW','ACTIVE','SUSPENDED','REJECTED')` — `0015_partner_control.sql:23` (used by `sellers.sellers.status` `0015:40` and `directory.stores.approval_status` `0192:21`)
- `product_status as enum ('DRAFT','PENDING_REVIEW','ACTIVE','REJECTED','DELISTED')` — `0015_partner_control.sql:81` (used by both `catalog.products.status` and `directory.menus.status`)
- `CHANGES_REQUESTED` is NOT in the enum — the gateway writes it as a literal only because `SetProductStatus` uses `$4::product_status`… actually it appears in `allowedProductStatus` (`catalog/handler.go:1543`) and `repo.go:1243,2240`; the enum must have been extended in a later migration (platform types doc lists it, `client/web/platform/src/data/types.ts:54-58`). Platform type: `DRAFT|PENDING_REVIEW|CHANGES_REQUESTED|ACTIVE|REJECTED|DELISTED`.

### `catalog.products` — Mart + Pharma listings (Food rows are forbidden, see §2)
| Column | Type | Default / constraint | Added in |
|---|---|---|---|
| `app` | `app_brand` | not null | 0001:71 |
| `status` | `product_status` | **not null default 'DRAFT'** | 0015:84-85 |
| `seller_id` | text (ownership via `directory.stores`, 0070 dropped the denormalised one) | — | 0015:84 |
| `review_reason` | text, CHECK `octet_length <= 500` | nullable | 0087_product_review_reason.sql; also cleared/set in `catalog/repo.go:1243` |
| `submitted_at` | `timestamptz` | nullable; backfill for rows in queue | 0190:12-21; partial index `products_review_queue_idx (status, submitted_at desc) where deleted_at is null` 0190:24-26 |
| `approved_at` | `timestamptz` | nullable, stamped when status → ACTIVE | 0191:13-18 |
| `deleted_at`, `delete_reason` | text/ts | soft delete (7-day trash) | 0089 |
| `in_stock` | bool | default true | 0187 |
| `admin_locked_disabled`, `admin_lock_reason` | bool / text | default false / '' | 0223:112-115 (dup 0224:8-11) |
| `timing_only_mode` | bool | default false | 0223:115 / 0224:11 |
| `availability_slots` | jsonb, default `'[]'` | IST windows, `[]` = inherit store | 0195:11-18 |
| `taxonomy_category_id` | text FK taxonomy | — | 0096:24-25 |

Other: `search_vec` generated FTS (0002:24-29 → rebuilt 0108, 0214), `translations` jsonb (0214:98-100).

### `directory.menus` — Food dishes
| Column | Type | Default / constraint | Added in |
|---|---|---|---|
| `status` | `product_status` | **not null default 'DRAFT'** | 0017_partner_complete.sql:33-34 |
| `seller_id` | text | nullable owner | 0017:33 |
| `review_reason` | text CHECK ≤500 | nullable | 0122_addons_all_sectors.sql:93-95 |
| `approved_at` | `timestamptz` | nullable | 0191:14-18 |
| `admin_locked_disabled`, `admin_lock_reason` | bool/text | 0224:13-16; reason column also 0235:40-41 |
| `availability_slots` | jsonb | 0195:14-15 |
| `sub_category_id` (FK, must be a FOOD leaf), `section_id`, `dietary_type` CHECK in ('VEG','NON_VEG','EGG') | | 0124:21-34 |
| `mrp_paisa` + CHECK `menus_mrp_gte_price` | | 0022:7-18 |
| `search_vec`, `translations` | | 0214:370-377 |

**No `submitted_at` on menus** — the Food queue has no ordering column (gap, §4).

### `directory.stores` / `directory.dining_venues` — vendor-level approval
- `stores.approval_status seller_status not null default 'PENDING_REVIEW'`, existing shops inherit the seller's verdict — `0192_mart_store_category_binding.sql:14-27`; index `stores_approval_status_idx` `0192:34`.
- **Invariant:** `stores_live_requires_active_approval CHECK (not is_live or approval_status='ACTIVE')` — `0201_store_approval_live_invariant.sql:8-24`; same for venues `0205_dining_venues_governance.sql:22-55` (venues: `is_live` + `approval_status` default `PENDING_REVIEW`, CHECK at 0205:36).
- FOOD shop licence: `stores_live_food_requires_fssai` CHECK — `0207_food_store_requires_fssai.sql:24-36`.
- PHARMA shop licence: `stores.drug_license_number/key/asset_id` (0076; projected at `gateway/internal/directory/repo.go:1012-1015`).

### Shared or separate?
**Same enum + same state machine, three separate column sets on three tables.** Mart and Pharma share `catalog.products` completely (Pharma is just `app='PHARMA'` + `is_prescription` + salt-composition attributes; `new/page.client.tsx:459,465`). Food is a different table (`directory.menus`) with the same enum but a *deliberately different* transition policy (seller self-publish, see §2). Store/vendor approval (`approval_status`, `seller_status`) is a fourth, separate queue.

---

## 2. Seller create / edit / publish endpoints

### Routes (`server/gateway/internal/catalog/handler.go:95-149`, `directory/handler.go:118-145`)
- `POST /seller/products` → `createProduct` (handler.go:97,861)
- `PUT /seller/products/{id}` → `updateProduct` (handler.go:107,270)
- `PUT /seller/products/{id}/status` → `setProductStatus` (handler.go:106,1354)
- `POST /seller/menus` / `PUT /seller/menus/{venueId}/{dishId}` → `upsertMenu` (directory/handler.go:132-133,1417)
- `PUT /seller/menus/{venueId}/{dishId}/status` → `setMenuStatus` (directory/handler.go:134,1790)
- Admin-only overrides: `PATCH /admin/items/product/{id}/override`, `PATCH /admin/items/menu/{venueId}/{dishId}/override` (handler.go:122-126; directory/handler.go:136-139) — 0224 listing lock.
- Setup gate: both product and dish writes are blocked 403 `setup_incomplete` until phone verified + agreements signed (`requireSetupComplete`, catalog/handler.go:1000-1004, directory/handler.go:1516-1519; 0232).

### Mart / Pharma — `POST /seller/products`
1. Handler `createProduct` (catalog/handler.go:861-1099) validates price/mrp/pack/variant, resolves image via media registry, calls `repo.CreateProduct`.
2. Repo resolves the store's `app` + live/approval + Mart category binding (repo.go:1667-1696):
   - **A FOOD store is refused 409 `food_shop_uses_menu`** (`ErrFoodStoreUsesMenu`, repo.go:1690-1696; handler mapping 1069-1075).
   - Mart: leaf must be inside the store's registered root — `ErrCategoryNotAllowed` / `ErrStoreCategoryUnbound` (repo.go:1542-1551; handler 403/400 mapping 1602-1617; migration 0192).
3. **The INSERT hardcodes `'PENDING_REVIEW'::product_status`** and stamps `submitted_at = now()` — catalog/repo.go:1824-1829. There is no "status" input; a new Mart/Pharma listing always queues for review.
4. Audit `PRODUCT_CREATE` + **Super Admin notification `PRODUCT_SUBMITTED`** with deep link `/admin/super/products?productId=…` (handler.go:1085-1093, 1474-1493).

**"Save as Draft" does not exist in the Mart/Pharma portal UI.** The seller can self-set only `DRAFT|PENDING_REVIEW|DELISTED` through `PUT /seller/products/{id}/status` (`allowedProductStatus` seller branch, handler.go:1548-1552), but no portal page calls it with DRAFT — every submit is PENDING_REVIEW. The new-product page's dto carries `status:"PENDING_REVIEW"` but the gateway payload builder never forwards it (`app/seller/products/new/page.client.tsx:467`; `src/lib/api/index.ts:1459-1506` omits `status`), so the server-owned status always wins.

**Publish**: sellers can never set ACTIVE on a product (`allowedProductStatus` admin-only branch, handler.go:1537-1546). Only Super/District Admin can, via the same status route.

### Editing an approved (ACTIVE) product
`updateProduct` (handler.go:270-519) → `repo.UpdateProduct` (repo.go:1964):
- All editorial fields (name `2062-2080`, price `2082-2089`, mrp `2104-2114`, pack `2147-2156`, gallery `2157-2164`, image `2196-2213`, translations `2090-2103`, options `2259-2263`, stock `2264-2283`) write **straight through with no status change**.
- Only the resubmit block moves a row back into the queue: `if e.Resubmit && (curStatus == "CHANGES_REQUESTED" || curStatus == "REJECTED" || curStatus == "DRAFT")` → `update catalog.products set status='PENDING_REVIEW', review_reason=null, submitted_at=now()` group-wide (repo.go:2239-2258).
- The seller path always sends `Resubmit = !auth.IsAdmin(...)` (handler.go:473-476): editing a *returned* listing auto-resubmits it; **editing an ACTIVE listing keeps it live immediately** (only `availability_slots` is explicitly documented as instant-on-ACTIVE, repo.go:1951-1952). An admin save keeps the review status (handler.go:473-475).
- `approved_at` is stamped on every transition to ACTIVE in `SetProductStatus` (repo.go:1242-1245), which also clears/keeps `review_reason` and re-stamps `submitted_at` on PENDING_REVIEW.

### Food dishes
- `upsertMenu` (directory/handler.go:1417-1570) → `repo.UpsertMenu` (repo.go:2065):
  - INSERT hardcodes **`'DRAFT'`** (repo.go:2109-2118, literal at 2118), guarded by a FOOD leaf-category CTE and FOOD-store ownership.
  - **ON CONFLICT DO UPDATE rewrites all editorial fields but not `status`** (repo.go:2127-2140) — so an **edit of an ACTIVE dish stays ACTIVE and goes live immediately**, with no re-review; a DRAFT stays DRAFT.
- Publish is **seller self-serve** (opposite of products): `allowedMenuStatus` lets a seller set `ACTIVE|DRAFT|PENDING_REVIEW|DELISTED` (directory/handler.go:1920-1935). The portal's dish editor has Publish (`save("ACTIVE")`) and Save-draft buttons (menus/page.client.tsx:1461-1465); after `upsertMenu`, an ACTIVE intent calls `setMenuStatus(…, "ACTIVE")` (menus/page.client.tsx:836-842) → `PUT /seller/menus/{v}/{d}/status`.
- `SetMenuStatus` (repo.go:2281-2335): `status = coalesce(nullif($4,'')::product_status, status)`, `approved_at = now()` when ACTIVE (2297); **publishing requires the venue store to be `is_live and approval_status='ACTIVE'` FOOD** inside the same statement (2303-2306), else 409 `store_not_live` (handler.go:1821-1826). Admin branch permits `ACTIVE|REJECTED|DELISTED` (handler.go:1926-1931).

### Store/vendor creation
`POST /seller/stores` (directory/handler.go:123) → `CreateStore` (repo.go:1560); a new shop is born `PENDING_REVIEW` (default) and `is_live` cannot be true unless approval is ACTIVE (0201 CHECK). Store approval is `PATCH /sellers/{id}/stores/{storeId}` (`updateStoreApplication`, sellers/handler.go:268-271, 0192) — Super Admin fixes the Mart category binding and/or approves the shop.

### Portal payloads
- **Mart/Pharma create**: `app/seller/products/new/page.client.tsx:401-468` → `createProduct` (`src/lib/api/index.ts:1437-1529`) → `POST /seller/products` body `{storeId, name, category, taxonomyCategoryId, description, nameTa?, descTa?, translations?, price (rupees), mrp?, packType?, netQty?, netUnit?, galleryKeys?, variantGroupId?, variantLabel?, variantOrder?, unit, emoji, imageUrl|imageKey, attributes{ingredients,saltComposition?,storage}, isVeg:false, isPrescription (PHARMA only), options[]?{packType,netQty,netUnit,variantLabel,sellingPrice,price,mrp,inStock}}` (index.ts:1459-1506). Response's server-owned `id`/`status` adopted (index.ts:1508-1509); per-pack stock+ETA written back via `updateStock`.
- **Food dish**: `src/lib/api/index.ts:5744-5847` `upsertMenu` → `POST /seller/menus` or `PUT /seller/menus/{venueId}/{dishId}` body `{venueId, dishId?, name, nameTa?, description?, descTa?, translations?, sectionId?, subCategoryId, dietaryType?, price, mrp?, isVeg?, cuisine?, rating?, imageKey?, attributeOptionIds?, storeSectionId?, variantGroups?, modifierGroups?, availabilitySlots?, timingOnlyMode?}` — no status field; then optional `PUT …/status {status}` (index.ts:5862-5886).
- **Admin decision**: `setProductStatusNow` (index.ts:1912-1940) → `PUT /seller/products/{id}/status {status, reason?}` (reason required for REJECTED/CHANGES_REQUESTED/DELISTED).

---

## 3. Customer-app reads & leakage check

### Mart/Pharma — every catalog read filters
`p.status = 'ACTIVE' and p.deleted_at is null` **and** `d.is_live and d.approval_status = 'ACTIVE'` (store join), plus `d.district_code = district` (0188):

| Endpoint | Query location |
|---|---|
| `GET /product/{id}` (PDP) | catalog/repo.go:110-111 |
| `POST /products/batch` (favourites, rails) | repo.go:259-260; district-scoped variant 293-299 |
| `GET /products/nearby` (deals/geo) | repo.go:205-214; deals variant with `p.mrp_paisa > price` 354-362 |
| `GET /categories/{id}/products` (drill-in) | repo.go:498-503; in-stock geo variant 536-544 |
| `GET /stores/{id}/products` (vendor page) | repo.go:394-412 (variant-group one-card rule 400-411) |
| `GET /search?q&app` (FTS) | repo.go:448-467 (via `search.NewHandler`, router.go:262) |
| Voice search | repo.go:640-648 |
| SDUI pinned ids / campaigns | `sdui/service.go:585, 1612` → `ProductsByIDs/ByIDsScoped` repo.go:259-299 |

### Food dishes — every menu read filters
`m.status = 'ACTIVE'::product_status` **and** `st.app='FOOD' and st.is_live and st.approval_status='ACTIVE'`:

| Endpoint | Query location |
|---|---|
| `GET /stores/{id}/menu` and legacy `/venues/{id}/menu` | directory/repo.go:331-339 |
| Dish options sheet (`/stores/{id}/menu/{dishId}/options`) | repo.go:2875-2881 |
| Dish add-ons (`/venues/{venueId}/menu/{dishId}/addons`, `/products/{productId}/addons`) | add-on rows must be `a.status='ACTIVE'` (catalog handler comment handler.go:91-94; enforcement in checkout/repo.go:1503-1514) |
| Dish FTS search (customer `/search`, dishes merged) | directory/repo.go:739-767 |
| SDUI `dishRail` auto-fill (`NewestDishes`) | repo.go:506-517 |
| Store list FOOD min-dishes / taxonomy filters | repo.go:137-151 |

### Stores
- `GET /stores` `ByAppPage` — repo.go:92-103 (`is_live and approval_status='ACTIVE'`)
- `GET /stores/nearby` — repo.go:189-228
- `GET /store/{id}` — `ByID` is unfiltered (repo.go:172) but the **handler 404s when `!store.IsLive`** (directory/handler.go:257-267); approval safety rests on the 0201 DB invariant.

### Cart & checkout validation
- Add to cart: `EnsureInStock` requires `p.status='ACTIVE' and p.deleted_at is null` + live stock lot — cartstock/repo.go:152-156; seller PENDING_DELETION blocked (277-296); store must be live+approved+open (319-339); item IST window (345-352).
- Place order: dishes re-checked `m.status='ACTIVE'` — checkout/repo.go:1441-1446; add-ons re-validated `a.status='ACTIVE'` (1503-1514); catalog items via `EnsureInStock` (service.go:873-881).

### Leakage verdicts
No customer endpoint was found that returns DRAFT / PENDING_REVIEW / REJECTED / DELISTED items — every feed, rail, drill-in, search, menu, option and cart path filters status + store live/approval.
Flags worth knowing:
1. **`admin_locked_disabled` is not filtered in any customer query** (0223/0224). A Super Admin "lock" only blocks *seller writes* (catalog/handler.go:1630-1635, directory/repo.go:2434-2460); a locked-but-ACTIVE listing still shows and is still orderable everywhere. There is no `and not p.admin_locked_disabled` in catalog/repo.go's read paths.
2. `catalog.products_search` view (0214:359-366) has **no status/store filters**. The gateway never reads the view (queries hit `catalog.products.search_vec` with filters), so nothing leaks today, but the view is an unfiltered surface if anything ever consumes it.
3. `GET /store/{id}` hides an offline shop at the handler, not the SQL; combined with the 0201 CHECK it is safe, but the repo itself is unscoped.

---

## 4. Super Admin approval queues & UI

### Mart + Pharma products — full loop exists
- **API**: `PUT /seller/products/{id}/status` is the single moderation endpoint (catalog/handler.go:1354-1420): admin-allowed `ACTIVE|REJECTED|CHANGES_REQUESTED|DELISTED` (1537-1546); reason required for REJECTED/CHANGES_REQUESTED (1377-1381); vertical scope enforced against the row's `app` (1387-1395, 0130); audit `PRODUCT_<STATUS>` (1413); **seller notification** `PRODUCT_APPROVED / PRODUCT_REJECTED / PRODUCT_CHANGES_REQUESTED / PRODUCT_DELISTED` via `EnqueueSeller` (1422-1461); **Super Admin inbox notification** on create & resubmit (1088, 516, 1474-1493). Trash/restore/permanent-delete + admin override lock on the same handler file (99-105, 122-126, 521+, 1650+).
- **Super Admin queue page**: `client/web/platform/app/admin/super/products/page.client.tsx` — one **unified queue for MART+PHARMA** (tabs `PENDING_REVIEW | CHANGES_REQUESTED | ACTIVE | REJECTED | DELISTED | TRASH | ALL`, `:52-58`, sector filter `:123`, store filter, sorted by `submittedAt` `:254-260`). Data source: `useLiveProducts` → **`GET /seller/pricing`** (seller projection, empty scope = every seller; `src/lib/api/hooks.ts:112-117`). Approve-all / approve: `setProductStatus(…, "ACTIVE")` (page.client.tsx:304-306); reject / request-changes with note (330-333); deep-linked review modal `src/components/admin/ProductReviewDialog.tsx:243`.
- **District queue page**: `app/admin/district/products/queue/page.client.tsx:37-92` (approve `:75-79`, reject/changes-requested `:90-92`) reading `useProducts({status:"PENDING_REVIEW"})`.
- **Add-ons queue** (both sectors + Food): `app/admin/district/addons/queue/page.client.tsx:20-24`; moderation endpoints `POST /seller/addons/{id}/approve|reject|request-changes|submit-for-review` (catalog/handler.go:132-141); seller notification at addons.go:1018.

### Stores / vendors
- Approve / reopen / reject a *shop*: `PATCH /sellers/{id}/stores/{storeId}` (sellers/handler.go:268-271, 0192); seller account verdict `PATCH /sellers/{id}/status` (sellers/handler.go:245). Portal: `src/components/patterns/SellerTwoStepApplication.tsx:1421-1473` (Approve / Reopen; FOOD approve blocked without a 14-digit FSSAI `:1460`).

### Food dishes — gaps
- **No Super Admin dish review queue page exists.** `app/admin/**` has queues for products and add-ons only; `admin/super/food-master` is read-only reference data (its own header comment, food-master/page.client.tsx:39-42). There is no `/admin/super/menus` page and no district dish queue.
- Admin *can* moderate a dish only through the seller route `PUT /seller/menus/{v}/{d}/status` (`allowedMenuStatus` admin branch, directory/handler.go:1926-1931) and the admin override lock `PATCH /admin/items/menu/{venueId}/{dishId}/override` (directory/handler.go:136-139) — but **no portal UI calls these for review**.
- **Missing pieces**: no dish `submitted_at`/queue ordering column; no admin notification on dish create (the directory context has no notifier at all — `NewHandler(directoryRepo, d.Cache, adminsRepo, mediaRepo)` at router.go:265-266 has no injected notifier, and no `EnqueueSeller`/`notifySuperAdmins` exists in directory/handler.go); dish REJECTED therefore never tells the seller why (`menus.review_reason` exists but no UI/API writes it outside the admin status call).
- Note: `internal/approvals` (maker–checker, router.go:230-231,318) is the 0179 admin-hierarchy grant queue — unrelated to item moderation.

### Seller notifications summary
- Mart/Pharma product decisions: yes (catalog/handler.go:1426-1461). New submission → Super Admin inbox: yes (1474-1493).
- Add-on decisions: yes (addons.go:1018).
- Food dish decisions: **no notifications anywhere** (gap).
- Store application decisions: handled by the sellers context notifier (`WithNotifier(notificationsRepo)` router.go:325-329).
