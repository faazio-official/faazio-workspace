-- 0260_refund_outbox_cancel_adjustments.sql
-- Why: a captured UPI payment was flipped to REFUNDED without calling Razorpay (GAP-01/04);
-- customer cancellation had no owner-scoped, transactional endpoint (GAP-02); and reversing a
-- delivered COD order needs an immutable, linked ledger entry instead of erasing the collected row.
--
-- Adds:
--   checkout.payment_refunds      durable refund outbox (one row per payment+reason, retried by the
--                                 refund worker and reconciled by Razorpay refund.* webhooks)
--   checkout.payment_adjustments  append-only money adjustments (signed amount; COD_REVERSAL)
--   checkout.orders cancellation_reason / cancelled_at
-- Idempotent: safe to re-run.

create table if not exists checkout.payment_refunds (
    refund_id           text primary key,
    payment_id          text not null references checkout.payments (id) on delete cascade,
    order_id            text not null references checkout.orders (order_id) on delete cascade,
    user_id             text not null,
    amount_paisa        bigint not null check (amount_paisa > 0),
    reason              text not null,
    idempotency_key     text not null,
    status              text not null default 'REFUND_PENDING'
                        check (status in ('REFUND_PENDING', 'REFUNDED', 'REFUND_FAILED')),
    razorpay_payment_id text not null default '',
    razorpay_refund_id  text not null default '',
    attempts            integer not null default 0,
    last_error          text not null default '',
    next_attempt_at     timestamptz not null default now(),
    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now()
);

-- One refund per (payment, reason): a retried cancel/reject reuses the same key and never
-- double-refunds. Attempts reuse the key so Razorpay treats a retry as the same refund request.
create unique index if not exists payment_refunds_idempotency_uidx
    on checkout.payment_refunds (idempotency_key);

-- At most one live or completed refund per payment, even if two different reasons race.
create unique index if not exists payment_refunds_one_active_uidx
    on checkout.payment_refunds (payment_id)
    where status in ('REFUND_PENDING', 'REFUNDED');

create index if not exists payment_refunds_due_idx
    on checkout.payment_refunds (next_attempt_at)
    where status = 'REFUND_PENDING';

create index if not exists payment_refunds_order_idx
    on checkout.payment_refunds (order_id);

create index if not exists payment_refunds_rzp_refund_idx
    on checkout.payment_refunds (razorpay_refund_id)
    where razorpay_refund_id <> '';

create table if not exists checkout.payment_adjustments (
    adjustment_id text primary key,
    payment_id    text not null references checkout.payments (id) on delete cascade,
    order_id      text not null references checkout.orders (order_id) on delete cascade,
    user_id       text not null,
    kind          text not null check (kind in ('COD_REVERSAL')),
    amount_paisa  bigint not null check (amount_paisa <> 0),
    reason        text not null default '',
    actor_id      text not null default '',
    actor_role    text not null default '',
    created_at    timestamptz not null default now()
);

-- A collected COD payment is reversed at most once, and the original payments row is immutable.
create unique index if not exists payment_adjustments_payment_kind_uidx
    on checkout.payment_adjustments (payment_id, kind);

create index if not exists payment_adjustments_order_idx
    on checkout.payment_adjustments (order_id);

alter table checkout.orders
    add column if not exists cancellation_reason text not null default '',
    add column if not exists cancelled_at timestamptz;
