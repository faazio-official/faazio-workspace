-- 0274: face-gate hardening — Valkey-only challenge nonces + post-approval enrollment.
--
-- 1) delivery.face_challenges is deprecated: challenge nonces now live only in Valkey with an
--    atomic GETDEL consume (cache.FaceChallengeRecord). The table is retained (never dropped —
--    no destructive change to historical data) but is no longer written or read by the gateway.
-- 2) delivery.face_verification_logs gains the permanent decision audit fields: nonce_hash (a
--    SHA-256 fingerprint of the consumed nonce, never the raw nonce) and model_version. No raw
--    embeddings or PII are added.
-- 3) Rider status guard reminder: biometric anchor enrollment (delivery_boys.face_embedding_anchor)
--    is allowed only post-approval (VERIFIED / ACTIVE); enforced in handler.canEnrolFace, and
--    ApproveProfile no longer requires a pre-approval anchor.

comment on table delivery.face_challenges is
  'DEPRECATED (0274): face challenge nonces moved to Valkey GETDEL (cache/face_challenge.go). Retained for history; not written by the gateway.';

alter table delivery.face_verification_logs
  add column if not exists nonce_hash text,
  add column if not exists model_version text;

create index if not exists face_verification_logs_nonce_idx
  on delivery.face_verification_logs (nonce_hash)
  where nonce_hash is not null;

comment on column delivery.face_verification_logs.nonce_hash is
  'SHA-256 of the consumed challenge nonce (audit fingerprint; raw nonce never stored).';
comment on column delivery.face_verification_logs.model_version is
  'On-device embedding + liveness model pair used for this decision (default mobilefacenet-192+tflite-minifasnetv2).';
