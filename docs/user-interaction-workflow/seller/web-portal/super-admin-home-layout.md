# Super admin — App layout (Home rails) curation

**App / route:** portal `/admin/super/sdui` (`app/admin/super/sdui/page.client.tsx`)
**Status:** Shipped — the 3-pane SDUI Studio: a section palette (left, each widget drawn as a neutral
wireframe thumbnail of its real shape; the card of the widget kind selected on the canvas keeps a
primary ring and a `Selected` badge), a 375 px phone canvas (centre) that live-compiles the unsaved
draft against the live catalog (`POST /admin/sdui/preview`, debounced 600 ms) so `auto` rails show
their real resolved rows, with reorder ↑↓, hide, duplicate, delete, select, and the inspector (right:
English + Tamil titles, see-all CTA, sort, IST dayparting, district scope, products & fill mode,
taxonomy-category auto-fill, rail limit, typed preset knobs — grid **Columns** 2/3 and nearby
**Radius (km)** —, 7:2 poster + per-slide route/coupon/window, Discover chips, searchable store pins
with reordering, `hideWhenEmpty`, and a collapsed **Advanced / Developer JSON** block). Hero and
promo-pair sections paint image-only posters, so their inspector hides title, subtitle, accent and
the see-all CTA. The district picker collapses to a summary pill bar (`All districts` or the picked
names + **Edit districts**) so it never dominates the pane. A district selector scopes the
document. **Header & tiles** opens the
widget-plane header editor (surface + search-bar colour, status-bar style, rotating search hints, the
Mart / Food / Pharma sector tiles); the drawer shows the same plane's version history. **Publish
Live** is one atomic write (`POST /admin/sdui/layouts/publish`) of the whole screen document — its
sections plus every hero slide and the header theme — keyed by `(vertical, screen, district)` and
guarded by an idempotency key against double clicks and by the loaded version against a lost update
(a save written against a document another admin has published since is refused `409` and nothing is
written: the banner names the live version, and **Reload** is the explicit way to see it, so an
unsaved edit is never discarded for the operator). Each read is `no-store`; a successful publish purges that surface's compiled
Valkey keys and Cloudflare feed/layout URLs, and the confirmed document is read
back from Postgres with `GET /admin/sdui/layout` (SUPER_ADMIN), so only a verified publish clears the
dirty state; failures show an explicit banner and toast. **Reset to shipped** restores
`default_layout.json` for the current scope. **Cutover:** a scope that was never published here
serves the shipped layout with `sections_published:false`; production cut over by publishing each
live screen once from this Studio — there is no `cmd/sdui-import` and the retired Mongo plane is not
read.
**Trigger:** SUPER_ADMIN opens **Growth → App layout** in the Partner Portal.

## Steps

