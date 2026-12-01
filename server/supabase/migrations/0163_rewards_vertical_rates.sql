-- Faazio — per-vertical FaazioCoin earn rates + redemption scope (superadmin-editable).
-- Authority: docs/architecture/db-schema.md §12.3, monolith-breakdown.md §1 (rewards context).
--
-- Previously one global coin_earn_rate applied to every order. Earn rates are now per app_brand
-- (MART / FOOD / PHARMA) so the program can pay e.g. Mart ₹100 = 1 coin, Food ₹100 = 2 coins,
-- Pharma ₹100 = 2 coins. coin_earn_rate stays as the legacy/fallback column (unknown app).
-- Coin redemption is scoped to one app_brand (default FOOD): checkout rejects coinsRedeemed > 0
-- on any other app. Both are edited from the superadmin console (PUT /rewards/rates).

alter table rewards.rates
  add column if not exists earn_mart_rate   smallint not null default 1000 check (earn_mart_rate   between 1 and 10000),
  add column if not exists earn_food_rate   smallint not null default 1000 check (earn_food_rate   between 1 and 10000),
  add column if not exists earn_pharma_rate smallint not null default 1000 check (earn_pharma_rate between 1 and 10000),
  add column if not exists redeem_app       app_brand not null default 'FOOD';

-- Backfill the default row to the launch program: Mart ₹100 = 1 coin, Food ₹100 = 2 coins,
-- Pharma ₹100 = 2 coins (rate = rupees per coin). Only when still at the seeded 1000 fallback,
-- so a superadmin's later edit is never overwritten on re-run.
update rewards.rates
   set earn_mart_rate   = 100,
       earn_food_rate   = 50,
       earn_pharma_rate = 50
 where rate_id = 'default'
   and earn_mart_rate = 1000 and earn_food_rate = 1000 and earn_pharma_rate = 1000;
