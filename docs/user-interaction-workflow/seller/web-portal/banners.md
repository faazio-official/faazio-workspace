# Super-admin banner authoring

**App / route(s):** seller web portal · `/admin/super/banners`
(`app/admin/super/banners/page.client.tsx`, model in `src/lib/sdui/banners.ts`)
**Status:** Shipped — all four surfaces render the published widget.
**Trigger:** Super admin opens **Growth → Banners**.

## Why this page exists

Every banner on the customer app is authored here, not by sellers. Sellers buy **product rails** only
(`HOME_TOP`, `SPONSORED_SHOWCASE`, `SECTOR_RAIL`). One banner per surface, one owner, one pipeline.

## The authority

Since migration `0153` a banner has exactly one home: the schema-1.2 control plane
(`admins.sdui_layout_versions`), as a `HERO_PROMO_BANNER` widget served by `GET /sdui/layout`.
The ad-server banner pipeline (`GET /ads/hero`, every `/ads/campaigns*` route, the
`faazio:v1:ads:hero:*` cache namespace) is removed — a LIVE `ads.campaigns` row can no longer
compete with an authored banner.

## Steps

1. Pick a surface chip. Four exist, in this order:

   | Chip | Scope published into | Renders on |
   |---|---|---|
   | **Home hub** | `home` / `home`, widget `hero_home` | Top of the customer Home feed |
   | **Mart home** | `mart` / `home`, `hero_mart` | Top of the Mart tab |
   | **Food home** | `food` / `home`, `hero_food` | Under the Food diet-toggle header |
   | **Pharma home** | `pharma` / `home`, `hero_pharma` | Top band of the Pharma tab |

   The old **Category page** chip is gone with `CATEGORY_TOP` (migration `0152`).

2. Read the summary strip: where the banner appears, which apps it reaches, and whether a banner is
   live on that surface.
3. **Upload poster** (converted to WebP in-browser, then a presigned R2 PUT via
   `POST /admin/sdui/media/upload-url`) or paste an `https://` CDN URL. External hosts are rejected.
   The upload is refused before it starts when the file is smaller than **1600×1000** or not **16:10**
   (`src/lib/sdui/poster.ts`) — the Home hero draws it full-bleed and art-only, so the copy has to be
   baked into the artwork at that ratio.
4. Fill **Headline** (max 60), **Subtitle** (max 120), pick a **Call to action** (`Shop Now` / `Order Now` /
   `Explore`), and optionally a **Coupon code**. A coupon makes the banner tappable at
   `faazio://food/offers/<CODE>` — the only coupon deep link the app resolves; blank leaves it
   non-tappable rather than rendering a dead button.
5. Optionally set **Starts** / **Ends**. Both dates make the widget carry a schedule with
   `on_expire_action: LOCK_OVERLAY`, so the app dims it with "Offer ended" at the closing second.
6. **Publish banner** / **Update banner**. Inline `bannerIssues()` validation blocks the write before
   it leaves the browser; `validateLayout()` (Zod, schema 1.2) re-checks the whole payload.
7. **Remove** drops this surface's widget (refused when it is the layout's only widget — the schema
   forbids an empty widget list).
8. The **Live now** card shows the compiled widget the app will actually receive: poster, copy, CTA,
   coupon, resolved route, window, version and publish time.

## State

- Form draft is page-local (`useState<BannerDraft>`), seeded from the live widget on every surface
  switch, so editing never starts blank. `dirty` is a JSON comparison against the live draft.
- The SDUI house-fallback sections come from `useSduiLayouts({ layoutId: "home" })` (portal store,
  hydrated by `sync.ts` from `GET /admin/sdui/home`).

## Data path

- Read live layout: `listSduiVersions({vertical, screen, districtId: ""})` →
  `GET /admin/sdui/versions` → `admins.sdui_layout_versions`; the `isLive` row's payload is the draft
  source and the "Live now" card.
- Poster upload: `signSduiMediaUpload()` → `POST /admin/sdui/media/upload-url` → presigned R2 PUT
  (bytes never transit the gateway) → public CDN URL.
- Publish: `withBanner(layout, surface, draft)` → `publishSduiLayout()` →
  `POST /admin/sdui/layouts/publish` → `admins.sdui_layout_versions` + pointer bump + `sdui:screen:*`
  Valkey flush. The app reads it from `GET /sdui/layout?vertical=&screen=&district_id=`.
- House fallback mirror: `withHouseBanner(sections, surface, draft)` → `saveSduiLayoutHome()` →
  `PUT /admin/sdui/home` → Mongo `sdui_layouts` (served by `GET /sdui/home|mart|food|pharma`). Only
  for surfaces with a `houseSectionId` (Home `adBanner`, Mart `martHero`, Food `foodHero`, Pharma
  `pharmaHero`).
- Client render: `components/sdui/SduiHeroBand` → `SduiHeroCard` on all four screens, polling
  `GET /sdui/layout` every 60 s and on foreground.

## Success / error / empty

- **Success:** toast with the new version number — "The app picks it up on its next layout poll (60 s)".
- **Error:** the publish rejects, the toast carries the gateway message, the draft is kept, nothing is
  optimistically applied.
- **Empty:** a surface with no widget shows "No banner on this surface" — the app renders its editorial
  fallback or collapses the band. No placeholder banner is fabricated.
- **Guards:** **Publish** is disabled while the draft has issues or matches the live banner; **Remove**
  explains why it refuses when it would empty the layout.

## Known gaps

- **No banner on category or shop pages.** `CATEGORY_TOP` and `STORE_TOP` were removed on 2026-11-29
  (migration `0152`) — see [`shop-page-ads.md`](./shop-page-ads.md). A per-category or per-store band
  would need a new SDUI surface with its own picker; the `ads.campaigns` columns they used are dead.
- **Only coupon and catalog deep links resolve.** `resolveHeroTarget` understands
  `faazio://food/offers/<CODE>`, `faazio://product/<id>` and `faazio://store|venue/<id>`; any other
  route renders a non-tappable banner.
- **Two SDUI stores still coexist for one publish.** The control plane is the authority; the Mongo
  `sdui_layouts` leaf is written only so the house fallback matches. Unifying the storage is the
  remaining step (`PENDING_WORK.md`).

## Linked docs

- [`shop-page-ads.md`](./shop-page-ads.md) — the retired seller playlist
- `docs/architecture/web-portal.md` → "Ads (seller console)"
- `docs/architecture/caching-cloudflare-valkey.md` §5b (banner surface map)
- `docs/architecture/db-schema.md` §12.14a (dead columns, `0153`)
