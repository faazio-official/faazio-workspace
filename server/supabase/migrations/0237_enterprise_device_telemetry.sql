-- 0237 — Enterprise device telemetry on a portal session (docs/architecture/db-schema.md §portal_sessions).
-- 0038 recorded only one-way hashes (ip_hash, ua_hash) and 0183 a coarse device_label. This migration
-- adds the structured client surface the Super Admin devices board renders: which KIND of client
-- signed in (the Android/iOS native WebView shell vs a plain browser), the hardware model, the OS
-- version, the app/browser identity, the persistent client device id and a privacy-safe masked IP.
--
-- Privacy stays where 0032/0038 put it: no raw IP, no raw User-Agent, no raw device secret. The
-- device fingerprint arrives from the client already random (a per-install UUID, not a hardware
-- serial) and is length-capped here; the masked IP keeps only the network prefix (103.48.xx.xx).
--
-- Completely additive: every column is NOT NULL with a neutral default, so rows minted before this
-- migration keep listing ("Unknown device" labels render from empty fields, exactly as 0183 did).

alter table admins.portal_sessions
  add column if not exists client_kind       text not null default 'WEB_BROWSER',
  add column if not exists device_model      text not null default '',
  add column if not exists os_info           text not null default '',
  add column if not exists browser_or_app    text not null default '',
  add column if not exists device_fingerprint text not null default '',
  add column if not exists ip_masked         text not null default '';

-- The devices board filters/renders by client kind; a partial index keeps the active-device read
-- (0183's portal_sessions_active_idx) from widening.
create index if not exists portal_sessions_client_kind_idx
  on admins.portal_sessions (client_kind)
  where revoked_at is null;

comment on column admins.portal_sessions.client_kind is
  'Which client signed in: ANDROID_SHELL (native WebView), IOS_SHELL or WEB_BROWSER.';
comment on column admins.portal_sessions.device_model is
  'Human-readable hardware model, e.g. "Samsung SM-S918B" or "Desktop Chrome". Never a serial.';
comment on column admins.portal_sessions.os_info is
  'Operating system + version, e.g. "Android 15", "Windows 11", "macOS 15".';
comment on column admins.portal_sessions.browser_or_app is
  'Client identity + version, e.g. "Faazio Seller App v1.0.8" or "Chrome 131".';
comment on column admins.portal_sessions.device_fingerprint is
  'Client-generated persistent per-install UUID (Keychain/localStorage). Random, never hardware-derived.';
comment on column admins.portal_sessions.ip_masked is
  'Privacy-masked client IP (network prefix only, e.g. 103.48.xx.xx) shown beside ip_hash.';
