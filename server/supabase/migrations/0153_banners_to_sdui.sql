-- Move every customer-app hero banner onto the SDUI control plane (migration 0153).
--
-- SUPERSEDED ON A DB THAT ALREADY PUBLISHED LAYOUTS: the seed inserts below use fixed
-- `version_num`s (food v2, home/mart/pharma v1), which collide with `sdui_layout_versions_scope_version_idx`
-- once a layout has been published through /admin/super/banners. On such a database apply
-- `0159_banner_single_hero_normalise.sql` instead — it applies the same ad-server retirement and
-- canonicalises every live layout to one hero without the conflicting seeds. This file remains the
-- correct bootstrap for a fresh database.
--
-- Before this migration a banner could be authored two ways and served from two pipelines:
--   1. `ads.campaigns` (seller self-serve wizard, `GET /ads/hero`) - read by Home / Mart / Food / Pharma,
--   2. the SDUI control plane (`admins.sdui_layout_versions`, `GET /sdui/layout`) - read by Food only.
-- The same slot could be filled by either, so what a shopper saw depended on which pipeline happened to
-- hold a LIVE row. After this migration the SDUI control plane is the only banner authority.
--
-- What this does
--   1. Seeds a PAN_INDIA `home`-screen layout for `home`, `mart`, `food` and `pharma`, carrying forward
--      the copy, posters and deep-link targets of the creative that was live in `ads.campaigns`, so
--      every surface keeps the banner it had.
--   2. Repoints the FOOD layout to a canonical `hero_food` widget. `0148` seeded `hero_rush_091`, while
--      the Banners page addresses that surface as `hero_food`; a publish therefore appended a
--      priority-2 widget that the resolver never picked, and a super-admin Food publish changed
--      nothing. The expired FESTIVE40 schedule is dropped in favour of the standing creative.
--   3. Retires the ad-server banner rows (`REJECTED`, the existing takedown state, so they stay in the
--      audit log) and deactivates their `ads.placements` rows so the seller wizard cannot offer them.
--
-- SAFETY: nothing is dropped. The `ad_placement` enum keeps its values, `ads.campaigns` keeps its rows
-- and columns (`db-schema.md` §12.14a records them as dead), and `ads.sponsored_slots` plus the anon
-- `GET /ads/live` product rails are untouched and still seller-bought.

begin;

-- 1a. Home hub banner (`HOME_HERO` -> home/home).
insert into admins.sdui_layout_versions
  (id, vertical, screen, district_id, version_num, schema_version, payload, note, published_by)
values (
  '5d0c3f7e-1a41-4c8e-9a77-0148f00d0002',
  'home', 'home', null, 1, '1.2',
  $json${
    "schema_version": "1.2",
    "header_theme": {
      "background_hex": "#1627E9",
      "search_bar_bg_hex": "#2F6BF0",
      "status_bar_style": "light"
    },
    "widgets": [
      {
        "widget_id": "hero_home",
        "type": "HERO_PROMO_BANNER",
        "slot": "hero_banner",
        "priority": 1,
        "media": {
          "kind": "image",
          "url": "https://images.unsplash.com/photo-1607083206869-4c7672e72a8a?fm=jpg&fit=crop&q=80&w=1200&h=675",
          "aspect_ratio": "16:9"
        },
        "copy": {
          "headline": "Everything Delivered",
          "body": "Mart, Food and Pharma in one order flow",
          "cta": "Shop Now"
        },
        "action": { "type": "DEEP_LINK", "route": "faazio://product/fm-m1" }
      }
    ]
  }$json$::jsonb,
  'Bootstrap PAN_INDIA home hub banner (carried over from HOME_HERO)',
  'system'
)
on conflict (id) do nothing;

-- 1b. Mart banner (`MART_HERO` -> mart/home).
insert into admins.sdui_layout_versions
  (id, vertical, screen, district_id, version_num, schema_version, payload, note, published_by)
values (
  '5d0c3f7e-1a41-4c8e-9a77-0148f00d0003',
  'mart', 'home', null, 1, '1.2',
  $json${
    "schema_version": "1.2",
    "header_theme": {
      "background_hex": "#1627E9",
      "search_bar_bg_hex": "#2F6BF0",
      "status_bar_style": "light"
    },
    "widgets": [
      {
        "widget_id": "hero_mart",
        "type": "HERO_PROMO_BANNER",
        "slot": "hero_banner",
        "priority": 1,
        "media": {
          "kind": "image",
          "url": "https://images.unsplash.com/photo-1542838132-92c53300491e?fm=jpg&fit=crop&q=80&w=1200&h=675",
          "aspect_ratio": "16:9"
        },
        "copy": {
          "headline": "Big Savings Everyday",
          "body": "Up to 50% off across the store",
          "cta": "Shop Now"
        },
        "action": { "type": "DEEP_LINK", "route": "faazio://product/fm-m1" }
      }
    ]
  }$json$::jsonb,
  'Bootstrap PAN_INDIA Mart banner (carried over from MART_HERO)',
  'system'
)
on conflict (id) do nothing;

