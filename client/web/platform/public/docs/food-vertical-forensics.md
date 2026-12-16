# FOOD Vertical — Read-Only Forensic Inspection

Scope: `server/supabase/migrations`, `server/gateway`, `client/web/platform`. Nothing was edited, created or deleted in the project; this report lives in the chat scratchpad. All line numbers are as read from the current working tree.

---

## 1. Database schema & seeded data (`server/supabase/migrations`)

### 1.1 Taxonomy tree — categories & sub-categories

**Defining migration: `server/supabase/migrations/0067_categories.sql`**

```sql
-- 0067_categories.sql:13-28
create table if not exists taxonomy.categories (
  id          text primary key,
  app         app_brand not null,
  name        text not null,
  slug        text not null,
  description text,
  icon_url    text,
  parent_id   text references taxonomy.categories (id),
  search_query text,
  is_active   boolean not null default true,
  sort_order  int8 not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  text not null default 'system',
  updated_by  text
);
```

- `app_brand` enum = `('MART','FOOD','PHARMA')` — `0001_mvp_schemas.sql:28`.
- Indexes: `categories_app_idx`, `categories_parent_idx`, partial active index — `0067:30-32`.
- RLS: public read of active rows only — `0067:41-44`.

**Later column changes to `taxonomy.categories`:**
| Change | Migration | Lines |
|---|---|---|
| `show_on_home_rail` (+ product `taxonomy_category_id`) | `0096_category_home_rail_and_product_taxonomy.sql` | 15 |
| `name_ta` Tamil name | `0107_tamil_translations.sql` | 12 |
| `description` / `description_ta` **dropped** | `0140_food_taxonomy_v2.sql` | 29-30 |
| `price_tier_set` (`'standard' \| 'premium' \| 'snack'`, check `categories_price_tier_set_check`) | `0143_food_taxonomy_expansion.sql` | 19-28 |
| soft-delete `deleted_at` / `delete_reason` / `purge_at` | `0136_category_soft_delete.sql` | 27 |
| `rail_image_url` | `0167_category_rail_image.sql` | 37 |
| `atomic_category`, `atomic_subcategory` | `0145_food_master_data_import.sql` | 222-224 |
| five-language columns (`name_kn`, `name_hi`, `name_ml`, …) | `0214_five_language_platform.sql` | 61 |

**How `header = 'FOOD'` is stored — `0115_category_headers.sql`**

`header` is **not** a column on the category. It lives in a normalised many-to-many join table (`0115:26-33`):

```sql
-- 0115_category_headers.sql:26-33
create table if not exists taxonomy.category_headers (
  category_id text not null references taxonomy.categories (id) on delete cascade,
  header      text not null,
  created_at  timestamptz not null default now(),
  constraint category_headers_pkey primary key (category_id, header),
  constraint category_headers_header_check
    check (header in ('MAIN_APP_HEADER', 'MART', 'FOOD', 'PHARMA'))
);
```

- Trigger guard: a FOOD category can never be tagged `MAIN_APP_HEADER` (`0115:46-65`, function `taxonomy.reject_food_main_header`).
- Backfills: every row gets its `app` as a label (`0115:69-72`); rail chips become `MAIN_APP_HEADER` labels, FOOD skipped (`0115:76-81`).
- FOOD header labels are re-asserted by every FOOD seed: `0139:139-143`, `0140:91-96`, `0143:211-215` — `insert into taxonomy.category_headers (category_id, header) select id, 'FOOD' … on conflict do nothing`.

**Is `subcategories` duplicating `categories` 1:1?**

There is **no separate sub-categories table**. Sub-categories are rows of `taxonomy.categories` with a non-null `parent_id` (self-FK, `0067:20`). The gateway is a **strict two-level tree**: `server/gateway/internal/categories/handler.go:762-782` (`topLevelError`) and `:787-795` (`subLevelError`) — "a sub-category cannot contain sub-categories", "a top-level category cannot carry a GST rate". The "SubCategories" the API/portal sends are inline child rows (`Input.SubCategories *[]SubCategoryInput`, `repo.go:173`) materialised as these child rows.

For FOOD specifically, yes — the current tree is a deliberate 1:1 root/leaf mirror. The curated seed `0139_food_taxonomy_seed.sql:84-103` and `0140_food_taxonomy_v2.sql:37-56` create `cat-burger`→`sub-burger`, `cat-dosa`→`sub-dosa`, `cat-fried-rice`→`sub-fried-rice`, `cat-chicken`→`sub-chicken`, `cat-thali`→`sub-thali` (same name at both levels; the parent is the "section header", the leaf is the selectable dish target). `0143_food_taxonomy_expansion.sql:39-118` then adds 20 more FOOD roots (`cat-rolls` … `cat-chicken-65`), each again with exactly one same-named leaf (`sub-…`, 9740-9759). `0140:228-244` **deleted every other FOOD row** (the legacy 0067 cuisine rows `cat_north_indian`…, `0067:207-213`, plus test rows) with a childless-first deletion loop, so today the FOOD tree is exactly 25 roots + 25 single-name leaves.

