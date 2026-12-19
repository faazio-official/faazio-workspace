-- 0256 — Taluk zone seed columns: legacy-placeholder marker and operator pincode tags.
--
-- Why: seed-zones replaces the active districts' 0245 one-zone-per-district placeholders with
-- real taluk zones tiled at H3 resolution 8. A placeholder kept only because live work still
-- references it needs a durable marker separate from its mutable name/status, and operators tag
-- zones with the pincodes they serve (display/ops metadata; zone_h3_cells stays the boundary).
--
-- Additive and idempotent. Gateway (service_role) only; no client grants.

alter table delivery.zones
  add column if not exists is_legacy_placeholder boolean not null default false,
  add column if not exists pincodes text[] not null default '{}';

comment on column delivery.zones.is_legacy_placeholder is
  'True for a 0245 district-code placeholder kept (PAUSED, is_active = false, cells stripped) because live work still references it.';

comment on column delivery.zones.pincodes is
  'Operator-managed pincode tags served by this zone (display/ops only; delivery.zone_h3_cells is the boundary authority).';
