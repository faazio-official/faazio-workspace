-- 0181 — Sealed copy of passwords a superadmin issues, so the credentials console can show them.
--
-- admins.portal_users.password_hash stays the sign-in authority and is Argon2id (one-way), so an
-- existing password cannot be displayed. password_view holds an AES-256-GCM ciphertext of a password
-- only when a superadmin issued it (create, reset, seller / sub-user mint) — the value the
-- credentials page's View action reveals. A password the holder sets themselves clears the column,
-- so a self-chosen secret is never readable from the console.
--
-- Ciphertext, not plaintext: a stolen database alone yields nothing without PORTAL_PEPPER.
-- Idempotent.

begin;

alter table admins.portal_users
  add column if not exists password_view text;

commit;
