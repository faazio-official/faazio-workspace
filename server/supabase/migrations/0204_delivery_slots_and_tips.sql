-- Faazio — rider hourly slot booking (Next 2 days grid) + explicit customer tip on delivery orders.
--
-- Authority: docs/architecture/db-schema.md §12 (delivery), monolith-breakdown.md §1,
-- docs/user-interaction-workflow/delivery/shifts/hourly-slots.md.
--
-- Slots are real bookings against a capacity from the admin-editable rate card; a slot is FULL when
-- active bookings reach capacity. Demand (PEAK/STANDARD) and the hourly payout range come from the
-- same rate card, never from a client constant.
--
-- Additive only (never rewrites 0001–0203). Idempotent. Never auto-run on Render.

alter table delivery.payout_settings
  add column if not exists slot_capacity         int    not null default 20  check (slot_capacity > 0),
  add column if not exists slot_hourly_min_paisa int8   not null default 8000 check (slot_hourly_min_paisa >= 0),
  add column if not exists slot_hourly_max_paisa int8   not null default 13000 check (slot_hourly_max_paisa >= 0),
  add column if not exists slot_peak_hours       smallint[] not null default '{11,12,13,18,19,20,21}';

-- Customer tip is customer money passed 100% to the rider; it is never a platform fee.
alter table delivery.delivery_orders
  add column if not exists tip_paisa int8 not null default 0 check (tip_paisa >= 0);

create table if not exists delivery.rider_slot_bookings (
  booking_id  text primary key,
  rider_id    text not null references delivery.delivery_boys (rider_id) on delete cascade,
  slot_date   date not null,
  slot_hour   smallint not null check (slot_hour between 0 and 23),
  status      text not null default 'BOOKED' check (status in ('BOOKED', 'CANCELLED')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- One active booking per rider per hour; cancelling frees the row for a re-book. Partial indexes
-- keep cancelled history from blocking a future slot.
create unique index if not exists rider_slot_bookings_active_uniq
  on delivery.rider_slot_bookings (rider_id, slot_date, slot_hour) where status = 'BOOKED';
create index if not exists rider_slot_bookings_slot_idx
  on delivery.rider_slot_bookings (slot_date, slot_hour) where status = 'BOOKED';
