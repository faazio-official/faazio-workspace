# SDUI `productRail` — authoring, wire payload and X-axis rail spacing

**Status:** forensic trace, read-only — this document changes no code.
**Trace base:** `bc57a9b`, branch `fix/sdui-category-scope-and-mart-rails`.
Cited `file:line` anchors move; re-check with `rg -n` before acting on an older branch.
**Supersedes** the parts of [`docs/architecture/sdui-product-rail-zero-items.md`](docs/architecture/sdui-product-rail-zero-items.md)
that describe Mart as a fixed client registry — see §7.

## Verdict in one paragraph

A `productRail` carries **no geometry at all**: the Studio publishes copy, a data source, a
`limit` and an optional CTA, and the `preset` it writes is `{}`
(`client/web/platform/src/lib/sdui/studio.ts:146-154`). The Go compile pass hydrates the section's
rows id-only and ships one array of sections with a `products[]` per section
(`server/gateway/internal/contracts/contracts.go:919-931`). Both apps then draw that rail with the
**same card width rule** — `railCardWidth()` = `floor((W − gutter 12 − gap 8·3) / 3.15)`, i.e. 107 dp
and an 18 dp peek of the fourth card at `W = 375` (`client/mobile/src/theme/cards.ts:60-66`) — and the
**same `gap: hs(8)`** between cards. The only X-axis difference between Main Home and Mart is the rail's
**trailing inset** (`hs(4)` vs `hs(12)`), which shows only when the rail is scrolled to its end, plus a
`vs(8)` band above the Mart rail. Neither rail snaps.

---

## 1. Super Admin SDUI Studio — how a `productRail` is authored

### 1.1 The screen switch

- `STUDIO_SCREENS` — **Main Home → `home`**, Mart Home → `mart`, Food, Pharma
  (`client/web/platform/src/lib/sdui/studio.ts:9-14`).
- There is no per-vertical "screen": every publish sends `screen: "home"`
  (`client/web/platform/app/admin/super/sdui/page.client.tsx:539-542`, `:571-573`), and
  `SDUI_SCREENS = ["home"]` (`client/web/platform/src/lib/sdui/layoutSchema.ts:16-17`).

### 1.2 The palette entry (no geometry)

`client/web/platform/src/lib/sdui/studio.ts:146-154`:

```ts
{
  key: "productRail",
  label: "Product Rail",
  hint: "Horizontal product cards with a 3.15-card peek.",
  idPrefix: "rail",
  title: "New rail",
  preset: {},
  wireframe: { glyph: "rail", cards: 3, peek: 0.15 },
}
```

The module's own note (`studio.ts:131-135`) states that only the authored grid width travels in
`preset`; hero ratio, card width, image aspect and chip rail are locked in the app. A `productRail`
therefore publishes `preset: {}`.

A new section is created by `makeSection` (`studio.ts:281-311`): `fillMode: "auto"`, `limit: 12`,
`hideWhenEmpty: true`, `taxonomyCategoryIds: []`, `productIds/storeIds/chips/banners/campaigns: []`.

### 1.3 The surface rides on the id prefix, not on a field

On a non-Main-Home surface the Studio **prefixes the new id with the screen name**
(`page.client.tsx:390-404`): a Mart rail is `martRail1`. The Studio never writes a per-section
`vertical`/`screen` (only the envelope carries `vertical: screen`), although the schema would accept one
(`layoutSchema.ts:348-350`). The gateway then assigns the rail to Mart by the id prefix
(`server/gateway/internal/sdui/layouts.go:114-133`, prefix branches at `:125-130`).

### 1.4 What the inspector exposes (`SectionInspector.tsx`)

A `productRail` is data-driven (`studio.ts:82-88`, `:227-230`), so the whole data block is live —
`client/web/platform/src/components/sdui/studio/SectionInspector.tsx:551-834`:

| Control | Inspector lines | Stored keys |
| --- | --- | --- |
| Data source | `:553-573` | `fillMode` + `sort` (`withMode`, `studio.ts:383-398`) |
| Categories / leaves | `:575-618` | `taxonomyCategoryIds` |
| Pinned products | `:620-648` | `productIds` |
| Sort order | `:650-672` | `sort` |
| Max distance + inline sponsored | `:674-729` | `maxDistanceKm`, `allowSponsored`, `maxAds` |
| Max items | `:731-747` | `limit` |
| "View all ›" + route | `:749-833` | `seeAllLabel`, `seeAllRoute` |