1. Every load (mount, reload, district switch) re-reads the server and never paints a stored
   snapshot: `GET /admin/sdui/layout?vertical=<surface>&screen=home` — the stored Postgres
   document itself (header theme, widgets and the surface's sections) with `sections_published:false`
   when the scope has no document and the shipped layout is being served, and `sections_inherited:true`
   when a district read is answering the nationwide document because that district has none of its own
   — and
   the authoritative ACTIVE catalog (`GET /seller/pricing`, filtered to `status === "ACTIVE"`). Both
   SDUI reads are `no-store`, so a published layout is visible immediately. One catalog read feeds
   every row's picker — no per-row fetch. Pinned cards preview their real media/price from that read.
   The canvas is live: every edit re-runs `POST /admin/sdui/preview` (debounced 600 ms, read-only —
   no layout write, no cache write) over the unsaved draft, so a `fillMode: "auto"` rail draws the
   real resolved catalog/store rows and a section with genuinely none stays empty. If preview fails
   the canvas falls back to the pinned rows only and never substitutes sample products. Each palette
   entry is a `WidgetThumbnail` wireframe (glyph, counts and ratios only), so the palette can never
   imply products that are not in the section.
2. **Copy & CTA** per section: **Title (English)** / **Title (Tamil)** (`titleTa`, preferred by a
   `ta` shopper), a **See all** label + `faazio://` route (empty renders no CTA) and a **Sort**
   (`Newest` / `Highest discount` / `Top rated` / `Price low–high`) that reorders the resolved rows
   before the rail limit. Image-only widgets (`heroCarousel`, `promoPair`) hide this copy block and
   the see-all CTA entirely, because their headers carry no text. An `audienceGrid` gets a
   **Columns** toggle (2 / 3, written to `preset.columns`) and a `geoRail` a **Radius (km)** input
   (1–100, default 25, written to `preset.radiusKm` with `preset.liveGeo: true`); the canvas draws
   the same column count and item count the app will.
3. **Schedule & scope**: a section **Active from / to** IST dayparting window (outside it the section
   is omitted) and **District scope** (empty = every district). Hero slides get their own headline,
   poster, tap route, coupon code and window; a slide outside its window is dropped.
4. **Products & fill** per section:
   - **Pick products…** opens a searchable popover over the ACTIVE catalog (name + sector). Chosen
     rows appear as removable chips; ids already on the section stay visible as chips even when they
     are no longer ACTIVE, so nothing is silently dropped.
   - The **Or paste ids** field stays for bulk id entry and round-trips the same array.
   - **Fill mode** decides what the rail renders: `Pinned only` = exactly the picked ids;
     `Pinned + Auto-Fill` (default) = the picked ids first, then the district's newest approved rows
     of that rail's family; `Auto-Fill` = newest approved rows only, pins ignored; `Auto Discounted`
     = the discounted pool only (`mrp` above `price`), which the gateway selects by the section's
     `sort: "discount"` even when no id-keyed recipe exists.
   - A **storeRail** replaces the old "N store ids pinned" text with a searchable **Store Picker**:
     pick from the portal's store registry, then order the pins with ↑↓ (the rail draws that order).
   - **Limit** caps the rail (1–30, default 12). The cap is the section's row count whatever the
     fill mode: the gateway trims pinned rows too, and the app applies the same bound when it draws
     them, so the Studio and the shopper see one number.
   - An auto-filled rail is **not filtered by the selling shops' open hours**: it serves the rows it
     would show once the shops open, so a saved rail never empties at 21:00 and reappear at 09:00
     while the canvas still draws it. Outside its window a shut shop's card greys, names the window
     (`Closed · 09:00 – 21:00`) and keeps its **Add** as a black, disabled pill — the shopper sees
     the rail and when to come back, and checkout still refuses (`409 store_closed`).
   - The raw section JSON lives under a collapsed **Advanced / Developer JSON** disclosure at the
     bottom of the inspector, and district targeting collapses to a pill summary with an
     **Edit districts** disclosure.
5. **Campaigns** keep their own store/product id lists and start/end window.
6. **Header & tiles** → `GET /sdui/layout?vertical=<screen>&district=<code>` reads the published
   widget plane; saving writes the theme back onto the same widget document and keeps every live
   widget untouched, so a scope with no hero banner publishes a header-only layout (`widgets: []` is
   valid): surface hex, search-bar hex (ink flips for
   contrast), light/dark status bar, up to 6 rotating search hints, up to 6 sector tiles
   (id/label/subtitle/badge/accent/app/optional `image_url` art/`faazio://` route/enabled). A tile
   with `image_url` draws that artwork on the app header and in the canvas; without it the app falls
   back to its own sector art for the tile's app.
7. **Poster upload** → the cropper's WebP/JPEG/PNG blob goes to `POST /admin/sdui/media` through the
   same-origin `/api/gateway` proxy, which forwards the raw bytes and `Content-Type` unchanged; the
   gateway writes them to R2 and returns `{url, key}`. The poster lands on the selected hero slide
   (`banners[i].imageUrl`). The slide index is clamped to the
   live array, so a slide removed while the cropper was open can never leave a hole. Any failure —
   unreadable picture, unsupported type, 4xx/5xx, non-JSON host error — logs the cause and shows the
   exact reason in a toast; nothing fails silently.
8. **Publish Live** → one awaited `POST /admin/sdui/layouts/publish` carrying the whole document for
   `(vertical=<surface>, screen=home, district_id=<code>)`: sections, widgets and `header_theme` in a
   single Postgres transaction, so the new rails can never sit beside the old carousel. An empty
   district is the pan-India document; a district code is canonicalised (the gateway upper-cases
   whatever the studio sends), so a lower-cased picker value can never fork a second document.
   The hero carousel is canonicalised **before** that call — every slide goes through
   `resolveImage`, which moves a legacy `api.faazio.com/assets/…` (or `img.faazio.in`) poster onto
   `https://img.faazio.com/…`, `mock://`/`data:` rows are dropped, and a slide whose URL only
   resolves against the app's own media base (`r2:` key or relative asset) is kept as authored, not
   dropped — dropping those erased the admin's poster from the saved document, which is what made an
   edit vanish on reload and sent `widgets: 0` to the widget plane. The hero is identified by
   `kindOf()` (the same rule the canvas and the app use), so a legacy `adBanner` hero is
   canonicalised too.
   Every poster of this screen's `heroCarousel` section is resolved (`r2:` keys via `resolveImage`,
   accepted only as an `https://` URL) and mapped to one `HERO_PROMO_BANNER` widget each — slide 1
   keeps the surface's fixed widget id, later slides get `<id>_2`…, capped at the schema's six
   widgets — shipped alongside the studio's `header_theme` (which carries `sector_tiles`). A hero
   the admin emptied (zero authored slides) is not an error and never wipes the live plane: the
   publish keeps the live `HERO_PROMO_BANNER` widgets and logs
   `[sdui] hero has no authored slides — keeping the live carousel`, so a hero absent from the
   fed-out document can never publish `widgets: 0` over a running carousel. Clearing the carousel
   for real is the banner rail's job. Publish Live never aborts before reaching the backend. No
   poster guard exists on the client. The
   gateway validates kinds/presets/ids/CTA/sort/windows/scope, `$inc`s the layout version, purges
   every `sdui:` cache key and the campaign namespace, and writes a `SDUI_PUBLISH` audit row. The
    exact response is logged (`[sdui] POST /admin/sdui/layouts/publish`), the scope is re-read
    (`GET /sdui/layout`) so the canvas shows the document the gateway now serves, and only that
    completion clears `dirty`. A single-flight guard
    blocks duplicate clicks. Any 4xx/5xx preserves `dirty` and surfaces the status/body in both a
    persistent error banner and toast, so a failed publish never looks saved.
   `POST /admin/sdui/layouts/reset` republishes the shipped layout for the scope (Tamil headlines,
   see-all copy and per-section sort included) as a normal version.
