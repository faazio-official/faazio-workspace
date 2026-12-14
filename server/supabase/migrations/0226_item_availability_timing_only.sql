-- 0226_item_availability_timing_only.sql
-- Why: 0224 added `timing_only_mode`. An item in that mode is sold STRICTLY inside its
-- availability_slots window regardless of the store's own open/close hours (e.g. a breakfast dish
-- sold 10:00–17:00 even while the shop trades 07:00–23:00). The database evaluator that feed queries
-- call (0195) gates a slot on the store window first, so it had no way to express that.
--
-- `is_item_available_ist` keeps its signature and semantics (every 0195 caller keeps working); the
-- timing-only evaluator is its own name so `cmd/dbcheck`'s one-function assertion stays true.
-- Additive only. Idempotent. Never auto-run on Render.

create or replace function public.is_item_available_ist_timed(
  store_open text,
  store_close text,
  slots jsonb,
  timing_only boolean,
  ts timestamptz default now()
) returns boolean
language plpgsql stable as $$
declare
  now_m  int;
  open_m int;
  close_m int;
  slot   jsonb;
  start_m int;
  end_m   int;
begin
  now_m := public.ist_clock_minutes(to_char(ts at time zone 'Asia/Kolkata', 'HH24:MI'));
  if now_m is null then
    return true;
  end if;

  if coalesce(timing_only, false) then
    -- Timing-only: the item's own windows are the whole rule. A malformed or empty list never
    -- blocks a sale (same data-gap policy as 0195).
    if slots is null or jsonb_typeof(slots) <> 'array' or jsonb_array_length(slots) = 0 then
      return true;
    end if;
    for slot in select value from jsonb_array_elements(slots) loop
      start_m := public.ist_clock_minutes(slot->>'start');
      end_m   := public.ist_clock_minutes(slot->>'end');
      continue when start_m is null or end_m is null or start_m = end_m;
      if start_m < end_m then
        if now_m >= start_m and now_m < end_m then return true; end if;
      else
        if now_m >= start_m or now_m < end_m then return true; end if;
      end if;
    end loop;
    return false;
  end if;

  return public.is_item_available_ist(store_open, store_close, slots, ts);
end $$;

comment on column catalog.products.timing_only_mode is
  'Timing-only schedules (0224/0226): true = sell strictly inside availability_slots regardless of store hours.';
