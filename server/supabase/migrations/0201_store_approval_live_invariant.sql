-- 0201_store_approval_live_invariant.sql — a store may only be live while its approval_status is
-- ACTIVE. Seller writes already tie the two together (directory.SetStoreLive / UpdateStore, and
-- sellers.UpdateStoreApplication derives is_live from the approval verdict), but nothing stopped a
-- row from being born live: CreateStore defaulted `live := true` for a store created with
-- approval_status = 'PENDING_REVIEW'. This makes the database the authority for the invariant and
-- backfills the rows created before it existed.

update directory.stores
   set is_live = false
 where approval_status <> 'ACTIVE'
   and is_live;

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conrelid = 'directory.stores'::regclass
       and conname = 'stores_live_requires_active_approval'
  ) then
    alter table directory.stores
      add constraint stores_live_requires_active_approval
      check (not is_live or approval_status = 'ACTIVE');
  end if;
end $$;
