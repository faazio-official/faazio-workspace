# Super admin — App layout (Home rails) curation

**App / route:** portal `/admin/super/sdui` (`app/admin/super/sdui/page.client.tsx`)
**Status:** Shipped — the 3-pane SDUI Studio: a section palette (left), a 375 px phone preview canvas
(centre: reorder ↑↓, hide, duplicate, delete, select) and the locked-preset inspector (right:
products & fill mode, taxonomy-category auto-fill, rail limit, 7:2 poster, Discover chips, store
pins, `hideWhenEmpty`). A district selector scopes the document; the drawer links the existing
`/admin/super/banners` (hero widget) and `/admin/super/layouts` (version history). **Publish Live**
writes the sections and, when the poster changed, the hero widget, then purges the compiled feed
caches. **Reset to shipped** restores `default_layout.json`.
**Trigger:** SUPER_ADMIN opens **Growth → App layout** in the Partner Portal.

## Steps

1. The page loads `GET /admin/sdui/home` (raw ID-only `sdui_layouts` sections) and the authoritative
   ACTIVE catalog (`GET /seller/pricing`, filtered to `status === "ACTIVE"`). One catalog read feeds
   every row's picker — no per-row fetch.
2. **Products & fill** per section:
   - **Pick products…** opens a searchable popover over the ACTIVE catalog (name + sector). Chosen
     rows appear as removable chips; ids already on the section stay visible as chips even when they
     are no longer ACTIVE, so nothing is silently dropped.
   - The **Or paste ids** field stays for bulk id entry and round-trips the same array.
   - **Fill mode** decides what the rail renders: `Pinned only` = exactly the picked ids;
     `Pinned + auto` (default) = the picked ids first, then the district's newest approved rows of
     that rail's family; `Auto` = newest approved rows only, pins ignored.
   - **Limit** caps the rail (1–30, default 12).
3. **Campaigns** keep their own store/product id lists and start/end window.
4. **Publish Live** → `PUT /admin/sdui/home?district=<code>` (empty = the global `home` document;
   a district writes `home:<code>`): the gateway validates kinds/presets/ids, `$inc`s the layout
   version, purges every `sdui:` cache key and the campaign namespace, and writes a `SDUI_PUBLISH`
   audit row. `POST /admin/sdui/home/reset-default` restores the embedded shipped layout.
5. **Version drawer** links the existing `/admin/super/layouts` history (rollback) and
   `/admin/super/banners` (the hero widget) so neither route is orphaned.

## What the customer sees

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
