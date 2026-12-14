# Super admin — category taxonomy, mandatory GST, inline sub-categories + main app header

**App / route(s):** portal `/admin/super/categories` (`app/admin/super/categories/page.client.tsx`)
**Status:** Shipped
**Trigger:** SUPER_ADMIN opens **Supply → Categories** in the Partner Portal.

This page absorbed the former **Sectors** page (`/admin/super/sectors`, deleted): the category tree and
the GST rate master are now two pages with one owner each — categories here, GST slabs on
[`super-admin-gst-rates.md`](./super-admin-gst-rates.md). A category never carries a free-form rate; it
links to a slab from that master.

**Strict two-level taxonomy (invariant).** A **top-level category** (`parent_id IS NULL`) is a
**container**: it holds identity only — `app`, `name`, `nameTa`, `iconUrl`, `railImageUrl`,
`sortOrder`, `isActive`, `showOnHomeRail` — plus its sub-categories, and never a GST slab, pack
specs (`allowedUnits`, `packSizeSpecs`), `searchQuery` or products. A **sub-category**
(`parent_id IS NOT NULL`) is the only **leaf**: it always belongs to an active top-level root of its
own app and is the only level that carries `gstRateCategoryId`, `allowedUnits`, `packSizeSpecs`,
`searchQuery` and seller products. The gateway enforces it on `POST/PUT /categories` (`400`) and
again in the repo layer (`containerOnly` + a leaf-only pack-spec write, so a payload that bypasses
the handler still cannot store leaf vocabulary on a container). `internal/catalog` resolves a
product's category with `t.parent_id is not null`, and the UI never offers a root as a listing
target.

## Steps

1. The page loads two reads on open: `GET /admin/categories` (all apps, once — the app-tab counts and
   the parent picker need every pool) and `useGSTRateCategories()`
   (`GET /admin/tax/gst-rate-categories`) for the slab pick-list; the trash read
   (`GET /admin/categories/trash?app=`) runs alongside it so the tab can show its count. The toolbar is
   one row: **Mart (N) | Food (N) | Pharma (N)** app tabs, a **Trash (N)** chip, a view toggle
   (**Categories → Sub-categories**, default, or **All sub-categories**), a search box (English name,
   Tamil name or slug) and a status filter (**All / Active / Inactive**).
2. **Categories → Sub-categories (default view)** lists one row per top-level category: **Category**
   (expand chevron, icon, English + muted Tamil name), **Sub-categories** (`N sub-categories` pill +
   **+ Sub**), **GST** (`<pct>%` + slab name; `5% Fixed` for Food), **Products** (`productCount`),
   **Active** (`Switch`) and **Actions** (Edit, Delete). Clicking the chevron or the name expands an
   indented sub-table under the row: **Sub-category** (English + Tamil), **GST**, **Specs / Tags**
   (unit/size counts configured for that leaf — a dash when none), **Products**, **Active** and
   **Actions** (Edit, **Tags** → `AttributeManagerSheet`, Delete).
