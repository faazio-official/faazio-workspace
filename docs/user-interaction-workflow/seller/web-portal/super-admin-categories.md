# Super admin — category taxonomy, mandatory GST, inline sub-categories + main app header

**App / route(s):** portal `/admin/super/categories` (`app/admin/super/categories/page.client.tsx`)
**Status:** Shipped
**Trigger:** SUPER_ADMIN opens **Supply → Categories** in the Partner Portal.

This page absorbed the former **Sectors** page (`/admin/super/sectors`, deleted): the category tree and
the GST rate master are now two pages with one owner each — categories here, GST slabs on
[`super-admin-gst-rates.md`](./super-admin-gst-rates.md). A category never carries a free-form rate; it
links to a slab from that master.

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
5. **Create — two explicit levels.** *New category* opens the sheet with a segmented level switch:
   **Top-Level Category** (the default — `+ New category` always opens here) and **Sub-Category**
   (also opened by a parent row's **+ Sub**, which preselects that parent and numbers the new row
   after its existing siblings). A **top-level** form shows **App**, **Identity** (Name,
   **Name (Tamil)**, Icon URL, the 1:1 **Rail image**, Sort order, Vendor search query),
   **Tax & specs**, **Visibility**, and the inline builder. Its leaf fields — GST rate, Allowed
   units, Pack size specs, Vendor search query — are shown **only while the sub-category list is
   empty**: once one child row exists the category is a container and that vocabulary belongs to
   its children (a container save omits both fields, so a childless leaf's stored lists survive).
   A **sub-category** form shows **App** + **Parent category** (active top-level roots of that app
   only; the row's own stored parent stays selectable and is flagged if it is now inactive or
   nested), Name, **Name (Tamil)**, GST rate, Allowed units, Pack size specs, Vendor search query,
   Sort order and **Active** — no icon, rail image, rail switch or builder. Save calls
   `POST /categories`: a top-level save sends `parentId: ""` plus `subCategories`, a sub-category
   save sends its `parentId` and **no** `subCategories` key, so creating or editing a child never
   rewrites the parent's own fields or its other children. Names are unique among siblings
   (case- and space-insensitive) under one `(app, parent)` — checked in the sheet before the round
   trip and enforced by the gateway (`409 duplicate_name`). The Tamil name field validates with
   `tamilFieldError` (`src/lib/tamil.ts`) —
   Tamil letters, digits and light punctuation only, blank = untranslated — and a filled value is sent
   as `nameTa`; a non-Tamil character blocks Save with a toast before any request is made. The
   **Tamil name is mandatory at both levels** (the sheet blocks a blank value with
   `requiredTamilError`). The gateway
   re-validates (`internal/platform/locale.IsTamilText`) and returns `400` if bypassed. Category
   descriptions were removed in `0140` — the sheet has no English or Tamil description field.
6. **GST pick (mandatory, Option B):** the parent picks one slab, and **every inline sub-category row
   picks its own slab in the same sheet**. A save is blocked while any row is unpicked. A **Main app
   header** pool shows the combined active Mart + Pharma slab list for the parent and for each
   sub-category row (no Food slabs; `MAIN_APP_HEADER`-sector slabs are not offered). FOOD is
   pinned: the select is a read-only 5% display and the server rejects any other slab for a FOOD row.
   The stored `gst_rate_pct` is copied from the slab, never sent from the client — so a later slab
   re-rate does not silently re-price an existing category.
7. **Inline sub-categories (top-level sheet only):** the sheet is wide (`sm:max-w-2xl lg:max-w-3xl`)
   and each sub-category is a compact card: **Name** (+ remove button), **Name (Tamil)**, its own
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

   **Tree rules the repo enforces (`internal/categories/repo.go`).** Depth stops at two levels: a
   parent must be a top-level row (`parent_id is null`), active and not in the trash — exactly the
   rows the sheet's parent picker offers. Sibling names are unique within `(app, parent_id)` on
   `lower(btrim(name))`, soft-deleted rows excluded; that covers the inline child set as well as a
   standalone sub-category save. A GST slab must belong to the row's own sector — or, for
   `MAIN_APP_HEADER`, to MART or PHARMA (`ErrGSTRateSector`, `400`). Turning a category that already
   holds listings into a container is allowed but warned about in the sheet: those listings keep it,
   no new listing can be filed under it.

   **Facet tags (per sub-category).** A sub-category row (in either view) shows a **Tags** action that
   opens the facet manager (`AttributeManagerSheet`, `app/admin/super/categories/attribute-manager.tsx`).
   It loads `GET /categories/{id}/attribute-groups` and edits groups (Patty, Cheese Type, Bun, Dosa
   Style) with their options (Chicken, Cheddar, Brioche), each option carrying an optional
   **filter tab** (for the customer drawer's Chicken | Paneer | Vegetables rail), an icon URL and
   **auto-tag keywords**. Saving calls `PUT /admin/categories/{id}/attribute-groups` (replace-all;
   ids are preserved so sellers' existing dish tags survive a reorder, removed options cascade their
   dish links). These groups are deliberately **not** sub-categories — they never appear in the tree or
   the customer drill-in; they are the filter facets the seller dish form and the customer filter
   drawer read. Tags are optional on a dish.

   **Tamil facet names (`0141`).** Each group and option has an optional **Tamil name** field in the
   facet sheet (`nameTa`); the seeded FOOD master is translated for all 12 groups / 164 options.
   Blank falls back to the English name, and the English label remains the stable key the dish tags
   reference.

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
- Sheet form state — `formMode` (`root` | `sub`, fixed by the row while editing), `formApp`,
  `formParentId` (`""` = top-level), GST pick, **Show on Home Rail**, name, Tamil name,
  icon/rail image, search query, sort, Active, allowed units / pack specs, and the
  `subCategories` rows (name + Tamil name + GST pick + units + sizes + **`isActive`** each).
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
  rejects a missing pick, an inactive slab, an unknown slab and any non-5% slab on FOOD.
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
  validates an active leaf of the store's app and enriches `catalog.products.search_tokens`.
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
- **Sub-category errors:** `400` for a blank child name, a child with no Tamil name, non-Tamil (or
  over-length) Tamil copy, or a child with no GST pick. The portal blocks an empty/non-Tamil Tamil
  name and an unpicked GST row before sending.
- **Facet-tag errors:** `400 bad_request` for a blank group name or option label, a bad input type or
  an over-long tab; `409 conflict` when a group slug or option label is duplicated within the
  sub-category; `404 not_found` when the sub-category was deleted meanwhile.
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
- Re-parenting is limited to "category" ↔ "sub-category" moves through the Parent picker; there is no
  drag-and-drop tree editor.

## Linked docs

- [`super-admin-gst-rates.md`](./super-admin-gst-rates.md) — the slab master this page picks from
- [`super-admin-food-master.md`](./super-admin-food-master.md) — read-only FOOD atomic taxonomy, carousel map, store rules and sample dishes (`0145`)
- `docs/architecture/db-schema.md` §12.30 (taxonomy) + §12.4 (menu + attribute facets, `0138`) + §12.43 (GST master + per-category link)
- `docs/architecture/monolith-breakdown.md` §1 (categories + tax rows)
- `docs/architecture/server-gateway-plan.md` (central category taxonomy)
- [`../catalog/add-product.md`](../catalog/add-product.md)
- [`../../customer/home/home-feed.md`](../../customer/home/home-feed.md)
