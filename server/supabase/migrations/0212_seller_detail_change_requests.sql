-- 0212_seller_detail_change_requests.sql — seller-filed bank-account / COD / shop-detail change
-- requests with a Super Admin review queue, plus the per-shop cash-on-delivery switch.
--
-- Authority: docs/architecture/db-schema.md §12 (sellers), §8 (directory), 0049 (fee requests —
-- the shape this table copies), 0199 (the store's manual status, which this table must not bypass).
--
-- Product rule: a change that moves money or a customer-facing promise is not applied by the seller.
-- They file a request; a SUPER_ADMIN applies or rejects it, and the applied value is written by the
-- gateway in the same transaction that marks the request APPROVED. The current value is captured on
-- the row as `current_snapshot` so a reviewer sees a real before/after and a seller can never retype
-- the "before" they claim.
--
-- BANK_ACCOUNT: sellers.bank_accounts stays a single (masked) row per seller — approving replaces
-- it. COD_SETTINGS / SHOP_DETAILS: directory.stores.accepts_cod and the shop profile columns.
-- Additive only: no historical migration is rewritten.

alter table directory.stores
  add column if not exists accepts_cod boolean not null default true;

comment on column directory.stores.accepts_cod is
  'Whether the shop takes cash on delivery (0212). Changed only through an approved seller change request.';

create table if not exists sellers.seller_detail_change_requests (
  request_id        text primary key,
  seller_id         text not null references sellers.sellers (seller_id) on delete cascade,
  store_id          text references directory.stores (id) on delete set null,
  request_type      text not null
                      check (request_type in ('BANK_ACCOUNT', 'COD_SETTINGS', 'SHOP_DETAILS')),
  -- The value in force when the seller filed the request, captured server-side from the DB.
  current_snapshot  jsonb not null default '{}'::jsonb,
  -- Only the fields the seller asked to change; an absent key means "leave as it is".
  requested_payload jsonb not null default '{}'::jsonb,
  seller_note       text not null default '' check (char_length(seller_note) <= 500),
  status            text not null default 'PENDING'
                      check (status in ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  reviewed_by       text,
  reviewed_at       timestamptz,
  review_reason     text not null default '',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index if not exists seller_detail_change_requests_status_idx
  on sellers.seller_detail_change_requests (status, created_at desc);
create index if not exists seller_detail_change_requests_seller_idx
  on sellers.seller_detail_change_requests (seller_id, created_at desc);

-- One open request per shop field group: a second tap on "Bank" does not queue two decisions for
-- the same account (mirrors 0049's one-PENDING rule).
create unique index if not exists seller_detail_change_requests_one_pending_idx
  on sellers.seller_detail_change_requests (seller_id, request_type)
  where status = 'PENDING';

-- Read policy: the seller's own rows, a super admin, and — where the district predicate still
-- exists — the admin who reviews that seller. The predicate is probed before it is used: a database
-- where 0210 dropped `is_state_admin_for` must still apply this file (the gateway reads these rows
-- with the service role, so the policy is defence in depth, never the only gate).
do $$
declare
  admin_branch text := '';
begin
  if exists (
    select 1 from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'sellers' and p.proname = 'is_admin_for'
  ) then
    admin_branch := ' or exists (select 1 from sellers.sellers s
                                   where s.seller_id = seller_detail_change_requests.seller_id
                                     and sellers.is_admin_for(s.state_code, coalesce(s.district_code, '''')))';
  end if;

  if exists (select 1 from pg_namespace where nspname = 'auth')
     and exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on sellers.seller_detail_change_requests to authenticated;
    execute 'alter table sellers.seller_detail_change_requests enable row level security';
    execute 'drop policy if exists seller_detail_request_read on sellers.seller_detail_change_requests';
    execute 'create policy seller_detail_request_read on sellers.seller_detail_change_requests
               for select to authenticated
               using (seller_id = sellers.current_seller_id() or sellers.is_super()'
                 || admin_branch || ')';
  end if;
end;
$$;