3. **All sub-categories (flat view)** lists every leaf for the selected app with a **Parent category**
   column and 25-per-page pagination (Pharma's 300+ rows render without lag). Search and status apply
   to both views; a search expands matching parents automatically.
4. **Rail layout settings** moved off the page flow into a header button that opens a sheet with the
   `CategoryRailLayoutCard` (rows 1–6 default 3, tile size small/medium/large → 5/4/3 per row, how
   many categories show, labels on/off, live tile-count preview). *Save layout* calls
   `PUT /admin/categories/rail-layout`; the customer app reads it from
   `GET /categories/rail-layout?app=MART` and draws exactly that grid under the Mart hero banner.
5. **Create — two explicit levels, two disjoint fieldsets.** *New category* opens the sheet with a
   segmented level switch: **Top-Level Category** (the default — `+ New category` always opens
   here) and **Sub-Category**. A parent row's **+ Sub** opens the sub-category mode **locked**: the
   App and Parent are preselected, both selects are disabled and the level switch is replaced by a
   "Sub-category under <parent>" badge, so the row it came from cannot drift.
   The **top-level** form shows only **App**, **Name (English)**, **Name (Tamil)** (required),
   **Name (Kannada)**, **Name (Hindi)** and **Name (Malayalam)** (optional — a blank one is spelled
   from the English name on save),
   **Icon URL**, the 1:1 **Rail image** (Mart/Pharma), **Sort order**, **Active**, **Show on Home
   Rail** (Mart/Pharma) and the inline **Sub-Categories** builder — never GST rate, Allowed units,
   Pack size specs, Vendor search query or a nested builder. At least **one sub-category is
   required** so no product-less root is stranded without a leaf; Save blocks with a toast
   otherwise and `POST /categories` returns `400` when `subCategories` is missing or empty. The
   payload a top-level save builds carries identity + `subCategories` only (no `gstRateCategoryId`,
   `allowedUnits`, `packSizeSpecs` or `searchQuery` key).
   A **sub-category** form shows only **App** + **Parent category** (strictly the active top-level
   roots of that app — `parentId === null && isActive`; a nested row is never offered), Name,
   **Name (Tamil)** (required) with **Name (Kannada / Hindi / Malayalam)** beside it (optional),
   **GST rate** (required, fixed to 5% on FOOD), **Allowed units**,
   **Pack size specs**, **Vendor search query**, **Sort order** and **Active** — no Show on Home
   Rail, no Rail image, no nested builder. Save calls
   `POST /categories`: a top-level save sends `parentId: ""` plus `subCategories`, a sub-category
   save sends its `parentId` and **no** `subCategories` key, so creating or editing a child never
   rewrites the parent's own fields or its other children. Sibling names are unique
   (case- and space-insensitive, `lower(btrim(name))`) under one `(app, parent_id)` — checked in
   the sheet before the round trip and enforced by the gateway on create **and** update
   (`409 duplicate_name`). The four translated fields render through
   `src/components/sellers/AutoTransliterateFields.tsx` — the shared
   `src/components/admin/TranslatedFields.tsx` grid plus auto-fill — and validate with
   `localizedFieldError` (`src/lib/translationFields.ts`) — each language's own letters, digits and
   light punctuation
   only, blank = untranslated — and a filled value is sent as `nameTa` / `nameKn` / `nameHi` /
   `nameMl`; a spelling in the wrong script blocks Save with a toast before any request is made. The
   **Tamil name is mandatory at both levels** (the sheet blocks a blank value with
   `requiredTamilError`); the other three are optional and the gateway spells a blank one from the
   English name (`translit.TransliterateLang`), so a category is never English-only. The gateway
   re-validates (`internal/platform/locale.IsValidLocalizedText`) and returns `400` if bypassed.
   Category descriptions were removed in `0140` — the sheet has no English or Tamil description field.
6. **GST pick (mandatory, sub-category only):** a top-level container never has a slab; **every
   inline sub-category row picks its own slab in the parent's sheet**, and a standalone
   sub-category form picks one too. A save is blocked while any sub-category row is unpicked. A **Main app
   header** pool shows the combined active Mart + Pharma slab list for the parent and for each
   sub-category row (no Food slabs; `MAIN_APP_HEADER`-sector slabs are not offered). FOOD is
   pinned: the select is a read-only 5% display and the server rejects any other slab for a FOOD row.
   The stored `gst_rate_pct` is copied from the slab, never sent from the client — so a later slab
   re-rate does not silently re-price an existing category.
7. **Inline sub-categories (top-level sheet only):** the sheet is wide (`sm:max-w-2xl lg:max-w-3xl`)
   and each sub-category is a compact card: **Name** (+ remove button), its four name fields
   (**Tamil / Kannada / Hindi / Malayalam**), its own
   **GST pick** (read-only 5% for FOOD), **Allowed units**, **Pack size specs** and an **Active**
   switch. The Tamil name is **mandatory** — save is blocked with a toast while any child has an
   empty or non-Tamil Tamil name, and two rows sharing a name are refused before the request
   (`409 duplicate_name` server-side). Saving writes the child rows in the same transaction, with
   `show_on_home_rail = false` and only the parent's own app label — a sub-category is reached
   through the parent's drill-in, never as its own rail chip. On update, a `subCategories` array
   replaces the parent's child set; omitting it leaves the children untouched (the sub-category
   sheet omits it). Editing a category hydrates each child row with its stored `nameTa`, pack
   vocabulary and **`isActive`**, and the sheet echoes that flag back on save — so re-saving a
   parent never re-activates a child the admin switched off. The repo also treats a missing child
   `isActive` as “unchanged” (`is_active = case when $8 is null then
   taxonomy.categories.is_active …`), and refuses a supplied child `id` that lives under another
   parent (`ErrChildInUse`), so a payload can never move or overwrite a sibling's row.

   **Tree rules the handler + repo enforce (`internal/categories/handler.go`, `repo.go`).** Depth
   stops at two levels: a sub-category's parent must exist, be **active**, be in the **same app**
   and be a top-level row (`parent.ParentID == nil`); a third level is refused with `400` ("a
   sub-category cannot be the parent"). A top-level payload may not carry `gstRateCategoryId`,
   `allowedUnits`, `packSizeSpecs` or `searchQuery` (`400`), and the repo drops them anyway
   (`containerOnly`), so no write path can give a root leaf data. A sub-category payload may not nest
   `subCategories` (`400`) and must name a GST slab on create; the repo runs `cleanPackVocab` on its
   pack vocabulary. Sibling names are unique within `(app, parent_id)` on `lower(btrim(name))`,
   soft-deleted rows excluded, on create **and** update. A GST slab must belong to the row's own
   sector — or, for `MAIN_APP_HEADER`, to MART or PHARMA (`ErrGSTRateSector`, `400`). An inline
   child `id` is accepted only when it is new or already belongs to `(app, parentId)`, so an inline
   upsert cannot re-parent an unrelated category (`ErrChildInUse`).

   **Facet tags (per sub-category).** A sub-category row (in either view) shows a **Tags** action that
   opens the facet manager (`AttributeManagerSheet`, `app/admin/super/categories/attribute-manager.tsx`).
   It loads `GET /categories/{id}/attribute-groups` and edits groups (Patty, Cheese Type, Bun, Dosa
   Style) with their options (Chicken, Cheddar, Brioche), each option carrying an optional
   **filter tab** (Chicken | Paneer | Vegetables), an icon URL and **auto-tag keywords**.
   - **Tab grouping:** options render inside their `parentFilterTab` as collapsible tab blocks (General /
     Untagged leads), each with its count and used count; **+ Add filter tab** creates one (an option
     carries it), and **rename** edits the name across every option of that tab at once.
   - **Reordering:** Up/Down on a group, on a tab (the whole block moves) and on an option inside its
     own tab. The explicit `displayOrder` is sent for every group and option, so the saved order is the
     order the sheet shows.
   - **`.xlsx` / `.csv` import:** **Import .xlsx / CSV** reads a workbook shaped like
     `FOOD_TAXONOMY_DB_EXPORT.xlsx` (dependency-free: a zip read with `DecompressionStream`, a CSV read
     with a small RFC-4180 parser — see `src/lib/import/facetSheet.ts`), matches rows to the open
     sub-category by `Subcategory_ID` / `Sub_Category`, previews `X groups, Y options matched` and
     merges them into the sheet with existing ids kept. The four translated columns (`name_ta`,
     `name_kn`, `name_hi`, `name_ml`) are optional: a sheet that names only the English label
     imports too, and every language it leaves out is spelled from that label by the portal's own rule
     tables (`transliterateTa` / `transliterateIndic`). A matched option keeps the language it already
     holds. Nothing is written until **Save filter tags**.
   - **Used by N dishes:** every group and option row shows its live `usedDishCount`
     (`directory.menu_item_attributes`), and a delete on a row with dishes using it opens a
     confirmation that names the count and says the tag is stripped from those dishes on save.
   Saving calls `PUT /admin/categories/{id}/attribute-groups` (replace-all;
   ids are preserved so sellers' existing dish tags survive a reorder, removed options cascade their
   dish links). The gateway accepts **only a sub-category** — a top-level row answers `400
   not_a_subcategory`, because a dish can only ever be filed under a leaf. These groups are
   deliberately **not** sub-categories — they never appear in the tree or the customer drill-in; they
   are the specifications the seller dish form applies and the customer card + dish detail read back as
   resolved labels. Tags are optional on a dish.

   **Five-language facet names (`0141` + `0214`).** Each group and option carries four translated
   fields in the facet sheet — **Group name (Tamil | Kannada | Hindi | Malayalam)** and the same four
   labels per option (`nameTa`/`nameKn`/`nameHi`/`nameMl`) — laid out as one language row per row, each
   checked in its own script (`src/lib/translationFields.ts`) so a Tamil spelling cannot land in the
   Kannada field unnoticed. Every translated box **fills itself from the English name by default**
   (`AutoTransliterateFields` → `GET /transliterate?lang=all`, 250 ms debounce, local rule-table
   fallback when the gateway is unreachable); a box the operator types in is marked dirty and keeps
   their spelling, a box that loaded a saved translation is left untouched, and **Reset to auto**
   hands it back to the live spelling. A blank language is otherwise spelled from the English name by
   the gateway
   (`translit.TransliterateLang`), so a facet authored in English alone still ships all five
   languages; the seeded FOOD master is translated for all 12 groups / 164 options. A blank field is
   "not translated yet" and falls back to the English name, which stays the stable key the dish tags
   reference. The sheet's search matches every language's name as well as the keywords.

   **Seed migrations `0139` + `0140` + `0143`.** The FOOD tree ships pre-seeded so a seller sees
   listable rows on `/seller/menus` before any manual entry: the original five roots (Burger, Dosa,
   Fried Rice, Chicken, Thali) plus the 20-category app-flow expansion (Rolls … Chicken 65), each with
   one leaf (`cat-<slug>` / `sub-<slug>`), a mandatory 5% `gst-food-standard` row per category and a
   `FOOD` header label per row (never `MAIN_APP_HEADER`). `0139` seeds the Burger facet master
   (Patty with 5 tabs, Patty Type, Cheese Type, Dressing / Sauce, Toppings, Bun Type, Region /
   Cuisine Origin); `0143` adds the global Dietary Preference on every new leaf and the Ice Cream
   (Flavour tabs + Type), Shake (Flavour tabs + Type + Additive) and Rolls (Ingredient tabs + Base +
   Region) masters. Group/option ids are deterministic (`ag-<slug>`, `ao-<slug>-<label>`), so
   re-applying updates in place and never orphans a seller's dish tags. `0140` makes the curated tree
   the only FOOD tree (Tamil names, no category descriptions, seller items remapped, legacy shelves
   deleted). `0143` also adds the per-category `priceTierSet` (`standard` / `premium` / `snack`) used
   by the customer price filter. Option icons are left null until uploaded to R2 (the facet sheet and
   category form already edit the icon URL).
8. **Show on Home Rail (top-level rows only):** replaces the old header-label pill group. The switch
   in the sheet adds the row to the shared main app header list (`MAIN_APP_HEADER` label); the
   primary app label always follows the chosen App. It is hidden on a FOOD form (the server rejects
   it), absent from the sub-category form, and forced on for a legacy `MAIN_APP_HEADER` pool row. A
   sub-category that is already curated onto the rail keeps its `MAIN_APP_HEADER` label through a
   sub-category save — the rail is curated per row, not per sheet.
9. **Edit:** *Edit* prefills the sheet and the row's own level decides the mode — a top-level row
   opens the full form (parent picker absent, builder present) and a sub-category opens the
   sub-category form with its parent preselected, so an edit can never rewrite the wrong level. Both
   call `PUT /categories/{id}`. A top-level save always sends `parentId` (`""` = top-level) plus
   `subCategories`; a sub-category save sends its `parentId` and no `subCategories` key, so the
   parent's other children are left exactly as they are. `isActive` / `showOnHomeRail` /
   `allowedUnits` / `packSizeSpecs` are echoed back from what was loaded, and a nil `headerLabels` /
   `subCategories` still leaves the stored value unchanged.
10. **Delete → trash (soft delete, 7-day undo):** the trash button opens a confirm dialog with an
   optional **Reason**. Deleting moves the category **and its whole subtree** to the trash
   (`DELETE /categories/{id}?moveTo=&reason=`) — `deleted_at = now()`, `is_active = false` for the
   node and every descendant (`0136`). The rows leave the app reads, the rail, seller pickers and the
   admin list **immediately**, and appear under the **Deleted** chip. Listings are never orphaned:
   when the subtree owns any live listing, the dialog shows how many and requires a **move target** —
   a live category at the same tree level (top-level→top-level, child→child) in the same app, never
   the node itself or anything inside its subtree. The selected target's active leaf receives every
   affected listing (`taxonomy_category_id` + `category` updated in the same transaction) and the
   toast reports `N listings moved to <name>`. A subtree with no listings trashes without a prompt.
   The gateway refuses a listing-owning delete that names no target (`409 move_required`), a
   bad/absent/cross-level/descendant target (`400 invalid_move_target`), and a row already in the trash
   (`404 not_found`).
11. **Active / Inactive toggle:** the **Active** column is an inline `Switch` that calls
   `PATCH /categories/{id}/toggle` — a plain hide (`is_active`), not a delete. It never touches the
   trash, descendants or listings. Deactivating a **parent** hides its whole branch from every
   active-only read (`Repo.List` joins the parent and requires `c.is_active AND (c.parent_id IS NULL
   OR parent.is_active)`; the rail and seller pickers use the same read) without changing any child's
   own flag, so re-enabling the parent brings back exactly the children that were individually live.
   The admin list keeps the row (inactive). The toggle is refused on a trashed row (restore it first).
12. **Deleted (trash) view:** the **Trash (N)** chip beside the app tabs swaps the taxonomy views for
   the soft-deleted list — Name, Parent, Deleted (`deletedAt` + `purgeAt`), Reason, and a **Restore**
   button per row. Each row also has a checkbox, and the header checkbox selects all; with a selection
   the toolbar shows **Delete forever**, which permanently removes every selected trashed subtree
   (`DELETE /categories/{id}/permanent`, one call per row). A subtree still referenced by a listing,
   store or menu is kept and reported (`409 category_in_use`) — it cannot be purged until those
   references are gone. Restore (`POST /categories/{id}/restore`) brings the whole subtree back
   **deactivated**, so the operator re-enables it deliberately; a row past the 7-day window is purged
   and reported as `410 trash_expired`.
13. **Auto-flush:** the gateway `categories.Purger` sweeps hourly, removing trashed rows older than
   `CategoryTrashWindow` (7 days) that nothing references; the trash read also sweeps first, so an
   expired row never shows as restorable. A trashed parent is skipped until its trashed children go.
14. **Share into the main app header:** toggle **Main app header** on a Mart or Pharma category (any
   tree level). The header is **unbounded** — Mart and Pharma share one horizontally scrolled strip,
   so any number of active rows can be shared. A child row is a valid chip: the customer drill-in
   opens that node's subtree. FOOD is rejected.

   **Food app rail:** separately, every active top-level FOOD category on this page appears on the
   customer Food home as its own chip below the ad banner (`GET /categories?app=FOOD` →
   `FoodCategoryRail`) — the Food home does not use `/categories/rail`. An Icon URL is optional: a
   FOOD root with none renders the app's rounded food-glyph fallback and still opens the Food
   category drill-in (leaf sub-categories + dish results).
15. The customer app reads the curated chips from `GET /categories/rail` on the Home/Mart header (see
    the Home category rail flow). Tap → `CategoryDrillIn` (that node's subtree + vendored products). A
    header-only `MAIN_APP_HEADER` chip walks its own tree while the body searches the Mart pool.
16. **Seller product creation** (`/seller/products/new`) picks the active taxonomy **leaf** for the
    chosen store's sector and submits `taxonomyCategoryId`; the charged GST now comes from that
    category's link row — see [../catalog/add-product.md](../catalog/add-product.md).

## State

- `tab` — the active app pool (`MART` default / `FOOD` / `PHARMA`); legacy `MAIN_APP_HEADER` rows
  stay reachable under Mart.
- `view` (`tree` | `flat`), `query`, `status` (`ALL` / `ACTIVE` / `INACTIVE`), `flatPage` (25 per page)
  and `expanded` (the parent ids whose sub-table is open) — the toolbar and presentation state.
- `rows` — the single `GET /admin/categories` read (includes `gstRatePct`, `gstRateCategoryId`,
  `gstRateCategoryName`, `allowedUnits`, `packSizeSpecs`, `showOnHomeRail`, `headerLabels`, and
  `productCount` — the live listings linked directly to the node, summed over the subtree to decide
  whether a delete needs a move target). App-tab counts and the parent picker are derived from it.
- `deleting` / `deleteTarget` / `deleteReason` — the row being deleted, the same-level category chosen
  to receive its listings, and the optional reason kept with the trashed row. `deleteImpact(row)` sums
  `productCount` over `subtreeOf(row)`; `moveTargets(row)` offers only live, same-app, same-level rows
  outside that subtree.
- `showTrash` / `trashed` / `trashLoading` / `trashError` — the Trash view and its read
  (`GET /admin/categories/trash?app=`), shown instead of the taxonomy when the Trash chip is on.
- `selected` — the set of trashed row ids ticked for the bulk "delete forever"; `confirmPurge` guards
  the confirmation dialog.
- `tagging` — the sub-category whose facet groups are open in `AttributeManagerSheet` (its own
  local draft groups/options; saved in one replace-all call).
- `rateCategories` — the slab pick-list (`useGSTRateCategories`, shared with the GST rates page).
- Sheet form state — `formMode` (`root` | `sub`, fixed by the row while editing),
  `formParentLocked` (true when opened from **+ Sub**: App + Parent are pinned), `formApp`,
  `formParentId` (`""` = top-level), name, Tamil name, sort, Active, icon/rail image, **Show on Home
  Rail**, and the `subCategories` rows (name + Tamil name + GST pick + units + sizes +
  **`isActive`** each). The leaf state (GST pick, allowed units, pack specs, vendor search query) is
  only read and sent in sub-category mode; a top-level save leaves it alone.
- `parentOptions` — derived, not state: `rows.filter(r => r.app === formApp && r.parentId === null &&
  r.isActive)`.
- No client-side category cache; each save refetches the taxonomy read.

## Data path

- `listCategories("ALL")` → `GET /admin/categories` → `taxonomy.categories` (+ `headerLabels`,
  + `tax.category_gst_rates ⋈ tax.gst_rate_categories`).
- `fetchSubcategoryAttributes(id)` → `GET /categories/{id}/attribute-groups` →
  `taxonomy.subcategory_attribute_groups ⋈ taxonomy.attribute_options`. `replaceSubcategoryAttributes(id, groups)`
  → `PUT /admin/categories/{id}/attribute-groups` → one transaction upserting groups + options by id
  (new rows mint `ag-`/`ao-` ids) and deleting the ones the payload dropped (SUPER_ADMIN).
- `createCategory()` / `updateCategory()` → `POST /categories` / `PUT /categories/{id}` →
  `taxonomy.categories` + `taxonomy.category_headers` + `tax.category_gst_rates` (+ child rows) in one
  transaction (SUPER_ADMIN; audit-logged). `gst_rate_pct` is copied from the picked slab; the handler
  rejects a missing pick, an inactive slab, an unknown slab and any non-5% slab on FOOD, refuses
  leaf fields on a top-level row, refuses a childless top-level create and a nested sub-category,
  and answers `409` for a duplicate sibling name.
- `deleteCategory(id, moveTo?, reason?)` → `DELETE /categories/{id}?moveTo=&reason=` → one transaction:
  the subtree's listings are re-linked to the destination's active leaf
  (`catalog.products.taxonomy_category_id` + `category`), then the node and every descendant get
  `deleted_at = now()` + `is_active = false` + `delete_reason` (`0136`). Returns
  `{trashed, movedProducts, targetId, targetName}`. The destination leaf is the target itself when
  childless, else its first active descendant leaf by `(sort_order, id)`.
- `setCategoryActive(id, isActive)` → `PATCH /categories/{id}/toggle` → `taxonomy.categories.is_active`
  for one live row (a hide, no trash). The row's own flag only: active-only reads (`List` with
  `ActiveOnly`, the rail, seller pickers) hide the whole subtree of an inactive parent by joining
  `parent` and requiring `c.is_active AND (c.parent_id IS NULL OR parent.is_active)`.
- `listDeletedCategories(app?)` → `GET /admin/categories/trash` → `taxonomy.categories` where
  `deleted_at is not null`; `restoreCategory(id)` → `POST /categories/{id}/restore` clears
  `deleted_at` for the node **and every descendant** (subtree returns deactivated);
  `purgeCategory(id)` → `DELETE /categories/{id}/permanent` hard-deletes one trashed, unreferenced
  subtree. The gateway purger (`categories.Purger`, hourly) removes rows older than 7 days.
- Home rail read → `GET /categories/rail` → active rows tagged `MAIN_APP_HEADER` whose parent (if
  any) is also active (unbounded, Mart + Pharma combined, any tree level; header-only children
  excluded).
- Product link → `catalog.products.taxonomy_category_id` → `taxonomy.categories(id)`; the gateway
  validates an **active sub-category** of the store's app (`parent_id is not null` plus no active
  child) and enriches `catalog.products.search_tokens`. A top-level category is never a product
  target, even while it has zero active children.
