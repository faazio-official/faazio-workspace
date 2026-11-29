-- Faazio — store active hours as structured data; retire the restock defaults (migration 0155).
--
-- Authority: docs/architecture/db-schema.md (directory stores/venues), migration 0123 (restock),
-- 0142 (Instant vs Schedule), docs/user-interaction-workflow/seller/web-portal/.
--
-- Why
--   1. "Active hours" gated MART / FOOD / PHARMA order acceptance were only editable as one free-text
--      `hours` string ("9 am – 9 pm"), so nothing server-side could decide whether a store is open.
--      The customer app also had no way to grey out a closed store's cards. Two clock columns make
--      the window machine-readable and are the single authority the gateway uses to accept or reject
--      an order, and the one the portal edits.
--   2. `hours` stays as display copy but is now DERIVED from the window on every save (the gateway
--      writes it), so the two can no longer disagree. Existing rows are normalised below.
--   3. directory.stores.restock_qty / restock_eta_minutes (0123) are removed. They existed only so
--      the seller inventory console could apply "what applies when you turn a SKU back on", but no
--      stock quantity is ever persisted for a retail SKU (catalog availability is a boolean; there is
--      no stock write path), so the values were dead configuration. Their columns and the records in
--      them carry no information a buyer, rider or settlement ever read.
--
-- Not changed (deliberately): directory.stores.platform_fee_pct is kept for MART / PHARMA. The seller
-- portal hides the fee for those sectors, but the percentage still drives commission on settlement —
-- zeroing it would silently change payouts, not just the UI.
--
-- Idempotent: safe to re-run. No destructive statement other than the two documented column drops.

-- ---------------------------------------------------------------- 1. structured active hours
alter table directory.stores
  add column if not exists open_time  text not null default '09:00',
  add column if not exists close_time text not null default '21:00';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'stores_open_time_fmt') then
    alter table directory.stores
      add constraint stores_open_time_fmt
      check (open_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'stores_close_time_fmt') then
    alter table directory.stores
      add constraint stores_close_time_fmt
      check (close_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
  end if;
  -- An equal window would mean "never open"; a store that never accepts orders must be taken off
  -- live instead, which the portal's "Vendor live" toggle does.
  if not exists (select 1 from pg_constraint where conname = 'stores_active_window_distinct') then
    alter table directory.stores
      add constraint stores_active_window_distinct check (open_time <> close_time);
  end if;
end
$$;

-- Display copy follows the window so the two cannot drift.
update directory.stores
   set hours = open_time || ' – ' || close_time
 where hours is distinct from (open_time || ' – ' || close_time);

-- ---------------------------------------------------------------- 2. FOOD venues keep in step
-- The customer Food feed reads directory.dining_venues, not directory.stores (0142). The gateway
-- mirrors the store's window into the venue on every save; these columns are its target.
alter table directory.dining_venues
  add column if not exists open_time  text not null default '09:00',
  add column if not exists close_time text not null default '21:00';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'dining_venues_open_time_fmt') then
    alter table directory.dining_venues
      add constraint dining_venues_open_time_fmt
      check (open_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'dining_venues_close_time_fmt') then
    alter table directory.dining_venues
      add constraint dining_venues_close_time_fmt
      check (close_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
  end if;
end
$$;

update directory.dining_venues v
   set open_time = s.open_time,
       close_time = s.close_time,
       hours = s.hours
  from directory.stores s
 where s.id = v.id
   and (v.open_time is distinct from s.open_time
        or v.close_time is distinct from s.close_time);

-- ---------------------------------------------------------------- 3. retire the restock defaults
alter table directory.stores
  drop column if exists restock_qty,
  drop column if exists restock_eta_minutes;

comment on column directory.stores.open_time is
  'Local (IST) clock the store accepts orders from; with close_time it is the active hours the gateway enforces.';
comment on column directory.stores.close_time is
  'Local (IST) clock the store stops accepting orders; a value earlier than open_time means an overnight window.';
