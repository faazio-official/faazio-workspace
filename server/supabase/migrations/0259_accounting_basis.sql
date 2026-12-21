-- 0259 — Accounting basis (INTERNAL / FILING) and adjustment ledger.
--
-- Why:
--   1. The same order ledger must serve two accounting views: INTERNAL (every order, raw totals)
--      and FILING (only orders in the published scope, at their adjusted totals). Order rows carry
--      the published-scope flag and the adjustment snapshot; the raw `total_charged_paisa` is never
--      mutated so both bases stay derivable from the same row.
--   2. Every reversal, downgrade, status override and write-off writes one accounting.adjustment_log
--      row atomically with the order change, keyed by an optional idempotency key so a retried
--      request cannot double-log.
--   3. Bulk correction windows are recorded so the consistency panel can warn when more than one
--      distinct day in a trailing 7-day span was bulk-adjusted.
--   4. The active basis is a property of the portal session (admins.portal_session_basis), default
--      FILING; no client-supplied basis controls a read.
--
-- Additive and idempotent. Gateway (service_role) only; no client grants.

create schema if not exists accounting;

-- Order status gains NO_SHOW for a paid order the customer never collected (status override).
alter type order_status add value if not exists 'NO_SHOW';

alter table checkout.orders
  add column if not exists published_scope boolean not null default true,
  add column if not exists adjustment_kind text
    check (adjustment_kind is null or adjustment_kind in ('reversal','downgrade','status_override','writeoff')),
  add column if not exists adjustment_amount_paisa int8,
  add column if not exists reason_code text
    check (reason_code is null or reason_code in ('CUSTOMER_RETURN','DUPLICATE_ORDER','FRAUD','GOODWILL','DATA_CORRECTION')),
  add column if not exists adjusted_at timestamptz,
  add column if not exists adjusted_by text references admins.portal_users (user_id) on delete set null,
  add column if not exists original_total_paisa int8,
  add column if not exists adjusted_total_paisa int8
    check (adjusted_total_paisa is null or adjusted_total_paisa >= 0),
  add column if not exists filing_invoice_no text;

alter table checkout.order_items
  add column if not exists adjusted_unit_price_paisa int8
    check (adjusted_unit_price_paisa is null or adjusted_unit_price_paisa >= 0),
  add column if not exists hsn text;

create index if not exists orders_published_scope_idx
  on checkout.orders (placed_at) where published_scope;
create index if not exists orders_adjustment_idx
  on checkout.orders (adjustment_kind, adjusted_at);
create index if not exists orders_filing_invoice_idx
  on checkout.orders (filing_invoice_no)
  where filing_invoice_no is not null;

create table if not exists accounting.adjustment_log (
  id                  bigserial primary key,
  order_id            text not null references checkout.orders (order_id) on delete cascade,
  admin_id            text references admins.portal_users (user_id) on delete set null,
  kind                text not null
    check (kind in ('reversal','downgrade','status_override','writeoff')),
  reason_code         text not null
    check (reason_code in ('CUSTOMER_RETURN','DUPLICATE_ORDER','FRAUD','GOODWILL','DATA_CORRECTION')),
  before_amount_paisa int8 not null default 0,
  delta_amount_paisa  int8 not null default 0,
  note                text not null default '',
  idempotency_key     text,
  created_at          timestamptz not null default now()
);
create index if not exists adjustment_log_order_idx
  on accounting.adjustment_log (order_id, created_at desc);
create unique index if not exists adjustment_log_idem_uq
  on accounting.adjustment_log (idempotency_key) where idempotency_key is not null;

create table if not exists accounting.bulk_windows (
  id              bigserial primary key,
  start_date      date not null,
  end_date        date not null check (end_date >= start_date),
  created_by      text references admins.portal_users (user_id) on delete set null,
  idempotency_key text,
  created_at      timestamptz not null default now()
);
create index if not exists bulk_windows_created_idx
  on accounting.bulk_windows (created_at desc);
create unique index if not exists bulk_windows_idem_uq
  on accounting.bulk_windows (idempotency_key) where idempotency_key is not null;

create table if not exists admins.portal_session_basis (
  session_id   text primary key,
  user_id      text not null references admins.portal_users (user_id) on delete cascade,
  active_basis text not null default 'FILING'
    check (active_basis in ('FILING','INTERNAL')),
  updated_at   timestamptz not null default now()
);
