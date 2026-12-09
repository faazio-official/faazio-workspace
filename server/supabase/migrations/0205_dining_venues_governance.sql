-- 0205_dining_venues_governance.sql — a dining venue is only visible while it is live and approved.
--
-- Authority: FOOD_VS_MART_FORENSIC_AUDIT.md §1 (A1/A2), docs/RUNBOOKS/DATABASE_MIGRATIONS.md.
--
-- Why: `directory.stores` carries the governance invariant (0201: `is_live` is only legal on
-- `approval_status = 'ACTIVE'`) but `directory.dining_venues` carried no verdict at all, so `GET /venues`
-- served every row however it came to exist, and approving a Food shop never produced (or suspended) its
-- venue row. These two columns give a venue the same two facts a store has; the gateway mirrors them
-- from the store on approve / suspend / edit / cover, and reads them on every venue list and detail.
--
-- Contract:
--   * is_live         — the venue may take orders (mirrors `directory.stores.is_live`).
--   * approval_status — the review verdict (mirrors `directory.stores.approval_status`).
--   * venue_is_live_requires_active_approval — `is_live` is only legal on an ACTIVE verdict.
--
-- Additive + idempotent. Backfills today's rows (the seed venues and the 0146 demo venue) so the venue
-- feed keeps serving exactly what it served before, then mirrors the verdict of the FOOD store that
-- shares a venue's id.

begin;

alter table directory.dining_venues
  add column if not exists is_live boolean not null default false,
  add column if not exists approval_status seller_status not null default 'PENDING_REVIEW';

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conrelid = 'directory.dining_venues'::regclass
       and conname = 'venue_is_live_requires_active_approval'
  ) then
    alter table directory.dining_venues
      add constraint venue_is_live_requires_active_approval
      check (not is_live or approval_status = 'ACTIVE');
  end if;
end $$;

-- Nothing could mark a venue pending before this migration: every row that exists came from the seed
-- (0001) or the Food demo venue (0146), so publish it. A FOOD store that already shares the id is the
-- authority afterwards (the gateway's own rule, applied once for rows written before it).
update directory.dining_venues
   set is_live = true, approval_status = 'ACTIVE'
 where is_live = false
   and approval_status <> 'ACTIVE';

update directory.dining_venues v
   set is_live = s.is_live, approval_status = s.approval_status
  from directory.stores s
 where s.id = v.id
   and s.app = 'FOOD'::app_brand;

create index if not exists dining_venues_live_idx
  on directory.dining_venues (is_live, approval_status);

commit;
