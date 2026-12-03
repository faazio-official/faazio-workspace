-- Portal /admin/super/users lists the customer directory newest-joined first
-- (checkout.users_admin ordered by created_at desc, user_id asc). This index serves that ordering
-- on the base table, so the paged listing and its totals stop sorting the whole users table.
-- Same access model as users_state_idx/users_district_idx: service_role only, no grants change.

create index if not exists users_created_idx
  on checkout.users (created_at desc, user_id);
