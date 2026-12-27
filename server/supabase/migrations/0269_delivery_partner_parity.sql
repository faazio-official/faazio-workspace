-- 0269_delivery_partner_parity.sql
-- Delivery Partner parity slice: additive slot metadata, go-online gate config (per-hub QR and
-- login radius), rider app preferences, Pocket withdrawal ledger config, and config-driven
-- partner content (stories, training videos, audio guides, benefit flags, fleet coach, assets,
-- agreements). Every content/benefit surface defaults to is_enabled = false so the app shows an
-- honest empty/disabled state until Ops supplies real content.
--
-- Additive and idempotent: safe to re-run. No destructive changes, no data rewrite.

-- ---------------------------------------------------------------- rider app preferences
alter table delivery.delivery_boys
  add column if not exists dark_theme boolean not null default false,
  add column if not exists app_language text not null default 'en',
  add column if not exists audio_language text not null default 'en',
  add column if not exists support_language text not null default 'en',
  add column if not exists order_alert_sound text not null default 'default',
  add column if not exists fleet_coach_id text;

comment on column delivery.delivery_boys.dark_theme is
  'Persisted delivery-partner app theme preference (false = light reference palette).';
comment on column delivery.delivery_boys.order_alert_sound is
  'Selected full-screen order alert chime key; default chime applies when absent.';

-- ---------------------------------------------------------------- go-online gate config per zone/hub
alter table delivery.zones
  add column if not exists qr_scan_required boolean not null default false,
  add column if not exists base_store_id text,
  add column if not exists base_store_name text not null default '',
  add column if not exists base_store_latitude double precision,
  add column if not exists base_store_longitude double precision,
  add column if not exists login_radius_m integer not null default 250
    check (login_radius_m between 25 and 5000),
  add column if not exists qr_token_hash text not null default '';

comment on column delivery.zones.qr_token_hash is
  'SHA-256 hex of the store QR payload when qr_scan_required is true; empty means no token provisioned yet.';

comment on column delivery.zones.qr_scan_required is
  'When true, going online at this hub requires scanning the store QR; default false for multi-store zones.';
comment on column delivery.zones.login_radius_m is
  'Radius in metres within which a rider must be to the zone base store/centroid to go online.';

-- ---------------------------------------------------------------- slot booking metadata
alter table delivery.rider_slot_bookings
  add column if not exists tier text not null default 'REGULAR',
  add column if not exists no_min_login_hours boolean not null default false,
  add column if not exists break_minutes integer not null default 0
    check (break_minutes between 0 and 600),
  add column if not exists unlock_at timestamptz,
  add column if not exists est_min_paisa int8,
  add column if not exists est_max_paisa int8,
  add column if not exists payout_disclaimer text not null default '',
  add column if not exists base_store_id text;

comment on column delivery.rider_slot_bookings.tier is
  'Gig tier shown to the rider: REGULAR | SUPER | FREE.';

-- Per-slot operator overrides (additive config; absent rows keep computed defaults).
create table if not exists delivery.slot_overrides (
  zone_id             text not null,
  slot_date           date not null,
  slot_hour           smallint not null check (slot_hour between 0 and 23),
  tier                text not null default 'REGULAR',
  no_min_login_hours  boolean not null default false,
  break_minutes       integer not null default 0 check (break_minutes between 0 and 600),
  unlock_at           timestamptz,
  est_min_paisa       int8,
  est_max_paisa       int8,
  payout_disclaimer   text not null default '',
  base_store_id       text,
  updated_at          timestamptz not null default now(),
  primary key (zone_id, slot_date, slot_hour)
);

comment on table delivery.slot_overrides is
  'Optional per-zone/slot operator metadata (tier, unlock time, estimates, disclaimer) merged into GET /delivery/slots and copied onto bookings.';

-- ---------------------------------------------------------------- Pocket / withdrawals
alter table delivery.payout_settings
  add column if not exists withdraw_min_paisa int8 not null default 10000
    check (withdraw_min_paisa >= 0),
  add column if not exists withdraw_enabled boolean not null default false;

