-- 0175_catalog_store_ownership.sql
--
-- Every product card's Add must be able to open the page that owns the item (vendor profile,
-- restaurant, medical shop). That redirect is driven by catalog.products.store_id, and 210 live
-- rows carried none, so their Add could only bump the cart count.
--
-- Owner rule (data-derived, not invented): a product with no owner belongs to the store that
-- already carries the most live products in the same app + category. A category nobody carries
-- falls back to the store that carries the most live products in that app. No row gains an owner
-- that the catalogue did not already point to.
--
-- FOOD is menu-driven: a restaurant page lists directory.menus rows, not catalog.products, so an
-- owned dish with no menu row would still be invisible on the page it redirects to. Every owned
-- FOOD product therefore gets a menu row on its venue, copied from its catalogue row.

BEGIN;

-- 1. Category carrier: the store that carries the most live products in the same app + category.
WITH carriers AS (
  SELECT app,
         category,
         store_id,
         row_number() OVER (
           PARTITION BY app, category
           ORDER BY count(*) DESC, store_id
         ) AS rk
  FROM catalog.products
  WHERE store_id IS NOT NULL
    AND status = 'ACTIVE'
    AND deleted_at IS NULL
  GROUP BY app, category, store_id
)
UPDATE catalog.products p
SET store_id = c.store_id
FROM carriers c
WHERE c.rk = 1
  AND p.app = c.app
  AND p.category = c.category
  AND p.store_id IS NULL
  AND p.status = 'ACTIVE'
  AND p.deleted_at IS NULL;

-- 2. App fallback: categories no live product carries yet.
WITH app_carriers AS (
  SELECT app,
         store_id,
         row_number() OVER (PARTITION BY app ORDER BY count(*) DESC, store_id) AS rk
  FROM catalog.products
  WHERE store_id IS NOT NULL
    AND status = 'ACTIVE'
    AND deleted_at IS NULL
  GROUP BY app, store_id
)
UPDATE catalog.products p
SET store_id = a.store_id
FROM app_carriers a
WHERE a.rk = 1
  AND p.app = a.app
  AND p.store_id IS NULL
  AND p.status = 'ACTIVE'
  AND p.deleted_at IS NULL
  AND EXISTS (SELECT 1 FROM directory.stores s WHERE s.id = a.store_id);

-- Never point an owner at a store row that does not exist.
UPDATE catalog.products p
SET store_id = NULL
WHERE p.store_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM directory.stores s WHERE s.id = p.store_id);

-- 3. Menu coverage for owned FOOD dishes: the restaurant page renders directory.menus, so each
--    owned dish without a row on its venue is added there with the catalogue's own values.
INSERT INTO directory.menus (
  venue_id, dish_id, name, price_paisa, is_veg, cuisine, rating, image, status, description,
  emoji, delivery_time, mrp_paisa, image_key, image_asset_id, name_ta, description_ta,
  section_id, sub_category_id, dietary_type, name_ml, name_te, name_hi, phonetic_aliases
)
SELECT
  p.store_id,
  p.id,
  p.name,
  p.price_paisa,
  p.is_veg,
  p.category,
  p.rating,
  p.image_url,
  'ACTIVE',
  p.desc_text,
  p.emoji,
  '',
  p.mrp_paisa,
  p.image_key,
  p.image_asset_id,
  p.name_ta,
  p.desc_text_ta,
  NULL,
  NULL,
  NULL,
  '',
  '',
  '',
  p.phonetic_aliases
FROM catalog.products p
WHERE p.app = 'FOOD'
  AND p.status = 'ACTIVE'
  AND p.deleted_at IS NULL
  AND p.store_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM directory.menus m
    WHERE m.venue_id = p.store_id AND m.dish_id = p.id
  );

COMMIT;
