-- Faazio — one PAID payment ledger row per order AND method.
-- Authority: docs/qa/DEFECT_REGISTER.md DEF-002.
-- Why: 0251 enforced one PAID row per order, but PlaceOrder records a PAID row for a UPI order at
-- placement (only the order-level gate reads PENDING_PAYMENT; the webhook reconciles the row), so a
-- switch-to-COD afterwards legitimately writes a second PAID row with method COD — 0251 rejected
-- it and the customer's cash payment was lost to the index. The invariant is per method:
--   * a retry of the same method is blocked (one COD row, one UPI row, one COINS row);
--   * the UPI placeholder row and the COD switch-to-COD row coexist.
--
-- A database that already carries duplicates of (order_id, method) cannot take the index, so the
-- block warns and leaves it out rather than aborting a deploy. Find them with:
--   select order_id, method, count(*) from checkout.payments
--    where status = 'PAID' group by order_id, method having count(*) > 1;
-- reconcile each one, then re-run this file (it is idempotent).
drop index if exists checkout.payments_one_paid_per_order_uidx;

do $$
declare
  dupe_groups int;
begin
  select count(*) into dupe_groups
    from (select order_id, method from checkout.payments
           where status = 'PAID' group by order_id, method having count(*) > 1) d;
  if dupe_groups > 0 then
    raise warning '0252: % (order, method) pair(s) already have more than one PAID payment row; payments_one_paid_per_method_uidx was NOT created — reconcile them and re-run this migration', dupe_groups;
  else
    execute 'create unique index if not exists payments_one_paid_per_method_uidx
               on checkout.payments (order_id, method) where status = ''PAID''';
  end if;
end $$;
