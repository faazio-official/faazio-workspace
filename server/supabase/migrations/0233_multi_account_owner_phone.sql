-- 0233 — Many seller accounts per owner phone: one shop phone = one account.
-- Authority: docs/architecture/db-schema.md §12 (sellers), docs/user-interaction-workflow/seller/onboarding/seller-web-intake.md.
--
-- Why:
--   1. The merchant identity rule moves from "one owner phone = one account" (0197/0232) to "one shop
--      phone = one account; an owner phone may own many accounts". Each account keeps its own shop
--      phone (stores_phone_active_uniq, 0232 — kept) and its own contact email (the portal-login
--      identity, sellers_contact_email_lower_uniq), so each one is its own portal login and payout.
--   2. sellers_phone_active_uniq is the one-active-application-per-owner-phone index; it would refuse
--      the second account under the same owner number, so it is dropped. A plain (non-unique) index on
--      the same trailing-ten-digits expression replaces it, so the phone search and the duplicate
--      guard stay fast without forbidding the second account.
--   3. Re-runnable: the drop is guarded, the index uses if not exists, the comments are idempotent.

drop index if exists sellers.sellers_phone_active_uniq;

create index if not exists sellers_phone_digits_idx
  on sellers.sellers (right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10))
  where phone is not null
    and length(regexp_replace(coalesce(phone, ''), '\D', '', 'g')) >= 10;

comment on index sellers.sellers_phone_digits_idx is
  'Search/guard index on the trailing ten digits of the owner phone (0233). Not unique: an owner phone may own many seller accounts, each identified by its own shop phone (stores_phone_active_uniq).';

comment on column sellers.sellers.phone is
  'Owner contact phone, canonical +91XXXXXXXXXX (0197). The owner number may own many seller accounts since 0233; the shop phone (directory.stores.phone, stores_phone_active_uniq) is what identifies one account.';

comment on index directory.stores_phone_active_uniq is
  'One non-rejected shop per phone number, compared on the trailing ten digits (0232; unchanged by 0233). A shop phone identifies one account, so no two shops can claim it.';
