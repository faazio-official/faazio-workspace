-- Unified order lifecycle + Super Admin stale-order alerting.
-- Authority: docs/architecture/db-schema.md (§ checkout orders + admin alerts),
-- docs/architecture/monolith-breakdown.md (§1 checkout/delivery ownership).
--
-- 1. order_status gains ACCEPTED (seller accepted, preparing) and OUT_FOR_DELIVERY (rider collected).
--    Postgres enums are append-only; existing rows keep their value.
-- 2. accepted_at records when the seller accepted, so the 5-minute no-rider escalation and the
--    3-minute unaccepted-store escalation both read a truthful timestamp instead of status_date
--    (which every transition rewrites).
-- 3. admins.order_alerts is the durable Super Admin alert ledger: one open row per
--    (customer_order_id, kind) while unresolved, acked by an admin, auto-resolved by the worker.

alter type order_status add value if not exists 'ACCEPTED';
alter type order_status add value if not exists 'OUT_FOR_DELIVERY';

alter table checkout.orders add column if not exists accepted_at timestamptz;

create index if not exists orders_status_status_date_idx
  on checkout.orders (status, status_date);
create index if not exists orders_accepted_at_idx
  on checkout.orders (accepted_at) where accepted_at is not null;

create table if not exists admins.order_alerts (
  alert_id          text primary key,
  customer_order_id text not null references checkout.orders (order_id) on delete cascade,
  -- STALE_NO_RIDER      accepted/packed >= 5 min with no active delivery job
  -- STALE_SELLER_ACCEPT NEW >= 3 min, the store has not accepted
  -- STALE_PICKUP        a delivery pickup stop stayed PENDING too long
  -- RIDER_UNREACHABLE   an assigned rider's heartbeat/location went stale
  kind              text not null check (kind in
                      ('STALE_NO_RIDER', 'STALE_SELLER_ACCEPT', 'STALE_PICKUP', 'RIDER_UNREACHABLE')),
  district          text not null default '',
  detail            text not null default '',
  first_seen        timestamptz not null default now(),
  last_seen         timestamptz not null default now(),
  acked_at          timestamptz,
  acked_by          text,
  resolved_at       timestamptz
);

-- One open alert per order+kind; the worker upserts and bumps last_seen.
create unique index if not exists order_alerts_open_idx
  on admins.order_alerts (customer_order_id, kind) where resolved_at is null;
create index if not exists order_alerts_active_idx
  on admins.order_alerts (district, first_seen desc) where resolved_at is null;

alter table admins.order_alerts enable row level security;
