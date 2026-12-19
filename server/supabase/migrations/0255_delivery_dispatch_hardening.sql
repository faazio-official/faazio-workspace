-- 0255 — Delivery dispatch hardening (P0).
--
-- Why: the audit (docs/dispatch-audit-report.md §1.3, §2.5) found two dispatch holes:
--
--   1. Two concurrent order-ready dispatches for the same customer order + store could both pass
--      HasCustomerOrder (a read-then-insert, delivery/handler.go:1404-1410) and insert two live
--      jobs. The partial unique index below is the DB-level guard: the loser's insert raises a
--      unique violation, which CreateOrder maps to delivery.ErrAlreadyDispatched, so the race is
--      idempotent instead of creating a duplicate job.
--
--      It is keyed on (customer_order_id, store_id), NOT customer_order_id alone: a multi-seller
--      order is one job per store split (0221, checkout/handler.go:1767-1770) — three stores mean
--      three live jobs sharing one customer_order_id. A unique key on customer_order_id alone
--      would refuse the second store's job.
--
--      The predicate matches the job's terminal/losing states. delivery_order_status (0042,
--      extended by 0194) is ASSIGNED, ACCEPTED, REJECTED, ROUTE_COMPLETE, CANCELLED, RTO — there
--      is no DELIVERED value. REJECTED (the rider let the offer lapse), CANCELLED and RTO (the
--      parcel is going back to the store) are the states a re-dispatch may replace; a
--      ROUTE_COMPLETE job stays unique so a delivered order can never be dispatched twice.
--
--   2. admins.order_alerts.kind (0177) only admitted the four scanner kinds, so a checkout
--      auto-dispatch failure had nowhere to be recorded. STALE_AUTO_DISPATCH is written by the
--      checkout pack path (checkout/handler.go, autoDispatchFailed) and resolved once the order
--      has a delivery job.
--
-- Additive and idempotent. Gateway (service_role) only; no client grants.

-- One live (or completed) job per (customer order, store split).
create unique index if not exists delivery_orders_active_customer_order_idx
  on delivery.delivery_orders (customer_order_id, store_id)
  where status not in ('REJECTED', 'CANCELLED', 'RTO');

comment on index delivery.delivery_orders_active_customer_order_idx is
  'One non-terminal delivery job per (customer_order_id, store_id) split: the DB guard against a double dispatch. REJECTED/CANCELLED/RTO may be replaced; ROUTE_COMPLETE stays unique.';

-- Widen the alert-kind check to admit the auto-dispatch failure kind. The 0177 check is
-- anonymous, so drop whatever check constrains kind (whatever Postgres named it) and re-add it
-- with the full list — idempotent, because the add always follows the drop.
do $$
declare con record;
begin
  for con in
    select c.conname
      from pg_constraint c
     where c.conrelid = 'admins.order_alerts'::regclass
       and c.contype = 'c'
       and pg_get_constraintdef(c.oid) like '%STALE_NO_RIDER%'
  loop
    execute format('alter table admins.order_alerts drop constraint %I', con.conname);
  end loop;
end $$;

alter table admins.order_alerts
  add constraint order_alerts_kind_check check (kind in
    ('STALE_NO_RIDER', 'STALE_SELLER_ACCEPT', 'STALE_PICKUP', 'RIDER_UNREACHABLE',
     'STALE_AUTO_DISPATCH'));

comment on column admins.order_alerts.kind is
  'STALE_SELLER_ACCEPT NEW >= 3 min; STALE_NO_RIDER ACCEPTED/PACKED >= 5 min with no live job; STALE_PICKUP a pickup stop PENDING too long; RIDER_UNREACHABLE an assigned rider heartbeat stale; STALE_AUTO_DISPATCH the order-ready auto-dispatch itself failed at pack time (0255).';