- Checkout rate → `tax.category_gst_rates` by `taxonomy_category_id` (FOOD pinned to 5%) — see
  `docs/architecture/db-schema.md` §12.43.

## Success / error / empty

- **Success:** row persists; toast *Category created/updated*; the next app boot / rail fetch sees it
  (no taxonomy cache). A delete moves the subtree to Deleted with a 7-day undo; a restore brings it
  back deactivated.
- **Trash errors:** `404 not_found` when deleting an already-trashed row or restoring a live one;
  `410 trash_expired` when the restore window has closed (the row is purged); `409 category_in_use`
  when a permanent delete is refused because a listing, store or menu still references the subtree.
- **GST errors:** `400` when the pick is missing, the slab is inactive/unknown, or a FOOD row is given
  a non-5% slab. The portal blocks an unpicked row before sending.
- **Level errors (`400`):** a top-level payload with `gstRateCategoryId`, `allowedUnits`,
  `packSizeSpecs` or `searchQuery`; a top-level create with no sub-category (explicit
  "a top-level category needs at least one sub-category"); a sub-category with nested
  `subCategories`; a missing/blank/non-Tamil `nameTa` at either level; a parent that is missing,
  inactive, in another app or not top-level (third level).
- **Sibling name clash:** `409 duplicate_name` on create and update; the sheet checks it first.
- **Sub-category errors:** `400` for a blank child name, a child with no Tamil name, non-Tamil (or
  over-length) Tamil copy, or a child with no GST pick. The portal blocks an empty/non-Tamil Tamil
  name and an unpicked GST row before sending.
