-- 0241 — Face KYC hardening: hashed-ID uniqueness, a permanent face anchor (pgvector),
-- drift-proof multi-pose templates, single-use challenge nonces, an immutable verification
-- audit trail and server-enforced between-order face checks.
--
-- Why: 0203 stores one static real[] embedding per rider with no SQL L2/pose separation, no
-- uniqueness over the licence / RC / bank account (a friend can re-register the same DL), no
-- anchor that an auto-refresh can never overwrite (template poisoning), no between-order
-- enforcement state and no audit trail. Everything below is additive and idempotent; 0001-0240
-- are untouched (0238 Google Routes/H3 and 0240 stay exactly as they are).
--
-- Never store a raw DL, RC or bank account number: the gateway writes SHA-256 hex of the
-- normalized (trimmed, uppercased, spaces stripped) value for uniqueness plus a masked tail
-- for display. Apply from a dev terminal via server/supabase/apply-migration.sh per
-- docs/RUNBOOKS/DATABASE_MIGRATIONS.md. Never auto-run on Render.

create extension if not exists vector;

alter table delivery.delivery_boys
  add column if not exists dl_number_hash                text,
  add column if not exists rc_number_hash                text,
  add column if not exists bank_account_hash             text,
  add column if not exists dl_number_masked              text not null default '',
  add column if not exists rc_number_masked              text not null default '',
  add column if not exists district_code                 text not null default '',
  -- Permanent enrolled baseline. Never overwritten by a verification auto-refresh: a slow drift
  -- of the secondary templates can therefore never poison the identity reference.
  add column if not exists face_embedding_anchor         vector(192),
  add column if not exists face_check_required           boolean not null default false,
  add column if not exists face_check_reason             text not null default '',
  add column if not exists face_check_due_at             timestamptz,
  add column if not exists orders_since_face_check       int not null default 0,
  add column if not exists next_face_check_after_orders  int not null default 3,
  add column if not exists face_consecutive_fails        int not null default 0,
  add column if not exists face_retry_window_until       timestamptz,
  add column if not exists duplicate_face_flag           boolean not null default false,
  add column if not exists duplicate_face_match_rider_id  text,
  add column if not exists pending_vehicle_type          text,
  add column if not exists pending_vehicle_review         boolean not null default false;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'delivery_boys_face_check_reason_ck') then
    alter table delivery.delivery_boys
      add constraint delivery_boys_face_check_reason_ck
      check (face_check_reason in ('', 'SHIFT_START', 'RANDOM_MID_SHIFT', 'ADMIN_RESET', 'PENALTY'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'delivery_boys_next_face_check_ck') then
    alter table delivery.delivery_boys
      add constraint delivery_boys_next_face_check_ck
      check (next_face_check_after_orders between 3 and 5);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'delivery_boys_face_fails_nonneg') then
    alter table delivery.delivery_boys
      add constraint delivery_boys_face_fails_nonneg check (face_consecutive_fails >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'delivery_boys_orders_since_face_check_nonneg') then
    alter table delivery.delivery_boys
      add constraint delivery_boys_orders_since_face_check_nonneg
      check (orders_since_face_check >= 0);
  end if;
end $$;

-- Uniqueness on the hashed credential. Partial: an empty hash is not an identity, and a
-- REJECTED rider must not hold an identity forever.
create unique index if not exists delivery_boys_dl_hash_uq
  on delivery.delivery_boys (dl_number_hash)
  where dl_number_hash is not null and dl_number_hash <> '' and status <> 'REJECTED';

create unique index if not exists delivery_boys_rc_hash_uq
  on delivery.delivery_boys (rc_number_hash)
  where rc_number_hash is not null and rc_number_hash <> '' and status <> 'REJECTED';

create unique index if not exists delivery_boys_bank_hash_uq
  on delivery.delivery_boys (bank_account_hash)
  where bank_account_hash is not null and bank_account_hash <> '' and status <> 'REJECTED';

create index if not exists delivery_boys_district_code_idx
  on delivery.delivery_boys (district_code)
  where district_code <> '';

create index if not exists delivery_boys_face_check_due_idx
  on delivery.delivery_boys (face_check_due_at)
  where face_check_required;

