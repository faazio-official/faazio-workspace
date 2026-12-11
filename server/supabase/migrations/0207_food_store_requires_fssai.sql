-- 0207_food_store_requires_fssai.sql — a FOOD shop may only be live while it carries a valid
-- 14-digit FSSAI number. Sellers already refuse to send a licence number without its certificate
-- (sellers.createApplication / directory.CreateStore / UpdateStore pair the three fields), and the
-- compliance adapter records a missing number as PENDING, but nothing stopped a Food shop from being
-- published without one and staying live — which is how an empty licence reaches the Super Admin
-- review page months later. This makes the database the authority for "live needs a licence", so
-- every write path (portal add/edit, seller app, landing page, admin approve) is covered at once, and
-- backfills the rows published before it existed.
--
-- Authority: plan make-fssai-mandatory-and-unhide-it (same shape as 0201).
--
-- coalesce: every write path stores an absent number as NULL (nullif($n,'') in the inserts), and a
-- NULL operand would make the comparison NULL, which a CHECK treats as satisfied. The licence must
-- be read as "missing" in both the backfill and the constraint.

update directory.stores
   set is_live = false
 where app = 'FOOD'::app_brand
   and is_live
   and coalesce(fssai_number, '') !~ '^[0-9]{14}$';

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conrelid = 'directory.stores'::regclass
       and conname = 'stores_live_food_requires_fssai'
  ) then
    alter table directory.stores
      add constraint stores_live_food_requires_fssai
      check (
        not (
          is_live
          and app = 'FOOD'::app_brand
          and coalesce(fssai_number, '') !~ '^[0-9]{14}$'
        )
      );
  end if;
end $$;