### 1.2 Attribute / facet groups & options

**Defining migration: `0138_food_attribute_facets.sql`**

```sql
-- 0138_food_attribute_facets.sql:28-45
create table if not exists taxonomy.subcategory_attribute_groups (
  id             text primary key,
  subcategory_id text not null references taxonomy.categories (id) on delete cascade,
  slug           text not null,
  display_name   text not null,
  input_type     text not null default 'multi_select',
  display_order  int  not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint subcategory_attribute_groups_input_type_check
    check (input_type in ('single_select', 'multi_select')),
  constraint subcategory_attribute_groups_slug_check check (slug ~ '^[a-z0-9_-]{1,50}$'),
  constraint subcategory_attribute_groups_name_len check (octet_length(display_name) between 1 and 100)
);
-- unique: (subcategory_id, slug)  0138:47-48
```

```sql
-- 0138_food_attribute_facets.sql:53-70
create table if not exists taxonomy.attribute_options (
  id                text primary key,
  group_id          text not null references taxonomy.subcategory_attribute_groups (id) on delete cascade,
  parent_filter_tab text,                       -- customer left-rail tabs (NULL = flat list)
  label             text not null,
  icon_url          text,
  keywords          text[] not null default '{}',  -- seller-form auto-tagger
  display_order     int  not null default 0,
  created_at / updated_at timestamptz,
  constraint attribute_options_label_len check (octet_length(label) between 1 and 100),
  constraint attribute_options_tab_len  check (parent_filter_tab is null or octet_length(parent_filter_tab) <= 50)
);
-- unique: (group_id, lower(label))  0138:72-73
```

- Tamil columns `name_ta text not null default ''` added to **both** tables by `0141_facet_tamil_names.sql:14-17`, filled with the full Tamil master (`0141:20-185`); further Tamil + `parent_filter_tab` values in `0143:218-650` and `0145:385-420`.
- Dish-side link table (`0138:80-88`): `directory.menu_item_attributes (venue_id, dish_id, option_id)` — composite FK to `directory.menus` on delete cascade, `option_id` cascades; indexed at `0138:90-93`.

**`ag-*` / `ao-*` seed contents**

`0139_food_taxonomy_seed.sql` (idempotent `ON CONFLICT DO UPDATE`):
- Validates the FOOD GST slab before writing (`0139:24-39`): `gst-food-standard` must exist, sector FOOD, active, exactly 5%.
- Groups (`0139:149-160`): `ag-burger-dietary-preference`, `ag-dosa-…`, `ag-fried-rice-…`, `ag-chicken-…`, `ag-thali-…` (each `single_select`, order 0) and, on `sub-burger` only: `ag-patty` (multi), `ag-patty-type`, `ag-cheese-type`, `ag-dressing-sauce`, `ag-toppings` (multi), `ag-bun-type`, `ag-region-cuisine-origin` (single).
- Options (`0139:173-500`): 5 dietary options per leaf — `Veg`/`Non-Veg`/`Egg`/`Jain`/`Vegan`, each with keyword arrays (`array['veg']::text[]` etc.). Patty has ~102 options across `parent_filter_tab` tabs `Chicken`, `Mutton & Seafood`, `Vegetables`, `Paneer`, `Others`; Patty Type 6; Cheese Type 6; Dressing/Sauce 6; Toppings 6; Bun Type 6; Region/Cuisine Origin 7.

`0143_food_taxonomy_expansion.sql`:
- Dietary Preference group on all 20 new leaves (`0143:221-240`), again 5 options each (`0143:262-461`).
- Ice Cream master: `ag-ice-cream-flavour` (multi, 36 options with tabs Classic/Chocolate/Fruit/Dry Fruit/Cake/Biscuit/Desi/Others, `0143:462-533`), `ag-ice-cream-type` (Kulfi, Cassata), Shake master: `ag-shake-flavour` (30), `ag-shake-type` (Ice cream/Kulfi), `ag-shake-additive` (Cream/Nuts); Rolls master: `ag-rolls-ingredient` (11, tabs Chicken/Others/Sauce), `ag-rolls-base` (3), `ag-rolls-region-cuisine-origin` (4) (`0143:241-248, 462-641`).
- `0145:388-420` splits Sauce out of Rolls Ingredient: new `ag-rolls-sauce` (Mayonnaise, Makhani), renumbers base→3, region→4.

