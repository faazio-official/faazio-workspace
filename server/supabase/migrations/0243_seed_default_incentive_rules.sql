-- 0243: bootstrap default delivery.incentive_rules rows (0239 shipped the table with no seed).
-- Idempotent: existing rules (admin-edited or not) are left untouched.

insert into delivery.incentive_rules (rule_id, title, metric, threshold, bonus_paisa, active)
values
  ('rule-daily-5',  '5 orders in a day',  'DAILY_ORDERS',   5,  5000, true),
  ('rule-daily-10', '10 orders in a day', 'DAILY_ORDERS',  10, 12000, true),
  ('rule-weekly-50', '50 orders in a week', 'WEEKLY_ORDERS', 50, 40000, true)
on conflict (rule_id) do nothing;
