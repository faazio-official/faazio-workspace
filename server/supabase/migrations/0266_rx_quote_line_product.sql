-- Wave 3 follow-up: optionally link a prescription quote line to a catalog product so
-- CreateOrderFromRx can reserve that SKU (FEFO) in the order transaction. Additive + idempotent.
alter table if exists pharma.quote_items
  add column if not exists product_id text not null default '';
