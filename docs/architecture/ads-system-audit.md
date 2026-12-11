# Ads & Sponsored Placements — end-to-end audit

**Status: point-in-time audit (read-only).** Every claim below was read from the cited line; nothing
was executed, and no file under `client/` or `server/` was changed to produce it. Re-verify the
`file:line` citations before acting on a finding: this page is evidence, not an authority — the
authorities stay `mvp-backend.md`, `monolith-breakdown.md` and `db-schema.md`.

Scope: `client/mobile/src`, `client/web/platform/app/{seller,admin/super}/{ads,sdui}`,
`server/gateway/internal/{ads,sdui}`, `server/supabase/migrations/0160*`, `0165*`.

**Headline:** the system is three disconnected halves. (1) A working CPC billing engine that the
customer app reaches on exactly two screens; (2) a seller wizard that sells three placement keys, one of
which no screen reads and two of which render in the wrong place; (3) a Super-Admin console that
controls price only, sitting beside an SDUI Studio that controls the surfaces, with no shared state — and
an SDUI "inline sponsored" path that serves paid rows with no label, no billing and no measurement.

---

## 1. Customer app ad surfaces

### 1.0 Inventory (what actually calls the ad plane)

`GET /ads/live` is called from exactly one place in the app: `useSponsoredAds`
(`client/mobile/src/hooks/useSponsoredAds.ts:32-41`) → `gateway.getSponsoredProducts`
(`services/api/GatewayClient.ts:1939-1951`) → `getLiveAds` → `GET /ads/live?slot=&district=`
(`GatewayClient.ts:1926-1930`). Three components mount that hook:

| # | Surface | Component | Placement key requested |
|---|---|---|---|
| A | Main Home `adShelves` widget | `features/home/sections/SponsoredAdsSection.tsx` | `HOME_TOP` (preset-overridable) |
| B | Main Home `adRail` widget | `features/home/sections/SponsoredRailSection.tsx` | `HOME_TOP` (hard-coded) |
| C | Mart Deals landing header | `features/ecommerce/DealsLandingScreen.tsx` | `SECTOR_RAIL` |

Everything else (`AdBannerSection`, Food, Pharma, Search, Mart home) is **not** an ad-engine surface.

### 1.A Main Home — "Hot Brand Deals" carousel (`adShelves`)

- **Endpoint/placement:** `GET /sdui/home` supplies the section; the section's `preset.placement` selects
  the ad plane, default `HOME_TOP` (`SponsoredAdsSection.tsx:179-186`, `const PLACEMENT = 'HOME_TOP'` at
  `:28`; default document `preset.placement: "HOME_TOP"` at
  `server/gateway/internal/sdui/default_layout.json:35-39`). The shopper's district comes from
  `useServiceabilityStore.districtCode` (`:185`). So: `GET /ads/live?slot=HOME_TOP&district=<code>`.
- **Render:** no ad card anatomy — the paid row is `AdProductCard` (`cards/AdProductCard.tsx:28-51`),
  which forwards to `MartProductCard variant="rail"` with `showRating={false} showBadge={false}`. Two
  stacked carousels per section, split by `ad.app === 'FOOD'` (`SponsoredAdsSection.tsx:191-197`,
  rendered `:226-227`), 3-up per slide, one-card paging, 4.5 s auto-advance (`:25-26`, `:44-149`).
