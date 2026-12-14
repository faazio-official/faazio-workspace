-- 0224_delivery_tip_and_indexes.sql
-- The delivery job carries the customer's tip so the rider sees it on the incoming offer, the drop
-- step and the pocket breakdown without joining back to the customer order on every read.
-- Additive only, idempotent. Never auto-run on Render.
alter table delivery.delivery_orders
  add column if not exists tip_paisa int8 not null default 0 check (tip_paisa >= 0);

-- Rider pocket roll-up: only tipped drops, newest first, per rider.
create index if not exists delivery_orders_rider_tips_idx
  on delivery.delivery_orders (rider_id, completed_at desc)
  where tip_paisa > 0;
