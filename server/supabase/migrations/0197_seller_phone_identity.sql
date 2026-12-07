-- Faazio — one merchant, one active application: canonical owner phone + phone-based account claim.
-- Authority: docs/architecture/db-schema.md §12 (sellers), docs/architecture/monolith-breakdown.md §1.
--
-- A landing-page ("sell with us") submission is written with user_id NULL, so the only thing that can
-- join it to the customer app account later is the owner phone. That join needs one canonical form and
-- one row per number, which is what this migration establishes.

-- 1. Canonicalise the stored owner phone to +91XXXXXXXXXX so the landing page (toE164), the app
--    (Firebase E.164) and an operator-typed number all compare equal. A value that is not an Indian
--    mobile number keeps its digits only, so no data is silently dropped.
update sellers.sellers
   set phone = case
     when length(regexp_replace(phone, '\D', '', 'g')) = 10
       then '+91' || regexp_replace(phone, '\D', '', 'g')
     when length(regexp_replace(phone, '\D', '', 'g')) = 11
      and left(regexp_replace(phone, '\D', '', 'g'), 1) = '0'
       then '+91' || right(regexp_replace(phone, '\D', '', 'g'), 10)
     when length(regexp_replace(phone, '\D', '', 'g')) = 12
      and left(regexp_replace(phone, '\D', '', 'g'), 2) = '91'
       then '+' || regexp_replace(phone, '\D', '', 'g')
     when length(regexp_replace(phone, '\D', '', 'g')) = 13
      and left(regexp_replace(phone, '\D', '', 'g'), 3) = '091'
       then '+91' || right(regexp_replace(phone, '\D', '', 'g'), 10)
     else regexp_replace(phone, '\D', '', 'g')
   end
 where phone is not null
   and phone <> ''
   and regexp_replace(phone, '\D', '', 'g') <> '';

-- 2. Two live rows can now share a number: a merchant who applied twice from the landing page before
--    the duplicate guard existed. Keep the row that has advanced furthest through review and clear the
--    phone on the losers — the row, its shops, KYC rows and audit trail all stay, and the merchant is
--    reachable through the survivor.
with ranked as (
  select seller_id,
         row_number() over (
           partition by right(phone, 10)
           order by case status
                      when 'ACTIVE' then 0
                      when 'SUSPENDED' then 1
                      when 'PENDING_REVIEW' then 2
                      else 3
                    end,
                    updated_at desc nulls last,
                    created_at desc nulls last
         ) as rn
    from sellers.sellers
   where phone is not null
     and length(phone) >= 10
     and status not in ('REJECTED'::seller_status, 'PENDING_DELETION'::seller_status)
)
update sellers.sellers s
   set phone = null,
       updated_at = now()
  from ranked r
 where s.seller_id = r.seller_id
   and r.rn > 1;

-- 3. One active application per merchant phone. REJECTED is excluded so a rejected merchant can
--    resubmit (CreateExtended promotes their own rejected row), and PENDING_DELETION is excluded so a
--    drained row never blocks the same number from applying again.
--
--    The key is right(phone, 10), not regexp_replace(...): a function that is not IMMUTABLE cannot
--    appear in an index expression or predicate, and after step 1 every phone is either the canonical
--    +91XXXXXXXXXX or a digits-only value, so the trailing ten characters are the number.
create unique index if not exists sellers_phone_active_uniq
  on sellers.sellers (right(phone, 10))
  where phone is not null
    and length(phone) >= 10
    and status not in ('REJECTED'::seller_status, 'PENDING_DELETION'::seller_status);

comment on column sellers.sellers.phone is
  'Owner contact phone, canonical +91XXXXXXXXXX (0197). The merchant identity used to claim an application filed from the landing page; sellers_phone_active_uniq allows one active application per number.';
