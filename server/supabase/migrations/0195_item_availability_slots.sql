-- Faazio — per-item selling windows (migration 0195).
--
-- Authority: docs/architecture/db-schema.md (catalog.products, directory.menus),
-- docs/user-interaction-workflow/seller/web-portal/.
--
-- `availability_slots` is a list of IST HH:MM windows: [{"start":"07:00","end":"10:30"}]. An empty
-- array means "inherit the store window" (directory.stores.open_time/close_time, migration 0155).
-- The evaluator lives in the database so the feed queries filter exactly the way the Go contexts
-- (storehours) and the apps do.

alter table catalog.products
  add column if not exists availability_slots jsonb not null default '[]'::jsonb;

alter table directory.menus
  add column if not exists availability_slots jsonb not null default '[]'::jsonb;

comment on column catalog.products.availability_slots is
  'IST HH:MM selling windows [{"start":"07:00","end":"10:30"}]; [] = inherit store hours.';
comment on column directory.menus.availability_slots is
  'IST HH:MM selling windows [{"start":"07:00","end":"10:30"}]; [] = inherit store hours.';

-- Null for a missing or malformed clock, so callers can treat a data gap as "no restriction".
create or replace function public.ist_clock_minutes(clock text) returns int
language sql immutable as $$
  select case
           when clock ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
             then split_part(clock, ':', 1)::int * 60 + split_part(clock, ':', 2)::int
         end
$$;

-- The one selling-window rule: store hours gate every item, then the item's own slots (if any).
-- A close earlier than open is an overnight window (20:00–02:00); equal clocks mean 24 hours.
create or replace function public.is_item_available_ist(
  store_open text,
  store_close text,
  slots jsonb,
  ts timestamptz default now()
) returns boolean
language plpgsql stable as $$
declare
  now_m   int;
  open_m  int;
  close_m int;
  store_ok boolean;
  slot_ok  boolean := false;
  slot     jsonb;
  start_m  int;
  end_m    int;
begin
  now_m := public.ist_clock_minutes(to_char(ts at time zone 'Asia/Kolkata', 'HH24:MI'));
  if now_m is null then
    return true;
  end if;

  open_m  := public.ist_clock_minutes(store_open);
  close_m := public.ist_clock_minutes(store_close);
  if open_m is null or close_m is null or open_m = close_m then
    store_ok := true;
  elsif open_m < close_m then
    store_ok := now_m >= open_m and now_m < close_m;
  else
    store_ok := now_m >= open_m or now_m < close_m;
  end if;
  if not store_ok then
    return false;
  end if;

  if slots is null or jsonb_typeof(slots) <> 'array' or jsonb_array_length(slots) = 0 then
    return true;
  end if;

  for slot in select value from jsonb_array_elements(slots) loop
    start_m := public.ist_clock_minutes(slot->>'start');
    end_m   := public.ist_clock_minutes(slot->>'end');
    continue when start_m is null or end_m is null or start_m = end_m;
    if start_m < end_m then
      slot_ok := slot_ok or (now_m >= start_m and now_m < end_m);
    else
      slot_ok := slot_ok or (now_m >= start_m or now_m < end_m);
    end if;
  end loop;

  return slot_ok;
end $$;