- **Facet-tag errors:** `400 bad_request` for a blank group name or option label, a bad input type or
  an over-long tab; `400 not_a_subcategory` when the id is a top-level row; `409 conflict` when a group
  slug or option label is duplicated within the sub-category; `404 not_found` when the sub-category was
  deleted meanwhile.
- **Category delete counts:** the delete dialog reports listings **and** Food dishes for the whole
  subtree (`dishCount` on each row, `productCount` + `dishCount` in the `409 move_required` details), and
  a `moveTo` re-files both `catalog.products` and `directory.menus` onto the destination leaf.
- **Header label errors:** `400` for an unknown label, a label from another app, or
  `MAIN_APP_HEADER` on a FOOD row. The portal blocks the FOOD case before sending and shows a toast;
  the `0115` guard trigger also refuses it at the DB level.
- **Deactivate:** the row stays visible in the admin list (inactive); it and its whole branch
  disappear from the rail/apps/seller pickers. Each child keeps its own flag, so re-enabling the
  parent restores exactly the children that were individually active.
- **Empty:** each view shows its own empty state ("No categories yet" / "No sub-categories match" /
  "Nothing deleted").

## Known gaps

- The **Specs / Tags** pill reports configured pack units/sizes. Facet-tag groups are counted only
  inside the Tags sheet, not on the row.
