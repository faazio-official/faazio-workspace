-- 0166_mart_taxonomy_v3.sql — replace the whole MART category tree with the final mart taxonomy
-- (mart_image_taxonomy_v3.xlsx: 12 roots / 50 leaves, with GST per leaf) and re-map every MART
-- listing and store onto it.
--
-- Authority: docs/architecture/db-schema.md §12.30 (taxonomy), §12.4 (catalog), §12.5 (stores);
-- docs/architecture/monolith-breakdown.md §1 (categories / catalog / stores);
-- docs/user-interaction-workflow/mart/ (category drill-in) and docs/FAAZIO_USER_FLOW_GUIDE.md.
--
-- Measured before this migration (live Supabase): 274 MART taxonomy rows (25 roots / 240 live
-- leaves), 461 live MART listings of which 235 carried no taxonomy link, 21 MART stores, and
-- 274 tax.category_gst_rates rows keyed to the old MART ids.
--
-- Scope rule: a listing is linked + re-labelled to its verdict leaf. A listing whose line has no
-- leaf in the final taxonomy (mobiles/electronics, fashion & footwear, furniture & decor, home
-- appliances, gaming, sports & fitness, books, gardening, automotive) is LEFT ACTIVE and
-- UNLINKED with its existing label — the sheet has no honest home for it and checkout already
-- tolerates a null link. Those rows are listed by `server/supabase/diagnostics/mart-v3-out-of-scope.sql`
-- and in docs/user-interaction-workflow/KNOWN_GAPS.md so the owner can retire or extend.
--
-- Rollback (single statement each, run in this order):
--   update taxonomy.categories set is_active = true, deleted_at = null, delete_reason = ''
--    where app='MART' and id not like 'cat\_v3\_%' and id not like 'sub\_v3\_%';
--   update catalog.products set taxonomy_category_id = null where app='MART';
--   delete from catalog.products where app='MART' and id like 'taxseed-%';
--   delete from taxonomy.categories where app='MART' and (id like 'cat\_v3\_%' or id like 'sub\_v3\_%');
--   -- store pointers and GST rows are restored from 0118/0120 by re-running them.
--
-- Apply after 0165_ads_district_targeting.sql.

begin;

-- ============================================================ 1. the v3 roots (12)
insert into taxonomy.categories
  (id, app, name, slug, parent_id, search_query, is_active, sort_order, show_on_home_rail,
   created_by, updated_by, price_tier_set)
values
  ('cat_v3_super_market', 'MART'::app_brand, 'Super market', 'super-market', null, 'super market', true, 1, true, 'migration:0166', 'migration:0166', 'standard'),
  ('cat_v3_vegetable', 'MART'::app_brand, 'Vegetable', 'vegetable', null, 'vegetable', true, 2, true, 'migration:0166', 'migration:0166', 'standard'),
  ('cat_v3_fruits', 'MART'::app_brand, 'Fruits', 'fruits', null, 'fruits', true, 3, true, 'migration:0166', 'migration:0166', 'standard'),
  ('cat_v3_ice_cream', 'MART'::app_brand, 'Ice cream', 'ice-cream', null, 'ice cream', true, 4, true, 'migration:0166', 'migration:0166', 'standard'),
  ('cat_v3_meat', 'MART'::app_brand, 'Meat', 'meat', null, 'meat', true, 5, true, 'migration:0166', 'migration:0166', 'standard'),
  ('cat_v3_stationary', 'MART'::app_brand, 'Stationary', 'stationary', null, 'stationary', true, 6, true, 'migration:0166', 'migration:0166', 'standard'),
  ('cat_v3_milk_dairy', 'MART'::app_brand, 'Milk Dairy', 'milk-dairy', null, 'milk dairy', true, 7, true, 'migration:0166', 'migration:0166', 'standard'),
  ('cat_v3_dry_fruits', 'MART'::app_brand, 'Dry Fruits', 'dry-fruits', null, 'dry fruits', true, 8, true, 'migration:0166', 'migration:0166', 'standard'),
  ('cat_v3_pooja_need', 'MART'::app_brand, 'Pooja Need', 'pooja-need', null, 'pooja need', true, 9, true, 'migration:0166', 'migration:0166', 'standard'),
  ('cat_v3_naatu_marunthu', 'MART'::app_brand, 'Naatu Marunthu', 'naatu-marunthu', null, 'naatu marunthu', true, 10, true, 'migration:0166', 'migration:0166', 'standard'),
  ('cat_v3_pet_care', 'MART'::app_brand, 'Pet Care', 'pet-care', null, 'pet care', true, 11, true, 'migration:0166', 'migration:0166', 'standard'),
  ('cat_v3_baby_care', 'MART'::app_brand, 'Baby Care', 'baby-care', null, 'baby care', true, 12, true, 'migration:0166', 'migration:0166', 'standard')