### 1.3 Food dishes, menu sections, variants, add-ons

**`directory.menus` (the dish table) — full assembled schema by accretion:**

| Column(s) | Defined in |
|---|---|
| `venue_id text not null, dish_id text not null, name text not null, price_paisa int8 not null check (price_paisa >= 0), is_veg bool, cuisine text, rating real, image text default ''` — PK `(venue_id, dish_id)` | `0013_menus_venues.sql:19-29` |
| `seller_id text`, `status product_status not null default 'DRAFT'` (`product_status` enum defined in `0015_partner_control.sql`) | `0017_partner_complete.sql:33-34` |
| `description text default ''`, `emoji text default ''`, `delivery_time text default ''` | `0019_app_gaps.sql:14-17` |
| `mrp_paisa int8` + check `menus_mrp_gte_price (mrp is null or mrp >= price_paisa)` | `0022_menu_mrp.sql:7-18` |
| `image_key text`, `image_asset_id text` | `0025_media_assets.sql:65-66` |
| `name_ta text default ''`, `description_ta text default ''` | `0108_tamil_directory_search.sql:16-18` |
| `section_id text references taxonomy.categories(id)`, `sub_category_id text references taxonomy.categories(id)`, `dietary_type text` + check `in ('VEG','NON_VEG','EGG')` | `0124_menu_taxonomy_dietary.sql:21-36` |
| `review_reason text` (≤500 octets) | `0122_addons_all_sectors.sql:93-95` |
| `seller_id` **dropped** (owner resolved via `directory.stores` join instead) | `0070_drop_denormalized_seller_ids.sql:20` |
| `in_stock boolean not null default true` (stock_qty/available_qty dropped) | `0187_product_in_stock.sql:11,39-40` |
| `approved_at timestamptz` | `0191_product_and_menu_approved_at.sql:14` |
| `availability_slots jsonb not null default '[]'` (IST selling windows) | `0195_item_availability_slots.sql:14-15` |
| `name_ml`, `name_te`, `name_hi` (+ `translations` jsonb five-language platform) | `0161_food_voice_search.sql:13-16`, `0214_five_language_platform.sql:87` |
| item-level admin lock / override / combo columns | `0224_item_admin_lock_timing_schedules_seller_combos.sql:13`, `0223_user360_referrals_item_overrides_and_offers.sql:117` |

RLS: `anon_read` for select (`0013:39-40`); write is service_role/gateway only (`0017:93`).
Indexes: `menus_venue_idx` (0013:30), `menus_seller_idx`/`menus_venue_idx2` (0017:35-36), `menus_sub_category_idx`/`menus_section_idx` (0124:38-39).

**Menu sections.** There is **no store-owned section table**. A "section" is the dish's *parent category*: `directory.menus.section_id` is denormalised from the picked leaf's parent (`0124:11-14`), the leaf itself is `sub_category_id`. Sellers cannot create custom sections — sections come only from superadmin `taxonomy.categories` FOOD roots (see §3.2).

**Variants.** `dish_variants` / `option_groups` tables **do not exist** (searched: zero matches in migrations). Variants exist only as a *products* pattern: sibling `catalog.products` rows sharing `variant_group_id` / `variant_label` / `variant_order` (`0137_product_rich_attributes.sql:28-37, 77-83`) with integrity work in `0171`–`0176`, `0196_product_variant_group_integrity.sql`, and pack normalisation in `0173/0186`. Food dishes (`directory.menus`) have no variant mechanism at all — the seller menu form offers none.

**Add-ons / modifier groups.** `0099_addons.sql`:

```sql
-- 0099_addons.sql:19-30
create table if not exists directory.addons (
  addon_id      text primary key,
  venue_id      text not null,
  name          text not null check (octet_length(name) between 1 and 200),
  group_name    text not null default '' check (octet_length(group_name) <= 120),
  price_paisa   int8 not null check (price_paisa >= 0),
  is_veg        boolean not null default true,
  status        product_status not null default 'DRAFT',
  review_reason text …,
  created_at / updated_at timestamptz
);
-- 0099:39-46  directory.menu_addon_links (venue_id, dish_id, addon_id) PK, is_enabled, no FK on venue_id
-- 0099:54-62  checkout.order_item_addons — immutable price snapshot on placed orders
```

