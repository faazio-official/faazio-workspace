-- 0272_incentives_parity.sql
-- Extends the Wave 2B incentive rules into the full rider incentive engine without duplicating
-- existing tables. Additive only: existing columns/rows keep working as DAILY_ORDERS /
-- WEEKLY_ORDERS / REFERRALS flat slabs.

-- Widen the metric vocabulary (superset of the 0239 check).
alter table delivery.incentive_rules drop constraint if exists incentive_rules_metric_check;
alter table delivery.incentive_rules
  add constraint incentive_rules_metric_check check (metric in (
    'DAILY_ORDERS', 'WEEKLY_ORDERS', 'REFERRALS',
    'TOUCHPOINTS', 'PEAK_ORDERS', 'LOGIN_HOURS', 'WEEKEND_PEAK_ORDERS'
  ));

alter table delivery.incentive_rules
  add column if not exists scheme_type text not null default 'DAILY_MILESTONE',
  add column if not exists vertical text not null default 'ALL',
  add column if not exists district_id text not null default '',
  add column if not exists payout_mode text not null default 'FLAT' check (payout_mode in ('FLAT', 'MULTIPLIER')),
  add column if not exists multiplier_bp int not null default 0 check (multiplier_bp >= 0),
  add column if not exists status text not null default 'PUBLISHED' check (status in ('DRAFT', 'PUBLISHED', 'PAUSED', 'ARCHIVED')),
  add column if not exists version int not null default 1 check (version > 0),
  add column if not exists parent_rule_id text,
  add column if not exists cohort text not null default 'ALL' check (cohort in ('ALL', 'NEW_JOINER', 'EXPERIENCED')),
  add column if not exists cohort_max_days int not null default 0 check (cohort_max_days >= 0),
  add column if not exists stackable boolean not null default false,
  add column if not exists stack_group text not null default '',
  add column if not exists max_stack_per_day int not null default 1 check (max_stack_per_day >= 1),
  add column if not exists budget_cap_paisa bigint not null default 0 check (budget_cap_paisa >= 0),
  add column if not exists per_rider_cap_paisa bigint not null default 0 check (per_rider_cap_paisa >= 0),
  add column if not exists min_rating numeric(3,2) check (min_rating is null or (min_rating >= 0 and min_rating <= 5)),
  add column if not exists max_denials int check (max_denials is null or max_denials >= 0),
  add column if not exists max_cancellations int check (max_cancellations is null or max_cancellations >= 0),
  add column if not exists denial_penalty_waived boolean not null default false,
  add column if not exists weather_linked boolean not null default false,
  add column if not exists window_kind text not null default 'DAILY' check (window_kind in ('DAILY', 'WEEKDAY', 'WEEKEND', 'WEEKLY', 'TIMEBOX', 'EVENT')),
  add column if not exists excluded_order_reason_default text not null default 'NOT_QUALIFYING',
  add column if not exists published_at timestamptz,
  add column if not exists paused_at timestamptz,
  add column if not exists pause_reason text not null default '';

update delivery.incentive_rules
   set scheme_type = 'DAILY_MILESTONE'
 where scheme_type = 'DAILY_ORDERS';

alter table delivery.incentive_rules
  alter column scheme_type set default 'DAILY_MILESTONE';

alter table delivery.incentive_rules
  drop constraint if exists incentive_rules_scheme_type_check;
alter table delivery.incentive_rules
  add constraint incentive_rules_scheme_type_check check (scheme_type in (
    'BASE_DISTANCE_WEIGHT', 'DAILY_MILESTONE', 'WEEKLY_LOYALTY', 'MIN_GUARANTEE',
    'SURGE_MAX', 'WEATHER', 'QUALITY_GATE', 'JOINING_REFERRAL', 'TIP_PASSTHROUGH'
  ));

create index if not exists incentive_rules_status_idx on delivery.incentive_rules (status, active, valid_from);
create index if not exists incentive_rules_zone_status_idx on delivery.incentive_rules (zone_id, status);

-- Progressive slabs for a rule (e.g. 12 orders -> Rs150, 18 -> Rs220). The legacy single
-- threshold/bonus columns remain as the first slab for old clients.
create table if not exists delivery.incentive_slabs (
  slab_id text primary key,
  rule_id text not null references delivery.incentive_rules(rule_id) on delete cascade,
  position int not null check (position >= 0),
  threshold int not null check (threshold > 0),
  bonus_paisa int not null check (bonus_paisa >= 0),
  extra_per_order_paisa int not null default 0 check (extra_per_order_paisa >= 0),
  unique (rule_id, position)
);

-- Immutable published snapshots. Mid-day edits create a new version row; in-flight rider windows
-- keep pointing at the version they started with.
create table if not exists delivery.incentive_rule_versions (
  rule_id text not null references delivery.incentive_rules(rule_id) on delete cascade,
  version int not null check (version > 0),
  snapshot jsonb not null,
  published_by text not null default '',
  published_at timestamptz not null default now(),
  primary key (rule_id, version)
);

-- Per-day budget usage and auto-pause state (zone or global caps).
create table if not exists delivery.incentive_budget_usage (
  rule_id text not null references delivery.incentive_rules(rule_id) on delete cascade,
  usage_date date not null,
  zone_id text not null default '',
  spent_paisa bigint not null default 0 check (spent_paisa >= 0),
  auto_paused boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (rule_id, usage_date, zone_id)
);

-- Order-level qualification audit: powers the rider breakdown sheet (qualifying vs excluded IDs
-- with exact reason) and the admin dispute ledger.
create table if not exists delivery.rider_incentive_orders (
  rule_id text not null references delivery.incentive_rules(rule_id) on delete cascade,
  rider_id text not null references delivery.delivery_boys(rider_id) on delete cascade,
  order_id text not null,
  rule_version int not null default 1,
  period_start timestamptz not null,
  qualifying boolean not null,
  exclusion_reason text not null default '',
  earned_paisa int not null default 0 check (earned_paisa >= 0),
  created_at timestamptz not null default now(),
  primary key (rule_id, rider_id, order_id, period_start)
);

create index if not exists rider_incentive_orders_period_idx
  on delivery.rider_incentive_orders (rider_id, period_start desc);

-- Manual adjustments with mandatory reason + RBAC actor, posted into the payout ledger.
create table if not exists delivery.incentive_adjustments (
  adjustment_id text primary key,
  rider_id text not null references delivery.delivery_boys(rider_id) on delete cascade,
  rule_id text references delivery.incentive_rules(rule_id) on delete set null,
  amount_paisa int not null check (amount_paisa <> 0),
  reason text not null check (length(btrim(reason)) > 0),
  actor_id text not null default '',
  payout_batch_id text,
  created_at timestamptz not null default now()
);

create index if not exists incentive_adjustments_rider_idx
  on delivery.incentive_adjustments (rider_id, created_at desc);

-- Customer tips remain 100% pass-through and are never folded into platform incentive totals.
-- The existing tips ledger stays the source of truth; this view gives the rider app a single
-- read-only split for display.
create or replace view delivery.rider_reward_summary as
  select b.rider_id,
         coalesce((select sum(i.amount_paisa) from delivery.rider_incentives i
                    where i.rider_id=b.rider_id and i.status <> 'CANCELLED'), 0)::bigint as incentives_total_paisa,
         coalesce((select sum(a.amount_paisa) from delivery.incentive_adjustments a
                    where a.rider_id=b.rider_id), 0)::bigint as adjustments_total_paisa
    from delivery.delivery_boys b;
