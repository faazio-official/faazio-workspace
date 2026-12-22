-- 0264 — Wave 2B: zone-scoped slot capacity + booking cancellation fields, zone-scoped
-- incentive rules, and face-verification replay hash + private selfie snapshot key.
-- Idempotent: safe to re-run on production.

-- Per-zone slot capacity override. NULL falls back to the global payout setting SlotCapacity.
alter table delivery.zones
  add column if not exists slot_capacity int;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'zones_slot_capacity_positive') then
    alter table delivery.zones
      add constraint zones_slot_capacity_positive
      check (slot_capacity is null or slot_capacity between 1 and 500);
  end if;
end $$;

-- Booking cancellation timestamp (status already allows CANCELLED since 0204).
alter table delivery.rider_slot_bookings
  add column if not exists cancelled_at timestamptz;

-- Zone-scoped booking capacity lookup (zone_id itself arrived in 0246).
create index if not exists rider_slot_bookings_zone_slot_idx
  on delivery.rider_slot_bookings (zone_id, slot_date, slot_hour) where status = 'BOOKED';

-- Zone-scoped incentive rules. A NULL zone_id is a global rule (fallback for every zone).
-- Precedence: for a given metric, active zone-specific rules for the rider's zone replace
-- global rules of that metric (they do not add to them), so one bonus per metric per period
-- is ever credited. Global rules remain the fallback when no zone rule exists.
alter table delivery.incentive_rules
  add column if not exists zone_id text;

create index if not exists incentive_rules_zone_idx
  on delivery.incentive_rules (zone_id) where zone_id is not null;

-- MK-06 light hardening: deterministic SHA-256 of the quantized embedding for replay rejection
-- and the private-bucket key of the captured selfie for admin spot review.
alter table delivery.face_verification_logs
  add column if not exists embedding_hash text not null default '',
  add column if not exists selfie_key text not null default '';

create index if not exists face_verification_logs_replay_idx
  on delivery.face_verification_logs (rider_id, embedding_hash, created_at desc)
  where embedding_hash <> '';

-- Allow the explicit REPLAY_REJECTED / SELFIE_INVALID audit outcomes.
do $$
declare
  c record;
begin
  for c in
    select conname
      from pg_constraint
     where conrelid = 'delivery.face_verification_logs'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%outcome%'
  loop
    execute format('alter table delivery.face_verification_logs drop constraint %I', c.conname);
  end loop;
  alter table delivery.face_verification_logs
    add constraint face_verification_logs_outcome_check check (outcome in (
      'PASS', 'RETRY_SOFT_FAIL', 'HARD_FAIL_PENALTY',
      'SPOOF_DETECTED', 'DEGENERATE_VECTOR', 'NONCE_INVALID', 'REPLAY_REJECTED'));
end $$;
