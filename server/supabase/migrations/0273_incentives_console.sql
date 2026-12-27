-- 0273_incentives_console.sql
-- Soft-archive for the Super Admin incentive CRUD. Archived rules disappear from admin and rider
-- reads and can never accrue again, while delivery.rider_incentives rows that reference the rule
-- stay intact (rule_id is ON DELETE RESTRICT). Additive only.

alter table delivery.incentive_rules
  add column if not exists archived_at timestamptz,
  add column if not exists archived_by text not null default '';

-- Legacy ARCHIVED rows (status written by earlier tooling) become archive-consistent so the
-- console hides them the same way a DELETE does.
update delivery.incentive_rules
   set archived_at = coalesce(archived_at, now()), active = false
 where status = 'ARCHIVED' and archived_at is null;

create index if not exists incentive_rules_live_idx
  on delivery.incentive_rules (created_at desc)
  where archived_at is null;