- **"Ad"/"Sponsored" label:** **none.** No badge on the card (`MartProductCard.tsx:7-29` has no
  disclosure prop; `components/shared/ProductCardBase.tsx` has no sponsored handling). The only header
  text is the SDUI title — by default the editorial string "Hot Brand Deals" (`default_layout.json:29`),
  which is not a disclosure. The only "label" in this component is the accessibility value (`:59-60`,
  `:134-140`).
  - This contradicts three separate comments: `SponsoredAdsSection.tsx:154` ("Cards carry the AD
    disclosure"), `AdProductCard.tsx:26` ("The AD disclosure is owned by the shelf header
    (`SponsoredAdsSection`), not by the card"), and `docs/architecture/monolith-breakdown.md:377-379`.
- **Impression tracking:** fires. `useSponsoredAds` walks the fetched rows and
  `POST /ads/events {slotId, event:'impression', deviceId}` once per slot per device per IST day
  (`useSponsoredAds.ts:65-92`; local ledger `services/adsLedger.ts:63-85`; transport
  `GatewayClient.ts:1960-1980`). It is **not viewability-gated**: it fires as soon as the fetch
  resolves, before the shelf is on screen, while the app's organic view counter does use a viewability
  hook (`hooks/useViewableTracking.ts:15-18`, mounted only for organic grids, e.g.
  `ecommerce/FaMartScreen.tsx:180-182`). A shelf far below the fold bills an impression on paint.
- **Click tracking:** fires, and reaches the backend. Card press → `reportClick`
  (`SponsoredAdsSection.tsx:117-120`) → `POST /ads/events {event:'click'}` (`useSponsoredAds.ts:96-102`)
  plus `setLastClickedSlotId` for checkout attribution (`services/adsAttribution.ts:8-10`).
- **Drop-out rule:** ads whose `productId` does not resolve in the catalog join are dropped before
  measurement (`GatewayClient.ts:1941-1950`) — an unresolvable ad is invisible and unbilled.
- **Empty state:** `"No sponsored picks in your area right now."` (`:222-223`). The other shelf
  collapses to `null` instead (`components/shared/SponsoredRail.tsx:141`) — two different fill-rate
  behaviours for the same paid plane.

### 1.B Main Home — "Sponsored" rail (`adRail`)

- **Endpoint/placement:** `GET /ads/live?slot=HOME_TOP&district=<code>`. `SponsoredRailSection` defaults
  `placement = 'HOME_TOP'` (`SponsoredRailSection.tsx:23`), and `HomeView` passes only the authored
  copy/geometry — `preset` is forwarded but `placement` is never read (`HomeView.tsx:355-367`,
  `:395-396`). The default document's `sponsoredRail` section sets `preset.placement: "HOME_TOP"`
  (`default_layout.json:184-193`), so today it matches by accident; **if an admin publishes `adRail` with
  `placement: SECTOR_RAIL`, the app keeps requesting `HOME_TOP`.**
  - The Studio's own inspector asserts the opposite: "The ad read is the SECTOR_RAIL placement
    server-side, so the section carries no placement of its own"
    (`client/web/platform/src/components/sdui/studio/SectionInspector.tsx:913-914`). Neither half of that
    sentence is true.
- **Render:** `UniversalFeedCard variant="rail"`, `showRating={false} showBadge={false}`
  (`SponsoredRailSection.tsx:60-79`), horizontal `FlashList` (`SponsoredRail.tsx:156-165`).
- **Label:** the only visible "Sponsored" text in the whole app — header `"Sponsored picks"`
  (`SponsoredRail.tsx:63`, `:145-147`). It is a section title, not a per-card disclosure; a shopper
  scrolling into the middle of the rail sees paid cards with no marker.
- **Tracking:** impression + click, same hook, same behaviour as 1.A — including the non-viewability
  impression.
- **Duplicate fill:** with the default document, Home renders **both** `hotBrandDeals` (`adShelves`,
  `HOME_TOP`, `default_layout.json:28-39`) **and** `sponsoredRail` (`adRail`, `HOME_TOP`, `:184-193`).
  Both request the same placement, so the same paid products appear twice on one screen, shuffled
  independently (`SponsoredAdsSection.tsx:35-42`, `:191-197`). Impressions are deduped per slot per day
  server-side, so this is a merchandising defect, not a double bill: it makes the paid shelf look like
  spam and doubles the chance of an accidental billed click.

### 1.C Main Home — hero banner (`heroCarousel`)

- **Source:** the SDUI document's feed-plane `banners` array, falling back to the layout-plane hero
  (`GET /sdui/layout` → `SduiHeroBand`) — `AdBannerSection.tsx:76-159`, gate `bannerGate.ts:10-13`,
  wired at `HomeView.tsx:372-380` with `allowLayoutHero={id === 'adBanner' || id === 'hero_home'}`.
- **Not an ad placement:** no `GET /ads/live`, no placement key, no impression, no click, no billing. It
  is super-admin-authored inventory only. Click-through resolves product/store/coupon/sub-app targets
  (`AdBannerSection.tsx:88-119`), with a dead poster staying inert by design.
- **Copy mismatch:** `PAGE_CATALOG.md:341` and `PENDING_WORK.md:107-110` call these heroes "paid"/`FOOD_HERO`
  ad banners. They carry no money and no seller.

### 1.D Mart

- **`FaMartScreen` has zero paid placements.** Its section switch handles `heroCarousel` (→ `null`,
  drawn by the wrapper), `productRail`, `storeRail`, `promoPair` and drops everything else
  (`FaMartScreen.tsx:277-340`). There is no `adShelves`/`adRail` case, and `SponsoredRail` is not
  imported.
- **`SPONSORED_SHOWCASE` is never requested by the customer app.** The only occurrence outside the
  seller portal/admin code and the server is a unit test
  (`components/shared/__tests__/sponsoredRailAdd.test.tsx:57`). `PAGE_CATALOG.md:315` (M2: "Sponsored
  picks shelf … `SPONSORED_SHOWCASE` … `MartProductCard variant="rail" showAdLabel`") describes a shelf
  and a prop (`showAdLabel`) that exist nowhere in the app (`MartProductCard.tsx:7-29`).
  `PAGE_CATALOG.md:328` also cites `features/ecommerce/services/martFeedSections.ts`, which does not
  exist (only `services/martService.ts`).
- **`DealsLandingScreen`** (`SECTOR_RAIL`) is the only Mart-side paid surface:
  `SponsoredRail placement="SECTOR_RAIL"` (`DealsLandingScreen.tsx:328-353`) mounted as
  `ListHeaderComponent` when `mode === 'discounts'` or `isListMode` (`:395-405`). It does **not** render
  in `campaign` mode. Impression/click identical to 1.B; label "Sponsored picks".
- The vendor drill-in ("Discounted Products") is organic and unlabelled by design
  (`PAGE_CATALOG.md:320-322`), and correctly has no ad call.

### 1.E Food — **no sponsored placement exists, at all**

- `FoodHomeScreen` builds its body from `useRestaurantFeed()` plus an SDUI hero
  (`FoodHomeScreen.tsx:46`, `:62`, `:75`); it never imports `SponsoredRail`/`useSponsoredAds` and never
  calls `/ads/live`. There is no sponsored restaurant row and no sponsored dish rail.
- The `foodHero` band is a super-admin SDUI poster (`default_layout.json:468-480`), not a seller ad.
  `PAGE_CATALOG.md:341` calling it a "paid ad banner" is wrong.
- Consequence: a FOOD seller can buy `HOME_TOP`/`SPONSORED_SHOWCASE`/`SECTOR_RAIL` (the engine accepts
  their dishes), but the customer can only ever meet that ad on Main Home — rendered in a **Mart** card
  (`AdProductCard` → `MartProductCard`) inside the `ad.app` split (`SponsoredAdsSection.tsx:191-197`),
  i.e. a restaurant dish painted with Mart pack/MRP chrome.

### 1.F Pharma — **no sponsored placement exists**

No `Sponsored*` import or `/ads/live` call anywhere in `features/pharma` (`PharmaScreen.tsx`,
`MedicalShopDetailsScreen.tsx`, prescription flows). `PAGE_CATALOG.md:372` states this and the code agrees.

### 1.G Search — **no sponsored placement exists**

- `createMartSearchConfig` defines one mode (`products`) with a server FTS pool and no ad slot
  (`features/search/configs/martSearchConfig.tsx:48-98`). Food and Pharma search behave the same;
  `SponsoredRail` appears in no search file.
- So there is no "sponsored result" tier anywhere: paid products are only reachable from a shelf, never
  from a query.

---

## 2. Seller web ads & wallet

### 2.1 What a seller can actually configure

Read from `client/web/platform/app/seller/ads/page.client.tsx` (+
`src/components/sellers/AdPlacementPreview.tsx`).

| Knob | Reality | Citation |
|---|---|---|
| Campaign types | exactly one: prepaid CPC campaign = budget cap + N (product × placement) items | `page.client.tsx:172-177`, `server/gateway/internal/ads/repo.go:655-744` |
| Placements | the 3 product rails only; `HOME_TOP` preselected | `AdPlacementPreview.tsx:18-39`, `page.client.tsx:53`, `:126-127` |
| Sector (`MART`/`FOOD`/`PHARMA`) | **not selectable** — `activeStore?.sector ?? "MART"`; used only to price the click and pick the filter tree | `page.client.tsx:66`, `:86-90`, `:68` |
| Targeting | district only: "All districts" or "My district · <code>" | `page.client.tsx:61-64`, `:354-384` |
| Keywords / search terms | none | absent from the whole page |
| Radius / geo | none (no lat/lng, no km) | absent |
| Categories/subcategories | **filter your own catalog while picking products**, not a targeting dimension | `page.client.tsx:97-124`, `:256-288` |
| Product vs store vs banner | **product only** — `ads.ad_order_items.product_id` is `not null`; no store/vendor/restaurant unit, no banner creative, no image/text upload | `0160_seller_ads_engine.sql:82-98`, `page.client.tsx:172-177` |
| Budget | one lifetime cap; must be ≤ current wallet balance; no daily cap, no pacing, no end date | `page.client.tsx:94-95`, `:404-423`, `:168-171`; `repo.go:680-682` |
| CPC / CPM | CPC only, **read-only**, quoted from the rate card; no bid, no CPM, no target-CPA, no floor | `page.client.tsx:386-402`, `:447-451` |
| Estimated clicks | `budget ÷ maxCPC across the picked placements` | `page.client.tsx:91-93`, `:413-416` |

The placement preview is honest about the three surfaces — and three of its claims are wrong against the
app (§1.A–1.D): "Home tab feed — the 12th section of 23, labelled 'Sponsored picks'" (the carousel has
no such label, and position comes from the published document, 2nd by default), "Mart home — first shelf
above Deals of the Day" (no customer surface reads `SPONSORED_SHOWCASE`), "Deals landing — reached from
any View all" (renders only in 2 of 4 modes).

### 2.2 Wallet

- Reads `GET /ads/wallet` (balance + lifetime top-up only) and `GET /ads/orders`, both polled live:
  `src/lib/api/hooks.ts:1150-1160`.
- Top-up: presets ₹299/999/2499 plus a custom amount; `POST /ads/wallet/topup` (`page.client.tsx:28`,
  `:137-153`, `:425-458`; `src/lib/api/index.ts:3849-3851`).
- **Top-up minimums disagree.** The page hardcodes ₹200 and blocks below it client-side
  (`page.client.tsx:139-142`, `:457`), while the server enforces the *largest* `min_topup_paisa` across
  every active rate row (`repo.go:546-559`). Raise one rate row to ₹500 and the seller's UI still says
  ₹200 and still lets the request through to a 400 `topup_failed` (`handler.go:363-367`).
- **There is no payment rail.** `Topup` is a self-declared ledger credit — the code says so:
  "test/settlement credit — no live card rail is called" (`repo.go:504-517`), with no amount ceiling, no
  idempotency key and no verification (`handler.go:349-371`). A seller typing ₹1,00,000 receives
  ₹1,00,000 of ad budget for free. The "prepaid" wallet is bookkeeping only, so ad spend is never
  revenue.
- **No GST on ad spend anywhere.** `ads.wallet_ledger` has `kind ∈ {TOPUP, CLICK, REFUND, ADJUSTMENT}` and
  no tax column; `ads.ad_clicks` has `cost_paisa` only (`0160:38-48`, `:116-128`). No GST invoice, no
  input tax credit, no `tax_invoices` row is ever created for an ad top-up, and the Super Admin has no GST
  knob for ads. The seller's "Spent"/"Revenue" columns are pre-tax figures with no document behind them.
- Deduction is per unique billable click (`repo.go:372-405`); the wallet is **not escrowed** — the campaign
  budget is only a ceiling, and every running campaign draws on the same balance (`repo.go:178`). Two
  campaigns each launched with the full balance both keep serving until the balance hits one CPC.
- Pause/resume/end: yes (`page.client.tsx:533-571` → `PUT /ads/orders/{id}`, `handler.go:424-467`).
  **No budget edit, no product/placement edit, no delete, no refund** (`SetOrderStatus` "never credits
  money back", `repo.go:850-864`; the `REFUND` ledger kind is unused). An `EXHAUSTED` campaign gets no
  Resume button (`page.client.tsx:546` tests only `PAUSED`) and cannot be re-funded in place — the seller
  must launch a second campaign.
- Stats a seller sees: views (free), clicks, CTR, spent, revenue, orders attributed
  (`page.client.tsx:505-531`). Two gaps: per-item placement and the locked CPC are never shown (only
  `items[0]?.name` and a count, `:489-491`), and `revenuePaisa`/`ordersAttributed` only move via the
  shopper's last-click slot (`repo.go:439-456`, called from `checkout/service.go:766-770`), so a campaign
  that converts on a different click path reads ₹0.
- Stale in-product help: `src/lib/help/hints.ts:165-168` and
  `src/lib/help/componentHints.seller.ts:47-60` still describe a five-step hero wizard, a "daily budget",
  and a "Request a slot" flow. None of that exists in the page.

### 2.3 "Does Seller Ads let a Food restaurant sponsor its store or dish?"

- A dish, yes — indirectly: dishes are `catalog.products` rows (`app = 'FOOD'`), and the campaign unit is
  a product (`repo.go:709-739`). The engine will serve it; the customer app can only show it on Main
  Home, in a Mart card (§1.E).
- A **store/restaurant, no** — there is no store-level ad unit in the schema or the wizard.
  `SPONSORED_SHOWCASE` is a *product* rail on the Mart home that the app does not render at all, so a
  restaurant has no way to buy the one thing a restaurant would want: prominence for its venue.
- Whichever store is "active" in the portal decides the sector, hence the CPC (₹2 MART vs ₹4 FOOD/PHARMA,
  `0160:148-157`). A seller with a mart and a restaurant quotes the same product from the portal tab they
  happen to have open.

---

## 3. Super Admin ads console & SDUI overlap

### 3.1 What `/admin/super/ads` controls today

Read from `client/web/platform/app/admin/super/ads/page.client.tsx` (235 lines) — this is the whole page.

| Capability | State | Citation |
|---|---|---|
| Rate card: CPC ₹ + min top-up per (placement × sector), saved one row at a time | **yes** | `:28-85`, `:118-148` → `PUT /ads/rate-card` (`src/lib/api/index.ts:3876-3883`) |
| KPI strip: wallet float, active campaigns, free views, clicks, CTR, "ad revenue" | yes, read-only | `:107-116` |
| Every seller wallet (balance, lifetime top-up, updated) | read-only | `:150-183` |
| Every campaign + budget/spent/views/clicks/CTR/revenue/status | read-only | `:185-230` |
| Campaign approval / rejection | **no** — campaigns are inserted `ACTIVE` at creation | `repo.go:703-705`; no control in the page |
| Pause / end / kill-switch a campaign | **no UI**, although the API supports it (`PUT /ads/orders/{id}`, `handler.go:424-467`) | page has no button |
| Floor CPC / cap / seller limit / frequency cap | **no** | absent from the page and from the schema |
| Refund / credit / adjust a wallet | **no** (`ADJUSTMENT`/`REFUND` kinds exist, nothing writes them) | `0160:27` |
| GST on ad spend | **no** | see §2.2 |
| Creative review / takedown | **no** — and the only takedown path is dead: `PUT /ads/slots/{id}` flips `ads.sponsored_slots`, which `Live` never reads | `handler.go:269-305`, `repo.go:164-189` |
| "Ad revenue" KPI | mislabelled: it sums `revenuePaisa` = attributed GMV, not ad income | `:97`, `:114` |

### 3.2 Authorization defects worth naming

- `GET /ads/slots`, `GET /ads/slots/{id}`, `GET /ads/orders`, `GET /ads/rate-card` require `ads.read`;
  `PUT /ads/slots/{id}`, `PUT /ads/rate-card`, `GET /ads/admin/overview` require `ads.manage`
  (`server/gateway/internal/platform/authz/authz.go:147-148`), enforced in `auth.Require`
  (`platform/auth/auth.go:236-246`).
- **`DISTRICT_ADMIN` cannot use any ads route**: its baseline holds no `ads.*` capability
  (`platform/auth/capabilities.json:121-128`), so `Require` 403s before the handler. Yet the ads handler
  is mounted with `auth.RequireRole(..., auth.RoleStateAdmin, ...)` and contains district scoping
  (`handler.go:44-55`, `:171-173`, `:226-228`, `:276`, `:329-332`). All of that district-admin code is
  unreachable — district admins can neither read the rail board nor moderate a slot, contrary to
  `handler.go:57` ("Moderation / platform control").
- `SUPER_SUB_ADMIN` **can** edit the rate card and slot statuses (`capabilities.json:97` lists
  `ads.manage`). Adding/changing platform ad prices is delegated to a sub-admin — a pricing decision that
  probably wants `owner-only` risk.
- Unmapped (so role-gated only): `POST /ads/slots`, `GET /ads/wallet`, `POST /ads/wallet/topup`,
  `POST /ads/orders`, `PUT /ads/orders/{id}`. This is what lets a seller self-credit a wallet with no
  payment (`POST /ads/wallet/topup` has exactly one guard: role == SELLER, `handler.go:350-353`).

### 3.3 Where `/admin/super/ads` and `/admin/super/sdui` duplicate or conflict

They own different halves of the same shopper surface and share nothing:

| Concern | `/admin/super/ads` | `/admin/super/sdui` |
|---|---|---|
| Does the rail exist at all? | not visible | owns section order, `adShelves`/`adRail` kinds, limit, collapse-when-empty, copy (`src/lib/sdui/studio.ts:17-80`, `SectionInspector.tsx:915-946`) |
| Which placement a rail reads | sells `HOME_TOP`/`SPONSORED_SHOWCASE`/`SECTOR_RAIL` | `adShelves` reads `preset.placement` in the app (`SponsoredAdsSection.tsx:179-186`); `adRail` ignores it (`SponsoredRailSection.tsx:23`) — while the inspector tells the admin the read is "SECTOR_RAIL server-side" (`SectionInspector.tsx:913-914`) |
| Hero banners/`heroCarousel` | not visible | authored here only — **`/admin/super/banners` does not exist** as a route (no folder under `app/admin/super/`; no nav entry in `components/layout/nav.ts`), contradicting `PENDING_WORK.md:136` |
| Inline sponsored rows in organic rails | not visible | `allowSponsored` + `maxAds` per section (`SectionInspector.tsx:696-729`, `lib/sdui/layoutSchema.ts:183-184`, `lib/api/sduiLayouts.ts:252-253`) → server promotes SECTOR_RAIL ads into slots 2/5 (`sdui/service.go:630-687`, `:702-746`), flagged `IsSponsored` (`contracts/contracts.go:153-156`) |
| Campaign ↔ section linkage | none: the admin board cannot see which section consumed a campaign | none: the Studio cannot see whether a `HOME_TOP` campaign exists for the rail |

Two concrete conflicts follow:

1. **The SDUI promotion is unlabelled and unbilled.** `contracts.go:155` claims "Only ever set
   server-side, so the phone's 'Ad' badge cannot be faked" — but `isSponsored` appears **nowhere** in
   `client/mobile/src`. The promoted row renders as an ordinary organic card, with no badge and no slot id,
   therefore no impression, no click, no debit. A seller pays nothing for those rows and a shopper cannot
   tell them apart. It is also off by default: no section in `default_layout.json` sets
   `allowSponsored`/`maxAds`.
2. **The same placement can be both a curated shelf and an ad plane** depending on whether an admin pinned
   rows: `authoredRows.length === 0` switches the section to the live plane
   (`SponsoredAdsSection.tsx:183-187`). Neither console can see which mode `hotBrandDeals` is in.

---

## 4. Backend ad engine, billing, and the cross-app mismatch matrix

### 4.1 `GET /ads/live` — ranking, filtering, selection

`handler.go:142-162` → `cache.AdsLive(placement, district)` (600 s, `cache.go:240-243` +
`TTLPublicPromo`, `cache.go:398`) → `Repo.Live` (`repo.go:164-203`).

```sql
from ads.ad_order_items i
join ads.ad_orders  o  on o.order_id = i.order_id
join ads.wallets    w  on w.seller_id = i.seller_id
join catalog.products p on p.id = i.product_id and p.status='ACTIVE' and p.deleted_at is null
join directory.stores st on st.id = p.store_id and st.is_live and st.approval_status='ACTIVE'
where o.status='ACTIVE'
  and w.balance_paisa >= i.cpc_paisa
  and o.spent_paisa + i.cpc_paisa <= o.budget_paisa
  and (cardinality(o.district_codes)=0 or $2 = any(o.district_codes))
  and exists (select 1 from inventory.stock s where s.product_id = p.id
              and coalesce(s.available,true) and coalesce(p.in_stock,true)
              and (s.expiry_date is null or s.expiry_date >= current_date))
  and ($1='' or i.placement::text = $1)
order by o.created_at desc, i.created_at desc
limit 50
```

- **Ranking: none.** No auction, no eCPM, no predicted CTR, no rotation, no pacing, no per-seller/per-store
  cap, no frequency cap, no dedupe across campaigns. Newest campaign wins every slot on every request
  (the app then shuffles client-side, `SponsoredAdsSection.tsx:35-42`). A seller who launched later
  outranks a seller who pays more; the "winner" of the 50-row cap is simply the most recent campaign.
- **Filters that exist:** campaign `ACTIVE`; wallet covers one click; budget has room; district (`{}` =
  everywhere, so a targeted campaign never serves an unknown-location shopper); product `ACTIVE` + not
  deleted; store `is_live` + `approval_status='ACTIVE'`; at least one `inventory.stock` row available,
  unexpired, with `p.in_stock`.
- **Filters that do not exist, despite being advertised or expected:**
  - **Store open/closed by hours.** `internal/storehours` exists and the SDUI compile pass uses
    `ActiveWindows`, but `Repo.Live` never consults it — an ad serves for a shop that is closed right now.
  - **Sector / vertical.** `i.placement` is a single three-value bucket shared by MART, FOOD and PHARMA
    (`0160:5-13`). The seller's sector only changes the price (`RateFor`, `repo.go:634-650`). A pharma ad
    can land in the Mart carousel.
  - **State.** `ad_order_items.state_code` is stored and validated at creation (`repo.go:714-736`) but never
    filtered at serve time — a KA seller's ad serves in TN.
  - **Seller account status.** No `sellers.sellers.is_active`/suspension check on the serve path.
  - **Product IST selling window.** `restampAvailability` re-evaluates windows for the compiled feed
    (`sdui/service.go:953-982`) but the ad plane does not.
  - Consequence: a product with no `inventory.stock` row can never be served (silent zero-fill), and the
    seller has no UI signal for it.

### 4.2 Impressions vs clicks — dedupe, IST window, wallet debit

- **Impression** (`repo.go:305-322`): `insert into ads.ad_views (subject_key, slot_id, placement, ist_date)
  select … from ads.ad_order_items where slot_id=$2 on conflict (subject_key, slot_id, ist_date) do nothing`;
  when the row lands, `ad_order_items.views += 1`. Free, forever. Dedupe key = (subject, slot, IST day) —
  `0160:105-114`.
- **Click** (`repo.go:324-405`), one transaction:
  1. `insert into ads.ad_clicks (…, ist_date) select … from ads.ad_order_items where slot_id=$3 on conflict
     (subject_key, order_id, product_id, ist_date) do nothing` — dedupe key = (subject, **order**,
     **product**, IST day) (`0160:116-128`). Note this is per order+product, not per slot: the same product
     on two placements bills once, and a second click on a *different* product of the same campaign bills
     again.
  2. `select … for update` the item+order+wallet; if the row vanished, the deferred rollback drops the orphan
     click row.
  3. `ad_order_items.clicks += 1`.
  4. `billable := status=='ACTIVE' && balance >= cpc && spent + cpc <= budget`; if not billable, commit the
     click with `billed=false, cost_paisa=0` (`RecordResult{Recorded:true}`).
  5. If billable: `wallets.balance -= cpc`, `wallet_ledger (kind CLICK, -cpc, balance_after)`,
     `ad_orders.spent += cpc` and `status = EXHAUSTED` once `spent >= budget`, then
     `ad_clicks.cost_paisa/billed = true`.
- **CPC locked at launch** into `ad_order_items.cpc_paisa` (`repo.go:730-736`, `0160:90`), so a later
  rate-card edit never re-prices a running campaign.
- **Guest vs signed-in** (`handler.go:74-90`): `u:<uid>` when a user id resolved, else `d:<device>` where the
  device id must be 8–96 chars of `[A-Za-z0-9_-]`. Guest→login merge: `POST /ads/events/claim` copies
  today's views and clicks onto `u:<uid>` with `billed=false, cost_paisa=0` and a new `clm-` click id
  (`handler.go:125-138`, `repo.go:409-437`) — correct: a claimed click can never be charged twice, and the
  client only claims once per device per IST day (`useSponsoredAds.ts:43-63`, `adsLedger.ts:88-102`).
- **IST day window** is `(now() at time zone 'Asia/Kolkata')::date` on all four write paths (`repo.go:308`,
  `:334`, `:422`, `:433`), and the client computes the same day with `Intl` `Asia/Kolkata`
  (`adsLedger.ts:15-27`). Verified consistent.
- **No CPM, no daily cap, no GST, no invoice, no refund.** Money moves only on a unique valid click, in
  paisa, from a wallet that itself was credited without payment (§2.2).
- **Cache invalidation gaps:** `SetStatus` deletes only `ads:live:<placement>:""` (`handler.go:301`), so every
  district-scoped key stays stale up to 600 s; `CreateOrder` (`handler.go:389-422`) and `SetRate`
  (`:478-512`) invalidate nothing, so a newly launched campaign does not appear (and a paused one keeps
  serving) until the TTL expires on every warm key.

### 4.3 The two most serious defects in the engine

1. **Unauthenticated, unbounded click billing.** `POST /ads/events` is public (`handler.go:33-35`,
   `:94-123`) and the dedupe subject is caller-supplied (`deviceId`). There is no per-IP limit — only a
   100-concurrency global throttle and a 10-concurrency sensitive throttle (`server/router.go:101-104`,
   `:455-488`). Forging a fresh `deviceId` per request makes every click of the same (order, product)
   billable again, so an attacker can drain a seller's whole campaign budget (up to 20 items × CPC per item,
   repeated per forged id) in seconds, and the seller's only defence is pausing the campaign. There is no
   invalid-traffic filter, no impression-to-click sanity check, and no cap on billed clicks per subject per
   day.
2. **Free ad credit sold as prepaid.** `POST /ads/wallet/topup` credits any amount ≥ the minimum with no
   payment, no idempotency and no ceiling (`handler.go:349-371`, `repo.go:504-543`). Combined with (1), the
   entire ad system moves no money while presenting a wallet, a balance, a spend and a "revenue" figure.

### 4.4 Cross-app mismatch matrix — Seller configures → Super Admin controls → Customer sees

| # | Seller configures | Super Admin controls | Customer actually sees | Verdict |
|---|---|---|---|---|
| 1 | `HOME_TOP` ("Home tab feed, 12th of 23") | rate only | the same fill in **two** Home shelves: `hotBrandDeals` carousel and `sponsoredRail` rail (`default_layout.json:28-39`, `184-193`) | wrong count, wrong position, duplicated |
| 2 | `SPONSORED_SHOWCASE` ("Mart home, first shelf above Deals of the Day") | rate only | **nothing, on every screen** — no surface requests it (`FaMartScreen.tsx:277-340`) | airtime that cannot be delivered |
| 3 | `SECTOR_RAIL` ("Deals landing header from any View all") | rate only | `DealsLandingScreen` header, only in `martDeals`/`martEssentials`/`discounts`, never `campaign` (`DealsLandingScreen.tsx:395-405`) | partial delivery |
| 4 | FOOD/PHARMA sector (₹4/click) | rate per placement×sector | no Food/Pharma surface exists; the dish appears on Main Home in a **Mart** card (`AdProductCard.tsx:36-49`) | sold at a premium, delivered as a mislabelled Mart card |
| 5 | district = all / own (`page.client.tsx:61-64`) | invisible in the admin board (no district column, `page.client.tsx:194-225`) | district filter applied server-side (`repo.go:180`) | works, unobservable by the operator |
| 6 | budget = cap, ≤ balance, no escrow (`page.client.tsx:168-171`) | no cap, no approval | enforced only by the click loop (`repo.go:372`) | not a real budget |
| 7 | CPC quoted from the rate card, locked at launch | edits the rate card | the new price applies only to future campaigns; live cache not invalidated (`handler.go:478-512`) | price change is not retroactive and not visible |
| 8 | asks for impressions + clicks | sees free views, clicks, CTR, GMV | impressions fire on fetch, not on view; promoted SDUI rows measure nothing | reporting is approximate and partly missing |
| 9 | tops up a prepaid wallet | cannot credit/refund, cannot see a payment | n/a — no money entered the platform (`repo.go:504-517`) | "prepaid" is fiction |
| 10 | waits for approval (legacy flow, `POST /ads/slots`) | can flip `REQUESTED/APPROVED/REJECTED/LIVE` (`handler.go:269-305`) | those rows are never served (`Live` reads `ad_order_items` only) | moderation pipeline is dead |
| 11 | Food restaurant wants its **store** promoted | rate card only | impossible: no store-level ad unit (`0160:82-98`) | product-only by construction |

### 4.5 Documentation vs code (ad surface inventory drift)

- `PAGE_CATALOG.md:315` (Mart M2 sponsored shelf, `SPONSORED_SHOWCASE`, `showAdLabel`) — component,
  placement and prop do not exist.
- `PAGE_CATALOG.md:328` cites `features/ecommerce/services/martFeedSections.ts` — file does not exist.
- `PAGE_CATALOG.md:341` calls the `foodHero` SDUI banner a "paid ad banner" — it is super-admin artwork.
- `PENDING_WORK.md:113-115` lists `HOME_TOP`/`SPONSORED_SHOWCASE`/`SECTOR_RAIL` as rendered by
  `SponsoredRail` on three surfaces — only `HOME_TOP` (twice) and `SECTOR_RAIL` are.
- `PENDING_WORK.md:125` ("seller Ads page is now a read-only rail board") is stale — the page is a full CPC
  campaign wizard.
- `PENDING_WORK.md:136` (`/admin/super/banners`) — route absent.
- `contracts/contracts.go:155` ("the phone's 'Ad' badge cannot be faked") — no badge code exists in the app.
- `docs/architecture/monolith-breakdown.md:377-379` ("disclosure" in the shared rail, `SPONSORED_SHOWCASE` on
  Mart) — only a section title exists, and Mart has no rail.
- `src/lib/help/hints.ts:165-168`, `componentHints.seller.ts:47-60`, `componentHints.super.ts:47-50` —
  describe a hero wizard, daily budgets and takedown buttons that no longer exist.

---

## 5. What to fix first (ordered by money and by honesty)

1. `POST /ads/events` — require auth **or** per-IP rate limiting and a server-issued impression token for
   click billing (§4.3).
2. `POST /ads/wallet/topup` — put a real payment behind it, or stop calling the balance prepaid (§2.2).
3. Stop selling `SPONSORED_SHOWCASE` until a customer surface reads it; stop rendering `HOME_TOP` twice on
   Home (§1.A/1.B, matrix #1–2).
4. Add a visible per-card "Ad" marker to both Home shelves and to the `SECTOR_RAIL` rail; align the seller
   wizard's preview copy with the real surface (§1.A, §2.1).
5. Give the Studio's promoted rows (`IsSponsored`) the slot id and the badge, or turn `allowSponsored` off
   (§3.3).
6. Invalidate `ads:live:*` on create/pause, per district, not just the empty-district key (§4.2).
7. Add "open now" (store hours), sector and state to `Repo.Live`, or document that ads serve for closed shops
   and across verticals (§4.1).
8. Either grant `ads.read`/`ads.manage` to `DISTRICT_ADMIN` or delete its unreachable scoping code and
   moderation branch (§3.2).
9. Add GST + invoice rows to `ads.wallet_ledger`/`ad_clicks` and a Super-Admin refund path (§2.2, §3.1).
10. Add approval and a kill-switch to `/admin/super/ads`, and show the section each placement feeds (§3.1,
    §3.3).
