-- Faazio — one PAID payment ledger row per order.
-- Authority: docs/qa/DEFECT_REGISTER.md DEF-001 / DEF-002.
-- Why: POST /orders/{id}/payments was not idempotent (DEF-001) and the table had no backstop
-- (DEF-002), so a double-tap or a network retry wrote a second PAID row for the same order and
-- seller payable / rider earnings counted the money twice. The handler now returns the existing
-- receipt and commits the receipt with the order payment gate in one transaction; this index is
-- the constraint that makes the guarantee hold when two requests race.
--
-- A database that ALREADY carries duplicates cannot take the index, so the block below warns and
-- leaves the index out rather than aborting a deploy. Find them with:
--   select order_id, count(*) from checkout.payments
--    where status = 'PAID' group by order_id having count(*) > 1;
-- reconcile each one, then re-run this file (it is idempotent and creates the index only when it
-- is safe).
do $$
declare
  dupe_orders int;
begin
  select count(*) into dupe_orders
    from (select order_id from checkout.payments
           where status = 'PAID' group by order_id having count(*) > 1) d;
  if dupe_orders > 0 then
    raise warning '0251: % order(s) already have more than one PAID payment row; payments_one_paid_per_order_uidx was NOT created — reconcile them and re-run this migration', dupe_orders;
  else
    execute 'create unique index if not exists payments_one_paid_per_order_uidx
               on checkout.payments (order_id) where status = ''PAID''';
  end if;
end $$;
