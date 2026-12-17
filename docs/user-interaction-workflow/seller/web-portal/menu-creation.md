# Seller creates and publishes a restaurant dish

**App / route(s):** seller web portal · `/seller/menus` (FOOD shops only)
**Status:** Shipped
**Trigger:** A FOOD seller taps **Add dish** in the Menu page, **+ Add** on a board section header (that
section pre-selected), or **Edit** on an existing dish.

## Steps

1. The page scopes to the seller's active shop (`useSellerScope().storeId`) and lists the shop's dishes
   with `useMenus({ sellerId, venueId: storeId, status })` → `GET /seller/menus?venueId=`. Rows are
   grouped **section → sub-category** (using the `sectionName` / `subCategoryName` the gateway resolves
   from the taxonomy tree), matching how the customer app lays out the menu. A Mart/Pharmacy shop that
   reaches this URL gets a guard, not a form (menus are FOOD-only).
   - **Bottom-right `Menu` button** (replaces the old chip rail above the list): a floating pill, fixed
     above the 4-tab seller bar (`bottom-[calc(--seller-nav-gap + --seller-nav-h + 0.75rem + safe-area)]`,
     `md:right-8 md:bottom-6` on desktop, clear of the 15rem sidebar) and hidden on the Add-ons tab. It
     shows the active section when the board is narrowed.
   - Tapping it opens the **"Jump to Menu Category"** bottom sheet: **All items** (total count), every
     section with its dish count, and each section's sub-categories with theirs (`sectionCounts` /
     `leafCounts`). A pick sets `sectionFilter` and scrolls to that section (or leaf) with
     `scrollIntoView`; **All items** clears the filter and scrolls back to the top.
   - Each dish card shows its **sub-category badge**, up to **three resolved spec badges** ("Grilled
     Chicken · Brioche", resolved from `attributeOptionIds` against the leaf's groups, cached per
     sub-category for the visit) and a **`+N paid add-ons`** badge when extras are linked.
