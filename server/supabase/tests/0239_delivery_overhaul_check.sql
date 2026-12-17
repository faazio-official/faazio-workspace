-- 0239 delivery enterprise overhaul — schema & constraint smoke check.
-- Run with: server/supabase/apply-migration.sh server/supabase/tests/0239_delivery_overhaul_check.sql
-- Runs inside BEGIN ... ROLLBACK so the database is left untouched whether it passes or fails.
-- Asserts: column existence & defaults, idempotent DDL re-run, check/unique constraints reject bad
-- values, and tax.order_pricing_settings keeps its factory defaults.

begin;

-- --------------------------------------------------------------------------- seeded fixtures
insert into delivery.delivery_boys
  (rider_id, user_id, phone, full_name, state_code, hub_zone, city, pincode,
   vehicle_type, max_capacity, status, is_available, current_load)
values
  ('smoke-referrer', 'u-smoke-1', '+919000000001', 'Smoke Referrer', 'KA', 'HUB', 'Bengaluru', '560001', 'TWO_WHEELER', 2, 'ACTIVE', false, 0),
  ('smoke-referred', 'u-smoke-2', '+919000000002', 'Smoke Referred', 'KA', 'HUB', 'Bengaluru', '560001', 'TWO_WHEELER', 2, 'ACTIVE', false, 0);

-- --------------------------------------------------------------------------- 1. columns & defaults
do $$
declare
  missing text;
begin
  select string_agg(c.col, ', ') into missing
  from (values
    ('upi_qr_url'), ('upi_qr_asset_id'), ('health_score'), ('order_blocked_until'),
    ('incentive_restricted_until'), ('daily_reject_count'), ('daily_reject_date'),
    ('referral_code'), ('referred_by_rider_id'), ('zone_head_id')
  ) as c(col)
  where not exists (
    select 1 from information_schema.columns
     where table_schema = 'delivery' and table_name = 'delivery_boys' and column_name = c.col
  );
  if missing is not null then
    raise exception 'missing delivery.delivery_boys columns: %', missing;
  end if;

  if (select health_score from delivery.delivery_boys where rider_id = 'smoke-referrer') <> 100 then
    raise exception 'default health_score is not 100';
  end if;
  if (select upi_qr_url from delivery.delivery_boys where rider_id = 'smoke-referrer') <> '' then
    raise exception 'default upi_qr_url is not empty string';
  end if;
  if (select daily_reject_count from delivery.delivery_boys where rider_id = 'smoke-referrer') <> 0 then
    raise exception 'default daily_reject_count is not 0';
  end if;
  if (select referral_code from delivery.delivery_boys where rider_id = 'smoke-referrer') is not null then
    raise exception 'default referral_code should be null';
  end if;
end $$;

-- --------------------------------------------------------------------------- 2. tables & indexes exist
do $$
declare
  missing text;
begin
  select string_agg(t.tbl, ', ') into missing
  from (values
    ('rider_blackmarks'), ('incentive_rules'), ('rider_incentives'),
    ('rider_referrals'), ('rider_health_events')
  ) as t(tbl)
  where not exists (
    select 1 from information_schema.tables
     where table_schema = 'delivery' and table_name = t.tbl
  );
  if missing is not null then
    raise exception 'missing delivery tables: %', missing;
  end if;

  select string_agg(i.idx, ', ') into missing
  from (values
    ('delivery_boys_referral_code_uidx'), ('delivery_boys_zone_head_idx'),
    ('delivery_boys_order_blocked_idx'), ('delivery_boys_incentive_restricted_idx'),
    ('rider_blackmarks_rider_idx'), ('rider_blackmarks_active_idx'),
    ('rider_blackmarks_reason_idx'), ('incentive_rules_active_idx'),
    ('rider_incentives_rider_idx'), ('rider_referrals_referrer_idx'),
    ('rider_health_events_rider_idx')
  ) as i(idx)
  where not exists (
    select 1 from pg_indexes where schemaname = 'delivery' and indexname = i.idx
  );
  if missing is not null then
    raise exception 'missing delivery indexes: %', missing;
  end if;

  -- Existing tables 0239 depends on keep their shape.
  if not exists (select 1 from information_schema.tables where table_schema = 'delivery' and table_name = 'payout_settings')
     or not exists (select 1 from information_schema.tables where table_schema = 'delivery' and table_name = 'rider_slot_bookings')
     or not exists (select 1 from information_schema.tables where table_schema = 'checkout' and table_name = 'orders')
     or not exists (select 1 from information_schema.tables where table_schema = 'tax' and table_name = 'order_pricing_settings') then
    raise exception 'a base table 0239 builds on is missing';
  end if;