- Inline sub-category rows are created but cannot be reordered independently of the parent's sort.
- The flat **All sub-categories** view pages 25 at a time client-side; `GET /admin/categories` itself
  is still unpaginated (fine at today's ~600 rows, not at 10k).
- Re-parenting is limited to a sub-category moving between top-level roots through the Parent picker
  (or level switches on a legacy row); there is no drag-and-drop tree editor.
- `0139`/`0140` seeded every FOOD root with exactly one leaf, and no live top-level row is childless.
  The product link already rejects a root, so no migration constraint was added: a leftover root's
  GST row is inert once nothing lists against it.

## Linked docs

- [`super-admin-gst-rates.md`](./super-admin-gst-rates.md) — the slab master this page picks from
- [`super-admin-food-master.md`](./super-admin-food-master.md) — read-only FOOD atomic taxonomy, carousel map, store rules and sample dishes (`0145`)
- `docs/architecture/db-schema.md` §12.30 (taxonomy) + §12.4 (menu + attribute facets, `0138`) + §12.43 (GST master + per-category link)
- `docs/architecture/monolith-breakdown.md` §1 (categories + tax rows)
- `docs/architecture/server-gateway-plan.md` (central category taxonomy)
- [`../catalog/add-product.md`](../catalog/add-product.md)
- [`../../customer/home/home-feed.md`](../../customer/home/home-feed.md)
