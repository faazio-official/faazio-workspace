-- 0223_user_search_logs_and_referrals.sql
-- Why: the Super Admin User 360 page needs the customer's own search keywords by vertical, and the
-- referral programme ("Earn 50 Faazio Coins after your friend's first delivered order") needs a
-- durable ledger that survives app restarts and is credited exactly once.
--
-- Additive only. Idempotent. Never auto-run on Render.

create table if not exists analytics.user_search_logs (
  id            bigserial primary key,
  user_id       text not null,
  vertical      text not null check (vertical in ('ALL', 'MART', 'FOOD', 'PHARMA')),
  query_norm    text not null,
  district_code text not null default '',
  created_at    timestamptz not null default now()
);

create index if not exists user_search_logs_user_vertical_idx
  on analytics.user_search_logs (user_id, vertical, query_norm);

create index if not exists user_search_logs_created_idx
  on analytics.user_search_logs (created_at desc);

create table if not exists rewards.referrals (
  referral_id       text primary key,
  referrer_user_id  text not null,
  referee_user_id   text not null unique,
  referral_code     text not null,
  reward_coins      int4 not null default 50 check (reward_coins >= 0),
  status            text not null default 'PENDING'
                    check (status in ('PENDING', 'REWARDED', 'CANCELLED')),
  qualifying_order_id text,
  rewarded_at       timestamptz,
  created_at        timestamptz not null default now()
);

create index if not exists referrals_referrer_idx
  on rewards.referrals (referrer_user_id, created_at desc);
create index if not exists referrals_status_idx
  on rewards.referrals (status, created_at desc);

-- A user's own shareable code. Unique so a code resolves to exactly one customer, and nullable so
-- every existing customer keeps working until their first code is minted.
alter table rewards.balances
  add column if not exists referral_code text;

create unique index if not exists rewards_balances_referral_code_uniq
  on rewards.balances (referral_code) where referral_code is not null;

-- The referral credit is an ordinary ledger entry so the balance and the history stay one truth.
alter type reward_entry_type add value if not exists 'REFERRAL';

comment on table rewards.referrals is
  'Referral programme (0223). PENDING on signup, REWARDED when the referee''s first order is DELIVERED (50 coins to the referrer via rewards.ledger type REFERRAL).';