-- Backfill the permanent anchor from the 0203 embedding; a rider enrolled before 0241 keeps
-- their one reference and is never asked to enrol again.
update delivery.delivery_boys
   set face_embedding_anchor = face_embedding::vector(192)
 where face_embedding is not null
   and face_embedding_anchor is null;

-- Fast cross-rider duplicate-face search over the permanent anchor (cosine distance).
create index if not exists delivery_boys_face_anchor_hnsw
  on delivery.delivery_boys using hnsw (face_embedding_anchor vector_cosine_ops)
  where face_embedding_anchor is not null;

-- Multi-pose secondary templates (FRONT / LEFT / RIGHT). Drift-proof: an auto-refresh only
-- ever updates a secondary pose, never the anchor or the legacy face_embedding copy.
create table if not exists delivery.rider_face_embeddings (
  embedding_id          text primary key,
  rider_id               text not null references delivery.delivery_boys(rider_id) on delete cascade,
  pose                   text not null check (pose in ('FRONT', 'LEFT', 'RIGHT')),
  embedding              vector(192) not null,
  source                 text not null check (source in ('ENROLL', 'HIGH_CONFIDENCE_REFRESH')),
  similarity_to_anchor   real not null default 1.0,
  created_at             timestamptz not null default now(),
  unique (rider_id, pose)
);

create index if not exists rider_face_embeddings_rider_idx
  on delivery.rider_face_embeddings (rider_id);

-- Single-use anti-replay challenge nonces. 60 s TTL; used_at is stamped atomically by the
-- gateway inside the verification transaction, so a captured payload can never be replayed.
create table if not exists delivery.face_challenges (
  nonce           text primary key,
  rider_id        text not null,
  challenge_type  text not null check (challenge_type in ('BLINK', 'TURN_LEFT', 'TURN_RIGHT')),
  expires_at      timestamptz not null,
  used_at         timestamptz,
  created_at      timestamptz not null default now()
);

create index if not exists face_challenges_rider_idx
  on delivery.face_challenges (rider_id, created_at desc);

-- Immutable audit trail of every face attempt. The similarity score is recorded here and is
-- never projected to the rider on a failure.
create table if not exists delivery.face_verification_logs (
  log_id           text primary key,
  rider_id         text not null,
  mode             text not null check (mode in ('REGISTER', 'VERIFY')),
  challenge_type   text not null default '',
  liveness_score   real,
  similarity       real,
  outcome          text not null check (outcome in (
                     'PASS', 'RETRY_SOFT_FAIL', 'HARD_FAIL_PENALTY',
                     'SPOOF_DETECTED', 'DEGENERATE_VECTOR', 'NONCE_INVALID')),
  created_at       timestamptz not null default now()
);

create index if not exists face_verification_logs_rider_idx
  on delivery.face_verification_logs (rider_id, created_at desc);

comment on column delivery.delivery_boys.dl_number_hash is
  'SHA-256 hex of the normalized (trimmed, uppercased, no spaces) driving licence number; unique across non-rejected riders. The raw number is never stored.';
comment on column delivery.delivery_boys.rc_number_hash is
  'SHA-256 hex of the normalized registration certificate number; unique across non-rejected riders.';
comment on column delivery.delivery_boys.bank_account_hash is
  'SHA-256 hex of the digits-only bank account number; unique across non-rejected riders.';
comment on column delivery.delivery_boys.face_embedding_anchor is
  'Permanent 192-float enrolled face baseline (pgvector). Verification never overwrites it; only a Super Admin reset clears it.';
comment on column delivery.delivery_boys.face_check_required is
  'True when the rider must pass a face verification before going online or accepting the next offer.';
comment on column delivery.delivery_boys.face_check_reason is
  'Why a check is required: SHIFT_START, RANDOM_MID_SHIFT, ADMIN_RESET or PENALTY.';
comment on column delivery.delivery_boys.next_face_check_after_orders is
  'Randomized server-side between-order check interval (3-5 delivered orders).';
comment on column delivery.delivery_boys.pending_vehicle_type is
  'A higher vehicle tier requested by an ACTIVE rider; effective only after admin approval of the new documents.';
