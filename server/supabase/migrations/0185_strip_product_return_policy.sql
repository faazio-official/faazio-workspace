-- Faazio MVP — remove the retired product return/refund policy attribute
--
-- Return and refund policy is no longer a seller-set product field: refunds belong to
-- the order flow, and the seller web portal + gateway stopped collecting it. The value
-- only ever lived inside catalog.products.attributes (JSONB), either at the top level or
-- under legalMetrology; drop both so nothing reads a stale policy.
--
-- Idempotent: the `?` guards keep it a no-op on rows that never carried the key.
-- Legacy gallery/product data is untouched.

update catalog.products
set attributes = (attributes - 'returnPolicy' - 'refundPolicy' - 'returnWindowDays' - 'refundWindowDays')
where attributes ?| array['returnPolicy', 'refundPolicy', 'returnWindowDays', 'refundWindowDays'];

update catalog.products
set attributes = jsonb_set(
      attributes,
      '{legalMetrology}',
      (attributes -> 'legalMetrology') - 'returnPolicy' - 'refundPolicy' - 'returnWindowDays' - 'refundWindowDays'
    )
where attributes -> 'legalMetrology' ?| array['returnPolicy', 'refundPolicy', 'returnWindowDays', 'refundWindowDays'];