9. **Version drawer** lists the versions of the plane being edited (`<screen>` · `home`) so a
   rollback only touches that plane.

## What the customer sees

- **Home header** paints the published theme for the shopper's district: surface and search-bar
  colour, status-bar ink, rotating search hints (one every 4 s, at least two authored) and the
  authored sector tiles, each drawing its `image_url` art when one is published. A theme that ships
  no tiles draws none — the bundled Mart / Food / Pharma sectors are the offline shell only, never a
  stand-in for a published theme.
- **Section copy is exactly what was published.** Title, subtitle, the see-all label and its route,
  the row limit, the sort and the district scope all come from the document: a section with no
  authored title draws none, and a section with no authored see-all label draws no "View all". An
  emptied hero carousel publishes no banner at all, and every banner is an image-only poster — no
  title, subtitle or countdown over the artwork, in the app and in the Studio canvas alike.
- **Sections** respect their district scope and IST window (out-of-window rows and slides are absent,
  not blank), rows order by the authored sort, and the Tamil title is preferred on a `ta` locale.
- **Main Home / Mart Home:** each rail renders the mode above, ACTIVE + non-deleted + in the
  shopper's district only. A former pin outside the district disappears rather than leaking across
  districts. See `.mlai`/`docs/user-interaction-workflow/customer/` home pages.
- **Food Home:** "Today's Special Near You" is the `foodSpecials` catalog join followed by the
  district's newest approved dishes; the cuisine pill rail under the diet bar lists only cuisines
  that have ACTIVE dishes in that district.
- **Category / subcategory drill-in:** approved-first, one card per variant group.

## Errors / empty

- No catalog answer → the picker shows no options but existing ids stay editable (paste field).
- Publish failure → toast with the gateway code; the draft is kept in place.
- A rail with nothing pinned and nothing approved renders an honest empty rail (no fixture rows).
