# Seller creates and publishes a restaurant dish

**App / route(s):** seller web portal · `/seller/menus` (FOOD shops only)
**Status:** Shipped
**Trigger:** A FOOD seller taps **Add dish** in the Menu page (or **Edit** on an existing dish).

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
2. **Add dish** opens a drawer. The seller fills:
   - **Dish photo** — a drag-and-drop / tap dropzone. Picking or dropping a file (JPG, PNG, WebP or
     AVIF, ≤ 8 MB) immediately opens the locked **1:1 `SquareImageCropModal`**
     (`src/components/media/SquareImageCropModal.tsx`): a fixed square frame with no aspect handles,
     pointer/touch drag to pan and a 1.0×–3.0× zoom slider clamped so the photo always covers the
     frame. **Crop & Save** renders that exact frame to an offscreen canvas at ≤1024×1024 (source
     resolution when smaller — never upscaled) and encodes **WebP at 0.82** (JPEG fallback on white
     only when the browser cannot encode WebP), so what the seller frames is what shoppers see. The
     cropped square is previewed locally and uploaded only on save (so an abandoned form leaves no
     orphan asset). Upload goes through the shared media
     registry (`POST /media/upload`, which writes the bytes to R2 server-side — no presigned browser
     PUT, so no bucket CORS rule is needed; owner type `MENU`, with the declared `width`/`height`),
     yielding an `r2:<key>` reference. The seller never pastes a URL.
   - **Dish name** (required) and an optional **English description**.
   - **Menu section** — the parent category (a section header). **Sub-category** — the leaf; only leaves
     are selectable and a dish can never be filed on a parent. The options come from the superadmin
     taxonomy (`GET /categories?app=FOOD`, parent = header, child = leaf). A section with no
     sub-categories shows an inline "ask the superadmin to add one" note. The picked section's leaves
     also render as a **quick-pick chip row** (first 12, plus **More…** for the search sheet), so moving
     a dish from Burger to Dosa is one tap; picking a leaf resets the facet selection.
   - **1. Dish Specifications & Filter Tags (Included in dish price)** (contextual, optional) — the
     moment a sub-category is picked the form fetches that leaf's facet groups
     (`GET /categories/{id}/attribute-groups`) and renders each group as a **visual picker**: its
     `parentFilterTab` values become **horizontal tabs** (`All` + `Chicken` / `Paneer` / `Vegetables` …
     with counts), then the options are **clickable cards** (icon, the name in the console's language
     with the English label beneath it, tick / radio indicator, `auto` badge), searchable across all
     five names + `keywords`. A **Selected specs
     (N)** strip above the pickers names every pick and removes it in one tap.
     Burger shows Patty / Patty Type / Cheese Type / Dressing / Bun; Ice Cream shows
     Flavour / Type; Shake shows Flavour / Type / Additive; Rolls shows Ingredient / Sauce / Base /
     Region / Cuisine Origin (`0145` splits Sauce out of Ingredient). Every other FOOD leaf (Dosa,
     Fried Rice, Chicken, Paratha, Rice, Fries, …) shows the global **Dietary Preference** group only.
     Every group is optional (never blocks publishing), `single_select` groups behave like a radio card
     and `multi_select` groups accept several picks. The dish name **auto-tags**: matching each
     option's label + `keywords` against the typed name pre-selects cards with an *"Auto-detected —
     tap to adjust"* badge (a card the seller removes is suppressed until re-picked). These tags are
     display + discovery metadata, **not** a price change and not sub-categories. The leaf's
     `priceTierSet` (`standard` / `premium` / `snack`, `0143`) tells the customer price filter which
     bucket thresholds to derive from the dish's base price. Under the picked leaf the form also shows
     its one-line cuisine mapping (`atomicCategory · atomicSubcategory`, `0145`), e.g. Dosa → South
     Indian · Tamil Tiffin.
   - **Cuisine** (free text with suggestions), **Dietary type** (Veg / Non-veg / Egg).
   - **Price (₹)** (required, ≥ 0) and optional **MRP (₹)**; MRP must be ≥ price, and the inline
     discount % appears when it is higher.
   - **Tamil name** (directly under the dish name, optional): fills itself live — typing the English
     dish name debounces 250 ms into `GET /transliterate?lang=ta&q=` (`useLiveTamil`) and lands in the
     editable box, with up to four alternative readings as chips (whole phrase or one word, labelled
     with its English source). Editing the box or tapping a chip sets `nameTaEdited` and stops the
     auto-fill from overwriting the seller's wording; an offline gateway falls back to the local rule
     table. Numbers and units (`500mg`, `1kg`, `250ml`, `650`) are kept verbatim.
   - **Tamil translation** (collapsible, optional): Tamil description. Validation is
     relaxed — Tamil letters, digits and light punctuation (`tamilFieldError`); blank means the app
     falls back to the English copy. A non-Tamil character blocks save with a toast.
   - **2. Paid Customer Add-Ons & Extras (+₹)** (collapsible, optional): tick existing add-ons to
     attach to this dish, or **+ Quick Create Add-On** inline (name, group, price, veg flag) — see
     [addons.md](./addons.md). Section 1 is metadata included in the dish price; this one is the only
     place a customer pays more.
