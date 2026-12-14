-- 0233_delivery_tip_and_indexes.sql
-- The delivery job carries the customer's tip so the rider sees it on the incoming offer, the drop
-- step and the pocket breakdown without joining back to the customer order on every read. 0223 put
-- tip_paisa on checkout.orders; this mirrors it onto the job and indexes the rider roll-up.
alter table delivery.delivery_orders
  add column if not exists tip_paisa int8 not null default 0 check (tip_paisa >= 0);

create index if not exists delivery_orders_rider_tips_idx
  on delivery.delivery_orders (rider_id, delivered_at desc)
  where tip_paisa > 0;