on conflict (id) do update set
  name = excluded.name, slug = excluded.slug, parent_id = excluded.parent_id,
  search_query = excluded.search_query, is_active = true, sort_order = excluded.sort_order,
  show_on_home_rail = true, deleted_at = null, delete_reason = '',
  updated_at = now(), updated_by = 'migration:0166';

-- ============================================================ 2. the v3 leaves (50)
insert into taxonomy.categories
  (id, app, name, slug, parent_id, search_query, is_active, sort_order, show_on_home_rail,
   created_by, updated_by, price_tier_set)
values
  ('sub_v3_sm_chocolate_and_candy', 'MART'::app_brand, 'Chocolate & candy', 'chocolate-and-candy', 'cat_v3_super_market', 'chocolate and candy', true, 1, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_dairy_product', 'MART'::app_brand, 'Dairy Product', 'dairy-product', 'cat_v3_super_market', 'dairy product', true, 2, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_fruits', 'MART'::app_brand, 'Fruits', 'fruits', 'cat_v3_super_market', 'fruits', true, 3, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_vegetables', 'MART'::app_brand, 'Vegetables', 'vegetables', 'cat_v3_super_market', 'vegetables', true, 4, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_beverages', 'MART'::app_brand, 'Beverages', 'beverages', 'cat_v3_super_market', 'beverages', true, 5, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_snacks', 'MART'::app_brand, 'Snacks', 'snacks', 'cat_v3_super_market', 'snacks', true, 6, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_bakery_item', 'MART'::app_brand, 'Bakery Item', 'bakery-item', 'cat_v3_super_market', 'bakery item', true, 7, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_stationery', 'MART'::app_brand, 'Stationery', 'stationery', 'cat_v3_super_market', 'stationery', true, 8, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_kitchen_ware', 'MART'::app_brand, 'Kitchen ware', 'kitchen-ware', 'cat_v3_super_market', 'kitchen ware', true, 9, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_pet_care', 'MART'::app_brand, 'Pet care', 'pet-care', 'cat_v3_super_market', 'pet care', true, 10, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_home_care_cleaning', 'MART'::app_brand, 'Home care (cleaning)', 'home-care-cleaning', 'cat_v3_super_market', 'home care cleaning', true, 11, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_pickles_and_condiments', 'MART'::app_brand, 'Pickles & condiments', 'pickles-and-condiments', 'cat_v3_super_market', 'pickles and condiments', true, 12, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_meat_and_sea_food', 'MART'::app_brand, 'Meat & Sea food', 'meat-and-sea-food', 'cat_v3_super_market', 'meat and sea food', true, 13, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_frozen_food', 'MART'::app_brand, 'Frozen Food', 'frozen-food', 'cat_v3_super_market', 'frozen food', true, 14, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_pooja_items', 'MART'::app_brand, 'Pooja Items', 'pooja-items', 'cat_v3_super_market', 'pooja items', true, 15, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_baby_care', 'MART'::app_brand, 'Baby care', 'baby-care', 'cat_v3_super_market', 'baby care', true, 16, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_personal_care', 'MART'::app_brand, 'Personal care', 'personal-care', 'cat_v3_super_market', 'personal care', true, 17, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_cosmetics', 'MART'::app_brand, 'Cosmetics', 'cosmetics', 'cat_v3_super_market', 'cosmetics', true, 18, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_instant_food', 'MART'::app_brand, 'Instant food', 'instant-food', 'cat_v3_super_market', 'instant food', true, 19, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_breakfast', 'MART'::app_brand, 'Breakfast', 'breakfast', 'cat_v3_super_market', 'breakfast', true, 20, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_oil_and_ghee', 'MART'::app_brand, 'Oil & Ghee', 'oil-and-ghee', 'cat_v3_super_market', 'oil and ghee', true, 21, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_flour', 'MART'::app_brand, 'Flour', 'flour', 'cat_v3_super_market', 'flour', true, 22, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_spices_and_masala', 'MART'::app_brand, 'Spices & Masala', 'spices-and-masala', 'cat_v3_super_market', 'spices and masala', true, 23, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_toys', 'MART'::app_brand, 'Toys', 'toys', 'cat_v3_super_market', 'toys', true, 24, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_grain_and_pulses', 'MART'::app_brand, 'Grain & pulses', 'grain-and-pulses', 'cat_v3_super_market', 'grain and pulses', true, 25, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_dry_fruits_and_nuts', 'MART'::app_brand, 'Dry fruits & Nuts', 'dry-fruits-and-nuts', 'cat_v3_super_market', 'dry fruits and nuts', true, 26, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_masala', 'MART'::app_brand, 'Masala', 'masala', 'cat_v3_super_market', 'masala', true, 27, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_biscuit_and_cookies', 'MART'::app_brand, 'Biscuit & Cookies', 'biscuit-and-cookies', 'cat_v3_super_market', 'biscuit and cookies', true, 28, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_sm_sugar_salt', 'MART'::app_brand, 'Sugar, Salt', 'sugar-salt', 'cat_v3_super_market', 'sugar salt', true, 29, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_vegetable', 'MART'::app_brand, 'Vegetable', 'vegetable', 'cat_v3_vegetable', 'vegetable', true, 1, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_fruits', 'MART'::app_brand, 'Fruits', 'fruits', 'cat_v3_fruits', 'fruits', true, 1, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_ice_cream', 'MART'::app_brand, 'Ice cream', 'ice-cream', 'cat_v3_ice_cream', 'ice cream', true, 1, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_meat', 'MART'::app_brand, 'Meat', 'meat', 'cat_v3_meat', 'meat', true, 1, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_pen', 'MART'::app_brand, 'Pen', 'pen', 'cat_v3_stationary', 'pen', true, 1, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_pencil_and_correction', 'MART'::app_brand, 'Pencil & correction', 'pencil-and-correction', 'cat_v3_stationary', 'pencil and correction', true, 2, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_highlighters_and_sketch', 'MART'::app_brand, 'Highlighters & Sketch', 'highlighters-and-sketch', 'cat_v3_stationary', 'highlighters and sketch', true, 3, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_notebooks_and_papers', 'MART'::app_brand, 'Notebooks & papers', 'notebooks-and-papers', 'cat_v3_stationary', 'notebooks and papers', true, 4, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_files_and_folders', 'MART'::app_brand, 'Files & Folders', 'files-and-folders', 'cat_v3_stationary', 'files and folders', true, 5, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_office_supply', 'MART'::app_brand, 'Office supply', 'office-supply', 'cat_v3_stationary', 'office supply', true, 6, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_art_and_craft', 'MART'::app_brand, 'Art & craft', 'art-and-craft', 'cat_v3_stationary', 'art and craft', true, 7, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_tools', 'MART'::app_brand, 'Tools', 'tools', 'cat_v3_stationary', 'tools', true, 8, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_book_cover_and_label', 'MART'::app_brand, 'Book cover & Label', 'book-cover-and-label', 'cat_v3_stationary', 'book cover and label', true, 9, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_envelope', 'MART'::app_brand, 'Envelope', 'envelope', 'cat_v3_stationary', 'envelope', true, 10, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_decorative_things', 'MART'::app_brand, 'Decorative things', 'decorative-things', 'cat_v3_stationary', 'decorative things', true, 11, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_milk_dairy', 'MART'::app_brand, 'Milk Dairy', 'milk-dairy', 'cat_v3_milk_dairy', 'milk dairy', true, 1, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_dry_fruits', 'MART'::app_brand, 'Dry Fruits', 'dry-fruits', 'cat_v3_dry_fruits', 'dry fruits', true, 1, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_pooja_need', 'MART'::app_brand, 'Pooja Need', 'pooja-need', 'cat_v3_pooja_need', 'pooja need', true, 1, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_naatu_marunthu', 'MART'::app_brand, 'Naatu Marunthu', 'naatu-marunthu', 'cat_v3_naatu_marunthu', 'naatu marunthu', true, 1, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_pet_care', 'MART'::app_brand, 'Pet Care', 'pet-care', 'cat_v3_pet_care', 'pet care', true, 1, false, 'migration:0166', 'migration:0166', 'standard'),
  ('sub_v3_baby_care', 'MART'::app_brand, 'Baby Care', 'baby-care', 'cat_v3_baby_care', 'baby care', true, 1, false, 'migration:0166', 'migration:0166', 'standard')
