-- Faazio — order alert kinds for refund failure and district escalation.
-- Why: admins.order_alerts was narrowed to the four stale/rider kinds in 0177; the refund outbox
-- (0260) opens REFUND_FAILED alerts and the district order monitor opens DISTRICT_ESCALATION
-- alerts, both of which must persist to the Super Admin alert ledger.
alter table admins.order_alerts drop constraint if exists order_alerts_kind_check;
alter table admins.order_alerts add constraint order_alerts_kind_check check (kind in (
  'STALE_NO_RIDER', 'STALE_SELLER_ACCEPT', 'STALE_PICKUP', 'RIDER_UNREACHABLE',
  'STALE_AUTO_DISPATCH', 'REFUND_FAILED', 'DISTRICT_ESCALATION'
));
