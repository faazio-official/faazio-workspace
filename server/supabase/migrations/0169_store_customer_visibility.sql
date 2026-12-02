-- 0169_store_customer_visibility.sql — Super Admin controls customer-facing store identity/address.
-- Customer store names default to visible to preserve current presentation; addresses default visible
-- only to authenticated customer detail reads, which remain subject to the existing PII boundary.

alter table directory.stores
  add column if not exists show_seller_name boolean not null default true,
  add column if not exists show_address boolean not null default true;

comment on column directory.stores.show_seller_name is
  'Super Admin setting: when false, customer directory projections use the generic Faazio store label.';
comment on column directory.stores.show_address is
  'Super Admin setting: when false, registered address is omitted even from authenticated customer detail reads.';