- `0122_addons_all_sectors.sql`: `CHANGES_REQUESTED` enum value (24-34), `addons.sector_app` check `in ('MART','FOOD','PHARMA')` (39-71), `directory.product_addon_links` (78-89).
- **`min_select` / `max_select` do not exist anywhere** in migrations or the gateway (searched). An add-on "group" is just the free-text `group_name`; there is no required-choice modifier group, no price-delta structure (each add-on is an absolute price), and no min/max selection cardinality.

**Veg / non-veg / egg / jain / vegan tags & cuisine.** Dish: `dietary_type` enum-ish check VEG/NON_VEG/EGG (`0124:30-36`) with `is_veg` kept consistent by the gateway; Jain/Vegan exist **only** as facet options of the seeded `Dietary Preference` groups (`0139:179-182, 213-222`, `0143`). Cuisine is a free-text `directory.menus.cuisine` column (`0013:25`) with datalist suggestions in the seller form.

**GST slab binding.**
- `tax.gst_rate_categories` (`0118:23-33`): `id, name, sector app_brand, gst_rate_pct smallint check in (0,5,12,18,28,40), is_active, unique (sector,name)`; seed includes `('gst-food-standard','Food & Beverage (all food)','FOOD',5)` (`0118:47-49`).
- `tax.category_gst_rates` (`0119:23-31`): `category_id text primary key references taxonomy.categories(id) on delete cascade, gst_rate_pct smallint check (0/5/12/18/28/40), gst_rate_category_id text not null references tax.gst_rate_categories(id) on delete restrict, is_active, updated_*`.
- Every FOOD category row is force-seeded with the 5% slab: `0139:122-136`, `0140:73-88`, `0143:194-208` (`insert … join tax.gst_rate_categories r on r.id = 'gst-food-standard' on conflict (category_id) do update`).
- Gateway enforcement: `server/gateway/internal/categories/handler.go:646-654` — `gstError` exempts FOOD (the repo pins 5%); `:683-685` — sub-categories of FOOD skip the mandatory GST pick. `repo.go:247-253` (`gstSelect`) projects the rate onto every category read; a dish's tax is resolved at checkout via `sub_category_id → tax.category_gst_rates` (single PK lookup, `0119:11-13`).

### 1.4 Seed / import migrations vs the Excel export

There is **no script that reads `FOOD_TAXONOMY_DB_EXPORT.xlsx` directly** (searched repo-wide; zero references to that filename or to `food_atomic_taxonomy_v2`/`Variants`/`Facet Groups`/`Facet Options`/`Dishes`/`Venues`/`Catalog Products` as sheet names). The workbook's data was hand-translated into SQL:

| Workbook sheet (as described in 0145) | Where it landed |
|---|---|
| `food_atomic_taxonomy_v2` (147 atomic cuisine rows) | `0145_food_master_data_import.sql:33-219` → table `taxonomy.food_atomic_taxonomy` (schema `0145:33-49`; rows `0145:54-200`; ctid-ordered `display_order` backfill `0145:212-219`) |
| Carousel → atomic mapping | `taxonomy.categories.atomic_category / atomic_subcategory` columns + map (`0145:221-268`) |
| Store onboarding config (11 rules) | `taxonomy.store_config_options` (`0145:271-316`) |
| Ice Cream / Shake / Rolls dynamic forms | `0143:217-650` facet groups/options, plus the Rolls Sauce split in `0145:385-420` |
| Dishes (15 generated samples) | `taxonomy.food_sample_menu_items` templates (`0145:319-383`) — **templates only, not live menus** |
| Venues / demo rows | `0146_food_demo_venue.sql` — venue `venue-food-lab` "Faazio Food Lab" (`0146:16-24`), 15 demo dishes (`0146:42-80`), 60 facet tags (`0146:82-148`). **NB: this demo was later removed** — `0206_drop_dining_venues.sql:17-20` deletes every menu whose `venue_id` is not a `directory.stores` id (explicitly naming `venue-food-lab`) and drops `directory.dining_venues` entirely; a restaurant is now a FOOD `directory.stores` row. |
| Catalog products | FOOD `catalog.products` rows exist (`app_brand` on the table since `0001:71`); `0140:103-131` keyword-remapped FOOD products onto the new leaves. No FOOD "Catalog Products" sheet importer exists. |

The only *live* Excel path is the in-browser superadmin facet importer: `client/web/platform/src/lib/import/facetSheet.ts` (`readWorkbook`, `matchFacetGroups`, `slugify`), wired into the facet manager UI (`app/admin/super/categories/attribute-manager.tsx:39-45`).

### 1.5 Read-only row-count verification query (single statement)