2. **Add dish** (or **Edit**) opens a one-screen drawer (a right-hand slide-over on ≥md). The first
   viewport fits without scrolling on a 1366×768 laptop; everything advanced sits behind one collapsed
   accordion. The drawer is laid out in five rows:
   - **Row 1 — identity:** a compact square photo tile labelled **Add photo** (camera icon, no helper
     copy; a small × removes the photo). Picking or dropping a file (JPG, PNG, WebP or AVIF, ≤ 8 MB —
     an invalid file shows a toast) immediately opens the locked **1:1 `SquareImageCropModal`**
     (`src/components/media/SquareImageCropModal.tsx`): a fixed square frame with no aspect handles,
     pointer/touch drag to pan and a 1.0×–3.0× zoom slider clamped so the photo always covers the
     frame. **Crop & Save** renders that exact frame to an offscreen canvas at ≤1024×1024 (source
     resolution when smaller — never upscaled) and encodes **WebP at 0.82** (JPEG fallback on white
     only when the browser cannot encode WebP), so what the seller frames is what shoppers see. The
     cropped square is previewed locally and uploaded only on save (so an abandoned form leaves no
     orphan asset). Upload goes through the shared media
     registry (`POST /media/upload`, which writes the bytes to R2 server-side — no presigned browser
     PUT, so no bucket CORS rule is needed; owner type `MENU`, with the declared `width`/`height`),
     yielding an `r2:<key>` reference. The seller never pastes a URL. Beside the tile, **Dish name**
     (required) carries a category-matched placeholder: `e.g. Masala Dosa` for a Dosa leaf,
     `e.g. Mutton Biryani` for Biryani, otherwise `e.g. <leaf name>` (and a neutral `e.g. Masala Dosa`
     before any leaf is picked).
   - **Row 2 — decision pair:** **Dietary** pills (`● Veg` green dot · `● Non-Veg` red dot · `● Egg`
     amber dot). These are the one dietary source of truth: picking a pill writes `dietaryType` (and
     `isVeg`) and mirrors the matching option of the taxonomy's **Dietary Preference** group
     (`slug = dietary-preference`) into `attributeOptionIds`; the Veg/Non-Veg/Egg facet cards are not
     shown in the manual picker. A Pure Veg shop that picks a contradicting pill still gets the
     one-line warning (0211). **Price (₹)** (required, ≥ 0) sits to the right as a large numeric
     input with a ₹ prefix.
   - **Row 3 — Category:** one **Category** picker pill backed by the shared `CategoryPicker` (sheet
     title **Category**; search over sections and leaves). Only leaves are selectable — a dish can
     never be filed on a parent section header — and picking a leaf resets the facet selection. The
     picked section's leaves also render as a **quick-pick chip row** (first 12, plus **More…**). No
     GST or atomic taxonomy text is shown in the form (GST stays in backend/billing). Each board
     section header carries a **+ Add** button that opens the create drawer with that section
     pre-selected (its leaves shown first).
   - **Row 4 — `+ Add Half / Full or Extras`:** one compact trigger that opens the nested
     **Half / Full or Extras** slide-over (`DishExtrasSheet`), hosting the existing
     `DishOptionsEditor` (portion variants, modifier groups, taxonomy presets; see below) and the
     paid add-on checklist + **+ Quick Create Add-On** ([addons.md](./addons.md)). Once anything is
     added the row shows compact count chips (`2 sizes · 1 extra`).
   - **Row 5 — `More options ▾`** (closed by default; the content stays mounted while hidden so the
     four-language auto-transliteration keeps filling):
     - **Description** — one-line optional input.
     - **MRP / Strike-off price (₹)** — optional; must be ≥ price, and the inline % off hint appears
       when it is higher.
     - **Custom selling hours** — a compact **Follows shop hours ▾** pill (or `N custom windows`)
       expanding the existing `AvailabilitySlotsEditor`; empty slots inherit the shop's hours (0195).
     - **Storefront section** — seller-owned grouping (`0233`).
     - **Extra dietary tags** — the **Jain** and **Vegan** chips of the same Dietary Preference
       group, toggled independently of the Row 2 pill.
     - **Cuisine** — the manual override, prefilled silently with the shop's most-used cuisine across
       its existing dishes (free text with suggestions).
     - **Filter tags** — the remaining taxonomy facet groups: the moment a leaf is picked the form
       fetches its groups (`GET /categories/{id}/attribute-groups`) and renders each as the existing
       **visual picker** (its `parentFilterTab` values become **horizontal tabs** with counts, the
       options are **clickable cards** showing the name in the console's language with the English
       label beneath, tick / radio, `auto` badge, searchable across all five names + `keywords`),
       with the selected-spec strip naming and removing picks. The dish name still auto-tags
       matching options with the **"Auto-detected — tap to adjust"** badge (a card the seller
       removes is suppressed until re-picked). Every group is optional (never blocks publishing),
       `single_select` groups behave like a radio card and `multi_select` groups accept several
       picks. These tags are display + discovery metadata, never a price change.
     - **Edit translations** — a compact expandable row holding the four-language
       `AutoTransliterateFields` (Tamil / Kannada / Hindi / Malayalam; typing the English dish
       name debounces 250 ms into `GET /transliterate?lang=all`, lands in the editable boxes, and
       keeps a box the seller edits; an offline gateway falls back to the local rule tables) and the
       **Tamil description** box. Validation is relaxed — Tamil letters, digits and light punctuation
       (`tamilFieldError`); blank means the app falls back to the English copy and a non-Tamil
       character blocks save with a toast. No translation boxes appear in the main view.
3. The sticky footer picks an explicit intent:
   - **Save Draft** → the dish is written and left unpublished (`DRAFT`).
   - **Publish Dish** → the dish is written (the gateway always inserts new dishes as `DRAFT`) and then
     immediately moved to `ACTIVE` via `setMenuStatus`.
   On edit, the trash affordance and its inline delete confirm stay on the left of the footer.
   There are no typed **venue id** or **dish id** fields: the venue comes from the active shop and the
   gateway derives a readable, collision-free dish id from the name (`slugDishId`).
4. **Availability** — each dish row carries an Available / Unavailable toggle
   (`setMenuStatus(venueId, dishId, "ACTIVE" | "DELISTED")`) so a kitchen can pull a dish for a shift
   without deleting it. Edit re-opens the same drawer pre-filled; Delete removes the dish.

## State

- Page-local React state in `app/seller/menus/page.client.tsx` (form fields, drawer/tab open flags,
  `moreOpen` / `hoursOpen` / `translationsOpen` / `extrasOpen` reset on every open, selected add-ons,
  add-on draft). The dish list itself is the shared `menus` slice via `useMenus`. A new dish's
  `cuisine` defaults silently to the shop's most-used cuisine (`useMenus({ sellerId, venueId })`).
- Facet-tag state in the same page: `attrSelected` (the options saved with the dish), plus
  `attrTouched` / `attrSuppressed` so the name auto-tagger never overrides a manual pick or re-adds a
  card the seller removed. `useSubcategoryAttributes(subCategoryId)` supplies the groups; changing the
  sub-category resets the selection and swaps the pickers. The primary dietary facet (Veg / Non-Veg /
  Egg) is derived from `dietaryType` (the Row 2 pill) rather than stored as a manual pick, while the
  Jain / Vegan chips of the same group toggle independently; the Dietary Preference group is excluded
  from the manual filter-tag pickers.
