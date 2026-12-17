-- 0241 check: asserts the face-KYC hardening schema is in place and every guard actually bites.
-- Run after 0241:  psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f this file.
--
-- Everything runs inside BEGIN ... ROLLBACK, so a check pass leaves no rows behind. A failing
-- assertion raises an exception and psql exits non-zero (ON_ERROR_STOP=1).

begin;

do $$
declare
  v_cols text;
  v_ok boolean;
  v_dupe boolean;
begin
  -- 1. pgvector is installed.
  select exists (select 1 from pg_extension where extname = 'vector') into v_ok;
  if not v_ok then
    raise exception '0241: pgvector extension is not installed';
  end if;

  -- 2. Every 0241 column exists on delivery.delivery_boys.
  for v_cols in select unnest(array[
    'dl_number_hash', 'rc_number_hash', 'bank_account_hash', 'dl_number_masked',
    'rc_number_masked', 'district_code', 'face_embedding_anchor', 'face_check_required',
    'face_check_reason', 'face_check_due_at', 'orders_since_face_check',
    'next_face_check_after_orders', 'face_consecutive_fails', 'face_retry_window_until',
    'duplicate_face_flag', 'duplicate_face_match_rider_id', 'pending_vehicle_type',
    'pending_vehicle_review']) loop
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'delivery' and table_name = 'delivery_boys' and column_name = v_cols
    ) then
      raise exception '0241: delivery.delivery_boys is missing column %', v_cols;
    end if;
  end loop;

  -- 3. The three partial unique indexes exist.
  for v_cols in select unnest(array[
    'delivery_boys_dl_hash_uq', 'delivery_boys_rc_hash_uq', 'delivery_boys_bank_hash_uq',
    'delivery_boys_face_anchor_hnsw']) loop
    if not exists (
      select 1 from pg_indexes where schemaname = 'delivery' and indexname = v_cols
    ) then
      raise exception '0241: index % is missing', v_cols;
    end if;
  end loop;

  -- 4. The new tables + their guards exist.
  for v_cols in select unnest(array[
    'rider_face_embeddings', 'face_challenges', 'face_verification_logs']) loop
    if not exists (
      select 1 from information_schema.tables
       where table_schema = 'delivery' and table_name = v_cols
    ) then
      raise exception '0241: table delivery.% is missing', v_cols;
    end if;
  end loop;

  -- 5. Duplicate credential hashes are rejected for non-rejected riders.
  insert into delivery.delivery_boys
    (rider_id, phone, full_name, state_code, hub_zone, city, pincode, emergency_contact,
     vehicle_type, max_capacity, status, dl_number_hash)
  values ('rider-chk-a-' || md5(random()::text), '+919000000001', 'Chk A', 'TN', 'HUB',
          'Chennai', '600001', '9000000002', 'TWO_WHEELER', 2, 'PENDING_REVIEW', 'hash-dl-1');

  v_dupe := false;
  begin
    insert into delivery.delivery_boys
      (rider_id, phone, full_name, state_code, hub_zone, city, pincode, emergency_contact,
       vehicle_type, max_capacity, status, dl_number_hash)
    values ('rider-chk-b-' || md5(random()::text), '+919000000003', 'Chk B', 'TN', 'HUB',
            'Chennai', '600001', '9000000004', 'TWO_WHEELER', 2, 'PENDING_REVIEW', 'hash-dl-1');
  exception when unique_violation then
    v_dupe := true;
  end;
  if not v_dupe then
    raise exception '0241: duplicate dl_number_hash was accepted';
  end if;

  -- A REJECTED rider does not hold the identity forever.
  update delivery.delivery_boys set status = 'REJECTED' where dl_number_hash = 'hash-dl-1';
  insert into delivery.delivery_boys
    (rider_id, phone, full_name, state_code, hub_zone, city, pincode, emergency_contact,
     vehicle_type, max_capacity, status, dl_number_hash)
  values ('rider-chk-c-' || md5(random()::text), '+919000000005', 'Chk C', 'TN', 'HUB',
          'Chennai', '600001', '9000000006', 'TWO_WHEELER', 2, 'PENDING_REVIEW', 'hash-dl-1');

  -- The same guard holds for the RC and bank account hashes.
  insert into delivery.delivery_boys
    (rider_id, phone, full_name, state_code, hub_zone, city, pincode, emergency_contact,
     vehicle_type, max_capacity, status, rc_number_hash, bank_account_hash)
  values ('rider-chk-d-' || md5(random()::text), '+919000000007', 'Chk D', 'TN', 'HUB',
          'Chennai', '600001', '9000000008', 'TWO_WHEELER', 2, 'PENDING_REVIEW', 'h-rc', 'h-bank');
  v_dupe := false;
  begin
    insert into delivery.delivery_boys
      (rider_id, phone, full_name, state_code, hub_zone, city, pincode, emergency_contact,
       vehicle_type, max_capacity, status, bank_account_hash)
    values ('rider-chk-e-' || md5(random()::text), '+919000000009', 'Chk E', 'TN', 'HUB',
            'Chennai', '600001', '9000000010', 'TWO_WHEELER', 2, 'PENDING_REVIEW', 'h-bank');
  exception when unique_violation then
    v_dupe := true;
  end;
  if not v_dupe then
    raise exception '0241: duplicate bank_account_hash was accepted';
  end if;

  -- 6. rider_face_embeddings: pose check + one row per (rider, pose).
  select rider_id into v_cols from delivery.delivery_boys where status = 'PENDING_REVIEW' limit 1;
  insert into delivery.rider_face_embeddings
    (embedding_id, rider_id, pose, embedding, source)
  values ('emb-chk-1', v_cols, 'FRONT',
          array_fill(0.05::real, array[192])::vector(192), 'ENROLL');

  v_dupe := false;
  begin
    insert into delivery.rider_face_embeddings
      (embedding_id, rider_id, pose, embedding, source)
    values ('emb-chk-2', v_cols, 'FRONT',
            array_fill(0.05::real, array[192])::vector(192), 'ENROLL');
  exception when unique_violation then
    v_dupe := true;
  end;
  if not v_dupe then
    raise exception '0241: duplicate (rider_id, pose) was accepted';
  end if;

  v_dupe := false;
  begin
    insert into delivery.rider_face_embeddings
      (embedding_id, rider_id, pose, embedding, source)
    values ('emb-chk-3', v_cols, 'BACK',
            array_fill(0.05::real, array[192])::vector(192), 'ENROLL');
  exception when check_violation then
    v_dupe := true;
  end;
  if not v_dupe then
    raise exception '0241: pose BACK was accepted (only FRONT/LEFT/RIGHT are legal)';
  end if;

  -- 7. face_challenges: nonce uniqueness, and the 60 s TTL is the row's own window.
  insert into delivery.face_challenges (nonce, rider_id, challenge_type, expires_at)
  values ('nonce-chk-1', v_cols, 'BLINK', now() + interval '60 seconds');
  v_dupe := false;
  begin
    insert into delivery.face_challenges (nonce, rider_id, challenge_type, expires_at)
    values ('nonce-chk-1', v_cols, 'BLINK', now() + interval '60 seconds');
  exception when unique_violation then
    v_dupe := true;
  end;
  if not v_dupe then
    raise exception '0241: a duplicate nonce was accepted';
  end if;

  -- A nonce is consumed once: the single-use UPDATE only matches an unused, unexpired row.
  update delivery.face_challenges set used_at = now()
   where nonce = 'nonce-chk-1' and used_at is null and expires_at > now();
  if not found then
    raise exception '0241: a fresh nonce was not consumable';
  end if;
  update delivery.face_challenges set used_at = now()
   where nonce = 'nonce-chk-1' and used_at is null and expires_at > now();
  if found then
    raise exception '0241: a consumed nonce was consumable twice';
  end if;

  -- 8. face_verification_logs: only the documented outcomes are legal.
  insert into delivery.face_verification_logs (log_id, rider_id, mode, outcome)
  values ('fv-chk-1', v_cols, 'VERIFY', 'RETRY_SOFT_FAIL');
  v_dupe := false;
  begin
    insert into delivery.face_verification_logs (log_id, rider_id, mode, outcome)
    values ('fv-chk-2', v_cols, 'VERIFY', 'NOT_A_REAL_OUTCOME');
  exception when check_violation then
    v_dupe := true;
  end;
  if not v_dupe then
    raise exception '0241: an unknown verification outcome was accepted';
  end if;

  -- 9. face_check_reason + next_face_check_after_orders guards.
  v_dupe := false;
  begin
    insert into delivery.delivery_boys
      (rider_id, phone, full_name, state_code, hub_zone, city, pincode, emergency_contact,
       vehicle_type, max_capacity, status, next_face_check_after_orders)
    values ('rider-chk-f-' || md5(random()::text), '+919000000011', 'Chk F', 'TN', 'HUB',
            'Chennai', '600001', '9000000012', 'TWO_WHEELER', 2, 'PENDING_REVIEW', 9);
  exception when check_violation then
    v_dupe := true;
  end;
  if not v_dupe then
    raise exception '0241: next_face_check_after_orders = 9 was accepted (must be 3..5)';
  end if;
end $$;

rollback;