```sql
select 'FOOD categories (live)'        as metric, count(*) from taxonomy.categories where app = 'FOOD' and deleted_at is null
union all select 'FOOD categories (trashed)',   count(*) from taxonomy.categories where app = 'FOOD' and deleted_at is not null
union all select 'FOOD header labels',          count(*) from taxonomy.category_headers where header = 'FOOD'
union all select 'FOOD GST links (category_gst_rates)',
  count(*) from tax.category_gst_rates g join taxonomy.categories c on c.id = g.category_id where c.app = 'FOOD'
union all select 'facet groups (ag-*)',
  count(*) from taxonomy.subcategory_attribute_groups g join taxonomy.categories c on c.id = g.subcategory_id where c.app = 'FOOD'
union all select 'facet options (ao-*)',
  count(*) from taxonomy.attribute_options o
    join taxonomy.subcategory_attribute_groups g on g.id = o.group_id
    join taxonomy.categories c on c.id = g.subcategory_id
 where c.app = 'FOOD'
union all select 'atomic taxonomy rows (food_atomic_taxonomy)', count(*) from taxonomy.food_atomic_taxonomy where app = 'FOOD'
union all select 'store config options',        count(*) from taxonomy.store_config_options where is_active
union all select 'sample menu templates',       count(*) from taxonomy.food_sample_menu_items
union all select 'food dishes (directory.menus on FOOD stores)',
  count(*) from directory.menus m join directory.stores s on s.id = m.venue_id where s.app = 'FOOD'
union all select 'dish facet tags (menu_item_attributes)',
  count(*) from directory.menu_item_attributes a
    join directory.menus m on m.venue_id = a.venue_id and m.dish_id = a.dish_id
    join directory.stores s on s.id = m.venue_id
 where s.app = 'FOOD'
union all select 'FOOD addons',                 count(*) from directory.addons where sector_app = 'FOOD'
union all select 'FOOD catalog products',       count(*) from catalog.products where app = 'FOOD';
```

Expected shape from the migrations: 50 live FOOD categories (25 roots + 25 leaves), 50 `header='FOOD'` labels, ~50+ GST links, 28+ facet groups (12 in 0139 + 28 in 0143 + 1 sauce group in 0145 ≈ 41; dietary groups on 25 leaves), 164 options from 0139 + 190 from 0143 + 2 from 0145, 147 atomic rows, 11 store configs, 15 sample templates, 15 demo dishes (removed by 0206 unless re-imported on a store).

---

## 2. Gateway endpoints & business logic (`server/gateway`)

There is no `internal/taxonomy` package — taxonomy lives in `internal/categories` (the `taxonomy.categories`/`taxonomy.*` tables), food dishes in `internal/directory`, catalog/add-ons in `internal/catalog`.

### 2.1 `GET /taxonomy/…` (actual paths: `/categories*`)

`server/gateway/internal/categories/handler.go:39-68`:

```
GET  /categories                h.list        (public, guest browsing)
GET  /public/categories         h.list
GET  /categories/rail           h.rail
GET  /categories/rail-layout    h.getRailLayout
GET  /categories/{id}/attribute-groups   h.listAttributeGroups   (any signed-in account)
GET  /admin/categories          h.adminList          (SUPER_ADMIN)
PUT  /admin/categories/rail-layout       h.setRailLayout
GET  /admin/categories/trash             h.adminTrash
GET  /admin/food-master                  h.foodMaster
GET  /admin/categories/{id}/attribute-groups        h.listAttributeGroups
PUT  /admin/categories/{id}/attribute-groups        h.replaceAttributeGroups
POST /categories                h.create
PUT  /categories/{id}           h.update
PATCH /categories/{id}/toggle   h.toggle
DELETE /categories/{id}         h.remove
POST /categories/{id}/restore   h.restore
DELETE /categories/{id}/permanent          h.permanentRemove
```

- Food is served from the same endpoints: `?app=FOOD` or `?header=FOOD` (`readListFilters`, `handler.go:84-108`; `ListOptions`, `repo.go:181-199`).
- Reads are cached read-through in Valkey per filter *and* per locale, purged on any write (`handler.go:161-189`).
- Facets to both consoles: `listAttributeGroups` (`handler.go:495-507`) — one signed-in read for the seller dish form and the customer filter drawer.
- The customer home rail deliberately never contains FOOD (`rail`, `handler.go:120-131`; `homeRailError`, `:634-642`).
- Delete semantics: a category delete requires `?moveTo=` when listings/dishes are attached — 409 `move_required` with `productCount`/`dishCount` (`handler.go:405-448`); 7-day trash (`repo.go:118-121`).
- Response shape `Category` (`repo.go:25-91`) includes `headerLabels`, `gstRatePct/Id/Name`, `priceTierSet`, `atomicCategory/atomicSubcategory`, `allowedUnits/packSizeSpecs`, `productCount`, `dishCount`, five-language `translations` + resolved `localizedName`.

