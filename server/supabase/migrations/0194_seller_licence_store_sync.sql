-- 0194 — Licence documents live on the shop row, not only in KYC history.
--
-- Why: the seller app uploads one licence file per shop (FSSAI for FOOD, the shop-registration
-- certificate for MART, the drug licence for PHARMA) and the admin review card renders the file from
-- `directory.stores.*_cert_key` + `*_cert_asset_id` (0069, 0076). An initial submission writes those
-- columns, but an admin "request re-upload" fulfilment only wrote `sellers.kyc_documents` (0147), so
-- the card kept saying "No certificate file uploaded" forever. A drug licence had no document type at
-- all, so a PHARMA re-upload could only be asked for as SHOP_LICENSE.
--
-- This migration (a) adds the DRUG_LICENSE document class and (b) backfills the newest fulfilled
-- licence of each class onto the matching shop row where that shop has no cert asset id yet — the
-- repair for requests that were already fulfilled before the gateway started syncing.
--
-- Additive + re-runnable. The enum value is added before any statement that uses it (the Go migrator
-- runs each statement in its own implicit transaction).

-- ---------------------------------------------------------------- drug licence document class
do $$ begin
  alter type kyc_doc_type add value if not exists 'DRUG_LICENSE';
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------- FSSAI / shop-registration backfill
-- FOOD shops carry an FSSAI certificate; MART shops carry their registration certificate in the same
-- fssai_* pair (0068 stores that number in fssai_number). Only rows with no asset id are touched; an
-- existing certificate key is never replaced.
with newest as (
  select distinct on (k.seller_id, k.doc_type)
         k.seller_id,
         k.doc_type::text as doc_type,
         k.file_key,
         coalesce(k.asset_id, '') as asset_id
    from sellers.kyc_documents k
   where k.doc_type in ('FSSAI', 'SHOP_LICENSE')
   order by k.seller_id, k.doc_type, k.uploaded_at desc
)
update directory.stores st
   set fssai_cert_key      = case when coalesce(st.fssai_cert_key, '') = '' then n.file_key else st.fssai_cert_key end,
       fssai_cert_asset_id = nullif(n.asset_id, '')
  from newest n
 where n.seller_id = st.seller_id
   and coalesce(st.fssai_cert_asset_id, '') = ''
   and n.doc_type = case st.app when 'MART' then 'SHOP_LICENSE' else 'FSSAI' end
   and st.app in ('FOOD', 'MART')
   and n.asset_id <> '';

-- ---------------------------------------------------------------- drug licence backfill
with newest as (
  select distinct on (k.seller_id)
         k.seller_id,
         k.file_key,
         coalesce(k.asset_id, '') as asset_id
    from sellers.kyc_documents k
   where k.doc_type = 'DRUG_LICENSE'
   order by k.seller_id, k.uploaded_at desc
)
update directory.stores st
   set drug_license_cert_key      = case when coalesce(st.drug_license_cert_key, '') = '' then n.file_key else st.drug_license_cert_key end,
       drug_license_cert_asset_id = nullif(n.asset_id, '')
  from newest n
 where n.seller_id = st.seller_id
   and coalesce(st.drug_license_cert_asset_id, '') = ''
   and st.app = 'PHARMA'
   and n.asset_id <> '';