on conflict (id) do update set
  name = excluded.name, slug = excluded.slug, parent_id = excluded.parent_id,
  search_query = excluded.search_query, is_active = true, sort_order = excluded.sort_order,
  show_on_home_rail = false, deleted_at = null, delete_reason = '',
  updated_at = now(), updated_by = 'migration:0166';

-- ============================================================ 3. GST per leaf (tax.category_gst_rates)
insert into tax.category_gst_rates (category_id, gst_rate_pct, gst_rate_category_id, is_active, updated_by)
values
  ('sub_v3_sm_chocolate_and_candy', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_dairy_product', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_fruits', 0, 'gst-mart-fresh', true, 'migration:0166'),
  ('sub_v3_sm_vegetables', 0, 'gst-mart-fresh', true, 'migration:0166'),
  ('sub_v3_sm_beverages', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_snacks', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_bakery_item', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_stationery', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_sm_kitchen_ware', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_sm_pet_care', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_sm_home_care_cleaning', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_sm_pickles_and_condiments', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_meat_and_sea_food', 0, 'gst-mart-fresh', true, 'migration:0166'),
  ('sub_v3_sm_frozen_food', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_pooja_items', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_sm_baby_care', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_personal_care', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_sm_cosmetics', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_sm_instant_food', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_breakfast', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_oil_and_ghee', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_flour', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_spices_and_masala', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_toys', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_sm_grain_and_pulses', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_dry_fruits_and_nuts', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_masala', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_biscuit_and_cookies', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_sm_sugar_salt', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_vegetable', 0, 'gst-mart-fresh', true, 'migration:0166'),
  ('sub_v3_fruits', 0, 'gst-mart-fresh', true, 'migration:0166'),
  ('sub_v3_ice_cream', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_meat', 0, 'gst-mart-fresh', true, 'migration:0166'),
  ('sub_v3_pen', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_pencil_and_correction', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_highlighters_and_sketch', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_notebooks_and_papers', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_files_and_folders', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_office_supply', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_art_and_craft', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_tools', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_book_cover_and_label', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_envelope', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_decorative_things', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_milk_dairy', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_dry_fruits', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_pooja_need', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_naatu_marunthu', 5, 'gst-mart-packaged', true, 'migration:0166'),
  ('sub_v3_pet_care', 18, 'gst-mart-household', true, 'migration:0166'),
  ('sub_v3_baby_care', 5, 'gst-mart-packaged', true, 'migration:0166')
on conflict (category_id) do update set
  gst_rate_pct = excluded.gst_rate_pct, gst_rate_category_id = excluded.gst_rate_category_id,
  is_active = true, updated_at = now(), updated_by = 'migration:0166';

-- ============================================================ 4. MART header list = the v3 tree
delete from taxonomy.category_headers where header = 'MART'
  and category_id in (select id from taxonomy.categories where app = 'MART' and id not like 'cat\_v3\_%' and id not like 'sub\_v3\_%');
insert into taxonomy.category_headers (category_id, header)
select id, 'MART' from taxonomy.categories where app = 'MART' and (id like 'cat\_v3\_%' or id like 'sub\_v3\_%')
on conflict do nothing;

-- ============================================================ 5. retire the legacy MART tree
update taxonomy.categories
   set is_active = false, deleted_at = now(), delete_reason = 'replaced by mart taxonomy v3 (0166)',
       show_on_home_rail = false, updated_at = now(), updated_by = 'migration:0166'
 where app = 'MART' and deleted_at is null
   and id not like 'cat\_v3\_%' and id not like 'sub\_v3\_%';
delete from tax.category_gst_rates g using taxonomy.categories c
 where g.category_id = c.id and c.app = 'MART' and c.id not like 'cat\_v3\_%' and c.id not like 'sub\_v3\_%';

-- ============================================================ 6. re-map every listing
-- Synthetic drill-in fills from earlier generations target retired leaves: drop them first.
delete from catalog.products where app = 'MART' and id like 'taxseed-%';

create temporary table _mart_v3_map (product_id text primary key, leaf_id text not null, leaf_name text not null) on commit drop;
insert into _mart_v3_map values
  ('me-4', 'sub_v3_sm_home_care_cleaning', 'Home care (cleaning)'),
  ('me-3', 'sub_v3_sm_beverages', 'Beverages'),
  ('me-2', 'sub_v3_sm_home_care_cleaning', 'Home care (cleaning)'),
  ('me-1', 'sub_v3_sm_beverages', 'Beverages'),
  ('of-3', 'sub_v3_sm_oil_and_ghee', 'Oil & Ghee'),
  ('of-2', 'sub_v3_vegetable', 'Vegetable'),
  ('of-1', 'sub_v3_baby_care', 'Baby Care'),
  ('kp-2', 'sub_v3_sm_bakery_item', 'Bakery Item'),
  ('kp-1', 'sub_v3_sm_toys', 'Toys'),
  ('kp-3', 'sub_v3_sm_toys', 'Toys'),
  ('gy-3', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('gy-2', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('gy-1', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('cb-3', 'sub_v3_sm_beverages', 'Beverages'),
  ('cb-1', 'sub_v3_sm_beverages', 'Beverages'),
  ('cb-2', 'sub_v3_fruits', 'Fruits'),
  ('demop-store-demo-py1-mart-3-cat_fruits_veg', 'sub_v3_fruits', 'Fruits'),
  ('demop-store-demo-py1-mart-1-cat_fruits_veg', 'sub_v3_fruits', 'Fruits'),
  ('demop-store-demo-ttc-mart-2-cat_fruits_veg', 'sub_v3_fruits', 'Fruits'),
  ('demop-store-demo-ttc-mart-1-cat_fruits_veg', 'sub_v3_fruits', 'Fruits'),
  ('demop-store-demo-py1-mart-2-cat_fruits_veg', 'sub_v3_fruits', 'Fruits'),
  ('martx-baby-5', 'sub_v3_baby_care', 'Baby Care'),
  ('martx-baby-6', 'sub_v3_baby_care', 'Baby Care'),
  ('rvg-2', 'sub_v3_sm_bakery_item', 'Bakery Item'),
  ('gr-p4', 'sub_v3_sm_bakery_item', 'Bakery Item'),
  ('demop-store-demo-py1-mart-3-cat_grains', 'sub_v3_sm_grain_and_pulses', 'Grain & pulses'),
  ('demop-store-demo-py1-mart-1-cat_grains', 'sub_v3_sm_grain_and_pulses', 'Grain & pulses'),
  ('demop-store-demo-ttc-mart-2-cat_grains', 'sub_v3_sm_grain_and_pulses', 'Grain & pulses'),
  ('demop-store-demo-ttc-mart-1-cat_grains', 'sub_v3_sm_grain_and_pulses', 'Grain & pulses'),
  ('demop-store-demo-py1-mart-2-cat_grains', 'sub_v3_sm_grain_and_pulses', 'Grain & pulses'),
  ('md-2', 'sub_v3_sm_grain_and_pulses', 'Grain & pulses'),
  ('hs-4', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('fm-b2', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('wom-4', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('fm-b1', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('wom-1', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('hs-1', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('gr-p5', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('rvg-3', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('in-12', 'sub_v3_vegetable', 'Vegetable'),
  ('gr-p7', 'sub_v3_vegetable', 'Vegetable'),
  ('gr-p13', 'sub_v3_sm_beverages', 'Beverages'),
  ('gr-bv1', 'sub_v3_sm_beverages', 'Beverages'),
  ('gr-bv3', 'sub_v3_sm_beverages', 'Beverages'),
  ('gr-bv2', 'sub_v3_fruits', 'Fruits'),
  ('gr-bv4', 'sub_v3_sm_beverages', 'Beverages'),
  ('demop-store-demo-py1-mart-3-cat_snacks', 'sub_v3_sm_biscuit_and_cookies', 'Biscuit & Cookies'),
  ('demop-store-demo-py1-mart-1-cat_snacks', 'sub_v3_sm_biscuit_and_cookies', 'Biscuit & Cookies'),
  ('demop-store-demo-ttc-mart-2-cat_snacks', 'sub_v3_sm_biscuit_and_cookies', 'Biscuit & Cookies'),
  ('demop-store-demo-ttc-mart-1-cat_snacks', 'sub_v3_sm_biscuit_and_cookies', 'Biscuit & Cookies'),
  ('demop-store-demo-py1-mart-2-cat_snacks', 'sub_v3_sm_biscuit_and_cookies', 'Biscuit & Cookies'),
  ('taxseed-sub_toys_board', 'sub_v3_sm_toys', 'Toys'),
  ('martx-pet-9', 'sub_v3_pet_care', 'Pet Care'),
  ('martx-baby-8', 'sub_v3_baby_care', 'Baby Care'),
  ('martx-auto-3', 'sub_v3_sm_personal_care', 'Personal care'),
  ('martx-auto-7', 'sub_v3_baby_care', 'Baby Care'),
  ('martx-pet-2', 'sub_v3_meat', 'Meat'),
  ('martx-kit-8', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('md-3', 'sub_v3_sm_oil_and_ghee', 'Oil & Ghee'),
  ('gr-d3', 'sub_v3_meat', 'Meat'),
  ('gr-d4', 'sub_v3_meat', 'Meat'),
  ('gr-d1', 'sub_v3_meat', 'Meat'),
  ('gr-p3', 'sub_v3_meat', 'Meat'),
  ('gr-d2', 'sub_v3_meat', 'Meat'),
  ('gr-p12', 'sub_v3_meat', 'Meat'),
  ('taxseed-sub_beauty_deodorant', 'sub_v3_sm_personal_care', 'Personal care'),
  ('demop-store-demo-py1-mart-3-cat_baby_kids', 'sub_v3_baby_care', 'Baby Care'),
  ('demop-store-demo-py1-mart-1-cat_baby_kids', 'sub_v3_baby_care', 'Baby Care'),
  ('demop-store-demo-ttc-mart-2-cat_baby_kids', 'sub_v3_baby_care', 'Baby Care'),
  ('demop-store-demo-ttc-mart-1-cat_baby_kids', 'sub_v3_baby_care', 'Baby Care'),
  ('demop-store-demo-py1-mart-2-cat_baby_kids', 'sub_v3_baby_care', 'Baby Care'),
  ('martx-baby-2', 'sub_v3_baby_care', 'Baby Care'),
  ('martx-baby-1', 'sub_v3_baby_care', 'Baby Care'),
  ('martx-kit-6', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('martx-kit-12', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('demop-store-demo-py1-mart-3-cat_pet_supplies', 'sub_v3_pet_care', 'Pet Care'),
  ('demop-store-demo-py1-mart-1-cat_pet_supplies', 'sub_v3_pet_care', 'Pet Care'),
  ('demop-store-demo-ttc-mart-2-cat_pet_supplies', 'sub_v3_pet_care', 'Pet Care'),
  ('demop-store-demo-ttc-mart-1-cat_pet_supplies', 'sub_v3_pet_care', 'Pet Care'),
  ('demop-store-demo-py1-mart-2-cat_pet_supplies', 'sub_v3_pet_care', 'Pet Care'),
  ('martx-pet-3', 'sub_v3_pet_care', 'Pet Care'),
  ('martx-pet-1', 'sub_v3_meat', 'Meat'),
  ('md-4', 'sub_v3_dry_fruits', 'Dry Fruits'),
  ('md-5', 'sub_v3_meat', 'Meat'),
  ('fm-gad2', 'sub_v3_sm_toys', 'Toys'),
  ('martx-auto-5', 'sub_v3_sm_oil_and_ghee', 'Oil & Ghee'),
  ('martx-auto-6', 'sub_v3_sm_oil_and_ghee', 'Oil & Ghee'),
  ('demop-store-demo-py1-mart-3-cat_beauty', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('demop-store-demo-py1-mart-1-cat_beauty', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('demop-store-demo-ttc-mart-2-cat_beauty', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('demop-store-demo-ttc-mart-1-cat_beauty', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('demop-store-demo-py1-mart-2-cat_beauty', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('rvm-5', 'sub_v3_sm_personal_care', 'Personal care'),
  ('fm-v1', 'sub_v3_sm_personal_care', 'Personal care'),
  ('fm-fash6', 'sub_v3_sm_personal_care', 'Personal care'),
  ('martx-kit-11', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('taxseed-sub_flasks', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('taxseed-sub_beauty_foundation', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('demop-store-demo-py1-mart-3-cat_dairy', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('demop-store-demo-py1-mart-1-cat_dairy', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('demop-store-demo-ttc-mart-2-cat_dairy', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('demop-store-demo-ttc-mart-1-cat_dairy', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('demop-store-demo-py1-mart-2-cat_dairy', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('md-1', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('gr-f1', 'sub_v3_fruits', 'Fruits'),
  ('gr-v5', 'sub_v3_fruits', 'Fruits'),
  ('gr-v4', 'sub_v3_fruits', 'Fruits'),
  ('in-5', 'sub_v3_fruits', 'Fruits'),
  ('gr-p2', 'sub_v3_fruits', 'Fruits'),
  ('gr-f3', 'sub_v3_fruits', 'Fruits'),
  ('gr-v1', 'sub_v3_fruits', 'Fruits'),
  ('gr-f5', 'sub_v3_fruits', 'Fruits'),
  ('gr-v3', 'sub_v3_fruits', 'Fruits'),
  ('gr-f4', 'sub_v3_fruits', 'Fruits'),
  ('gr-v2', 'sub_v3_fruits', 'Fruits'),
  ('gr-f6', 'sub_v3_fruits', 'Fruits'),
  ('gr-f2', 'sub_v3_fruits', 'Fruits'),
  ('gr-p11', 'sub_v3_fruits', 'Fruits'),
  ('gr-p1', 'sub_v3_fruits', 'Fruits'),
  ('nb-3', 'sub_v3_fruits', 'Fruits'),
  ('rvg-1', 'sub_v3_fruits', 'Fruits'),
  ('fm-hk8', 'sub_v3_sm_home_care_cleaning', 'Home care (cleaning)'),
  ('fm-hk7', 'sub_v3_sm_beverages', 'Beverages'),
  ('taxseed-sub_toys_hampers', 'sub_v3_sm_toys', 'Toys'),
  ('martx-baby-10', 'sub_v3_sm_personal_care', 'Personal care'),
  ('martx-kit-7', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('gr-gr1', 'sub_v3_sm_grain_and_pulses', 'Grain & pulses'),
  ('gr-gr6', 'sub_v3_sm_grain_and_pulses', 'Grain & pulses'),
  ('gr-gr3', 'sub_v3_sm_grain_and_pulses', 'Grain & pulses'),
  ('gr-gr5', 'sub_v3_sm_grain_and_pulses', 'Grain & pulses'),
  ('gr-gr4', 'sub_v3_sm_oil_and_ghee', 'Oil & Ghee'),
  ('gr-gr2', 'sub_v3_sm_flour', 'Flour'),
  ('cat-gd-3', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('cat-gd-1', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('cat-gd-2', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('cat-gg-1', 'sub_v3_vegetable', 'Vegetable'),
  ('cat-gg-3', 'sub_v3_fruits', 'Fruits'),
  ('cat-gg-2', 'sub_v3_fruits', 'Fruits'),
  ('cat-gs-2', 'sub_v3_sm_beverages', 'Beverages'),
  ('cat-gs-3', 'sub_v3_sm_beverages', 'Beverages'),
  ('cat-gs-1', 'sub_v3_sm_beverages', 'Beverages'),
  ('md-6', 'sub_v3_sm_bakery_item', 'Bakery Item'),
  ('taxseed-sub_beauty_hair_oil', 'sub_v3_sm_oil_and_ghee', 'Oil & Ghee'),
  ('martx-auto-1', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('fm-ha3', 'sub_v3_sm_home_care_cleaning', 'Home care (cleaning)'),
  ('martx-baby-4', 'sub_v3_baby_care', 'Baby Care'),
  ('taxseed-sub_beauty_kajal', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('taxseed-sub_beauty_korean', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('taxseed-sub_beauty_lipstick', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('martx-pet-7', 'sub_v3_pet_care', 'Pet Care'),
  ('martx-kit-9', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('cat-ma-3', 'sub_v3_sm_home_care_cleaning', 'Home care (cleaning)'),
  ('cat-mf-3', 'sub_v3_sm_beverages', 'Beverages'),
  ('cat-mty-1', 'sub_v3_sm_toys', 'Toys'),
  ('cat-mty-3', 'sub_v3_sm_toys', 'Toys'),
  ('cat-mty-2', 'sub_v3_sm_toys', 'Toys'),
  ('fm-mob4', 'sub_v3_sm_beverages', 'Beverages'),
  ('taxseed-sub_beauty_moisturizer', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('martx-kit-2', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('demop-store-demo-py1-mart-3-cat_kitchen_dining', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('demop-store-demo-py1-mart-1-cat_kitchen_dining', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('demop-store-demo-ttc-mart-2-cat_kitchen_dining', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('demop-store-demo-ttc-mart-1-cat_kitchen_dining', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('demop-store-demo-py1-mart-2-cat_kitchen_dining', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('martx-kit-1', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('martx-kit-5', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('taxseed-sub_toys_party', 'sub_v3_sm_toys', 'Toys'),
  ('taxseed-sub_beauty_perfume', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('martx-pet-6', 'sub_v3_pet_care', 'Pet Care'),
  ('martx-pet-10', 'sub_v3_pet_care', 'Pet Care'),
  ('martx-pet-8', 'sub_v3_pet_care', 'Pet Care'),
  ('martx-pet-4', 'sub_v3_pet_care', 'Pet Care'),
  ('martx-pet-5', 'sub_v3_meat', 'Meat'),
  ('taxseed-sub_toys_plush', 'sub_v3_sm_toys', 'Toys'),
  ('martx-kit-3', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('martx-kit-4', 'sub_v3_sm_kitchen_ware', 'Kitchen ware'),
  ('taxseed-sub_toys_puzzle', 'sub_v3_sm_toys', 'Toys'),
  ('demop-store-demo-py1-mart-3-cat_toys_gifts', 'sub_v3_sm_toys', 'Toys'),
  ('demop-store-demo-py1-mart-1-cat_toys_gifts', 'sub_v3_sm_toys', 'Toys'),
  ('demop-store-demo-ttc-mart-2-cat_toys_gifts', 'sub_v3_sm_toys', 'Toys'),
  ('demop-store-demo-ttc-mart-1-cat_toys_gifts', 'sub_v3_sm_toys', 'Toys'),
  ('demop-store-demo-py1-mart-2-cat_toys_gifts', 'sub_v3_sm_toys', 'Toys'),
  ('gr-sn4', 'sub_v3_sm_chocolate_and_candy', 'Chocolate & candy'),
  ('gr-sn1', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('gr-sn2', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('gr-p14', 'sub_v3_dry_fruits', 'Dry Fruits'),
  ('gr-p8', 'sub_v3_sm_snacks', 'Snacks'),
  ('gr-sn3', 'sub_v3_sm_snacks', 'Snacks'),
  ('gr-sn5', 'sub_v3_fruits', 'Fruits'),
  ('gr-p9', 'sub_v3_dry_fruits', 'Dry Fruits'),
  ('gr-p10', 'sub_v3_milk_dairy', 'Milk Dairy'),
  ('rvg-4', 'sub_v3_sm_snacks', 'Snacks'),
  ('gr-p6', 'sub_v3_sm_snacks', 'Snacks'),
  ('in-9', 'sub_v3_sm_snacks', 'Snacks'),
  ('fm-pa2', 'sub_v3_sm_beverages', 'Beverages'),
  ('martx-baby-7', 'sub_v3_baby_care', 'Baby Care'),
  ('taxseed-sub_beauty_sunscreen', 'sub_v3_sm_cosmetics', 'Cosmetics'),
  ('kid-1', 'sub_v3_sm_toys', 'Toys'),
  ('fm-t1', 'sub_v3_sm_toys', 'Toys'),
  ('fm-tg1', 'sub_v3_sm_toys', 'Toys'),
  ('kid-2', 'sub_v3_sm_toys', 'Toys'),
  ('fm-tg3', 'sub_v3_sm_toys', 'Toys'),
  ('fm-tg2', 'sub_v3_sm_toys', 'Toys'),
  ('martx-kit-10', 'sub_v3_sm_beverages', 'Beverages'),
  ('taxseed-sub_homeapp_heater', 'sub_v3_sm_beverages', 'Beverages'),
  ('taxseed-sub_homeapp_water_purifier', 'sub_v3_sm_beverages', 'Beverages'),
  ('martx-baby-3', 'sub_v3_baby_care', 'Baby Care'),
  ('martx-foot-3', 'sub_v3_sm_toys', 'Toys');

update catalog.products p
   set category = m.leaf_name, taxonomy_category_id = m.leaf_id, updated_at = now()
  from _mart_v3_map m
 where p.id = m.product_id and p.app = 'MART'::app_brand and p.deleted_at is null
   and (p.category, p.taxonomy_category_id) is distinct from (m.leaf_name, m.leaf_id);

-- ============================================================ 7. re-map every MART store
update directory.stores s
   set seller_category_id = m.root_id, categories = m.cats, updated_at = now()
  from (values
    ('Karaikal Mega Mart', 'cat_v3_super_market', array['Super market']::text[]),
    ('Vallalar Provision Store', 'cat_v3_super_market', array['Super market']::text[]),
    ('Bharathi Stores', 'cat_v3_super_market', array['Super market']::text[]),
    ('Sri Balaji Supermarket', 'cat_v3_super_market', array['Super market']::text[]),
    ('Pillai Provision Store', 'cat_v3_super_market', array['Super market']::text[]),
    ('Faazio Mart Freshmart', 'cat_v3_super_market', array['Super market']::text[]),
    ('Faazio Mart Freshmart Plus', 'cat_v3_super_market', array['Super market']::text[]),
    ('Wonderland Toys & Gifts', 'cat_v3_super_market', array['Super market']::text[]),
    ('Scholars Bookland & Stationery', 'cat_v3_stationary', array['Stationary']::text[]),
    ('Korean Glow Care HQ', 'cat_v3_super_market', array['Super market']::text[])
  ) as m(store_name, root_id, cats)
 where s.app = 'MART'::app_brand and s.name = m.store_name;

-- ============================================================ 8. fill a leaf that would render blank
-- (no synthetic drill-in fill is inserted here: every v3 leaf either receives real listings in
--  step 6 or is intentionally left empty until a seller lists in it.)

-- ============================================================ 9. no live listing may point at a retired node
-- Listings that carried an old link and found no v3 leaf keep their label and lose the stale link,
-- so category drill-ins never read a soft-deleted node.
update catalog.products p
   set taxonomy_category_id = null, updated_at = now()
  from taxonomy.categories c
 where p.app = 'MART'::app_brand and p.taxonomy_category_id = c.id
   and c.app = 'MART' and c.deleted_at is not null;

commit;
