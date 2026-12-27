-- 0271_cod_dual_tracking.sql
-- Riders can collect COD as physical cash (COD_CASH) or through their own UPI QR (COD_UPI). Both
-- land with the rider (the UPI QR credits the rider's own account), so both are rider floating
-- obligation. Track the two buckets separately on the delivery order and keep the total as their
-- exact integer-paisa sum. Additive only; historical columns remain.

alter table delivery.delivery_orders
  add column if not exists cod_cash_collected_paisa bigint not null default 0,
  add column if not exists cod_upi_collected_paisa bigint not null default 0;

do $$ begin
  alter table delivery.delivery_orders
    add constraint delivery_orders_cod_cash_collected_nonneg check (cod_cash_collected_paisa >= 0),
    add constraint delivery_orders_cod_upi_collected_nonneg check (cod_upi_collected_paisa >= 0);
exception when duplicate_object then null; end $$;

-- Backfill the dual buckets from the legacy collected_mode/collected_amount_paisa pair.
update delivery.delivery_orders
   set cod_cash_collected_paisa = greatest(0, collected_amount_paisa),
       cod_upi_collected_paisa = 0
 where payment_received
   and collected_mode = 'CASH'
   and cod_cash_collected_paisa = 0
   and cod_upi_collected_paisa = 0;

update delivery.delivery_orders
   set cod_cash_collected_paisa = 0,
       cod_upi_collected_paisa = greatest(0, collected_amount_paisa)
 where payment_received
   and collected_mode = 'UPI_QR'
   and cod_cash_collected_paisa = 0
   and cod_upi_collected_paisa = 0;
