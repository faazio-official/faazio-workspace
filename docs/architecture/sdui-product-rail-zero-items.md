# SDUI Product Rail returns 0 items while the Mart Vendor page lists products

**Status:** forensic trace (read-only — no code changed by this doc).
**Trace base:** `1ba2f98` (`origin/main`). Cited `file:line` anchors move; re-check with
`rg -n` before acting on an old branch.

## Verdict in one paragraph

The rail is not broken on the phone. A sub-category-scoped product rail resolves its rows
through a **different SQL read** than the vendor/store page: `catalog.Repo.newestActive`
(`server/gateway/internal/catalog/repo.go:296-327`) adds five predicates the store page never
applies — exact taxonomy leaf match, `p.app`, the shopper's `district_code`, the store's IST
availability window, and (for `martDeals`) a markdown. A picker that stores a **root** category id,
a leaf from the wrong app, or a store whose `district_code` does not match the shopper's district
each produce a rail of 0 rows while `GET /stores/{id}/products` still shows the seller's full
catalogue.

## 1. The chain: Studio picker → published payload → Go compile → SQL

### 1.1 Studio — where the sub-category list comes from

- `client/web/platform/app/admin/super/sdui/page.client.tsx:148` — `const leaves =
  useCategoryTree("MART")`. The picker's source list is **hardcoded to the MART tree**, whatever
  screen (Home / Mart / Food / Pharma) is being edited.
- `client/web/platform/src/lib/api/hooks.ts:726-745` → `client/web/platform/src/lib/api/index.ts:3456-3458`
  → `GET /categories?app=MART`.
- `server/gateway/internal/categories/handler.go:96-103` (`list`) with the filters parsed at
  `:70-93`: with only `?app=` present, `TopLevel` stays false and `ParentID` nil, so the response is
  **every active row of the MART tree — roots and their leaves**. `top_level=true` exists (`:89`) but
  the Studio never sends it.

### 1.2 What value is stored, under which key

- `client/web/platform/src/components/sdui/studio/SectionInspector.tsx:143` — `pickedLeaves =
  section?.taxonomyCategoryIds ?? []`.
- `:244-247` — `leafOptions = leaves.filter(!picked).filter(name/id match).slice(0, 60)`.
  **There is no leaf gate here.** Contrast the seller product form, which does exactly that:
  `client/web/platform/src/components/admin/ProductReviewDialog.tsx:91-94`
  (`tree.filter(c => c.parentId !== null)`), and
  `client/web/platform/app/seller/products/new/page.client.tsx:819-822`
  (`parentId !== null && !parents.has(id)`). The Studio picker can therefore hand you a **root** id.
- `page.client.tsx:813-818` — `onAddLeaf(leafId)` writes
  `taxonomyCategoryIds: [...current, leafId]`, where `leafId` is `CategoryRow.id` =
  `taxonomy.categories.id` (a plain string: `sub_v3_sm_milk_dairy`, or a root such as
  `cat_smart_gadgets`; row shape at `client/web/platform/src/lib/api/index.ts:627-684`).
- Exact JSON key: **`taxonomyCategoryIds`** — schema `client/web/platform/src/lib/sdui/layoutSchema.ts:314`
  (`z.array(ref).max(40).optional()`), portal type
  `client/web/platform/src/lib/api/sduiLayouts.ts:242`, Go contract
  `server/gateway/internal/contracts/contracts.go:435-437`.

### 1.3 Publish

- One atomic write: `client/web/platform/app/admin/super/sdui/page.client.tsx:617-629` →
  `publishLayout` → `client/web/platform/src/lib/api/sduiLayouts.ts:102-109` →
  **`POST /admin/sdui/layouts/publish`** carrying `{vertical, screen, district_id, note, payload:{…,
  sections}}`.
- Route + authorisation: `server/gateway/internal/sdui/control_handler.go:83`,
  `server/gateway/internal/platform/authz/authz.go:113` (`sdui.manage`).
- Store: one Postgres document — `admins.sdui_layout_versions` + `admins.sdui_layout_pointers`, read
  through `server/gateway/internal/sdui/layouts.go:14-38`. There is **no Mongo `sdui_layouts`
  sidecar and no `GET/PUT /admin/sdui/home` any more** (`server/gateway/internal/sdui/handler.go:56-58`).
- Write validation: `server/gateway/internal/sdui/handler.go:341-424` (`validSections`) and
  `server/gateway/internal/sdui/control.go:419-430`. `validRefs`
  (`server/gateway/internal/sdui/handler.go:440-450`) only bounds length and emptiness —
  **nothing checks that a `taxonomyCategoryIds` entry is a leaf, or belongs to the section's app.**

