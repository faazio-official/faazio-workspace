# Customer — SDUI banner hero (all four surfaces)

**App / route(s):** customer · Home tab (`HomeHero` inside `HomeView`), Mart tab + Pharma tab
(`SubAppWrapper` renders it above the feed), FoodStack `FoodHome`
(`components/sdui/SduiHeroBand.tsx`,
`SduiHeroCard.tsx`, `heroResolver.ts`, `useSduiScreenLayout.ts`)
**Status:** Shipped — one renderer, four surfaces, one pipeline.
**Trigger:** opening Home, Mart, Food or Pharma.

## Placement

- **Home** — the list header, flush under the blue header (the poster's top gap is removed).
- **Mart** — the first scroll row of the Mart feed (below the pinned search bar + category rail).
  It scrolls up behind the pinned header as the feed moves and returns when the feed reaches the
  top, mirroring Home. It is not mounted in the fixed header.
- **Pharma** — the first scroll row of the Pharma feed (below the pinned search bar); scrolls
  behind the header and returns at the top, mirroring Home.
- **Food** — below `FoodHeader`, above the category rail, flush: while a promo is published the
  header drops its foot padding and the search row its bottom margin (`flushBottom`), and the
  poster loses its top inset (`flushTop`), so no gap band shows between them. With no published
  promo the header keeps its normal breathing room.

## Header theme

The same document's `header_theme` paints the top of all four surfaces — Home (`HubGradient`,
search bar, hints, sector tiles), Food (`FoodHeader` + `FoodStatusBarStrip`), and the Mart / Pharma
sub-app header (`SubAppHeader`, via `SubAppWrapper`, which also pushes the `status_bar_style` entry
and tints the hero backdrop to match). With no document published each surface keeps its own
built-in header, unchanged; a published `background_hex` / `search_bar_bg_hex` recolours it on the
next poll (~30 s) or focus. The Studio's first-publish default is per surface
(`mart` `#FFC107`, `pharma` `#14B8A6`, `home` hub blue) so publishing a banner never repaints a
sub-app header with Home's blue.

## Steps

1. The host mounts `<SduiHeroBand vertical="home|mart|food|pharma" />`. Food passes the layout it
   already fetched (it also reads `header_theme` for its header tint) so the same scope is never
   polled twice.
2. `useSduiScreenLayout(vertical, 'home', districtCode)` calls `GatewayClient.getSduiLayout` →
   `GET /sdui/layout?vertical=&screen=home&district_id=…`, validates the schema-1.2 shape and
   records the server clock offset (`server_timestamp_utc − Date.now()`). The read is conditional:
   the hook sends the `ETag` it holds, so an unchanged layout is a bodyless `304`. It polls every
   ~30 s **only while the screen is focused and the app is foregrounded**, and refetches on screen
   focus and on foreground — that is the mid-session kill switch, so a published banner/takedown
   lands without a cold start.
3. `selectHeroWidget` picks the hero: highest priority among windows that are open; an expired
   hero with `SWAP_TO_FALLBACK` follows the pre-delivered `fallback_widget_id` chain (no extra
   network call); `LOCK_OVERLAY` keeps it so the banner dims with "Offer ended" and the tap is
   disabled; a not-yet-started hero never blocks a live one. A layout is expected to carry exactly
   one `HERO_PROMO_BANNER` (migration `0159` enforces this in stored data and `withHero` enforces it
   on publish); if a payload ever holds more, `priority` (lowest number first) decides, never array
   order.
4. `SduiHeroCard` draws the poster (`media.url`). A new-style banner is image-only, so it takes the
   **art-only** path: the poster fills the edge-to-edge frame at 7:2 with no scrim, copy column or CTA.
   Legacy
   widgets that still carry copy (eyebrow, headline, body, coupon) render that copy over a scrim and
   one action. A countdown shows only while the window is open, computed against the server clock —
   a changed device clock cannot keep an ended offer up.
5. Tap: `resolveHeroTarget` maps `faazio://food/offers/<CODE>` → root `Cart` with
   `couponCode`, `faazio://product/<id>` → the PDP (resolved through the gateway first),
   `faazio://store|venue/<id>` → the vendor / medical-shop / restaurant page. Any other route or
   `NONE` renders the copy with **no CTA** — never a dead button. A poster with no authored route is
   inert.
6. No renderable hero → the band collapses (there is no house-banner leaf); there is never a blank
   16:9 box.

## State

- `useServiceabilityStore` — `districtCode` / `districtName` (district targeting).
- `useSduiScreenLayout` — layout, server clock offset, error (local hook state).
- No shared store: the band is presentational, and each host supplies its own navigation handlers
  (`onCoupon` / `onProduct` / `onStore` / `onVenue`).

## Data path

- `GET /sdui/layout` → `admins.sdui_layout_pointers` → `admins.sdui_layout_versions` (`0148`),
  served through Valkey `sdui:screen:{vertical}:{screen}:{district}` (60 s).
- Publishing from the Super Admin **App layout** page (`/admin/super/sdui` → **Hero banner**) bumps
  the pointer + epoch and flushes that key. The hero editor publishes one canonical
  `hero_<vertical>` widget per surface (`hero_home`, `hero_mart`, `hero_food`, `hero_pharma`); the
  old `heroCarousel` section pipeline was retired by migration `0231`.
- **No ad-server fill.** Migration `0153` removed `GET /ads/hero` and every `/ads/campaigns*` route,
  so this widget is the only banner source. Product rails still use `GET /ads/live`.

## Success / error / empty

- **Success:** poster (image-only by default) from `GET /sdui/layout`; any countdown uses the server clock.
- **Expired with fallback:** cross-fades to the fallback hero already in the payload.
- **Expired with lock:** dim overlay, "Offer ended", tap disabled.
- **Error / no layout / no hero:** nothing (no house-banner fallback). A layout failure is never surfaced
  as an error screen and no fixture layout is substituted.
- **Unresolvable deep link:** copy renders, no CTA.

## Known gaps

- `faazio://food/offers/<CODE>` lands on the central Cart (empty-cart state if the cart is empty);
  there is no dedicated food-offers screen yet.
- The route table is fixed; a new target type needs a `resolveHeroTarget` entry plus a host handler.
- Banners publish only to the Postgres control plane (`admins.sdui_layout_versions`) — there is no
  Mongo layout mirror, so an unpublished surface shows no hero. A poster with no authored tap route is
  inert by design.
- **District overrides shadow PAN_INDIA.** The hero editor publishes to the selected scope (All
  districts by default); a district row in `admins.sdui_layout_pointers` wins for shoppers in that
  district. `0159` removed the only stale override; `/admin/super/layouts` lists any new one, and a
  district override should publish the same canonical `hero_<vertical>` widget id or it will not be
  rendered as that surface's hero.

## Linked docs

- [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md)
- [`../home/home-feed.md`](../home/home-feed.md)
- `docs/architecture/monolith-breakdown.md` (§1 SDUI control plane)
- `docs/architecture/caching-cloudflare-valkey.md` §5b (banner surface map)
- `docs/architecture/db-schema.md` §12.46 (`0148`) + §12.14a (`0153`)
