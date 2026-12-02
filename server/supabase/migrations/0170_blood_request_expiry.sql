-- 0170_blood_request_expiry.sql
-- Why: an Ask-Blood request is now posted with a shelf life the requester picks (1, 2, 5 or 7 days).
-- `expires_at` is that deadline; the board hides a request past it immediately (`expires_at > now()`),
-- and the gateway's hourly sweeper deletes the row so the contact/address PII leaves the database.
-- Legacy rows keep a NULL expires_at and stay listed until an admin removes them.
alter table blood.requests add column if not exists expires_at timestamptz;

comment on column blood.requests.expires_at is
  'Deadline chosen on Ask Blood (1/2/5/7 days); NULL for legacy rows with no shelf life.';

create index if not exists blood_requests_expires_idx
  on blood.requests (expires_at)
  where expires_at is not null;
