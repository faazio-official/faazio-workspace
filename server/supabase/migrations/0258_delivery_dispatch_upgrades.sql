-- 0258 — Dispatch upgrades: JIT hold, rider offer cooldown and drop photo proof.
--
-- Why:
--   1. checkout.orders.estimated_prep_mins (0213) is a promise, but nothing stored when the
--      shop's prep ends and a rider should start heading in. prep_time_minutes holds the
--      shop-chosen prep time for THIS order and dispatch_after_at = accepted_at +
--      prep_time_minutes - rider approach buffer.
--   2. A rider who explicitly declines offers repeatedly (never a network drop or timeout)
--      gets a gentle pause instead of a fine: explicit_reject_streak counts consecutive
--      active declines and offer_pause_until is when offers resume (auto-lifted when no other
--      free rider is available).
--   3. A rider may upload a contactless drop photo proof before sliding to deliver; the
--      private R2 object key is stored on the delivery job and projected to the admin drawer.
--   4. delivery_orders.surge_amount_paisa / surge_expires_at keep the per-order snapshot of the
--      zone's manual surge so a later admin edit never rewrites a completed payout.
--
-- Additive and idempotent. Gateway (service_role) only; no client grants.

alter table checkout.orders
  add column if not exists prep_time_minutes smallint
    check (prep_time_minutes is null or prep_time_minutes between 0 and 180),
  add column if not exists dispatch_after_at timestamptz;

comment on column checkout.orders.prep_time_minutes is
  'Per-order prep time chosen by the seller from the order screen (10/15/20 or +5 min presets).';
comment on column checkout.orders.dispatch_after_at is
  'Earliest time the dispatch worker should offer this order to a rider: accepted_at + prep_time - approach buffer, clamped to now for short prep times.';

create index if not exists orders_dispatch_after_idx
  on checkout.orders (dispatch_after_at)
  where dispatch_after_at is not null;

alter table delivery.delivery_boys
  add column if not exists explicit_reject_streak int not null default 0
    check (explicit_reject_streak >= 0),
  add column if not exists offer_pause_until timestamptz;

comment on column delivery.delivery_boys.explicit_reject_streak is
  'Consecutive explicit rider declines (active skips), reset on accept. 3 in a row pauses offers for 5 minutes; never a rupee fine.';
comment on column delivery.delivery_boys.offer_pause_until is
  'Offer cooldown after 3 consecutive explicit declines; auto-lifted when no other free rider is available in the zone/spillover ring.';

alter table delivery.delivery_orders
  add column if not exists drop_photo_key text;

comment on column delivery.delivery_orders.drop_photo_key is
  'Optional private R2 object key for the contactless drop proof photo (compressed client-side, shown in the Super Admin order detail drawer).';

-- Per-order snapshot of the zone surge/fee at assignment, so editing the zone later never
-- rewrites a completed payout.
alter table delivery.delivery_orders
  add column if not exists surge_amount_paisa int not null default 0 check (surge_amount_paisa >= 0),
  add column if not exists surge_expires_at timestamptz;

comment on column delivery.delivery_orders.surge_amount_paisa is
  'Manual zone surge snapshot (paisa) at offer/accept time; 0 when no manual surge was active.';
