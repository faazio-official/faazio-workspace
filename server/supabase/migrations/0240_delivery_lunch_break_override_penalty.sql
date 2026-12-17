-- 0240: lunch-break slot rule + manual-override pay penalty.
-- The lunch-break hour and the −₹100 override penalty live on the admin rate card
-- (delivery.payout_settings), so ops can move them without a code change.

alter table delivery.payout_settings
  add column if not exists lunch_break_hour smallint not null default 13
    check (lunch_break_hour between 0 and 23),
  add column if not exists override_penalty_paisa int not null default 10000
    check (override_penalty_paisa >= 0);

create table if not exists delivery.rider_penalties (
  penalty_id   text primary key,
  rider_id     text not null references delivery.delivery_boys(rider_id) on delete cascade,
  blackmark_id text not null default '',
  order_id     text not null default '',
  reason       text not null,
  paisa        int  not null check (paisa > 0),
  status       text not null default 'OPEN' check (status in ('OPEN','WAIVED')),
  created_by   text not null default '',
  created_at   timestamptz not null default now()
);

create index if not exists idx_rider_penalties_rider
  on delivery.rider_penalties (rider_id, status);