### 2.2 `POST /seller/menus` / `PUT /seller/menus/{venueId}/{dishId}`

Routes: `server/gateway/internal/directory/handler.go:129-133` (plus public `GET /stores/{id}/menu` and legacy alias `GET /venues/{id}/menu`, `:110-111`).

Handler `upsertMenu` (`handler.go:1401-1539`), payload `menuRequest` (`:1323-1352`):
`venueId, dishId, name, nameTa, descriptionTa, description, sectionId, subCategoryId, dietaryType, price, mrp, isVeg, cuisine, rating, image/imageAssetId/imageKey, attributeOptionIds[], inStock, availabilitySlots[], translations{ta|kn|hi|ml:{name,desc}}`.

Validation/persistence rules (lines cited):
- `name` required, `price >= 0` (`:1419-1421`).
- `mrp >= price`, never negative (`:1426-1429`, mirrors DB check `menus_mrp_gte_price`).
- Tamil name/description script-checked (`:1430-1433`); `dietaryType ∈ {VEG,NON_VEG,EGG}` (`:1434-1437`).
- **`subCategoryId` is mandatory and must be a leaf** — `TaxonomyLeafCategory` check (`:1441-1453`); the parent (section) is derived server-side from the leaf.
- Sellers never type `venueId`/`dishId`: venue must be owned (`SellerOwnsVenue`, `:1461-1473`); the dish id is a name-slug + 6-hex hash (`slugDishID`, `:1541-1567`).
- 0232 setup gate: phone-verified + agreements signed or 403 `setup_incomplete` (`requireSetupComplete`, `:79-99`; called `:1492-1496`).
- Facet tags: `attributeOptionIds` are validated against the dish's own sub-category; a foreign option → 400 `invalid_attribute` (`:1523-1528`; repo enforcement in `directory/repo.go` UpsertMenu).
- Facet groups live on `subcategory_id` only — a dish tagged via a group of another leaf is refused, exactly the "Burger Patty vs Dosa Dietary-only" rule.
- Lifecycle: every new dish is DRAFT; `setMenuStatus` (`:1569-1625`) allows seller self-publish `ACTIVE`/`DRAFT`/`PENDING_REVIEW`/`DELISTED`, admins `ACTIVE`/`REJECTED`/`DELISTED` (`allowedMenuStatus`, `:1699-1717`); publishing requires a live/approved FOOD store (`:1600-1606`, 0201/0205).
- Scope/ownership: `managementScope` (`:1655-1665`), `menuOwner` (`:1671-1697`) — seller own rows, district admin in-district, super admin all (a menu with no store owner is SUPER_ADMIN-only).
- `deleteMenu` (`:1627-1650`); audit logged (`:1719-1739`).

Sections & add-ons persistence:
- `sectionId` is accepted but denormalised; `section_id` = leaf's parent in SQL (migration `0124:11-14`, remaps `0140:156-161`, `0145:454-460`).
- Add-on links are separate endpoints in `internal/catalog/handler.go:127-142`: `GET/POST /seller/addons`, `GET/PUT/DELETE /seller/addons/{addonId}`, submit/approve/reject/request-changes, and `GET /seller/menu-addons`, `POST /seller/menu-addons`, `DELETE /seller/menu-addons/{venueId}/{dishId}/{addonId}`. Add-on creation requires only name/group/price/isVeg — no min/max cardinality (§1.3).

### 2.3 Super Admin endpoints (FOOD-specific)

- Categories CRUD + facet master: `internal/categories/handler.go:54-68` (§2.1). Facet full-replace with caps 40 groups / 1000 options (`:512-558`); ids preserved on reorder, omitted ids deleted.
- `GET /admin/food-master` (`handler.go:59`) → `internal/categories/master.go:67-158` — read-only projection of `taxonomy.food_atomic_taxonomy`, `taxonomy.store_config_options`, `taxonomy.food_sample_menu_items`.
- GST slabs: `internal/tax/handler.go:36-43` (`/admin/tax/gst-rate-categories` CRUD, `/admin/tax/category-gst-rates` upsert).
- Dish moderation by admins goes through the same `/seller/menus` routes (roles `Seller, DistrictAdmin, SuperAdmin`, `directory/handler.go:117`) and `PUT /seller/menus/{venueId}/{dishId}/status`.
- Router registration: `server/gateway/internal/server/router.go:411` (menus), `:435` (categories/food-master cache/edge config).

---

