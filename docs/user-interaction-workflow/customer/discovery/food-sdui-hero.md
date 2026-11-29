# Customer — SDUI banner hero (all four surfaces)

**App / route(s):** customer · Home tab, Mart tab (`FaMartScreen`), FoodStack `FoodHome`, Pharma tab
(`PharmaScreen`) (`components/sdui/SduiHeroBand.tsx`, `SduiHeroCard.tsx`, `heroResolver.ts`,
`useSduiScreenLayout.ts`)
**Status:** Shipped — one renderer, four surfaces, one pipeline.
**Trigger:** opening Home, Mart, Food or Pharma (the band sits at the top of each).

## Steps

1. The host mounts `<SduiHeroBand vertical="home|mart|food|pharma" />`. Food passes the layout it
   already fetched (it also reads `header_theme` for its header tint) so the same scope is never
   polled twice.
2. `useSduiScreenLayout(vertical, 'home', districtCode)` calls `GatewayClient.getSduiLayout` →
   `GET /sdui/layout?vertical=&screen=home&district_id=…`, validates the schema-1.2 shape and
   records the server clock offset (`server_timestamp_utc − Date.now()`). It refreshes at the 60 s
   TTL and whenever the app returns to the foreground — that is the mid-session kill switch.
3. `selectHeroWidget` picks the hero: highest priority among windows that are open; an expired
   hero with `SWAP_TO_FALLBACK` follows the pre-delivered `fallback_widget_id` chain (no extra
   network call); `LOCK_OVERLAY` keeps it so the banner dims with "Offer ended" and the tap is
   disabled; a not-yet-started hero never blocks a live one.
4. `SduiHeroCard` draws the 16:9 poster (`media.url`), the authored copy (eyebrow, headline, body,
   coupon) and one action. A countdown shows only while the window is open, computed against the
   server clock — a changed device clock cannot keep an ended offer up.
5. Tap: `resolveHeroTarget` maps `faazio://food/offers/<CODE>` → root `Cart` with `couponCode`,
   `faazio://product/<id>` → the PDP (resolved through the gateway first), `faazio://store|venue/<id>`
   → the vendor / medical-shop / restaurant page. Any other route or `NONE` renders the copy with
   **no CTA** — never a dead button.
6. No renderable hero → the SDUI doc's editorial `banners[]` leaf renders instead (`HouseHero`: no AD
   pill, no events, not tappable). With neither, the band collapses; there is never a blank 16:9 box.

## State

- `useServiceabilityStore` — `districtCode` / `districtName` (district targeting).
- `useSduiScreenLayout` — layout, server clock offset, error (local hook state).
- No shared store: the band is presentational, and each host supplies its own navigation handlers
  (`onCoupon` / `onProduct` / `onStore` / `onVenue`).

## Data path

- `GET /sdui/layout` → `admins.sdui_layout_pointers` → `admins.sdui_layout_versions` (`0148`),
  served through Valkey `sdui:screen:{vertical}:{screen}:{district}` (60 s).
- Publishing from `/admin/super/banners` bumps the pointer + epoch and flushes that key.
- **No ad-server fill.** Migration `0153` removed `GET /ads/hero` and every `/ads/campaigns*` route,
  so this widget is the only banner source. Product rails still use `GET /ads/live`.

## Success / error / empty

- **Success:** poster + copy + countdown from the server clock (the device clock is never trusted).
- **Expired with fallback:** cross-fades to the fallback hero already in the payload.
- **Expired with lock:** dim overlay, "Offer ended", tap disabled.
- **Error / no layout / no hero:** the house banner, else nothing. A layout failure is never surfaced
  as an error screen and no fixture layout is substituted.
- **Unresolvable deep link:** copy renders, no CTA.

## Known gaps

- `faazio://food/offers/<CODE>` lands on the central Cart (empty-cart state if the cart is empty);
  there is no dedicated food-offers screen yet.
- The route table is fixed; a new target type needs a `resolveHeroTarget` entry plus a host handler.
- Two SDUI stores still coexist: the control plane is the authority, and the Mongo `sdui_layouts`
  `banners[]` leaf is written by the same publish so the fallback matches. Unifying them is tracked
  in `PENDING_WORK.md`.

## Linked docs

- [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md)
- [`../home/home-feed.md`](../home/home-feed.md)
- `docs/architecture/monolith-breakdown.md` (§1 SDUI control plane)
- `docs/architecture/caching-cloudflare-valkey.md` §5b (banner surface map)
- `docs/architecture/db-schema.md` §12.46 (`0148`) + §12.14a (`0153`)
