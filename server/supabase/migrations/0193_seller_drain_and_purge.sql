-- 0193 — Seller "Drain & Purge": two-phase seller deletion.
--
-- Why: Super Admin deletes a seller while their orders are still in delivery. The seller must vanish
-- from customers immediately, yet every live order has to finish first — and once it has, the seller's
-- rows (catalogue, menus, stores, inventory, ads, KYC, media) are hard-deleted. A paid receipt must
-- survive that: `checkout.order_items` freezes the line (name/variant/unit price) and marks the line
-- `item_removed`, while its `product_id`/`store_id` detach to NULL. Financial rows (payouts,
-- settlement ledger, ad wallet ledger) detach the same way so tax audits never break and the delete
-- never fails with 23503.
--
-- Additive + re-runnable. Enum value is added before any statement that uses it (the Go migrator runs
-- each statement in its own implicit transaction).

-- ---------------------------------------------------------------- two-phase status
alter type seller_status add value if not exists 'PENDING_DELETION';

alter table sellers.sellers add column if not exists deletion_requested_at timestamptz;
alter table sellers.sellers add column if not exists deletion_requested_by text;

create index if not exists sellers_pending_deletion_idx
  on sellers.sellers (deletion_requested_at)
  where status = 'PENDING_DELETION';

-- ---------------------------------------------------------------- frozen order lines
alter table checkout.order_items add column if not exists image_url text not null default '';
alter table checkout.order_items add column if not exists item_removed boolean not null default false;

-- One-time backfill so lines placed before this column existed still render an image on the receipt.
update checkout.order_items oi
   set image_url = coalesce(nullif(p.image_url, ''), nullif(p.emoji, ''), '')
  from catalog.products p
 where oi.product_id = p.id
   and oi.image_url = '';

-- ---------------------------------------------------------------- receipts outlive the catalogue
-- `checkout.order_items.product_id` holds a catalog.products id for Mart/Pharma lines and a
-- `directory.menus.dish_id` for Food lines, so it can never carry a foreign key to one catalogue
-- table without rejecting every food receipt. The purge detaches it (product_id = null) in the same
-- transaction that deletes the catalogue, and the frozen name/variant/unit price/image below keep the
-- receipt readable. Any legacy constraint is dropped so the delete can never hit 23503.
alter table checkout.order_items drop constraint if exists order_items_product_id_fkey;

alter table checkout.order_items drop constraint if exists order_items_store_id_fkey;
alter table checkout.order_items add constraint order_items_store_id_fkey
  foreign key (store_id) references directory.stores (id) on delete set null;

-- ---------------------------------------------------------------- financial rows detach, never vanish
alter table payments.payouts alter column seller_id drop not null;
alter table payments.payouts drop constraint if exists payouts_seller_id_fkey;
alter table payments.payouts add constraint payouts_seller_id_fkey
  foreign key (seller_id) references sellers.sellers (seller_id) on delete set null;

alter table payments.settlement_ledger alter column seller_id drop not null;
alter table payments.settlement_ledger drop constraint if exists settlement_ledger_seller_id_fkey;
alter table payments.settlement_ledger add constraint settlement_ledger_seller_id_fkey
  foreign key (seller_id) references sellers.sellers (seller_id) on delete set null;

alter table ads.wallet_ledger alter column seller_id drop not null;
alter table ads.wallet_ledger drop constraint if exists wallet_ledger_seller_id_fkey;
alter table ads.wallet_ledger add constraint wallet_ledger_seller_id_fkey
  foreign key (seller_id) references sellers.sellers (seller_id) on delete set null;

-- ---------------------------------------------------------------- R2 object purge queue
-- The purge transaction cannot talk to R2, so it queues the seller's object keys here; the media
-- sweeper drains the queue with DeleteObject and removes the row once R2 confirms.
create table if not exists media.purge_queue (
  id         bigserial primary key,
  bucket     text not null default '',
  object_key text not null,
  reason     text not null default '',
  queued_at  timestamptz not null default now(),
  unique (bucket, object_key)
);

create index if not exists purge_queue_queued_at_idx on media.purge_queue (queued_at);
create table if not exists sellers.purge_queue (
  seller_id text primary key references sellers.sellers (seller_id) on delete cascade,
  queued_at timestamptz not null default now()
);

-- Every terminal order transition checks whether its seller was waiting for the drain to finish and,
-- if this was the last non-terminal order, queues the seller for the Go purge worker. Doing it here
-- (not in one handler) means every path that can finish an order — seller status update, delivery
-- drop, customer cancel — triggers the purge exactly once.
create or replace function checkout.queue_drained_seller_purges() returns trigger
language plpgsql
as $$
declare
  active text[] := array['Processing','Shipped','PACKED','ACCEPTED','OUT_FOR_DELIVERY','NEW'];
begin
  if new.status::text = any(active) or not (old.status::text = any(active)) then
    return null;
  end if;
  insert into sellers.purge_queue (seller_id)
  select distinct st.seller_id
    from directory.stores st
    join sellers.sellers se on se.seller_id = st.seller_id
   where se.status = 'PENDING_DELETION'
     and st.id in (select store_id from checkout.order_items
                    where order_id = new.order_id and store_id is not null)
     and not exists (
           select 1
             from checkout.orders o
             join checkout.order_items oi on oi.order_id = o.order_id
            where oi.store_id = st.id
              and o.status::text = any(active)
         )
  on conflict (seller_id) do nothing;
  return null;
end $$;

drop trigger if exists orders_queue_seller_purge on checkout.orders;
create trigger orders_queue_seller_purge
  after update of status on checkout.orders
  for each row execute function checkout.queue_drained_seller_purges();