- Board state: `sectionFilter` (set by the jump sheet, not a chip rail), `jumpOpen`, and `specLabels` —
  a per-sub-category option→{group,label} map filled once per visit by
  `fetchSubcategoryAttributes`, so a card badges a spec without a taxonomy read per dish.
- Add-ons + dish links are page-local, refreshed with `listAddons` / `listMenuAddons`.

## Data path

- `upsertMenu` → `POST /seller/menus` (create) or `PUT /seller/menus/{venueId}/{dishId}` (edit) →
  `directory.menus`. The gateway resolves the venue from the seller's shop and rejects a venue the
  seller does not own (`SellerOwnsVenue`); it derives the dish id when none is supplied.
- The write validates **leaf-only** placement twice: in the handler (`TaxonomyLeafCategory`) and inside
  the upsert SQL (a `leaf` CTE requires `parent_id is not null and is_active and app = 'FOOD'`). A
  parent category (section header) is rejected with `400`.
- New columns persisted: `description`, `section_id`, `sub_category_id`, `dietary_type` (migration
  `0124_menu_taxonomy_dietary.sql`). `is_veg` stays the veg-mark source of truth and is kept consistent
  with the dietary type on every write.
- Facet tags: the same write carries `attributeOptionIds`, persisted to `directory.menu_item_attributes`
  inside the menu transaction (`0138`). A nil list on an edit leaves existing tags untouched; an
  explicit list (including `[]`) replaces them. Every option must belong to a group whose
  `subcategory_id` equals the dish's sub-category, else the gateway returns `400 invalid_attribute`.
  Both `GET /seller/menus` and the public `GET /stores/{id}/menu` project `attributeOptionIds` **and**
  the resolved `attributes` (`{optionId, groupName, label, nameTa?}`, ordered by group then option
  display order), so the customer card and the dish detail badge "Grilled Chicken · Brioche" without
  reading the taxonomy.
- `setMenuStatus` → `PUT /seller/menus/{venueId}/{dishId}/status` → `status` (`ACTIVE` / `DELISTED`).
- `deleteMenu` → `DELETE /seller/menus/{venueId}/{dishId}`.
- Image: `POST /media/upload` (owner `MENU`, gateway-side PutObject, `?width=&height=` declared from
  the cropped square) → an ACTIVE asset; the stored value is an `r2:<key>` object reference. A
  non-square pair is refused `400 not_square` for `MENU`/`PRODUCT` owners (2px rounding tolerance),
  and `/media/confirm` re-checks the stored dimensions before publishing.
- Public customer read: `GET /venues/{venueId}/menu` serves `ACTIVE` rows only, now including
  `sectionId` / `subCategoryId` / `sectionName` / `subCategoryName` / `dietaryType`, ordered by the
  taxonomy sort order so the app can group by section → sub-category.

## Success / error / empty

- **Success:** the drawer closes, the toast confirms "published" / "saved as draft" / "updated", and the
  dish appears under its section → sub-category in the grouped list.
- **Error:** a validation toast names the missing field (name, category, price, MRP < price, Tamil
  characters); a gateway rejection surfaces its message and the optimistic row is rolled back.
- **Empty:** "No dishes yet — add a dish under a sub-category, or change the status filter".

## Store sections & dish customisation (0234)

- The **Sections** tab (`StoreSectionsEditor`) on `/seller/menus` manages the shop's own storefront
  sections (`GET/POST /seller/menu-sections`, `PUT/DELETE /seller/menu-sections/{sectionId}`).
- The dish drawer keeps **Storefront section** inside **More options ▾** and moves the portion/add-on
  editor into the Row 4 **Half / Full or Extras** slide-over (`DishExtrasSheet`, hosting the existing
  `DishOptionsEditor`): variant groups (Half / Full, picked-one) and modifier groups (bounded
  multi-select with `+₹` deltas, Veg marker), with 1-click presets loaded from the taxonomy facet
  groups (`GET /seller/menu-presets?subCategoryId=`), plus the paid add-on checklist and
  **+ Quick Create Add-On**. Saves through `POST/PUT /seller/menus` with `storeSectionId`,
  `variantGroups`, `modifierGroups` and the same add-on link reconciliation.

## Known gaps

- Publishing is a two-call sequence (create as DRAFT → set ACTIVE). A single create-with-status would
  save a round trip; the current split keeps the gateway's insert contract unchanged.

## Linked docs

- [addons.md](./addons.md) — add-on creation, linking and moderation.
- [super-admin-categories.md](./super-admin-categories.md) — the taxonomy that defines sections/leaves.
- [../catalog/inventory.md](../catalog/inventory.md) — FOOD inventory (availability + add-ons).
- `docs/architecture/db-schema.md`, `docs/architecture/monolith-breakdown.md` §1.
