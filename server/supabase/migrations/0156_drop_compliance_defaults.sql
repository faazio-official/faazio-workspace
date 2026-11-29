-- Faazio — retire the per-store compliance defaults (migration 0156).
--
-- Authority: docs/architecture/db-schema.md (directory stores), 0137 (which introduced it).
--
-- Why
--   directory.stores.compliance_defaults held a JSON profile (country of origin, manufacturer/packer,
--   shelf life, return policy, storage) that the seller portal prefilled into every new listing. The
--   listing form does not use these values as defaults any more (each listing carries its own fields,
--   and the seller portal no longer edits the profile), so the column was write-only configuration:
--   nothing read it and nothing kept it true. The records in it are removed with the column.
--
-- The product-level attributes it tried to prefill stay where they belong: products.attributes_json
-- (0137) on the listing itself.
--
-- Idempotent: safe to re-run.

alter table directory.stores
  drop column if exists compliance_defaults;
