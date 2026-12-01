-- Faazio — server-side autosave of in-progress "Sell with us" onboarding drafts (0163).
--
-- Authority: docs/architecture/db-schema.md §sellers, monolith-breakdown.md §1 (sellers context),
-- docs/user-interaction-workflow/customer/sell-with-us/.
--
-- Why: the customer app autosaves the onboarding form on the device, so a half-filled application
-- survives leaving the screen. Support cannot see it. This table holds the same draft reduced to the
-- contact identity support needs (owner name, phone, shop name, step) so the superadmin console can
-- show "N sellers started and stopped", follow up, and quantify the drop-off.
--
-- Privacy: deliberately minimal. KYC numbers, documents, bank details, PAN/GSTIN, addresses and
-- captured photos are NEVER mirrored here — they stay on the device until the merchant submits the
-- real application (POST /sellers). One row per signed-in account, replaced on every autosave.

create table if not exists sellers.drafts (
  user_id       text primary key,
  owner_name    text not null default '',
  contact_phone text not null default '',
  shop_name     text not null default '',
  step          int4 not null default 1 check (step between 1 and 9),
  updated_at    timestamptz not null default now()
);

create index if not exists seller_drafts_updated_idx on sellers.drafts (updated_at desc);