end $$;

-- --------------------------------------------------------------------------- 3. idempotent DDL re-run
-- The exact guarded DDL from 0239 repeated once inside the transaction: it must be a no-op.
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
    alter table delivery.delivery_boys add constraint delivery_boys_health_score_range check (health_score between 0 and 100);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'delivery_boys_daily_reject_count_nonneg') then
    alter table delivery.delivery_boys add constraint delivery_boys_daily_reject_count_nonneg check (daily_reject_count >= 0);
  end if;
end $$;

create unique index if not exists delivery_boys_referral_code_uidx
  on delivery.delivery_boys (referral_code) where referral_code is not null;
create index if not exists delivery_boys_zone_head_idx
  on delivery.delivery_boys (zone_head_id) where zone_head_id is not null;
create index if not exists delivery_boys_order_blocked_idx
  on delivery.delivery_boys (order_blocked_until) where order_blocked_until is not null;
create index if not exists delivery_boys_incentive_restricted_idx
  on delivery.delivery_boys (incentive_restricted_until) where incentive_restricted_until is not null;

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
create table if not exists delivery.rider_health_events (
  event_id text primary key,
  rider_id text not null references delivery.delivery_boys(rider_id) on delete cascade,
  delta int not null,
  reason text not null,
  ref_id text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists rider_blackmarks_rider_idx on delivery.rider_blackmarks (rider_id, created_at desc);
create index if not exists rider_blackmarks_active_idx on delivery.rider_blackmarks (rider_id) where revoked_at is null;
create index if not exists incentive_rules_active_idx on delivery.incentive_rules (active, valid_from);
create index if not exists rider_incentives_rider_idx on delivery.rider_incentives (rider_id, created_at desc);
create index if not exists rider_referrals_referrer_idx on delivery.rider_referrals (referrer_rider_id, created_at desc);
create index if not exists rider_health_events_rider_idx on delivery.rider_health_events (rider_id, created_at desc);
create index if not exists rider_blackmarks_reason_idx on delivery.rider_blackmarks (reason, created_at desc);

-- --------------------------------------------------------------------------- 4. negative constraints
-- health_score bounds: 101 and -1 must fail.
do $$ begin
  begin
    insert into delivery.delivery_boys
      (rider_id, user_id, phone, full_name, state_code, hub_zone, city, pincode,
       vehicle_type, max_capacity, status, is_available, current_load, health_score)
    values ('smoke-bad-hi', 'u-x1', '+919000000011', 'Bad', 'KA', 'HUB', 'Bengaluru', '560001', 'TWO_WHEELER', 2, 'ACTIVE', false, 0, 101);
    raise exception 'health_score = 101 was accepted';
  exception when check_violation then null;
  end;
  begin
    insert into delivery.delivery_boys
      (rider_id, user_id, phone, full_name, state_code, hub_zone, city, pincode,
       vehicle_type, max_capacity, status, is_available, current_load, health_score)
    values ('smoke-bad-lo', 'u-x2', '+919000000012', 'Bad', 'KA', 'HUB', 'Bengaluru', '560001', 'TWO_WHEELER', 2, 'ACTIVE', false, 0, -1);
    raise exception 'health_score = -1 was accepted';
  exception when check_violation then null;
  end;
  begin
    update delivery.delivery_boys set daily_reject_count = -1 where rider_id = 'smoke-referrer';
    raise exception 'daily_reject_count = -1 was accepted';
  exception when check_violation then null;
  end;
end $$;

-- delivery.delivery_boys.rating bounds (0042): 6 and -1 must fail, 0 is the valid default.
do $$ begin
  begin
    update delivery.delivery_boys set rating = 6 where rider_id = 'smoke-referrer';
    raise exception 'rating = 6 was accepted';
  exception when check_violation then null;
  end;
  begin
    update delivery.delivery_boys set rating = -1 where rider_id = 'smoke-referrer';
    raise exception 'rating = -1 was accepted';
  exception when check_violation then null;
  end;
  if (select rating from delivery.delivery_boys where rider_id = 'smoke-referrer') <> 0 then
    raise exception 'default rating is not 0';
  end if;
end $$;

-- blackmark reason must be one of the four allowed labels.
do $$ begin
  begin
    insert into delivery.rider_blackmarks (blackmark_id, rider_id, reason)
    values ('smoke-bm-bad', 'smoke-referrer', 'NOT_A_REASON');
    raise exception 'invalid blackmark reason was accepted';
  exception when check_violation then null;
  end;
  -- a valid blackmark inserts, and a duplicate blackmark_id fails the primary key.
  insert into delivery.rider_blackmarks (blackmark_id, rider_id, reason, health_delta)
  values ('smoke-bm-ok', 'smoke-referrer', 'FACE_MISMATCH', 25);
  begin
    insert into delivery.rider_blackmarks (blackmark_id, rider_id, reason)
    values ('smoke-bm-ok', 'smoke-referrer', 'DELAY');
    raise exception 'duplicate blackmark_id was accepted';
  exception when unique_violation then null;
  end;
end $$;

-- incentive_rules: threshold <= 0, bonus_paisa <= 0 and unknown metric must fail.
do $$ begin
  begin
    insert into delivery.incentive_rules (rule_id, title, metric, threshold, bonus_paisa)
    values ('smoke-rule-bad1', 'Bad', 'DAILY_ORDERS', 0, 100);
    raise exception 'threshold = 0 was accepted';
  exception when check_violation then null;
  end;
  begin
    insert into delivery.incentive_rules (rule_id, title, metric, threshold, bonus_paisa)
    values ('smoke-rule-bad2', 'Bad', 'DAILY_ORDERS', 5, 0);
    raise exception 'bonus_paisa = 0 was accepted';
  exception when check_violation then null;
  end;
  begin
    insert into delivery.incentive_rules (rule_id, title, metric, threshold, bonus_paisa)
    values ('smoke-rule-bad3', 'Bad', 'MONTHLY_ORDERS', 5, 100);
    raise exception 'unknown incentive metric was accepted';
  exception when check_violation then null;
  end;
  insert into delivery.incentive_rules (rule_id, title, metric, threshold, bonus_paisa)
  values ('smoke-rule-ok', 'Smoke rule', 'DAILY_ORDERS', 10, 5000);
end $$;

-- rider_incentives: unique (rider_id, rule_id, period_start) blocks double accrual.
do $$ begin
  insert into delivery.rider_incentives
    (incentive_id, rider_id, rule_id, period_start, period_end, amount_paisa)
  values ('smoke-inc-1', 'smoke-referrer', 'smoke-rule-ok', '2026-12-17T00:00:00+05:30', '2026-12-18T00:00:00+05:30', 5000);
  begin
    insert into delivery.rider_incentives
      (incentive_id, rider_id, rule_id, period_start, period_end, amount_paisa)
    values ('smoke-inc-2', 'smoke-referrer', 'smoke-rule-ok', '2026-12-17T00:00:00+05:30', '2026-12-18T00:00:00+05:30', 5000);
    raise exception 'duplicate rider incentive accrual was accepted';
  exception when unique_violation then null;
  end;
  begin
    insert into delivery.rider_incentives
      (incentive_id, rider_id, rule_id, period_start, period_end, amount_paisa)
    values ('smoke-inc-3', 'smoke-referrer', 'smoke-rule-ok', '2026-12-18T00:00:00+05:30', '2026-12-19T00:00:00+05:30', 5000);
    insert into delivery.rider_incentives
      (incentive_id, rider_id, rule_id, period_start, period_end, amount_paisa)
    values ('smoke-inc-4', 'smoke-referrer', 'smoke-rule-ok', '2026-12-18T00:00:00+05:30', '2026-12-19T00:00:00+05:30', 5000);
    raise exception 'duplicate rider/rule/period accrual was accepted';
  exception when unique_violation then null;
  end;
end $$;

-- rider_referrals: a referred rider can be referred only once.
do $$ begin
  insert into delivery.rider_referrals (referral_id, referrer_rider_id, referred_rider_id, code)
  values ('smoke-ref-1', 'smoke-referrer', 'smoke-referred', 'SMOKE1');
  begin
    insert into delivery.rider_referrals (referral_id, referrer_rider_id, referred_rider_id, code)
    values ('smoke-ref-2', 'smoke-referrer', 'smoke-referred', 'SMOKE1');
    raise exception 'duplicate referred_rider_id was accepted';
  exception when unique_violation then null;
  end;
  begin
    insert into delivery.rider_referrals (referral_id, referrer_rider_id, referred_rider_id, code)
    values ('smoke-ref-3', 'smoke-referrer', 'smoke-referred', 'SMOKE1');
    raise exception 'duplicate referred_rider_id (distinct referral_id) was accepted';
  exception when unique_violation then null;
  end;
end $$;

-- delivery_boys.referral_code: unique among non-null values, nulls allowed.
do $$ begin
  update delivery.delivery_boys set referral_code = 'SMOKECODE' where rider_id = 'smoke-referred';
  begin
    update delivery.delivery_boys set referral_code = 'SMOKECODE' where rider_id = 'smoke-referrer';
    raise exception 'duplicate referral_code was accepted';
  exception when unique_violation then null;
  end;
end $$;

-- --------------------------------------------------------------------------- 5. pricing defaults (0154)
-- The singleton row is admin-editable, so assert the column DEFAULTs (which fix what an inserted
-- row gets) and that the id=1 row exists; not the live mutable values.
do $$
declare
  expected text[][] := array[
    array['menu_markup_pct', '3.00'],
    array['delivery_charge_pct', '7.00'],
    array['pickup_charge_pct', '3.00'],
    array['rain_surge_paisa', '0'],
    array['festival_discount_pct', '0.00']
  ];
  i int;
  d text;
begin
  if not exists (select 1 from tax.order_pricing_settings where id = 1) then
    raise exception 'tax.order_pricing_settings id=1 row is missing';
  end if;
  for i in 1 .. array_length(expected, 1) loop
    select column_default into d
      from information_schema.columns
     where table_schema = 'tax' and table_name = 'order_pricing_settings' and column_name = expected[i][1];
    if d is null or replace(d, '''', '') not like '%' || expected[i][2] || '%' then
      raise exception 'tax.order_pricing_settings.% default drifted: % (want %)', expected[i][1], coalesce(d, '<none>'), expected[i][2];
    end if;
  end loop;
end $$;

-- --------------------------------------------------------------------------- 6. 0242 lunch-break + override penalty
do $$
declare
  n int;
  d text;
begin
  -- payout_settings columns exist with the expected defaults (13:00 IST lunch hour, −₹100 = 10000 paisa).
  select count(*) into n from information_schema.columns
   where table_schema = 'delivery' and table_name = 'payout_settings'
     and column_name in ('lunch_break_hour', 'override_penalty_paisa');
  if n <> 2 then
    raise exception 'delivery.payout_settings missing 0242 columns: found % of 2', n;
  end if;
  select column_default into d from information_schema.columns
   where table_schema = 'delivery' and table_name = 'payout_settings' and column_name = 'lunch_break_hour';
  if d not like '%13%' then
    raise exception 'payout_settings.lunch_break_hour default drifted: %', coalesce(d, '<none>');
  end if;
  select column_default into d from information_schema.columns
   where table_schema = 'delivery' and table_name = 'payout_settings' and column_name = 'override_penalty_paisa';
  if d not like '%10000%' then
    raise exception 'payout_settings.override_penalty_paisa default drifted: %', coalesce(d, '<none>');
  end if;

  -- rider_penalties exists and rejects zero / negative paisa.
  if to_regclass('delivery.rider_penalties') is null then
    raise exception 'delivery.rider_penalties table is missing';
  end if;
  begin
    insert into delivery.rider_penalties (penalty_id, rider_id, reason, paisa)
    values ('neg-zero-test', 'r-penalty-test', 'OVERRIDE_ABUSE', 0);
    raise exception 'rider_penalties accepted paisa = 0';
  exception when check_violation then null;
  end;
  begin
    insert into delivery.rider_penalties (penalty_id, rider_id, reason, paisa)
    values ('neg-paisa-test', 'r-penalty-test', 'OVERRIDE_ABUSE', -10000);
    raise exception 'rider_penalties accepted negative paisa';
  exception when check_violation then null;
  end;

  -- lunch_break_hour bound check (0..23).
  begin
    update delivery.payout_settings set lunch_break_hour = 24 where id = 1;
    raise exception 'payout_settings accepted lunch_break_hour = 24';
  exception when check_violation then null;
  end;
end $$;

-- --------------------------------------------------------------------------- 7. seeded incentive rules (0243)
do $$
declare
  n int;
begin
  select count(*) into n from delivery.incentive_rules where active and rule_id like 'rule-%';
  if n < 3 then
    raise exception 'seeded delivery.incentive_rules missing: found % active rule-%% rows, want >= 3', n;
  end if;
end $$;

rollback;