Geometry is displayed read-only because it is the native preset — only `audienceGrid` owns a writable
`columns` control (`:317-345`); the header comment says so (`:3-13`).

### 1.5 The exact publish call

`publishLayout` (`page.client.tsx:474-548`) builds `payload = { schema_version, header_theme, widgets }`,
validates it (`:529-535`), then attaches the sections (`:542`) and calls
`publishSduiLayout({ vertical: screen, screen: "home", districtId, payload, note, idempotencyKey })`
(`:538-545`). Wrapper: `client/web/platform/src/lib/api/sduiLayouts.ts:87-113`
(`district_id` canonicalised at `:285-288`; `payload: { ...input.payload, sections }` at `:109`).

---

## 2. The exact JSON sent to `POST /admin/sdui/layouts/publish`

### 2.1 Main Home (`vertical: "home"`, `screen: "home"`)

```json
{
  "vertical": "home",
  "screen": "home",
  "district_id": "",
  "note": "SDUI Studio: header theme + sections",
  "payload": {
    "schema_version": "1.2",
    "header_theme": {
      "background_hex": "#1627E9",
      "search_bar_bg_hex": "#FFFFFF",
      "status_bar_style": "light"
    },
    "widgets": [],
    "sections": [
      {
        "id": "rail1",
        "title": "New rail",
        "subtitle": "",
        "accent": "#1627E9",
        "kind": "productRail",
        "fillMode": "auto",
        "limit": 12,
        "preset": {},
        "taxonomyCategoryIds": ["sub_v3_sm_snacks"],
        "hideWhenEmpty": true,
        "sort": "discount",
        "seeAllLabel": "View all",
        "seeAllRoute": "faazio://mart",
        "productIds": [],
        "storeIds": [],
        "chips": [],
        "banners": [],
        "campaigns": []
      }
    ]
  }
}
```

### 2.2 Mart Home (`vertical: "mart"`, `screen: "home"`)

Same envelope and same section body, with two differences only — the envelope `vertical`, and the
surface-prefixed id:

```json
{
  "vertical": "mart",
  "screen": "home",
  "district_id": "",
  "note": "SDUI Studio: hero + header + sections",
  "payload": {
    "schema_version": "1.2",
    "header_theme": { "background_hex": "#0F766E", "search_bar_bg_hex": "#FFFFFF", "status_bar_style": "dark" },
    "widgets": [],
    "sections": [
      {
        "id": "martRail1",
        "title": "New rail",
        "accent": "#1627E9",
        "kind": "productRail",
        "fillMode": "auto",
        "limit": 12,
        "preset": {},
        "taxonomyCategoryIds": [],
        "hideWhenEmpty": true,
        "productIds": [],
        "storeIds": [],
        "chips": [],
        "banners": [],
        "campaigns": []
      }
    ]
  }
}
```

The shipped rails differ from a Studio rail only in their legacy preset and limit
(`server/gateway/internal/sdui/default_layout.json`): Main Home `dealsOfDay` `:149-179`
(`preset: {"columns":"rail","peek":true}`, `limit: 6`), Mart `martDeals` `:511-530` and
`martEssentials` `:531-564` (same preset, `limit: 12`).

### 2.3 What can reject that publish

- Section schema (`layoutSchema.ts:295-351`): `preset` is a free record (`:342`) — **geometry is not
  validated**, only bounded server-side (2 KiB / 16 keys / depth 1, `handler.go:313-318`).
- Envelope: `publishRequest` (`server/gateway/internal/sdui/control_handler.go:409-471`); strict
  unknown-field decode (`control.go:197-217`); `validSections` bounds and `sectionKinds`
  (`handler.go:300-420`, kinds `:328-339`); one version row + cache/edge flush (`control_handler.go:458-470`,
  `:581-648`). Idempotency key dedupes the click (`control_handler.go:450-457`).

---

## 3. Go gateway — `GET /sdui/home` and `GET /sdui/mart`

### 3.1 Routes and scope

