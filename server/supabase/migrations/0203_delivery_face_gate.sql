-- Faazio — on-device face registration & recognition gate for the delivery-partner app.
--
-- Authority: docs/architecture/db-schema.md §12 (delivery context),
-- docs/architecture/monolith-breakdown.md §1 (delivery rows),
-- docs/user-interaction-workflow/delivery/identity/face-gate.md.
--
-- The embedding is a 192-float L2-normalized vector computed ON-DEVICE (MobileFaceNet TFLite);
-- no face image is ever uploaded or stored. The gateway is the only writer: register is refused
-- while face_embedding is NOT NULL (a friend can never overwrite a registered rider's face — only
-- a Super Admin reset clears it), verify compares cosine similarity and stamps face_verified_at.
--
-- Additive only (never rewrites 0001–0202). Idempotent; apply from a dev terminal via
-- server/supabase/apply-migration.sh per docs/RUNBOOKS/DATABASE_MIGRATIONS.md. Never auto-run on Render.

alter table delivery.delivery_boys
  add column if not exists face_embedding   real[]     null,
  add column if not exists face_registered_at timestamptz null,
  add column if not exists face_verified_at   timestamptz null;

-- An embedding, when present, is exactly 192 dims and L2-normalized (each |component| <= 1 and the
-- squared norm ~ 1). The check keeps a corrupted client payload out of the store; the handler
-- validates the vector before this row is ever written.
do $$ begin
  alter table delivery.delivery_boys add constraint delivery_boys_face_embedding_192
    check (face_embedding is null or array_length(face_embedding, 1) = 192);
exception when duplicate_object then null; end $$;

-- Super-admin reset (the only writer allowed to clear a registration) also clears the timestamp.
comment on column delivery.delivery_boys.face_embedding is
  '192-float L2-normalized MobileFaceNet embedding captured on-device; null until the rider registers; only a Super Admin reset clears it';
