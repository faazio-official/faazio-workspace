# Super admin — App layout (Home rails) curation

**App / route:** portal `/admin/super/sdui` (`app/admin/super/sdui/page.client.tsx`)
**Status:** Shipped — one row per Home/Mart/Food/Pharma rail, a searchable ACTIVE-product picker, a
per-rail fill mode (`Pinned only` / `Pinned + auto` / `Auto`) and a 1–30 rail limit, plus the
campaign block. Publishing bumps the layout version and purges the compiled feed caches.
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
4. **Publish** → `PUT /admin/sdui/home`: the gateway validates ids, `$inc`s the layout version,
   purges every `sdui:` cache key and the campaign namespace, and writes a `SDUI_PUBLISH` audit row.
5. **Layout history** (`/admin/super/sdui/history`) lists versions for rollback.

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
