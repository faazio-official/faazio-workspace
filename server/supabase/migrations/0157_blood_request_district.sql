-- 0157_blood_request_district.sql
-- Why: a blood request is now a district broadcast instead of a hand-picked donor match. The
-- requesting user picks a district from the master list, the gateway derives city/state from it
-- (client text is never trusted) and fans `BLOOD_REQUEST_NEW` out to every customer app user whose
-- `checkout.users.district_code` matches. Legacy city-only rows keep a NULL district_code.
alter table blood.requests add column if not exists district_code text;

comment on column blood.requests.district_code is
  'admins.district_master.district_code the request broadcasts to; NULL for legacy city-only rows.';

create index if not exists blood_requests_district_idx
  on blood.requests (district_code, posted_at desc)
  where district_code is not null;