## 3. Seller item creation flow (`client/web/platform/app/seller/menus/page.client.tsx`)

Note: there is **no** `app/seller/menus/new/` or `[id]/` — creation and editing are a single page with a `Sheet` drawer (`open`/`editing` state, `:404-407`).

### 3.1 Every field rendered for a FOOD seller (create/edit drawer)

| Field | UI | Lines |
|---|---|---|
| Dish photo | dropzone + forced 1:1 `SquareImageCropModal`, upload on save | 1277-1325, 571-596 |
| Dish name (EN) | TextField | 1327-1331 |
| Name translations | `AutoTransliterateFields` ta/kn/hi/ml (each editable) | 1334-1357 |
| Description (EN) | TextField | 1359-1364 |
| **Menu section & sub-category** | one sheet `CategoryPicker` over the FOOD taxonomy tree; section = parent root, only leaves selectable; hint shows `Section · GST n%` and `atomicCategory · atomicSubcategory`; quick-pick chips (≤12) | 1367-1444; options built 829-839; `pickSubCategory` 806-810 |
| **Facet groups/options** | "1. Dish Specifications & Filter Tags (Included in dish price)" block — per group: filter-tab pills, search box, option-card grid; single_select enforces one pick; auto-tagger matches name vs label+keywords ("Auto-detected — tap to adjust"); selected chips removable; suppression so auto-tag never re-adds a removed chip | 1446-1506; `AttributeGroupPicker` 236-389; `detectAttributeOptions` 189-206; selection logic 507-543 |
| Cuisine | free text + datalist of 9 suggestions | 1509-1523 (`CUISINE_SUGGESTIONS` 87-97) |
| **Dietary type** | VEG / NON_VEG / EGG segmented buttons; Pure-Veg shop contradiction warning | 1526-1555 (warning 1547-1554) |
| Price (₹) / MRP (₹, optional) | number fields; live "% off" preview | 1557-1579 (discount 840-845) |
| Tamil description | collapsible | 1582-1603 |
| Availability slots | `AvailabilitySlotsEditor` (dish IST windows; empty inherits store hours) | 1605-1615 |
| **Add-ons & extras** | "2. Paid Customer Add-Ons & Extras (+₹)": checklist grouped by free-text `group_name`, per-dish link/unlink on save, "+ Quick Create Add-On" (name, ₹, group) — self-approved on create | 1617-1711; save-links 691-701; quick-create 720-751 |
| Footer | Save as Draft / Publish Dish; Edit-mode delete with confirm | 1227-1273, 598-718, 792-801 |
| Board extras | In-stock (sold out) toggle vs Visible (DELISTED) toggle; up to 3 facet badges; "+N paid add-ons"; jump sheet by section/leaf with counts | 1130-1163, 885-939, 1742-1827 |

Gate: whole page wrapped in `ShopSetupGate kind="dish"` (0232) — `:1841-1849`. Non-FOOD shops get an empty state pointing at Products (`:941-967`).

### 3.2 Facet behaviour (Burger vs Dosa) & what sellers can/cannot create

- Facet groups come **only** from the superadmin definition for the picked leaf (`useSubcategoryAttributes(form.subCategoryId)`, `:419-421`; endpoint `GET /categories/{id}/attribute-groups`). Burger leaf → Patty/Cheese/Bun/… groups with tabbed 90-chip grids; Dosa leaf → only its `Dietary Preference` single-select group, so the UI renders one "Pick one · optional" block. Zero groups → "No filter tags are defined for this sub-category yet." (`:1489-1493`).
- Sellers **cannot create custom menu sections**: sections are superadmin FOOD roots; the empty-state copy explicitly says "ask the superadmin to add one" (`:1401-1405, 1821-1825`).
- Sellers **can** create custom add-ons freely — name, arbitrary `groupName` (free text, default "Extras"), price, veg flag — and publish instantly (`approveAddon` right after create, `:736-741`). There is no option-group/variant creation for food dishes anywhere in this page: **no variants UI exists for FOOD at all** (variants are a Mart/Pharma products feature, §1.3).

---

## 4. Super Admin pages (`client/web/platform/app/admin/super/`)

### 4.1 Categories / Taxonomy management — `app/admin/super/categories/`

