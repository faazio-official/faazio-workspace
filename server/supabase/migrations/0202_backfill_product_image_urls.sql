-- 0202_backfill_product_image_urls.sql — give every key-only product an absolute image_url.
--
-- Seller uploads store the R2 object in image_key and leave image_url blank, so a reader without a
-- media base of its own (the customer app renders product.image verbatim) received "" and drew the
-- cube placeholder. The gateway now persists the resolved URL on write (catalog repo), and this
-- migration heals the rows written before that. The /assets/{key} origin is the gateway's own
-- documented public-media route, so the value is readable from any client even when R2_CDN_BASE is
-- unset; a later read that has the CDN configured still prefers image_key.

update catalog.products
   set image_url = 'https://api.faazio.com/assets/' || image_key
 where coalesce(image_url, '') = ''
   and coalesce(image_key, '') <> '';

comment on column catalog.products.image_url is
  'Absolute, client-renderable image URL. Resolved from image_key at write time and by 0202 for older rows; image_key stays the source of truth for the media registry.';
