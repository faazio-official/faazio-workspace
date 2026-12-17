-- 0248 — Seed the Pharma home layout pointer (the 0153 seed never reached production).
--
-- Why
--   `0153` inserted the `pharma`/`home` bootstrap version but, like the rest of its seeds, it never
--   ran on the production database (see `0159`, which only patched pointers that already existed).
--   With no `admins.sdui_layout_pointers` row, `GET /sdui/layout?vertical=pharma&screen=home`
--   answers `404 sdui_layout_missing` and every Super Admin Studio open logs a failed read.
--
-- What this does
--   Ensures the scope has a live document: when no version exists it inserts the canonical
--   `hero_pharma` bootstrap row (the same id `0153` used), then points the scope at the newest
--   version. A scope an operator already published is never touched.
--
-- SAFETY: additive and idempotent — a scope with a pointer is left alone, so a re-run writes
-- nothing. History is never rewritten.

do $$
declare
  v_version_id uuid;
begin
  if exists (
    select 1 from admins.sdui_layout_pointers
     where vertical = 'pharma' and screen = 'home' and district_id is null
  ) then
    return;
  end if;

  select v.id
    into v_version_id
    from admins.sdui_layout_versions v
   where v.vertical = 'pharma' and v.screen = 'home' and v.district_id is null
   order by v.version_num desc
   limit 1;

  if v_version_id is null then
    insert into admins.sdui_layout_versions
      (id, vertical, screen, district_id, version_num, schema_version, payload, note, published_by)
    values (
      '5d0c3f7e-1a41-4c8e-9a77-0148f00d0004',
      'pharma', 'home', null, 1, '1.2',
      $json${
        "schema_version": "1.2",
        "header_theme": {
          "background_hex": "#14B8A6",
          "search_bar_bg_hex": "#FFFFFF",
          "status_bar_style": "dark"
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
              "aspect_ratio": "7:2"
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
    returning id into v_version_id;
  end if;

  insert into admins.sdui_layout_pointers
    (vertical, screen, district_id, version_id, epoch, updated_by)
  values ('pharma', 'home', null, v_version_id, 1, 'migration0248');
end $$;