- `GET /sdui/home` → `h.home` → `service.HomeGeo` (`server/gateway/internal/sdui/handler.go:45`, `:107-118`).
- `GET /sdui/mart` → `h.mart` → `service.MartGeo` (`handler.go:46`, `:122-133`) →
  `compileWith(verticalMart, …, cache.SduiMart)` (`service.go:387-389`).
- District = `?district=` else `X-District-Code` (`handler.go:67-72`); `lat/lng` trimmed and validated
  (`:77-96`), symmetry tag on the ETag (`:100-105`).

### 3.2 Layout resolution

`layouts.go:42-63` (`Home`, `HomeFor`), `:68-91` (`resolve`): a scope with no document serves the
shipped sections for that surface (`:70-74`, split by `surfaceOf` at `:96-109`), and a document without
`sections` falls back the same way (`:82-89`).

### 3.3 The compile pass

`service.go:552-587` (`compileWith`: cache → `layoutSections` → `compileDraftWith`, cached per
locale+district, `:585`) and `service.go:840-991` (`compileDraftWith`):

1. `NormalizeKinds` stamps `kind` on legacy rows (`:843`, `legacy.go:70-81`).
2. Drops `hidden`, out-of-window and out-of-district sections (`:846-857`, `SectionLive`
   `legacy.go:135-164`).
3. Drops sections of another surface: `surfaceOf(section) != vertical` (`:859-868`) — this is what lets a
   Studio `martRail1` reach `/sdui/mart`, while `homeFeed` strips every vertical-owned id from
   `/sdui/home` (`:341-350`). `martSectionIDs` (`:124-128`) is now only a fallback for documents
   without `vertical` (`layouts.go:118-131`).
4. One batch join per surface (`:873-885`), then per section: pinned products (`:889-899`), the fill
   recipe (`:276-306`, `fillableKinds:245-250`, `sectionApp:255-266`), dishes/cuisines (`:905-910`),
   served chip rows (`:911-935`), `most_bought` ranking (`:938-943`), variant fold (`:948`),
   **the authored `limit` cap** (`:949-954`), `hideWhenEmpty` defaulted `true` for a filled rail
   (`:969-973`), distance (`:979-984`), sponsored slots (`:985`, slots 2 and 5 —
   `:766-798`), availability restamp (`:989`, `:1004-1013`).

`fillSource.top` trims the pool after ranking (`:1051-1062`), so the cap keeps the intended rows.

### 3.4 The wire body

`bundled` type: `contracts.HomeSection` = embedded `SduiSection` + `products[]` (+ `stores`,
`dishes`, `cuisines` when non-empty) — `contracts.go:919-931` with the section fields at `:417-483`
and the product row at `:111-170`.

`writeFeed` (`handler.go:159-162`) → `httpx.JSON(sections)`: a **bare array**, ETag `"mart-v<version>"`
(`writeJSON`, `:178-186`). Section keys stay camelCase because `Payload.Sections` is stored and served
verbatim (`control.go:168-172`).

```json
[
  {
    "id": "martDeals",
    "title": "Deals of the Day",
    "accent": "#F25C3D",
    "kind": "productRail",
    "fillMode": "auto",
    "limit": 12,
    "preset": { "columns": "rail", "peek": true },
    "productIds": [],
    "hideWhenEmpty": true,
    "products": [
      {
        "id": "p_…",
        "app": "MART",
        "category": "…",
        "name": "…",
        "searchTokens": [],
        "price": 120,
        "originalPrice": 150,
        "rating": 4.3,
        "emoji": "🥛",
        "image": "https://img.faazio.com/…",
        "desc": "…",
        "badge": "…",
        "shop": "…",
        "storeId": "…",
        "availabilitySlots": [],
        "isAvailableNow": true,
        "netQty": 500,
        "netUnit": "g",
        "unit": "500 g",
        "stock": { "…": "…" }
      }
    ]
  },
  {
    "id": "martRail1",
    "title": "New rail",
    "accent": "#1627E9",
    "kind": "productRail",
    "fillMode": "auto",
    "limit": 12,
    "preset": {},
    "taxonomyCategoryIds": ["sub_v3_snacks"],
    "sort": "discount",
    "seeAllLabel": "View all",
    "seeAllRoute": "faazio://mart",
    "productIds": [],
    "hideWhenEmpty": true,
    "products": []
  }
]
```