### 1.4 Go — `GET /sdui/mart` → hydrate → SQL

1. Route: `server/gateway/internal/sdui/handler.go:44-48`; the Mart handler at `:120-133` calls
   `MartGeo(ctx, locale, districtOf(r), geo)`. District = `?district=` else header
   `X-District-Code` (`:64-73`).
2. `server/gateway/internal/sdui/service.go` → `compileWith` → `compileDraftWith` (`:833`).
   - Drops sections outside their IST window / district: `:839-850` (`SectionLive` at
     `server/gateway/internal/sdui/legacy.go:135-146`).
   - Drops a section that belongs to another surface: `:852-861` via `surfaceOf`
     (`server/gateway/internal/sdui/layouts.go:111-124` — the authored `vertical` wins, else the
     legacy id allowlist `martSectionIDs`/`foodSectionIDs`/`pharmaSectionIDs` at
     `service.go:124-149`).
3. Fill recipe: `sectionFill` at `service.go:272-299`. For `martEssentials` the id-keyed rule is
   `{AppMart, taxonomy: dailyEssentialsLeafIDs}` (`service.go:213-225`); `:292-294` **overwrites
   `rule.taxonomy` with the published `taxonomyCategoryIds`**. A Studio-created `productRail` takes the
   generic path (`:277-288`) with `fillableKinds` at `:245-250` and `sectionApp` at `:255-265`.
4. Pool: `railFillSource` at `service.go:1107-1216`; the read at `:1157` →
   `feeder.NewestApproved(ctx, rule.app, district, rule.taxonomy, limit)`. `martDeals` is
   `discounted` and tops its pool up with newest approved rows of the same taxonomy
   (`:1163-1171`), so a markdown-free catalogue does not empty that one rail.
5. SQL: `server/gateway/internal/catalog/repo.go:286-327`, query text at **`:306-315`**, over the
   shared `productListSelect` projection (`:71-93`, which joins `directory.stores d` on `p.store_id`):

```sql
where p.status = 'ACTIVE' and p.deleted_at is null
  and p.app::text = $1                                                      -- "MART"
  and ($2 = '' or d.district_code = $2)                                     -- shopper district
  and (not $3::bool or p.mrp_paisa > coalesce(s.price_paisa, p.price_paisa)) -- discounted only
  and ($4::text[] is null or p.taxonomy_category_id = any($4::text[]))       -- picked sub-categories
  and public.is_item_available_ist(d.open_time, d.close_time, p.availability_slots)
order by coalesce(p.in_stock,true) desc, p.approved_at desc nulls last, p.created_at desc, p.id asc
limit $5
```

Then in the compile loop: variant fold `service.go:941`, authored cap `:894-947`, and
`hideWhenEmpty` defaulting to true for a filled rail `:962-966` (so 0 rows render 0px).

### 1.5 The read that works — Mart Vendor store page

- `client/mobile/src/features/catalog/hooks/useVendorProducts.ts:66` → `gateway.getStoreProducts`
  (`client/mobile/src/services/api/GatewayClient.ts:1628-1635`) → `GET /stores/{id}/products`.
- `server/gateway/internal/catalog/handler.go:54` → `:772` → `ByStorePage`, SQL at
  `server/gateway/internal/catalog/repo.go:336-356`:

```sql
where p.store_id = $1
  and p.status = 'ACTIVE' and p.deleted_at is null
  and exists (select 1 from directory.stores d
               where d.id = p.store_id and d.is_live and d.approval_status = 'ACTIVE')
  and (p.variant_group_id is null or p.id = (…primary pack…))
  and (not $2::bool or p.rating < $3::float8 or (p.rating = $3::float8 and p.id > $4))
order by p.rating desc, p.id asc
limit $5
```

## 2. Side by side — the five extra predicates on the rail

| Predicate | SDUI rail (`catalog/repo.go:306-315`) | Store page (`catalog/repo.go:336-356`) |
| --- | --- | --- |
| `p.taxonomy_category_id` | `= any($4)` — exact leaf match, **no parent/subtree walk** | none |
| `p.app` | `= $1` (`MART`) | none |
| district | `($2 = '' or d.district_code = $2)` | none |
| IST availability | `public.is_item_available_ist(...)` | none |
| markdown | `martDeals` only: `mrp_paisa > price` (+ top-up, `service.go:1163-1171`) | none |

Note the asymmetry inside the codebase itself: `BrowseByCategory` (`catalog/repo.go:438-446`)
accepts a **root** id by also matching `tc.parent_id = $2`; the SDUI fill query has no such clause.

