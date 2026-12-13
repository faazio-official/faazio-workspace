-- Faazio — temporary hours override vs. Food-only kitchen rush + pause expiry (migration 0213).
--
-- Authority: docs/architecture/db-schema.md (directory.stores, checkout.orders),
-- docs/user-interaction-workflow/seller/web-portal/.
--
-- 0199 overloaded ONE column (`rush_until`) with two unrelated ideas, and the two cannot share a
-- rule: a MART or PHARMA shop opening early / staying late is a HOURS override, while a FOOD
-- kitchen taking a +prep buffer during a peak surge is a PREP-TIME statement. 0213 splits them:
--   * directory.stores.open_override_until — "I am open outside my scheduled hours" (MART/FOOD/PHARMA).
--   * directory.stores.rush_until           — Food-only Kitchen Rush Mode (prep buffer window).
--   * directory.stores.paused_until         — when a manual pause lifts itself ("for 30 min").
--   * directory.stores.rush_prep_buffer_mins — the extra prep minutes Rush Mode adds (0..60).
-- The non-Food row is closed to Kitchen Rush in Postgres itself, not only in the gateway.

alter table directory.stores
  add column if not exists open_override_until timestamptz null,
  add column if not exists paused_until timestamptz null,
  add column if not exists rush_prep_buffer_mins smallint not null default 0
    check (rush_prep_buffer_mins between 0 and 60);

comment on column directory.stores.open_override_until is
  'Temporary hours override: the shop takes orders until this instant even outside open_time–close_time.';
comment on column directory.stores.paused_until is
  'When a manual pause auto-resumes. NULL on a running pause means "until the seller reopens".';
comment on column directory.stores.rush_prep_buffer_mins is
  'Extra prep minutes Kitchen Rush Mode adds to new orders (FOOD only, 0..60).';

-- 0199 let every sector write `rush_until`, so an active row on a non-Food shop was an hours
-- override all along. Move it to the column that now owns that meaning before the guard is added.
update directory.stores
   set open_override_until = rush_until, rush_until = null
 where app <> 'FOOD' and rush_until is not null;

alter table directory.stores drop constraint if exists stores_rush_food_only;
alter table directory.stores
  add constraint stores_rush_food_only
  check (app = 'FOOD' or (rush_until is null and rush_prep_buffer_mins = 0));

-- The prep SLA a shopper was promised is locked on the order at placement, so a Rush Mode that
-- turns on (or off) while the order is already in flight never changes its promise.
alter table checkout.orders
  add column if not exists estimated_prep_mins smallint not null default 0
    check (estimated_prep_mins between 0 and 180);

comment on column checkout.orders.estimated_prep_mins is
  'Prep minutes promised at placement (base store prep + the active Food rush buffer), frozen per order.';

-- The one selling-window rule, now with the store's own pause/override inputs so a SQL rail and the
-- Go `storehours.IsOpen`/`IsItemAvailable` answer identically. Replaced in place (not overloaded) so
-- pg_proc keeps exactly one `is_item_available_ist`; the three new arguments default, which keeps
-- every 3- and 4-argument caller working unchanged.
drop function if exists public.is_item_available_ist(text, text, jsonb, timestamptz);

create or replace function public.is_item_available_ist(
  store_open text,
  store_close text,
  slots jsonb,
  ts timestamptz default now(),
  manual_closed boolean default false,
  paused_until timestamptz default null,
  open_override_until timestamptz default null
) returns boolean
language plpgsql stable as $$
declare
  now_m     int;
  open_m    int;
  close_m   int;
  store_ok  boolean;
  override_on boolean;
  slot_ok   boolean := false;
  slot      jsonb;
  start_m   int;
  end_m     int;
begin
  -- A manual pause outranks everything until it expires; an indefinite pause never expires.
  if coalesce(manual_closed, false)
     and (paused_until is null or paused_until > ts) then
    return false;
  end if;

  now_m := public.ist_clock_minutes(to_char(ts at time zone 'Asia/Kolkata', 'HH24:MI'));
  if now_m is null then
    return true;
  end if;

  -- A running temporary hours override opens the shop outside its window (MART, FOOD, PHARMA).
  override_on := open_override_until is not null and open_override_until > ts;

  open_m  := public.ist_clock_minutes(store_open);
  close_m := public.ist_clock_minutes(store_close);
  if open_m is null or close_m is null or open_m = close_m then
    store_ok := true;
  elsif open_m < close_m then
    store_ok := now_m >= open_m and now_m < close_m;
  else
    store_ok := now_m >= open_m or now_m < close_m;
  end if;
  if not store_ok and not override_on then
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

comment on function public.is_item_available_ist(text, text, jsonb, timestamptz, boolean, timestamptz, timestamptz) is
  'The one selling-window rule: pause, then hours override, then the store window, then the item slots.';
