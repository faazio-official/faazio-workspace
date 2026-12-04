-- Faazio — drop the seller-authored product brand from catalog.products.
--
-- Authority: docs/architecture/db-schema.md §5.1, docs/architecture/monolith-breakdown.md §1
-- (catalog rows), docs/user-interaction-workflow/seller/web-portal/products.md,
-- docs/user-interaction-workflow/customer/discovery/product-detail.md.
--
-- Why this reverses 0137's `brand`: the seller never wants a brand line on the listing. The PDP
-- now opens straight on the product title (the store name sits below it), so the column, its
-- length constraint and the gateway field that read/wrote it are all removed together.
--
-- Idempotent; apply from a dev terminal via server/supabase/apply-migration.sh per
-- docs/RUNBOOKS/DATABASE_MIGRATIONS.md. Never auto-run on Render.

alter table catalog.products
  drop constraint if exists products_brand_len;

alter table catalog.products
  drop column if exists brand;