create table if not exists delivery.pocket_withdrawals (
  withdrawal_id    text primary key,
  rider_id         text not null references delivery.delivery_boys (rider_id) on delete cascade,
  amount_paisa     int8 not null check (amount_paisa > 0),
  status           text not null default 'REQUESTED'
    check (status in ('REQUESTED', 'PROCESSING', 'PAID', 'REJECTED', 'CANCELLED')),
  idempotency_key  text,
  note             text not null default '',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create unique index if not exists pocket_withdrawals_idem_uniq
  on delivery.pocket_withdrawals (rider_id, idempotency_key)
  where idempotency_key is not null and status in ('REQUESTED', 'PROCESSING', 'PAID');
create index if not exists pocket_withdrawals_rider_idx
  on delivery.pocket_withdrawals (rider_id, created_at desc);

-- ---------------------------------------------------------------- config-driven partner content
create table if not exists delivery.partner_benefits (
  benefit_key  text primary key,
  title        text not null,
  description  text not null default '',
  is_enabled   boolean not null default false,
  sort_order   integer not null default 0,
  config       jsonb not null default '{}'::jsonb,
  updated_at   timestamptz not null default now()
);

insert into delivery.partner_benefits (benefit_key, title, description, is_enabled, sort_order) values
  ('referral_program',           'Refer & earn',             'Referral banner and cap shown only when Ops enables the program.', false, 10),
  ('super_gigs',                 'Super Gigs',               'Elevated-incentive gig badge and promo card.', false, 20),
  ('ev_rental',                  'Rent an EV',               'Electric vehicle rental partner options.', false, 30),
  ('doctor_visit',               'Doctor visit at store',    'On-site doctor visit benefit.', false, 40),
  ('medical_insurance',          'Medical insurance',        'Partner medical insurance cover.', false, 50),
  ('free_doctor_consultation',   'Free doctor consultation', 'Tele/on-site doctor consultation benefit.', false, 60),
  ('eshram',                     'e-Shram',                  'e-Shram registration benefit.', false, 70),
  ('voice_guide',                'Voice guide',              'Localized audio guide shown on gate pop-ups.', false, 80),
  ('videos_for_you',             'Videos for you',           'Partner training videos rail.', false, 90),
  ('fleet_coach',                'Your fleet coach',         'Assigned fleet coach contact.', false, 100),
  ('withdrawals',                'Pocket withdrawals',       'Rider-initiated pocket withdrawals.', false, 110),
  ('assets',                     'Assets',                   'Assigned partner assets list.', false, 120),
  ('agreements',                 'Agreement',                'Signed partner agreement viewer.', false, 130)
on conflict (benefit_key) do nothing;

create table if not exists delivery.partner_stories (
  story_id    text primary key,
  title       text not null,
  media_url   text not null,
  thumb_url   text not null default '',
  is_enabled  boolean not null default false,
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now()
);

create table if not exists delivery.partner_training_videos (
  video_id         text primary key,
  title            text not null,
  video_url        text not null,
  thumb_url        text not null default '',
  duration_seconds integer not null default 0 check (duration_seconds >= 0),
  view_count       integer not null default 0 check (view_count >= 0),
  like_count       integer not null default 0 check (like_count >= 0),
  is_enabled       boolean not null default false,
  sort_order       integer not null default 0,
  created_at       timestamptz not null default now()
);

create table if not exists delivery.partner_audio_guides (
  guide_id    text primary key,
  language    text not null default 'en',
  title       text not null,
  audio_url   text not null,
  is_enabled  boolean not null default false,
  created_at  timestamptz not null default now()
);

create table if not exists delivery.fleet_coaches (
  coach_id    text primary key,
  name        text not null,
  phone       text not null default '',
  zone_id     text,
  is_enabled  boolean not null default false,
  created_at  timestamptz not null default now()
);

create table if not exists delivery.rider_assets (
  asset_id    text primary key,
  rider_id    text not null references delivery.delivery_boys (rider_id) on delete cascade,
  name        text not null,
  kind        text not null default '',
  details     text not null default '',
  assigned_at timestamptz not null default now()
);
create index if not exists rider_assets_rider_idx on delivery.rider_assets (rider_id, assigned_at desc);

create table if not exists delivery.rider_agreements (
  agreement_id text primary key,
  rider_id     text not null references delivery.delivery_boys (rider_id) on delete cascade,
  title        text not null,
  pdf_url      text not null,
  signed_at    timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists rider_agreements_rider_idx on delivery.rider_agreements (rider_id, created_at desc);

-- ---------------------------------------------------------------- notification category tag
alter table notifications.outbox
  add column if not exists category text not null default 'GENERAL';

comment on column notifications.outbox.category is
  'Coarse inbox tag (OFFERS, SHIFT, PAYOUT, SAFETY, GENERAL) for the partner Updates tab.';

-- ---------------------------------------------------------------- RLS (Supabase only)
-- Direct client reads are deny-all except the rider-owned ledger rows; the gateway (service_role)
-- is the real enforcer.
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'auth')
     or not exists (select 1 from pg_roles where rolname = 'authenticated') then
    return;
  end if;

  execute 'alter table delivery.pocket_withdrawals enable row level security';
  execute 'drop policy if exists pocket_withdrawals_read on delivery.pocket_withdrawals';
  execute $p$create policy pocket_withdrawals_read on delivery.pocket_withdrawals for select to authenticated
    using (rider_id = delivery.current_rider_id() or delivery.is_super())$p$;

  execute 'alter table delivery.rider_assets enable row level security';
  execute 'drop policy if exists rider_assets_read on delivery.rider_assets';
  execute $p$create policy rider_assets_read on delivery.rider_assets for select to authenticated
    using (rider_id = delivery.current_rider_id() or delivery.is_super())$p$;

  execute 'alter table delivery.rider_agreements enable row level security';
  execute 'drop policy if exists rider_agreements_read on delivery.rider_agreements';
  execute $p$create policy rider_agreements_read on delivery.rider_agreements for select to authenticated
    using (rider_id = delivery.current_rider_id() or delivery.is_super())$p$;

  execute 'alter table delivery.partner_benefits enable row level security';
  execute 'alter table delivery.partner_stories enable row level security';
  execute 'alter table delivery.partner_training_videos enable row level security';
  execute 'alter table delivery.partner_audio_guides enable row level security';
  execute 'alter table delivery.fleet_coaches enable row level security';
  execute 'alter table delivery.slot_overrides enable row level security';
end;
$$;
