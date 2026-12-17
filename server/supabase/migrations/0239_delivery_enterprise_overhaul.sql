-- 0239 — Delivery partner enterprise overhaul: rider payment QR, health score, blocks,
-- incentive eligibility, daily rejection counter, referrals, zone head and blackmark ledger.
-- Why: delivery operations needs durable, auditable controls instead of client-side flags. Every
-- rule below is data-driven and additive; 0001-0238 are untouched and Existing riders keep neutral
-- defaults (health 100, no block, no restriction, no referral code until generated).

alter table delivery.delivery_boys
  add column if not exists upi_qr_url text not null default '',
  add column if not exists upi_qr_asset_id text not null default '',
  add column if not exists health_score int not null default 100,
  add column if not exists order_blocked_until timestamptz,
  add column if not exists incentive_restricted_until timestamptz,
  add column if not exists daily_reject_count int not null default 0,
  add column if not exists daily_reject_date date,
  add column if not exists referral_code text,
  add column if not exists referred_by_rider_id text references delivery.delivery_boys(rider_id) on delete set null,
  add column if not exists zone_head_id text references delivery.delivery_boys(rider_id) on delete set null;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'delivery_boys_health_score_range') then
    alter table delivery.delivery_boys
      add constraint delivery_boys_health_score_range check (health_score between 0 and 100);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'delivery_boys_daily_reject_count_nonneg') then
    alter table delivery.delivery_boys
      add constraint delivery_boys_daily_reject_count_nonneg check (daily_reject_count >= 0);
  end if;
end $$;

create unique index if not exists delivery_boys_referral_code_uidx
  on delivery.delivery_boys (referral_code)
  where referral_code is not null;

create index if not exists delivery_boys_zone_head_idx
  on delivery.delivery_boys (zone_head_id)
  where zone_head_id is not null;

create index if not exists delivery_boys_order_blocked_idx
  on delivery.delivery_boys (order_blocked_until)
  where order_blocked_until is not null;

create index if not exists delivery_boys_incentive_restricted_idx
  on delivery.delivery_boys (incentive_restricted_until)
  where incentive_restricted_until is not null;

-- Injectable audit trail for every rider behaviour event. reason drives the default health penalty
-- and the 24h block rule (FACE_MISMATCH or severe penalty -> order_blocked_until = now() + 24h).
create table if not exists delivery.rider_blackmarks (
  blackmark_id text primary key,
  rider_id text not null references delivery.delivery_boys(rider_id) on delete cascade,
  order_id text,
  reason text not null check (reason in ('DELAY', 'FACE_MISMATCH', 'OVERRIDE_ABUSE', 'ADMIN')),
  note text not null default '',
  health_delta int not null default 0,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by text not null default '',
  revoke_note text not null default ''
);

create index if not exists rider_blackmarks_rider_idx
  on delivery.rider_blackmarks (rider_id, created_at desc);

create index if not exists rider_blackmarks_active_idx
  on delivery.rider_blackmarks (rider_id)
  where revoked_at is null;

-- Admin-configured incentive slabs. No slab is hardcoded in the app or gateway; the pocket screen
-- renders only active rows valid for the current period. metric counts qualifying events in the
-- rule's window (DAILY_ORDERS / WEEKLY_ORDERS / REFERRALS).
create table if not exists delivery.incentive_rules (
  rule_id text primary key,
  title text not null,
  metric text not null check (metric in ('DAILY_ORDERS', 'WEEKLY_ORDERS', 'REFERRALS')),
  threshold int not null check (threshold > 0),
  bonus_paisa int not null check (bonus_paisa > 0),
  active boolean not null default true,
  valid_from timestamptz not null default now(),
  valid_to timestamptz,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists incentive_rules_active_idx
  on delivery.incentive_rules (active, valid_from);

-- Accrued incentive ledger, one row per rider/rule/period. Unique key makes accrual idempotent on
-- retries and concurrent order completions.
create table if not exists delivery.rider_incentives (
  incentive_id text primary key,
  rider_id text not null references delivery.delivery_boys(rider_id) on delete cascade,
  rule_id text not null references delivery.incentive_rules(rule_id) on delete restrict,
  period_start timestamptz not null,
  period_end timestamptz not null,
  amount_paisa int not null check (amount_paisa > 0),
  status text not null default 'ACCRUED' check (status in ('ACCRUED', 'PAID', 'CANCELLED')),
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  unique (rider_id, rule_id, period_start)
);

create index if not exists rider_incentives_rider_idx
  on delivery.rider_incentives (rider_id, created_at desc);

-- Referral relationship. One referred rider has one referral row; the referral code is the code
-- stored on the referrer at apply time.
create table if not exists delivery.rider_referrals (
  referral_id text primary key,
  referrer_rider_id text not null references delivery.delivery_boys(rider_id) on delete cascade,
  referred_rider_id text not null unique references delivery.delivery_boys(rider_id) on delete cascade,
  code text not null,
  status text not null default 'PENDING' check (status in ('PENDING', 'QUALIFIED', 'REWARDED')),
  qualified_at timestamptz,
  reward_paisa int not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists rider_referrals_referrer_idx
  on delivery.rider_referrals (referrer_rider_id, created_at desc);

-- Audit log for every health-score delta (blackmark, revocation, admin adjustment, completion bonus).
create table if not exists delivery.rider_health_events (
  event_id text primary key,
  rider_id text not null references delivery.delivery_boys(rider_id) on delete cascade,
  delta int not null,
  reason text not null,
  ref_id text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists rider_health_events_rider_idx
  on delivery.rider_health_events (rider_id, created_at desc);

comment on column delivery.delivery_boys.upi_qr_url is
  'Rider-uploaded UPI QR image URL shown at the door; empty when not uploaded.';
comment on column delivery.delivery_boys.health_score is
  'Reliability score 0-100; blackmarks deduct and revocations restore.';
comment on column delivery.delivery_boys.order_blocked_until is
  'When in the future the rider cannot accept offers; set +24h on face mismatch / severe penalty.';
comment on column delivery.delivery_boys.incentive_restricted_until is
  'When in the future the Incentive UI is hidden and incentive accrual pauses.';
comment on column delivery.delivery_boys.daily_reject_count is
  'Rejections on daily_reject_date (Asia/Kolkata day); resets on a new day.';

do $$ begin
  if not exists (select 1 from pg_indexes where schemaname='delivery' and indexname='rider_blackmarks_reason_idx') then
    create index rider_blackmarks_reason_idx on delivery.rider_blackmarks (reason, created_at desc);
  end if;
end $$;