## 3. Ranked divergences (why the rail is empty)

1. **A root category was picked (most likely).** The picker offers the whole MART tree
   (`page.client.tsx:148` + `SectionInspector.tsx:244-247`), and products only ever carry a leaf in
   `taxonomy_category_id` (migration 0096). Root id ⇒ 0 rows while the store page shows everything.
2. **A leaf of the wrong app.** The picker is hardcoded `useCategoryTree("MART")` while
   `sectionApp` (`service.go:255-265`) sends `food*` ids and every `storeRail` to **AppFood** and
   `pharma*` to AppPharma. A MART leaf list against `p.app = 'FOOD'` (or the reverse) is always empty.
   The same applies to a rail authored on the Food/Pharma screen.
3. **District mismatch.** The rail requires `d.district_code = X-District-Code`
   (`handler.go:64-73` → `repo.go:310`); the store page has no district predicate. A store whose
   `district_code` is null or differs from the shopper's resolved district gives a full store page and
   an empty rail.
4. **Store closed now.** `public.is_item_available_ist` drops rows outside the shop's
   `open_time`/`close_time` window or `availability_slots`; the store page still lists them.
5. **The product's `app` is not MART** (e.g. FOOD/PHARMA-tagged SKUs on a MART store) — the rail
   drops it, the store page keeps it.
6. **The rail is not rendered on the Mart screen at all.** The compile pass would serve a
   Studio-created Mart rail (`service.go:852-861` + `layouts.go:111-124`), but the Mart home screen
   renders a fixed registry — `client/mobile/src/features/ecommerce/services/martFeedSections.ts:30-40`
   — and `client/mobile/src/features/ecommerce/services/martService.ts:172-179` reads only
   `martDeals`/`martEssentials` from `gateway.getMartFeed()`
   (`client/mobile/src/services/api/GatewayClient.ts:2343-2350`). A new rail therefore never reaches
   the Mart screen even when its rows resolve.

## 4. Localising the fault without guessing

The Studio canvas runs the **same compile pass** over the unsaved draft:
`page.client.tsx:303-325` → `previewSduiSections` →
`POST /admin/sdui/preview` (`server/gateway/internal/sdui/handler.go:60`, service
`compileDraft` at `service.go:820-824`). Preview does **not** apply the surface drop.

- Canvas empty **and** phone empty ⇒ it is the SQL filters (§3.1-3.5).
- Canvas populated, phone empty ⇒ surface/`vertical` ownership, the fixed Mart registry
  (`martFeedSections.ts:30-40`), a stale ETag/cache, or the district the phone sends.

## 5. Inspector control audit — what the gateway and the app actually read

Legend: **Go** = hydrate/compile pass (`server/gateway/internal/sdui`), **App** =
`client/mobile`.

