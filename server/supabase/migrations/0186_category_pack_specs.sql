-- Faazio MVP — per-leaf pack specs (allowed units + quick-pick pack sizes)
--
-- mart_image_taxonomy_v3.xlsx carries two seller-facing columns that never reached the
-- database: Allowed_Units (the units a leaf may be sold in, e.g. `g / kg / Pcs`) and
-- Pack_Size_Specs (the quick-pick sizes the seller form offers, e.g. `250g, 500g, 1kg`).
-- They live per leaf, so they get their own table keyed by taxonomy.categories(id):
-- the seller product form reads, constrains and suggests pack sizes from here instead
-- of free text, and the customer drill-in groups variants by the same vocabulary.
--
-- Rows are seeded by (root name, leaf name) from the v3 leaf list so the ids resolve to
-- whatever 0166 created (re-running 0166 after this migration keeps the mapping).
-- Idempotent: on conflict the existing row is refreshed from the seed.

begin;

create table if not exists taxonomy.category_pack_specs (
  category_id    text primary key references taxonomy.categories(id) on delete cascade,
  allowed_units  text[] not null,
  pack_size_specs text[] not null,
  updated_at     timestamptz not null default now()
);

comment on table taxonomy.category_pack_specs is
  'Per-leaf pack vocabulary from mart_image_taxonomy_v3.xlsx: allowed_units constrains the net-quantity unit, pack_size_specs seeds the seller form''s quick-pick size chips.';

