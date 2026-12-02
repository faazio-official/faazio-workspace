-- Variant demo data — the rows the seller portal writes when a seller uses
-- "Add another size / shade" (`/seller/products/new?variantOf=<id>`): each sibling shares a
-- `variant_group_id` and carries `variant_label` + structured pack fields (0137).
--
-- Applied by hand from a dev terminal, not by Render:
--   server/supabase/apply-migration.sh server/supabase/seed/variant_demo_data.sql
--
-- Idempotent: base rows are only re-labelled, siblings use `on conflict (id) do nothing`.
-- Three groups, one per app, so the customer PDP variant chips can be tested visually:
--   MART   Fresh Farm Whole Milk     200 ml / 500 ml / 1 L
--   FOOD   Chicken Dum Biryani       Half (0.5 kg) / 1 serving / 1 Bucket (1 kg)
--   PHARMA Paracetamol 500mg         10 tablets (1 strip) / 1 box (10 strips)

-- ── MART: toned milk, store-g1 ────────────────────────────────────────────────────────────────
update catalog.products
   set variant_group_id = 'vg-mart-store-g1-milk',
       variant_label    = '1 L',
       variant_order    = 3,
       pack_type        = 'L',
       net_qty          = 1,
       net_unit         = 'l',
       unit             = '1 l'
 where id = 'gr-p3';

insert into catalog.products (
  id, app, category, name, price_paisa, mrp_paisa, rating, reviews_count, emoji, image_url,
  image_key, desc_text, shop, unit, store_id, status, is_prescription, is_veg, brand,
  pack_type, net_qty, net_unit, variant_group_id, variant_label, variant_order,
  search_tokens, taxonomy_category_id
)
select v.id, p.app, p.category, v.name, v.price_paisa, v.mrp_paisa, p.rating, p.reviews_count,
       p.emoji, p.image_url, p.image_key, p.desc_text, p.shop, v.unit, p.store_id, 'ACTIVE',
       p.is_prescription, p.is_veg, p.brand, v.pack_type, v.net_qty, v.net_unit,
       'vg-mart-store-g1-milk', v.variant_label, v.variant_order,
       p.search_tokens || v.extra_tokens, p.taxonomy_category_id
  from catalog.products p
  cross join (values
    ('gr-p3-200ml', 'Fresh Farm Whole Milk (200 ml)', 3500::bigint, 4000::bigint,
     'ML'::text, 200::numeric, 'ml', '200 ml', '200 ml', 1,
     array['200', '200ml']::text[]),
    ('gr-p3-500ml', 'Fresh Farm Whole Milk (500 ml)', 4500, 5000,
     'ML', 500, 'ml', '500 ml', '500 ml', 2,
     array['500', '500ml'])
  ) as v(id, name, price_paisa, mrp_paisa, pack_type, net_qty, net_unit, unit, variant_label,
         variant_order, extra_tokens)
 where p.id = 'gr-p3'
on conflict (id) do nothing;

-- ── FOOD: biryani, store-f1 ──────────────────────────────────────────────────────────────────
update catalog.products
   set variant_group_id = 'vg-food-store-f1-biryani',
       variant_label    = '1 serving',
       variant_order    = 2
 where id = 'm-f1-kebab';

insert into catalog.products (
  id, app, category, name, price_paisa, mrp_paisa, rating, reviews_count, emoji, image_url,
  image_key, desc_text, shop, unit, store_id, status, is_prescription, is_veg, brand,
  pack_type, net_qty, net_unit, variant_group_id, variant_label, variant_order,
  search_tokens, taxonomy_category_id
)
select v.id, p.app, p.category, v.name, v.price_paisa, v.mrp_paisa, p.rating, p.reviews_count,
       p.emoji, p.image_url, p.image_key, p.desc_text, p.shop, v.unit, p.store_id, 'ACTIVE',
       p.is_prescription, p.is_veg, p.brand, v.pack_type, v.net_qty, v.net_unit,
       'vg-food-store-f1-biryani', v.variant_label, v.variant_order,
       p.search_tokens || v.extra_tokens, p.taxonomy_category_id
  from catalog.products p
  cross join (values
    ('m-f1-kebab-half', 'Chicken Dum Biryani (Half kg)', 18000::bigint, 20000::bigint,
     'KG'::text, 0.5::numeric, 'kg', '0.5 kg', 'Half (0.5 kg)', 1,
     array['half', 'kg']::text[]),
    ('m-f1-kebab-bucket', 'Chicken Dum Biryani (Full Bucket)', 60000, 65000,
     'KG', 1, 'kg', '1 kg', '1 Bucket (1 kg)', 3,
     array['bucket', 'kg', 'family'])
  ) as v(id, name, price_paisa, mrp_paisa, pack_type, net_qty, net_unit, unit, variant_label,
         variant_order, extra_tokens)
 where p.id = 'm-f1-kebab'
on conflict (id) do nothing;

-- ── PHARMA: paracetamol, store-p2 ────────────────────────────────────────────────────────────
update catalog.products
   set variant_group_id = 'vg-pharma-store-p2-paracetamol',
       variant_label    = '10 tablets (1 strip)',
       variant_order    = 1,
       pack_type        = 'STRIP',
       net_qty          = 10,
       net_unit         = 'tablet',
       unit             = 'Strip of 10 tablets'
 where id = 'ph-f1';

insert into catalog.products (
  id, app, category, name, price_paisa, mrp_paisa, rating, reviews_count, emoji, image_url,
  image_key, desc_text, shop, unit, store_id, status, is_prescription, is_veg, brand,
  pack_type, net_qty, net_unit, variant_group_id, variant_label, variant_order,
  search_tokens, taxonomy_category_id
)
select 'ph-f1-box', p.app, p.category, 'Paracetamol 500mg (Box of 10 Strips)', 42000, 45000,
       p.rating, p.reviews_count, p.emoji, p.image_url, p.image_key, p.desc_text, p.shop,
       'Box of 10', p.store_id, 'ACTIVE', p.is_prescription, p.is_veg, p.brand,
       'BOX', 10, 'pack', 'vg-pharma-store-p2-paracetamol', '1 box (10 strips)', 2,
       p.search_tokens || array['box', '10', 'strips']::text[], p.taxonomy_category_id
  from catalog.products p
 where p.id = 'ph-f1'
on conflict (id) do nothing;

-- ── stock so every chip reads available ──────────────────────────────────────────────────────
insert into inventory.stock (product_id, available, in_stock_qty, price_paisa, eta)
select v.id, true, v.qty, v.price_paisa, coalesce(b.eta, '')
  from (values
    ('gr-p3-200ml', 40, 3500::bigint),
    ('gr-p3-500ml', 26, 4500),
    ('m-f1-kebab-half', 18, 18000),
    ('m-f1-kebab-bucket', 9, 60000),
    ('ph-f1-box', 12, 42000)
  ) as v(id, qty, price_paisa)
  left join inventory.stock b
         on b.product_id = case
              when v.id like 'gr-p3-%' then 'gr-p3'
              when v.id like 'm-f1-kebab-%' then 'm-f1-kebab'
              else 'ph-f1'
            end
on conflict (product_id) do nothing;
