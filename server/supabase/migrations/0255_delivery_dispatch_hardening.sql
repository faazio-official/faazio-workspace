-- 0255 — Delivery dispatch hardening (P0).
--
-- Why: auto-dispatch is best-effort and runs in the background, so a failed dispatch used to be
-- swallowed. This migration adds the durable pieces the retry/alert path needs:
--
--   1. delivery_orders_active_customer_order_idx — one *live* delivery job per
--      (customer_order_id, store_id). 0221 split a customer order into one job per store, so the
--      uniqueness key is the pair, never customer_order_id alone. REJECTED / CANCELLED / RTO jobs
--      are historical and may coexist (a re-offer chain and a terminal RTO record).
--   2. admins.order_alerts.kind accepts STALE_AUTO_DISPATCH — the alert checkout raises when
--      DispatchOrder returns an error, resolved on the next successful dispatch.
--
-- Additive and idempotent. Gateway (service_role) only; no client grants.
--
create unique index if not exists delivery_orders_active_customer_order_idx
  on delivery.delivery_orders (customer_order_id, store_id)
  where status not in ('REJECTED', 'CANCELLED', 'RTO');

comment on index delivery.delivery_orders_active_customer_order_idx is
  'At most one live delivery job per (customer_order_id, store_id); multi-seller splits keep one job per store.';

-- The kind CHECK is the only place the alert vocabulary is constrained. Rebuild it so the new
-- STALE_AUTO_DISPATCH kind is accepted without weakening any existing value.
alter table admins.order_alerts drop constraint if exists order_alerts_kind_check;
alter table admins.order_alerts
  add constraint order_alerts_kind_check check (kind in
    ('STALE_NO_RIDER', 'STALE_SELLER_ACCEPT', 'STALE_PICKUP', 'RIDER_UNREACHABLE',
     'STALE_AUTO_DISPATCH'));

comment on column admins.order_alerts.kind is
  'STALE_AUTO_DISPATCH: checkout auto-dispatch failed and the order needs an admin/rider retry.';