with seed (root_name, leaf_name, allowed_units, pack_size_specs) as (
  values
  ('Super market', 'Chocolate & candy', array['g', 'Pack'], array['10g', '25g', '50g', '100g', '150g', '250g', '500g', '1 Pack']),
  ('Super market', 'Dairy Product', array['ml', 'L', 'g', 'kg'], array['200ml', '500ml', '1L', '2L', '100g', '200g', '400g', '500g', '1kg']),
  ('Super market', 'Fruits', array['g', 'kg', 'Pcs'], array['250g', '500g', '1kg', '2kg', '5kg', '1 Pc', '6 Pcs', '12 Pcs']),
  ('Super market', 'Vegetables', array['g', 'kg', 'Bunch'], array['100g', '250g', '500g', '1kg', '2kg', '5kg', '1 Bunch', '1 Pc']),
  ('Super market', 'Beverages', array['ml', 'L'], array['200ml', '250ml', '300ml', '500ml', '750ml', '1L', '1.25L', '2L', '2.25L']),
  ('Super market', 'Snacks', array['g', 'kg'], array['20g', '50g', '100g', '150g', '200g', '400g', '500g', '1kg']),
  ('Super market', 'Bakery Item', array['g', 'kg', 'Pack'], array['100g', '200g', '250g', '400g', '500g', '1kg', '1 Pack', '6 Pcs']),
  ('Super market', 'Stationery', array['Pcs', 'Pack', 'Set'], array['1 Pc', '2 Pcs', '5 Pcs', '10 Pcs', '1 Pack', '1 Box', '1 Set']),
  ('Super market', 'Kitchen ware', array['Pcs', 'Set', 'L'], array['1 Pc', '2 Pcs', '3 Pcs', '6 Pcs', '1 Set', '500ml', '1L', '2L', '3L']),
  ('Super market', 'Pet care', array['g', 'kg', 'ml'], array['100g', '400g', '1kg', '1.2kg', '3kg', '5kg', '10kg', '200ml', '500ml']),
  ('Super market', 'Home care (cleaning)', array['ml', 'L', 'g', 'kg'], array['250ml', '500ml', '750ml', '1L', '2L', '5L', '500g', '1kg', '2kg', '4kg']),
  ('Super market', 'Pickles & condiments', array['g', 'kg', 'ml', 'L'], array['100g', '200g', '250g', '400g', '500g', '1kg', '200ml', '500ml', '1L']),
  ('Super market', 'Meat & Sea food', array['g', 'kg', 'Pcs'], array['250g', '500g', '1kg', '1.5kg', '2kg', '6 Pcs', '12 Pcs', '30 Pcs']),
  ('Super market', 'Frozen Food', array['g', 'kg', 'Pack'], array['200g', '250g', '400g', '500g', '750g', '1kg', '2.5kg', '1 Pack']),
  ('Super market', 'Pooja Items', array['g', 'ml', 'Pack'], array['50g', '100g', '250g', '500g', '1kg', '100ml', '200ml', '500ml', '1L', '1 Pack']),
  ('Super market', 'Baby care', array['g', 'ml', 'Pcs'], array['50g', '100g', '200g', '400g', '100ml', '200ml', '400ml', '10 Pcs', '20 Pcs', '42 Pcs', '64 Pcs']),
  ('Super market', 'Personal care', array['g', 'ml', 'L'], array['50g', '75g', '100g', '125g', '150g', '50ml', '100ml', '180ml', '200ml', '340ml', '500ml', '1L']),
  ('Super market', 'Cosmetics', array['g', 'ml', 'Pc'], array['5g', '10g', '15g', '30g', '50g', '100g', '15ml', '30ml', '50ml', '100ml', '1 Pc']),
  ('Super market', 'Instant food', array['g', 'Pack'], array['50g', '70g', '100g', '140g', '200g', '280g', '400g', '500g', '1 Pack', '4 Pack']),
  ('Super market', 'Breakfast', array['g', 'kg'], array['100g', '200g', '250g', '400g', '500g', '875g', '1kg', '1.2kg']),
  ('Super market', 'Oil & Ghee', array['ml', 'L', 'g', 'kg'], array['100ml', '200ml', '500ml', '1L', '2L', '5L', '15L', '100g', '200g', '500g', '1kg']),
  ('Super market', 'Flour', array['g', 'kg'], array['500g', '1kg', '2kg', '5kg', '10kg', '25kg']),
  ('Super market', 'Spices & Masala', array['g', 'kg'], array['10g', '20g', '50g', '100g', '200g', '250g', '500g', '1kg']),
  ('Super market', 'Toys', array['Pc', 'Set', 'Box'], array['1 Pc', '1 Set', '1 Box']),
  ('Super market', 'Grain & pulses', array['g', 'kg'], array['250g', '500g', '1kg', '2kg', '5kg', '10kg', '25kg']),
  ('Super market', 'Dry fruits & Nuts', array['g', 'kg'], array['50g', '100g', '200g', '250g', '500g', '1kg']),
  ('Super market', 'Masala', array['g', 'kg'], array['10g', '20g', '50g', '100g', '200g', '500g', '1kg']),
  ('Super market', 'Biscuit & Cookies', array['g', 'kg'], array['50g', '75g', '100g', '150g', '200g', '300g', '400g', '500g', '800g', '1kg']),
  ('Super market', 'Sugar, Salt', array['g', 'kg'], array['100g', '250g', '500g', '1kg', '2kg', '5kg']),
  ('Vegetable', 'Vegetable', array['g', 'kg', 'Bunch'], array['100g', '250g', '500g', '1kg', '2kg', '5kg', '1 Bunch', '1 Pc']),
  ('Fruits', 'Fruits', array['g', 'kg', 'Pcs'], array['250g', '500g', '1kg', '2kg', '5kg', '1 Pc', '6 Pcs', '12 Pcs']),
  ('Ice cream', 'Ice cream', array['ml', 'L', 'Pc'], array['50ml', '65ml', '100ml', '125ml', '250ml', '500ml', '700ml', '750ml', '1L', '2L', '4L', '1 Pc']),
  ('Meat', 'Meat', array['g', 'kg', 'Pcs'], array['250g', '500g', '1kg', '1.5kg', '2kg', '6 Pcs', '12 Pcs', '30 Pcs']),
  ('Stationary', 'Pen', array['Pcs', 'Box'], array['1 Pc', '2 Pcs', '3 Pcs', '5 Pcs', '10 Pcs', '20 Pcs', '1 Box']),
  ('Stationary', 'Pencil & correction', array['Pcs', 'Box', 'ml'], array['1 Pc', '2 Pcs', '5 Pcs', '10 Pcs', '1 Pack', '1 Box', '5ml', '7ml', '15ml']),
  ('Stationary', 'Highlighters & Sketch', array['Pcs', 'Set', 'Pack'], array['1 Pc', '5 Pcs', '6 Pcs', '10 Pcs', '12 Pcs', '24 Pcs', '1 Set', '1 Pack']),
  ('Stationary', 'Notebooks & papers', array['Pages', 'Sheets', 'Ream'], array['80 Pages', '100 Pages', '140 Pages', '172 Pages', '200 Pages', '300 Pages', '100 Sheets', '500 Sheets', '1 Pc', '1 Ream']),
  ('Stationary', 'Files & Folders', array['Pcs', 'Pack'], array['1 Pc', '2 Pcs', '5 Pcs', '10 Pcs', '12 Pcs', '1 Pack']),
  ('Stationary', 'Office supply', array['Pcs', 'Box', 'ml'], array['1 Pc', '1 Pack', '1 Box', '100 Pcs', '500 Pcs', '1000 Pcs', '15ml', '30ml', '50ml', '100ml']),
  ('Stationary', 'Art & craft', array['Set', 'Shades', 'g', 'ml'], array['1 Pc', '6 Shades', '12 Shades', '24 Shades', '1 Set', '1 Pack', '50g', '100g', '250g', '500g', '50ml', '100ml']),
  ('Stationary', 'Tools', array['Pc', 'Set', 'Box'], array['1 Pc', '1 Set', '1 Box']),
  ('Stationary', 'Book cover & Label', array['Roll', 'Pcs', 'Sheet'], array['1 Roll', '5 Pcs', '10 Pcs', '12 Pcs', '20 Pcs', '1 Pack', '1 Sheet']),
  ('Stationary', 'Envelope', array['Pcs', 'Pack'], array['1 Pc', '5 Pcs', '10 Pcs', '25 Pcs', '50 Pcs', '100 Pcs', '1 Pack']),
  ('Stationary', 'Decorative things', array['Pcs', 'Roll', 'Set'], array['1 Pc', '5 Pcs', '10 Pcs', '12 Pcs', '1 Roll', '1 Pack', '1 Set']),
  ('Milk Dairy', 'Milk Dairy', array['ml', 'L', 'g', 'kg'], array['200ml', '250ml', '500ml', '1L', '2L', '100g', '200g', '400g', '500g', '1kg']),
  ('Dry Fruits', 'Dry Fruits', array['g', 'kg'], array['50g', '100g', '200g', '250g', '500g', '1kg']),
  ('Pooja Need', 'Pooja Need', array['g', 'ml', 'Pack'], array['50g', '100g', '250g', '500g', '1kg', '100ml', '200ml', '500ml', '1L', '1 Pack']),
  ('Naatu Marunthu', 'Naatu Marunthu', array['g', 'kg', 'ml', 'Tabs'], array['25g', '50g', '100g', '200g', '250g', '500g', '1kg', '50ml', '100ml', '200ml', '500ml', '10 Tabs', '30 Tabs', '60 Tabs']),
  ('Pet Care', 'Pet Care', array['g', 'kg', 'ml', 'Pc'], array['100g', '400g', '1kg', '1.2kg', '3kg', '5kg', '10kg', '200ml', '500ml', '1 Pc']),
  ('Baby Care', 'Baby Care', array['g', 'ml', 'Pcs'], array['50g', '100g', '200g', '400g', '100ml', '200ml', '400ml', '10 Pcs', '20 Pcs', '42 Pcs', '64 Pcs'])
)
insert into taxonomy.category_pack_specs (category_id, allowed_units, pack_size_specs)
select leaf.id, seed.allowed_units, seed.pack_size_specs
from seed
join taxonomy.categories leaf
  on leaf.app = 'MART'::app_brand
 and leaf.name = seed.leaf_name
 and leaf.deleted_at is null
join taxonomy.categories root
  on root.id = leaf.parent_id
 and root.app = 'MART'::app_brand
 and root.name = seed.root_name
on conflict (category_id) do update set
  allowed_units   = excluded.allowed_units,
  pack_size_specs = excluded.pack_size_specs,
  updated_at      = now();

commit;