`subtitle`, `storeIds`, `chips`, `banners`, `campaigns`, `vertical`, `screen`,
`activeFrom/activeTo`, `activeWindows`, `maxDistanceKm`, `allowSponsored/maxAds`, `districtIds`,
`titleTa` are `omitempty`, so they surface only when authored (`contracts.go:419-483`).

---

## 4. Customer app rendering and the X-axis spacing audit

### 4.1 Main Home (`HomeTabScreen.tsx` / `HomeView.tsx`)

- Read: `gateway.getHomeFeed()` (`client/mobile/src/services/api/GatewayClient.ts:2333-2337`), typed
  `HomeFeedSection = SduiSection & { products, stores?, layout?, dishes?, cuisines? }` (`:511-520`).
- Hook: `useHomeFeed` (`client/mobile/src/features/home/hooks/useHomeFeed.ts:51-128`).
- Rows: `HomeView.tsx:248-285` — every authored field forwarded verbatim, `chipProducts` built at
  `:280-284`.
- Dispatch: `renderSection` (`HomeView.tsx:345-452`) with `widget = kind ?? LEGACY_KIND[id]`
  (`:348`, map `:122-153`):
  - `productRail` → `:391-394` — `drops && emptyRail ? null : <DealsOfDaySection … />`
  - `geoRail` (`nearbyOffers`) → `NearbyOffersSection` `:415-418`
  - `recentRail` → `RecentlyViewedRailSection` `:401-414`
  - `storeRail` → `MostRatedRestaurantsSection` `:397-400`
- Feed list: `Animated.FlatList` (`:485-513`) with `contentContainerStyle` = `paddingTop` + `paddingBottom`
  only (`:528-530`) — **the rail's `hs(12)` is the single left-edge owner**, matching
  `SectionHeader`'s `paddingHorizontal: hs(12)` (`sections/common.tsx:146-153`).

**`DealsOfDaySection`** (`client/mobile/src/features/home/sections/DealsOfDaySection.tsx`):

- Structure: `SectionHeader` then `<ScrollView horizontal showsHorizontalScrollIndicator={false}
  contentContainerStyle={styles.scroll}>` (`:39-45`); cards `:46-69`.
- Card width: `const railWidth = useRailCardWidth()` (`:34`) → `width={railWidth}` (`:54`),
  `variant="rail"`, `imageAspect={1}`, `nameLines={2}`, `compactPrice` (`:53-62`).
- **X-axis container style (`:77-84`):**

```ts
scroll: {
  paddingLeft: hs(12),
  paddingRight: hs(4),
  paddingBottom: SPACE.BLOCK, // vs(8)
  gap: hs(8),
}
```

No item margin, no `snapToInterval`, no `decelerationRate`.

### 4.2 Card geometry (both surfaces)

`client/mobile/src/components/shared/ProductCardBase.tsx:89-99`: `width: width || (isRail ?
PRODUCT_CARD_WIDTH : …)` (`:90`), `borderRadius: ms(16)`, `borderWidth: 1`, `marginBottom: 0` for a
rail (`:95`), image aspect via `aspectRatio` (`:131`). **The card contributes no horizontal margin**, so
the container `gap` is the only inter-card space.

Width rules (`client/mobile/src/theme/cards.ts`):

- `PRODUCT_CARD_COLUMNS = 3`, `PRODUCT_CARD_GAP = hs(8)` (`:13-14`)
- 3-up grid: `(SCREEN_W − hs(16)·2 − gap·2) / 3` (`:15-16`) → 109 dp at 375
- **rail (`:60-66`)**: `floor((W − gutter 12·scale − gap 8·scale·3) / 3.15)`, `RAIL_VISIBLE_CARDS = 3.15`
  (`:28`), reactive via `useWindowDimensions` (`:69-72`)
- `hs/vs` scale against the 375×812 baseline (`client/mobile/src/utils/responsive.ts:4-31`)

At `SCREEN_W = 375`: gutter 12, gap 8, **card 107 dp**; the third card ends at 349, the fourth starts at
357 → **18 dp of the next card visible**. At 393: gutter 12.58, gap 8.38, card 112 dp.

