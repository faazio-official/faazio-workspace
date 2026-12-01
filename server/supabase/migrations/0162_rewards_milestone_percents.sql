-- Faazio — server-driven streak milestones (superadmin-editable) + streak achievement tracking.
-- Authority: docs/architecture/db-schema.md §rewards, monolith-breakdown.md §1 (rewards context).
--
-- The day-6 milestone percent was frozen in @data/rewards (5%). It becomes a knob on the single
-- rewards.rates row, edited from the superadmin console. The day-7 percent stays
-- rewards.rates.discount_card_percent (already editable) — the completed streak is the card.
-- rewards.ledger gains streak_day so the server records which streak day a STREAK entry reached
-- (day 6 milestone and day 7 card grant), powering the superadmin "streak achievers" view.

alter table rewards.rates
  add column if not exists milestone_6_percent int4 not null default 5
    check (milestone_6_percent >= 0 and milestone_6_percent <= 90);

alter table rewards.ledger
  add column if not exists streak_day int4 null;
