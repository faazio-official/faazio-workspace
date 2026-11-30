-- Faazio MVP — OTP verification recorded only when known; shop photos become requestable.
-- Authority: docs/architecture/db-schema.md §12, monolith-breakdown.md §1 (sellers row),
-- docs/user-interaction-workflow/seller/onboarding/seller-registration.md.
--
-- 1. sellers.sellers.otp_verified becomes tri-state (0063/0039 previously required a boolean):
--    true = phone verified, false = verification failed, null = not recorded. An app submission only
--    proves the request carried an OTP-signed token; it is no longer stamped as a verification, so
--    the flag starts null and an operator records a real verification out-of-band. Legacy rows that
--    were auto-stamped true are cleared to null — they recorded the same submission gate, not a
--    separate verification.
-- 2. 'SHOP_PHOTO' joins kyc_doc_type so a district admin can ask a seller to (re)upload shop-front
--    photos, alongside the licence re-uploads that reused an existing doc type.
-- 3. sellers.document_requests.store_id records which shop a SHOP_PHOTO request belongs to, so the
--    fulfilment appends the upload to that shop's directory.stores photo gallery.

alter table sellers.sellers alter column otp_verified drop not null;
alter table sellers.sellers alter column otp_verified drop default;

update sellers.sellers
   set otp_verified = null, otp_verified_at = null
 where otp_verified is true;

do $$ begin
  alter type kyc_doc_type add value if not exists 'SHOP_PHOTO';
exception when duplicate_object then null; end $$;

alter table sellers.document_requests
  add column if not exists store_id text;

create index if not exists seller_document_requests_store_idx
  on sellers.document_requests (store_id)
  where store_id is not null;

comment on column sellers.sellers.otp_verified is
  'Tri-state: true = phone verified, false = failed, null = not recorded (app submissions start null).';
comment on column sellers.document_requests.store_id is
  'Shop a SHOP_PHOTO request targets (directory.stores.id); null for KYC document requests.';
