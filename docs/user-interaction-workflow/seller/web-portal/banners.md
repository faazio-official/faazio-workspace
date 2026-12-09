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
   | **Home hub** | `home` / `home`, widget `hero_home` | Top of the customer Home feed, flush under the header |
   | **Mart home** | `mart` / `home`, `hero_mart` | First row of the Mart feed, under the pinned search + category rail (scrolls behind the header) |
   | **Food home** | `food` / `home`, `hero_food` | Under the Food diet-toggle header |
   | **Pharma home** | `pharma` / `home`, `hero_pharma` | First row of the Pharma feed, under the pinned search bar (scrolls behind the header) |

   The old **Category page** chip is gone with `CATEGORY_TOP` (migration `0152`).

2. Read the summary strip: where the banner appears, which apps it reaches, and whether a banner is
   live on that surface.
3. **Upload poster** or paste an `https://` CDN URL. Uploading any picture opens the **crop dialog**
   (`components/sdui/PosterCropper.tsx`): the frame is locked to the hero's single shape (**7:2**,
   `1600×457`) — it cannot be reshaped — and the admin **drags** the picture to reposition it and
   **slides / scroll-wheels** to zoom in or out inside that frame. "Use this crop" re-renders only the
   visible region to a `1600×457` WebP in-browser (`renderPosterCrop`, `src/lib/sdui/poster.ts`); the
   bytes are POSTed to `POST /admin/sdui/media`, which writes the object to R2 server-side and returns
   the public URL. **Adjust crop** reopens the same picture to nudge it without re-picking. Uploads
   never go browser→R2 directly, so the page needs no R2 bucket CORS rule. A pasted URL is not
   re-cropped — it must already be 7:2.
4. There is **no call to action and no coupon code**: the banner is a non-tappable poster. (Legacy
   widgets that already carry copy/CTA still render; new publishes are image-only.)
5. **Starts** / **Ends** are **optional** and independent of a publish. Leave both blank and the
   poster stays live **until you replace it**; set both for a scheduled banner with
   `on_expire_action: LOCK_OVERLAY`, so the app dims it with "Offer ended" at the closing second.
6. **Publish banner** / **Update banner**. Inline `bannerIssues()` validation blocks the write before
   it leaves the browser; `validateLayout()` (Zod, schema 1.2) re-checks the whole payload. The page
   also loads the poster URL and reads its natural size: a picture that is not 7:2 (an old 16:10
   upload or a pasted URL) is listed in the warning block as `1600×1000 (1.60:1)` and **Publish stays
   disabled**, because the app hero would zoom-crop it.
7. **Remove** drops this surface's widget (refused when it is the layout's only widget — the schema
   forbids an empty widget list).
8. The **Preview** card shows the published `/ cropped` poster inside the same fixed 7:2 frame, so the
   admin sees exactly how it will sit at the top of the app before publishing. The **Live now** card
   shows the compiled widget the app will actually receive: poster, window, version and publish time.

## State

- Form draft is page-local (`useState<BannerDraft>`), seeded from the live widget on every surface
  switch, so editing never starts blank. `dirty` is a JSON comparison against the live draft.
- The picked file is held as a `PosterSource` (`{ file, url }`, an object URL freed on replace,
  surface switch and unmount) so the crop dialog can reopen it; the zoom/offset live inside
  `PosterCropper` and persist while the same picture is open.

## Data path

- Read live layout: `listSduiVersions({vertical, screen, districtId: ""})` →
  `GET /admin/sdui/versions` → `admins.sdui_layout_versions`; the `isLive` row's payload is the draft
  source and the "Live now" card. The API client rewrites the retired `img.faazio.in` host to the
  active `img.faazio.com` domain when reading legacy payloads.
- Poster upload: pick a file → `PosterCropper` (fixed 7:2 frame; drag + zoom) → `renderPosterCrop()`
  draws the chosen region to `1600×457` and encodes a WebP → `uploadSduiPoster()` →
  `POST /admin/sdui/media` (same-origin `/api/gateway` proxy) → gateway `PutObject` to R2 → public CDN
  URL. No browser→R2 PUT, so no bucket CORS rule is required.
- Publish: `withBanner(layout, surface, draft)` → `publishSduiLayout()` →
  `POST /admin/sdui/layouts/publish` → `admins.sdui_layout_versions` + pointer bump + `sdui:screen:*`
  Valkey flush. The app reads it from `GET /sdui/layout?vertical=&screen=&district_id=`. A pasted legacy
  `img.faazio.in` URL is normalized to `img.faazio.com` before publish.
- No fallback write: a publish touches only the Postgres control plane. There is no Mongo `sdui_layouts`
  mirror, so an unpublished surface simply has no hero (the band is absent, never a stand-in).
- Client render: `components/sdui/SduiHeroBand` → `SduiHeroCard` on all four screens, polling
  `GET /sdui/layout` every 60 s and on foreground. With no copy the card takes its art-only path and
  draws the poster full-bleed at 7:2 (edge to edge, half the height of the old 16:10 card).

## Success / error / empty

- **Success:** toast with the new version number — "The app picks it up on its next layout poll (60 s)".
- **Error:** the publish rejects, the toast carries the gateway message, the draft is kept, nothing is
  optimistically applied.
- **Empty:** a surface with no widget shows "No banner on this surface" — the app collapses the band.
  No placeholder banner, fixture or editorial stand-in is fabricated.
- **Guards:** **Publish** is disabled while the draft has issues, while the poster is off the 7:2 frame,
  or while it matches the live banner; **Remove** explains why it refuses when it would empty the
  layout.

## Known gaps

- **No banner on category or shop pages.** `CATEGORY_TOP` and `STORE_TOP` were removed on 2026-11-29
  (migration `0152`) — see [`shop-page-ads.md`](./shop-page-ads.md). A per-category or per-store band
  would need a new SDUI surface with its own picker; the `ads.campaigns` columns they used are dead.
- **One poster per surface.** The page authors a single image with no copy/CTA/coupon; a tappable or
  scheduled-copy hero would need new fields (and a client renderer) added back deliberately.
- **Pasted URLs are not re-cropped.** A hosted URL is published as-is, so it must already be 7:2 — an
  off-ratio URL is now refused at publish (it is named with its measured size) rather than shipping a
  poster the app would zoom-crop. Re-crop is offered only for a picture picked in the current session.

## Linked docs

- [`shop-page-ads.md`](./shop-page-ads.md) — the retired seller playlist
- `docs/architecture/web-portal.md` → "Ads (seller console)"
- `docs/architecture/caching-cloudflare-valkey.md` §5b (banner surface map)
- `docs/architecture/db-schema.md` §12.14a (dead columns, `0153`)
