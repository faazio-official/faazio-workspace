-- 0270_delivery_partner_support_avatar.sql
-- Delivery partner parity follow-up: rider-scoped support tickets and rider avatar URL.
-- Additive and idempotent.

alter table support.tickets
  add column if not exists rider_id text;

create index if not exists tickets_rider_idx
  on support.tickets (rider_id, created_at desc)
  where rider_id is not null;

alter table delivery.delivery_boys
  add column if not exists avatar_url text;

comment on column delivery.delivery_boys.avatar_url is
  'Rider profile photo URL (https). Set via PUT /delivery/me/avatar.';