| Control (Studio) | Stored key | Go | App | Verdict |
| --- | --- | --- | --- | --- |
| Title (EN) | `title` | ✓ `contracts.go:419`, forwarded | ✓ `HomeView.tsx:356` | live |
| Title (Tamil) | `titleTa` | stored only (`contracts.go:441-443`, validated) | **no reader** in `client/mobile` | **dead** |
| Subtitle | `subtitle` | forwarded (`:420`) | ✓ `features/home/sections/common.tsx:94` | live |
| Accent colour | `accent` | forwarded (`:421`) | ✓ header CTA (`common.tsx:86-108`) | live |
| Hero slides, poster upload, deep link | `banners[]` | ✓ `legacy.go:179` (`liveBanners`) | ✓ `AdBannerSection.tsx:51-145` | live |
| Slide headline / subtitle | `banners[].title/.subtitle` | forwarded | ✗ art-only posters (`AdBannerSection.tsx:47-62`) | **dead by design** |
| Slide coupon code | `banners[].couponCode` | validated only | **no reader** | **dead** |
| Slide live from/to | `banners[].activeFrom/To` | ✓ `liveBanners` | — | live |
| Data source | `fillMode` (+`sort`) | ✓ `service.go:272-299` | forwarded, never branched on (`HomeView.tsx:361`) | server-only |
| Sub-categories | `taxonomyCategoryIds` | ✓ `service.go:292-294` → `repo.go:312` | — | live, **picker offers roots, MART-only** |
| Pinned products | `productIds` | ✓ `service.go:886-892`, `repo.go:246-279` | — | live |
| Pinned stores | `storeIds` | ✓ `service.go:948-955` | — | live |
| Sort order | `sort` | ✓ `legacy.go:195-233`, `service.go:931-936` | — | live |
| Max distance | `maxDistanceKm` | ✓ `applyDistance` (`service.go`) | — | live |
| Inline sponsored / max ads | `allowSponsored`, `maxAds` | ✓ `applySponsored` (slots 2 and 5) | renders `IsSponsored` only | server-only |
| Max items / max stores | `limit` | ✓ `service.go:894-947` | ✓ `limitRows` (`common.tsx:120-122`) | live |
| Show "View all ›" + label + route | `seeAllLabel`, `seeAllRoute` | forwarded | ✓ `features/home/sections/seeAll.ts:56-74` | live |
| **View all target category** | `seeAllCategoryId` | **length-check only** (`handler.go:424`, `contracts.go:469-472`) | **no reader** | **dead** |
| Discover chips (label / accent / add) | `chips[]` | ✓ `service.go:904-927` | ✓ `FilterFeedSection.tsx:27-32` | live |
| Chip → product ids editor | `chips[].productIds` | **overwritten** by the server (`service.go:908-926`) | — | **dead** |
| Ad placement (`HOME_TOP`/`HOME_MID`) | `preset.placement` | ignored — the ad read is hardcoded `SECTOR_RAIL` (`service.go`) | read only for a live plane (`SponsoredAdsSection.tsx:176-185`) | **mostly dead** |
| Full Day / time windows | `activeWindows`, `activeFrom/To` | ✓ `SectionLive` (`legacy.go:135-146`) | — | live |
| District targeting | `districtIds` | ✓ `SectionLive` | — | live (server-only) |
| Hide when empty | `hideWhenEmpty` | ✓ `service.go:962-966` | ✓ `HomeView.tsx:351` | live |
| Vertical / Screen | `vertical`, `screen` | ✓ `surfaceOf` (`layouts.go:111-124`) | — | live (surface ownership) |
| Canvas visibility toggle | `hidden` | ✓ `service.go:840-844` | — | live |
| Grid columns (2/3) | `preset.columns` | ignored | ✓ `AudienceGridSection.tsx:33`, `common.tsx:128-132` | app-only |
| Nearby radius | `preset.radiusKm` (+`liveGeo`) | ignored — the server uses `maxDistanceKm` | ✓ `NearbyOffersSection.tsx:55-57` | duplicate of `maxDistanceKm` |
| Hero `ratio` / `paged` / `fullBleed` | `preset.*` | ignored | no reader | **dead** |
| Store rail `cardWidth` / `imageAspect` / `peek` | `preset.*` | ignored | no reader found | **dead** |
| Grid `imageAspect` | `preset.imageAspect` | ignored | hardcoded `imageAspect={1}` (`AudienceGridSection.tsx:50`) | **dead** |
| Chip grid `chipRail` / `batchMount` | `preset.*` | ignored | `BATCH_SIZE` constant (`FilterFeedSection.tsx:23`) | **dead** |
| Promo pair `variant` / `action` | `preset.*` | ignored | `HomeView.tsx:389-390` passes no props | **dead** |
| Canvas `order` | `order` | ignored — compile walks document order (`service.go:881`) | — | **dead** |
| `categoryId`, `subCategoryId`, `railImageUrl`, `iconUrl`, `items`, `metadata` | same | **no consumer** in `internal/sdui` (`contracts.go:490-501`) | — | stored only |
| Advanced / Developer JSON | whole section | ✓ `validSections` (`handler.go:341-424`) | — | live escape hatch |

Fields the app *does* read that the inspector does not (or cannot) control are out of scope here:
`IsSponsored`, `HasVariants`, `isAvailableNow` and the festival discount overlay are server-derived.

## 6. Fix order if this gap is closed

1. Make the picker offer **leaves only**, and match the tree to the section's surface instead of the
   hardcoded `"MART"` — `SectionInspector.tsx:244-247` and
   `client/web/platform/app/admin/super/sdui/page.client.tsx:148`.
2. Validate at publish: reject a `taxonomyCategoryIds` entry that is not an active leaf of the
   section's app (`server/gateway/internal/sdui/handler.go:341-424` / `control.go:419-430`).
3. Align the rail read with the store page where the mismatch is unintended: let a root scope walk
   `tc.parent_id` (as `catalog/repo.go:441` already does), and decide explicitly whether a closed
   store or another district should empty a merchandised rail.
4. Delete or wire the fields marked dead above (`titleTa`, `seeAllCategoryId`, banner coupon,
   `preset.ratio/paged/fullBleed/cardWidth/imageAspect/chipRail/batchMount/variant/action`,
   `order`, `items`, `categoryId`, `subCategoryId`, `railImageUrl`, `iconUrl`, `metadata`).
