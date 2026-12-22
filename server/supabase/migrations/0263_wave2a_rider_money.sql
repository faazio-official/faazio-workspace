-- 0263_wave2a_rider_money.sql
-- Wave 2A rider money: COD cash cap + in-flight reservation, deposit/handover ledger,
-- payout voiding on Wave 1 COD_REVERSAL, incentives-to-payout link, and manual payout batches.
-- Idempotent: every statement is safe to re-run.

-- COD cash cap: global default ₹3,000, nullable per-zone override (NULL inherits global).
alter table delivery.payout_settings
  add column if not exists max_cod_cash_paisa bigint not null default 300000;

do $$ begin
  alter table delivery.payout_settings
    add constraint payout_settings_max_cod_cash_nonneg check (max_cod_cash_paisa >= 0);
exception when duplicate_object then null; end $$;

alter table delivery.zones
  add column if not exists max_cod_cash_paisa bigint;

do $$ begin
  alter table delivery.zones
    add constraint zones_max_cod_cash_nonneg check (max_cod_cash_paisa is null or max_cod_cash_paisa >= 0);
exception when duplicate_object then null; end $$;

-- Track the highest cap-warning level already pushed (0, 80, 100) so warnings are never spammed.
alter table delivery.delivery_boys
  add column if not exists cod_cap_notified_level smallint not null default 0;

-- Payout void marker for Wave 1 delivered-COD reversals. Original rows are preserved for audit.
do $$ begin
  alter type delivery.delivery_payout_status add value if not exists 'VOIDED';
exception when duplicate_object then null; end $$;

alter table delivery.delivery_payouts
  add column if not exists voided_at timestamptz,
  add column if not exists void_reason text,
  add column if not exists reversal_order_id text,
  add column if not exists payout_batch_id text;

create index if not exists delivery_payouts_batch_idx
  on delivery.delivery_payouts (payout_batch_id) where payout_batch_id is not null;

-- Link accrued rider incentives to the payout batch that paid them.
alter table delivery.rider_incentives
  add column if not exists payout_batch_id text;

create index if not exists rider_incentives_rider_status_idx
  on delivery.rider_incentives (rider_id, status, period_start);

-- Rider COD deposits / cash-head handovers. Private R2 key only; signed URL on read.
create table if not exists delivery.cod_deposits (
  deposit_id      text primary key,
  rider_id        text not null references delivery.delivery_boys(rider_id) on delete cascade,
  district_code   text not null default '',
  zone_id         text,
  amount_paisa    bigint not null check (amount_paisa > 0),
  method          text not null check (method in ('UPI', 'CASH_HEAD')),
  utr_ref         text,
  proof_media_key text,
  status          text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'REJECTED')),
  submitted_at    timestamptz not null default now(),
  reviewed_by     text,
  reviewed_at     timestamptz,
  review_note     text,
  cash_head_id    text,
  check (method <> 'UPI' or (utr_ref is not null and utr_ref <> '')),
  check (status = 'PENDING' or (reviewed_by is not null and reviewed_at is not null))
);

create unique index if not exists cod_deposits_utr_uniq
  on delivery.cod_deposits (utr_ref) where utr_ref is not null;
create index if not exists cod_deposits_rider_idx
  on delivery.cod_deposits (rider_id, submitted_at desc);
create index if not exists cod_deposits_status_idx
  on delivery.cod_deposits (status, submitted_at desc);

-- Immutable maker-checker audit trail for deposit review.
create table if not exists delivery.cod_deposit_events (
  event_id   bigserial primary key,
  deposit_id text not null references delivery.cod_deposits(deposit_id) on delete cascade,
  event      text not null check (event in ('SUBMITTED', 'APPROVED', 'REJECTED')),
  actor_id   text not null default '',
  note       text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists cod_deposit_events_deposit_idx
  on delivery.cod_deposit_events (deposit_id, created_at);

-- Manual weekly payout batches (IST week). Once PAID the row is immutable.
create table if not exists delivery.payout_batches (
  batch_id                 text primary key,
  rider_id                 text not null references delivery.delivery_boys(rider_id) on delete cascade,
  district_code            text not null default '',
  period_start             date not null,
  period_end               date not null,
  status                   text not null default 'DRAFT'
                             check (status in ('DRAFT', 'PROCESSING', 'PAID', 'ON_HOLD', 'FAILED')),
  gross_earnings_paisa     bigint not null default 0 check (gross_earnings_paisa >= 0),
  bonus_paisa              bigint not null default 0 check (bonus_paisa >= 0),
  held_cod_deducted_paisa  bigint not null default 0 check (held_cod_deducted_paisa >= 0),
  net_payable_paisa        bigint not null default 0 check (net_payable_paisa >= 0),
  carry_forward_debt_paisa bigint not null default 0 check (carry_forward_debt_paisa >= 0),
  utr_ref                  text,
  paid_by                  text,
  paid_at                  timestamptz,
  note                     text not null default '',
  created_by               text not null default '',
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  unique (rider_id, period_start),
  check (period_end >= period_start),
  check (status <> 'PAID' or (utr_ref is not null and utr_ref <> '' and paid_by is not null and paid_at is not null))
);

create unique index if not exists payout_batches_utr_uniq
  on delivery.payout_batches (utr_ref) where utr_ref is not null;
create index if not exists payout_batches_rider_idx
  on delivery.payout_batches (rider_id, period_start desc);