Sibling rails are geometrically identical (`useRailCardWidth` + `paddingLeft hs(12)` + `paddingRight
hs(4)` + `gap hs(8)`): `NearbyOffersSection.tsx:93`, `:135-141`; `RecentlyViewedRailSection.tsx:25`,
`:76-81` (via `GUTTER`, `theme/spacing.ts:33`).

The **store rail differs**: `MostRatedRestaurantsSection.tsx:103-114` uses no `gap`; each row is
`width: hs(280)` with `marginRight: hs(12)`.

### 4.3 Mart Home (`FaMartScreen.tsx` / `martService.ts` / `martFeedSections.ts`)

- Read: `gateway.getMartFeed()` (`GatewayClient.ts:2343-2350`).
- `fetchMartFeed` (`client/mobile/src/features/ecommerce/services/martService.ts:171-234`): three legs
  settle independently (`:172-180`); a rejected feed is reported, never flattened into "the admin's rails
  are empty" (`:185-186`, `:226-233`).
- `MartFeedSection` (`:35-52`) and the mapping of **every published section, in document order**
  (`:212-224`, `deals: section.products.map(dealFromProduct)` `:73-92`).
- `martFeedSections.ts:30-40` now names only the two **client-owned** sections (`sponsoredShowcase`
  paid, `vendors` footer) — the rails themselves are the published document.

Renderer: `FaMartScreen.tsx:384-444`

- skip the hero (`:385`), skip a section with no rows (`:386`)
- `martEssentials` → `DailyEssentialsRail` (`:387-404`)
- any section with `stores` → `LocalVendorRail` (`:405-413`)
- `martDeals` → `DealsOfDayRail` (`:414-428`)
- **everything else, including a Studio `martRail1`** → `DealsOfDayRail` with
  `title={section.title || 'Offers'}` and `deals={pricedSection(section)}` (`:429-443`, `:357`)

List assembly `:448-454`; `FlatList` `:589-614`; `feedContent` is `paddingBottom` only (`:636-639`).

**`DealsOfDayRail`** (`client/mobile/src/features/ecommerce/components/mart-home/DealsOfDayRail.tsx`):

- `cardWidth = useRailCardWidth()` (`:37`) → `MartDealCard width={cardWidth}` (`:55`), which renders
  `ProductCardBase variant="rail" imageAspect={1}` (`MartDealCard.tsx:59-75`).
- Wrapper: `View style={styles.wrap}` = `paddingVertical: vs(8)` (`:84-86`) around
  `MartSectionHeader` (`:68`) + `<ScrollView horizontal …>` (`:69-74`).
- **X-axis container style (`:83-92`):**

```ts
scroll: {
  paddingHorizontal: hs(12),
  paddingBottom: vs(4),
  gap: hs(8),
}
```

`DailyEssentialsRail` is the same harness (`:37`, `:69-77`, `:83-92`); its header pads `GUTTER` +
`SPACE.BLOCK` vertically (`MartSectionHeader.tsx:42-50`).

### 4.4 Side-by-side

| | Main Home `productRail` | Mart `productRail` (`martDeals` / Studio rail) |
| --- | --- | --- |
| component | `DealsOfDaySection.tsx:18` | `DealsOfDayRail.tsx:25` |
| scroller | `ScrollView horizontal` (`:45`) | `ScrollView horizontal` in `View(paddingVertical vs(8))` (`:66-77`, `:84-86`) |
| left inset | `paddingLeft hs(12)` (`:79`) | `paddingHorizontal hs(12)` (`:88`) |
| trailing inset | `paddingRight hs(4)` (`:80`) | `hs(12)` (`:88`) |
| inter-card X | `gap hs(8)` (`:82`) | `gap hs(8)` (`:90`) |
| bottom padding | `SPACE.BLOCK` = vs(8) (`:81`) | vs(4) (`:89`) |
| card width | `useRailCardWidth()` (`:34`) | `useRailCardWidth()` (`:37`) |
| card margin | none (`ProductCardBase.tsx:89-97`) | none |
| peek at rest | 18 dp @ 375 | 18 dp @ 375 |
| snap / deceleration | none | none |
| card component | `MartProductCard variant="rail"` (`:49-56`) | `MartDealCard` → `ProductCardBase variant="rail"` (`MartDealCard.tsx:59-75`) |

