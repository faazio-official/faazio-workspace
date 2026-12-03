-- 0183 — Coarse device label on a portal session, so the superadmin console can show which
-- devices a seller is signed in on (docs/architecture/db-schema.md §portal_sessions).
-- The raw User-Agent is never stored: the gateway parses it once at sign-in/rotation into a short
-- label ("Chrome · Windows", "Faazio seller app · Android"). Empty on rows created before this
-- migration — those devices still list, labelled "Unknown device".
alter table admins.portal_sessions
  add column if not exists device_label text not null default '';

-- Active-device reads group one seller's live families, newest activity first.
create index if not exists portal_sessions_active_idx
  on admins.portal_sessions (user_id, last_seen_at desc)
  where revoked_at is null;