-- 1c. Pharma banner (`PHARMA_HERO` plus the static `PharmaHeroBanner` poster -> pharma/home).
insert into admins.sdui_layout_versions
  (id, vertical, screen, district_id, version_num, schema_version, payload, note, published_by)
values (
  '5d0c3f7e-1a41-4c8e-9a77-0148f00d0004',
  'pharma', 'home', null, 1, '1.2',
  $json${
    "schema_version": "1.2",
    "header_theme": {
      "background_hex": "#1627E9",
      "search_bar_bg_hex": "#2F6BF0",
      "status_bar_style": "light"
    },
    "widgets": [
      {
        "widget_id": "hero_pharma",
        "type": "HERO_PROMO_BANNER",
        "slot": "hero_banner",
        "priority": 1,
        "media": {
          "kind": "image",
          "url": "https://images.unsplash.com/photo-1603398938378-e54eab446dde?fm=jpg&fit=crop&q=80&w=1200&h=675",
          "aspect_ratio": "16:9"
        },
        "copy": {
          "headline": "Your Health, Our Priority",
          "body": "Genuine medicines, delivered fast",
          "cta": "Order Now"
        },
        "action": { "type": "NONE" }
      }
    ]
  }$json$::jsonb,
  'Bootstrap PAN_INDIA Pharma banner (carried over from PHARMA_HERO + house poster)',
  'system'
)
on conflict (id) do nothing;

-- 1d. Food v2 under the canonical `hero_food` id, replacing the expired FESTIVE40 schedule.
insert into admins.sdui_layout_versions
  (id, vertical, screen, district_id, version_num, schema_version, payload, note, published_by)
values (
  '5d0c3f7e-1a41-4c8e-9a77-0148f00d0005',
  'food', 'home', null, 2, '1.2',
  $json${
    "schema_version": "1.2",
    "header_theme": {
      "background_hex": "#1627E9",
      "search_bar_bg_hex": "#2F6BF0",
      "status_bar_style": "light"
    },
    "widgets": [
      {
        "widget_id": "hero_food",
        "type": "HERO_PROMO_BANNER",
        "slot": "hero_banner",
        "priority": 1,
        "media": {
          "kind": "image",
          "url": "https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?fm=jpg&fit=crop&q=80&w=1200&h=675",
          "aspect_ratio": "16:9"
        },
        "copy": {
          "headline": "Biryani Festival",
          "body": "Local favourites, delivered in 30 minutes",
          "cta": "Order Now"
        },
        "action": { "type": "DEEP_LINK", "route": "faazio://venue/store-f1" }
      }
    ]
  }$json$::jsonb,
  'Canonical hero_food widget id (carried over from FOOD_HERO)',
  'system'
)
on conflict (id) do nothing;

-- 2. Point every surface at its layout. Food moves from the `0148` v1 row to this v2.
insert into admins.sdui_layout_pointers (vertical, screen, district_id, version_id, epoch, updated_by)
values
  ('home',   'home', null, '5d0c3f7e-1a41-4c8e-9a77-0148f00d0002', 1, 'system'),
  ('mart',   'home', null, '5d0c3f7e-1a41-4c8e-9a77-0148f00d0003', 1, 'system'),
  ('pharma', 'home', null, '5d0c3f7e-1a41-4c8e-9a77-0148f00d0004', 1, 'system')
on conflict do nothing;

update admins.sdui_layout_pointers
   set version_id = '5d0c3f7e-1a41-4c8e-9a77-0148f00d0005',
       epoch = epoch + 1,
       updated_by = 'system',
       updated_at = now()
 where vertical = 'food' and screen = 'home' and district_id is null;

-- 3. Retire the ad-server banner rows. REJECTED is the existing admin takedown state, so the rows
--    remain readable in the audit log rather than vanishing.
update ads.campaigns
   set status = 'REJECTED'
 where status = 'LIVE'
   and placement in ('HOME_HERO', 'MART_HERO', 'FOOD_HERO', 'PHARMA_HERO');

-- 4. The seller wizard reads `ads.placements`; deactivating the four banner rows removes them from
--    `eligiblePlacementsFor`, so no banner can be created through the seller pipeline again.
update ads.placements
   set is_active = false
 where placement in ('HOME_HERO', 'MART_HERO', 'FOOD_HERO', 'PHARMA_HERO');

commit;