**Same width rule, same `hs(8)` gap, same 1:1 image, same 18 dp peek.** The visible difference is the
rail's **end-of-scroll trailing inset** (`hs(4)` on Main Home vs `hs(12)` on Mart, i.e. 4 dp vs 12 dp
after the last card) plus the `vs(8)` band and its own header on Mart. Snapping exists only in
`SponsoredAdsSection.tsx:104-105` (`snapToInterval`/`decelerationRate="fast"`) and the hero
(`AdBannerSection.tsx:128` `pagingEnabled`).

---

## 5. Reference proportions used elsewhere in `client/mobile`

- Dining `storeRail`: fixed `width: hs(280)` + `marginRight: hs(12)`, no `gap`
  (`MostRatedRestaurantsSection.tsx:103-114`).
- Studio canvas mirror (`client/web/platform/src/components/sdui/studio/CanvasSections.tsx:26-31`):
  `CARD_W = 111.67` (the 3-up **grid** width), `RAIL_PEEK = 3.15`, `STORE_W = 280`; the canvas rail is
  `flex gap-2 overflow-x-auto` with fixed `CARD_W` (`:126-137`).

---

## 6. Findings worth acting on

1. **The Studio preview card is 4.7 dp wider than the shipped rail card.** `CARD_W = 111.67` is the 3-up
   grid width (`CanvasSections.tsx:26-27`), while the device rail card is `railCardWidth()` = 107 dp at 375
   (`cards.ts:60-66`). The canvas rail therefore cannot show the real 3.15 peek.
2. **The Studio never authors geometry, so `preset` is dead weight for a `productRail`.** It publishes
   `{}` (`studio.ts:152`) and no app reader consults `preset` for that kind; only `geoRail` reads
   `radiusKm`/`liveGeo` and `audienceGrid` reads `columns`. The legacy shipped presets
   (`{"columns":"rail","peek":true}`, `default_layout.json:519-522`) prove the point: nothing reads them.
3. **Surface ownership of a Studio rail is an id-prefix convention.** It works (`page.client.tsx:390-404`
   → `layouts.go:125-130`) but is invisible in the published JSON; authoring `vertical` (already allowed
   by `layoutSchema.ts:348`) would make the document say what it means.
4. **Trailing inset is inconsistent between the two homes** (`hs(4)` vs `hs(12)`) even though both rails
   use the same width formula — the last card sits 8 dp closer to the edge on Main Home.
5. **A Studio Mart rail falls back to the title `'Offers'`** (`FaMartScreen.tsx:431`) while `martDeals`
   falls back to `'Deals of the Day'` (`:417`); the two read as different merchandising surfaces for the
   same widget.
6. **Neither rail snaps**, so a 3.15-card rail has no scroll stop; only the sponsored shelf and the hero
   page.

---

## 7. Where this trace corrects the existing doc

[`docs/architecture/sdui-product-rail-zero-items.md`](docs/architecture/sdui-product-rail-zero-items.md)
was traced before the Mart screen drew the published document. Its divergence 6 ("the Mart home screen
renders a fixed registry") is **no longer true**: `martService.ts:212-224` maps every published section and
`FaMartScreen.tsx:429-443` draws an unknown `productRail` under its own title, so a Studio Mart rail does
reach the screen. Its §1.1 (the picker hardcoded to the MART tree) is also stale — the picker now follows
the edited surface (`page.client.tsx:168`, `useStudioCategoryTree(screen)`).

Still valid, and not covered here: the SQL predicate diff (`catalog/repo.go` `newestActive` vs
`ByStorePage`), which decides whether a rail resolves rows at all — a different question from how those
rows are laid out.

---

## 8. How to re-check without guessing

- What the app will draw for an unsaved draft: `page.client.tsx:303-326` → `previewSduiSections` →
  `POST /admin/sdui/preview` (`server/gateway/internal/sdui/handler.go:60`, `service.go:993-998`). Preview
  skips the surface filter, so a populated canvas with an empty phone points at surface/cache, not at SQL.
- What is actually stored: `GET /sdui/layout?vertical=…&screen=home&district_id=…&include=sections`
  (`control_handler.go:209-255`), which never touches the compile cache.
- What is actually served: `curl -s '…/sdui/mart?district=XYZ'` and read the array — an absent section is
  a filter or a `limit: 0`, an empty `products[]` is a fill/`hideWhenEmpty` answer.