`page.client.tsx` (2095 lines):
- Tabs `MART | FOOD | PHARMA` (`:90`), tree/flat views (`:100`), status filter, trash tab via `listDeletedCategories` + `restoreCategory`/`purgeCategory` (imports `:59-68`).
- **FOOD GST is hard-fixed at 5%**: `const FOOD_GST_PCT = 5` (`:86`) and `GstCell` renders "5% / Fixed" for any `app === 'FOOD'` row (`:110-130`) — consistent with the gateway exempting FOOD from the GST pick and pinning `gst-food-standard`.
- Create/edit sheet: top-level "root" mode vs "sub" mode; inline sub-category rows (`SubRow` interface `:153-171`) carry English name, mandatory Tamil name, optional kn/hi/ml, **per-child GST slab pick (skipped for FOOD)**, pack units/sizes, own visibility — mirroring gateway validation (§2.1). Deletion goes through the gateway's `moveTo` flow (409 `move_required` with counts).
- Ordering via `sort_order` fields in the sheet; rail image (`CategoryRailImageField`) and rail layout (`CategoryRailLayoutCard`).
- **Facet groups/options are managed from the same page** via `attribute-manager.tsx` (1187 lines): full-replace sheet per sub-category; groups with slug/display name/input type (`single_select`/`multi_select`), options with label, translations, `parentFilterTab`, `iconUrl`, comma-separated auto-tag `keywords` (`:55-87`); tab blocks; reorder arrows; live `usedDishCount` per group/option before any delete (`:69-71, 95-102`); optional **Excel import** of facet sheets via `src/lib/import/facetSheet.ts` with a pre-save match summary (`:104-111`).
- GST slabs themselves are edited on the separate `app/admin/super/gst-rates/` page (`/admin/tax/gst-rate-categories`, §2.3), linked to categories by `tax.category_gst_rates`.

### 4.2 Food Master — `app/admin/super/food-master/`

`page.client.tsx` (290 lines) — **strictly read-only reference view**:
- Four tabs: `taxonomy | map | store | samples` — "Atomic taxonomy" (`taxonomy.food_atomic_taxonomy`), "Carousel map" (FOOD root categories and their `atomicCategory/atomicSubcategory`), "Store rules" (`taxonomy.store_config_options`), "Sample dishes" (`taxonomy.food_sample_menu_items`) (`:25-32`); search box; data from `fetchFoodMaster()` + `listCategories('FOOD')` (`:51-69`).
- Its own doc comment states the role: "Read-only FOOD reference master data seeded from the approved catalogue workbook (migration 0145) … Live seller menus stay in the Menus / Categories screens" (`:38-42`).
- Wiring: `GET /admin/food-master` (gateway §2.3); nothing on this page writes.
- **Overlap with Categories/Taxonomy**: the Food Master page does **not** create or edit anything in the live tree — the 25 curated FOOD categories (`cat-burger` etc.) and their facets live in the Categories page; Food Master only surfaces the underlying workbook reference layer (147 atomic cuisine rows, the carousel↔atomic mapping stored as columns on those same categories, store-onboarding config, and 15 sample dish templates). The "Dishes" and "Catalog Products" workbook sheets surface only as (a) the 15 sample templates here and (b) the historical demo venue rows, which `0206_drop_dining_venues.sql` deleted together with `directory.dining_venues`. There is currently no Super Admin editor for `taxonomy.food_atomic_taxonomy`, `store_config_options` or `food_sample_menu_items`.

---

## Key cross-cutting findings

1. **Sub-categories are `taxonomy.categories` rows, not a separate table**; for FOOD the tree is a deliberate 25×2 mirror (root = section header, one same-named leaf) after 0140 purged every other FOOD row.
2. **`header = 'FOOD'` is a join-table label** (`taxonomy.category_headers`), not a column, with a trigger keeping FOOD out of the main-app header.
3. **Facets (`ag-*`/`ao-*`) are attached to leaves only** and enforced at every write path (SQL + gateway + UI auto-tagger); `parent_filter_tab`/`keywords`/Tamil are fully seeded.
4. **No `min_select`/`max_select` modifier groups and no food dish variants exist anywhere** — variants are a `catalog.products` sibling-row pattern; food add-ons are flat venue-scoped items with a free-text group name and absolute prices.
5. **Sections are superadmin-owned** (taxonomy roots, denormalised onto `directory.menus.section_id`); sellers cannot invent them.
6. **FOOD GST is pinned**: one slab `gst-food-standard` at 5%, force-seeded onto every FOOD category, hard-coded "Fixed 5%" in the portal, exempt from the GST picker.
7. **The Excel export was never machine-imported**; its data is hard-coded into migrations 0139/0140/0141/0143/0145/0146, and the only runtime Excel path is the superadmin facet-sheet importer.
8. **The demo venue (`venue-food-lab`) from 0146 is gone** — dropped with `directory.dining_venues` by 0206; restaurants are now single-source `directory.stores (app='FOOD')` rows, and `directory.menus.venue_id` joins store ids.