3. The seller picks an explicit intent:
   - **Save as Draft** → the dish is written and left unpublished (`DRAFT`).
   - **Publish Dish** → the dish is written (the gateway always inserts new dishes as `DRAFT`) and then
     immediately moved to `ACTIVE` via `setMenuStatus`.
   There are no typed **venue id** or **dish id** fields: the venue comes from the active shop and the
   gateway derives a readable, collision-free dish id from the name (`slugDishId`).
4. **Availability** — each dish row carries an Available / Unavailable toggle
   (`setMenuStatus(venueId, dishId, "ACTIVE" | "DELISTED")`) so a kitchen can pull a dish for a shift
   without deleting it. Edit re-opens the same drawer pre-filled; Delete removes the dish.

## State

- Page-local React state in `app/seller/menus/page.client.tsx` (form fields, drawer/tab open flags,
  selected add-ons, add-on draft). The dish list itself is the shared `menus` slice via `useMenus`.
- Facet-tag state in the same page: `attrSelected` (the options saved with the dish), plus
  `attrTouched` / `attrSuppressed` so the name auto-tagger never overrides a manual pick or re-adds a
  card the seller removed. `useSubcategoryAttributes(subCategoryId)` supplies the groups; changing the
  sub-category resets the selection and swaps the pickers.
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
- **Error:** a validation toast names the missing field (name, sub-category, price, MRP < price, Tamil
  characters); a gateway rejection surfaces its message and the optimistic row is rolled back.
- **Empty:** "No dishes yet — add a dish under a sub-category, or change the status filter".

## Store sections & dish customisation (0234)

- The **Sections** tab (`StoreSectionsEditor`) on `/seller/menus` manages the shop's own storefront
  sections (`GET/POST /seller/menu-sections`, `PUT/DELETE /seller/menu-sections/{sectionId}`).
- The dish drawer gains a **Storefront section** select and a **Portions & add-ons** block
  (`DishOptionsEditor`): variant groups (Half / Full, picked-one) and modifier groups (bounded
  multi-select with `+₹` deltas, Veg marker), with 1-click presets loaded from the taxonomy facet
  groups (`GET /seller/menu-presets?subCategoryId=`). Saves through `POST/PUT /seller/menus` with
  `storeSectionId`, `variantGroups`, `modifierGroups`.

## Known gaps

- Publishing is a two-call sequence (create as DRAFT → set ACTIVE). A single create-with-status would
  save a round trip; the current split keeps the gateway's insert contract unchanged.

## Linked docs

- [addons.md](./addons.md) — add-on creation, linking and moderation.
- [super-admin-categories.md](./super-admin-categories.md) — the taxonomy that defines sections/leaves.
- [../catalog/inventory.md](../catalog/inventory.md) — FOOD inventory (availability + add-ons).
- `docs/architecture/db-schema.md`, `docs/architecture/monolith-breakdown.md` §1.
