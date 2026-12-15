-- Retire the section-plane hero banner and make the SDUI widget plane the only hero source
-- (migration 0231).
--
-- Why
--   A hero could be stored twice in one layout document: as a `heroCarousel` section (with a
--   `banners` array) in `payload.sections`, and as a `HERO_PROMO_BANNER` widget in
--   `payload.widgets`. The app renders the widget plane on every surface; the old section could
--   still leak into `/sdui/home|mart|food|pharma` and paint a second banner. The Super Admin Studio
--   now authors one hero widget per surface (`hero_home`, `hero_mart`, `hero_food`, `hero_pharma`)
--   and rejects `heroCarousel` sections on publish.
--
-- What this does
--   For every live layout (every vertical, screen and district pointer):
--     1. If the widget plane has no `HERO_PROMO_BANNER`, takes the first real (https, non-Unsplash)
--        slide from a stored hero section and writes the canonical `hero_<vertical>` widget at
--        priority 1 with its 7:2 media (and its deep-link route, when authored). An existing hero
--        widget wins — the widget plane is the authority — so a poster already published there is
--        never replaced.
--     2. Removes every hero section (`kind = heroCarousel` or the legacy hero ids
--        `adBanner`/`martHero`/`foodHero`/`pharmaHero`) from `payload.sections` and strips the
--        retired `banners` key from every remaining section.
--     3. Appends one immutable version carrying the cleaned payload and repoints the scope
--        (epoch + 1). History stays readable in `/admin/super/layouts` for rollback; the gateway
--        also ignores hero sections at compile time, so an old restored version cannot render one.
--
-- SAFETY: no table or column is dropped, and `ads.campaigns` / `ads.placements` banner rows remain
-- as dead audit data (`0153` retired the ad-server pipeline). Idempotent: a scope with no hero
-- section and no `banners` key is left alone, so a re-run appends nothing.

begin;

do $$
declare
  r             record;
  payload       jsonb;
  widgets       jsonb;
  sections      jsonb;
  hero_src      jsonb;
  slide         jsonb;
  hero_widget   jsonb;
  patched       jsonb;
  canonical     text;
  image_url     text;
  route         text;
  has_hero      boolean;
  hero_sections int;
  banner_fields int;
  next_ver      int;
  new_id        uuid;
begin
  for r in
    select p.vertical, p.screen, p.district_id, v.payload, v.schema_version
      from admins.sdui_layout_pointers p
      join admins.sdui_layout_versions v on v.id = p.version_id
  loop
    payload := r.payload;
    widgets := coalesce(payload -> 'widgets', '[]'::jsonb);
    sections := coalesce(payload -> 'sections', '[]'::jsonb);
    hero_src := null;
    slide := null;
    hero_widget := null;
    canonical := 'hero_' || r.vertical;

    select count(*) filter (
             where coalesce(s ->> 'kind', '') = 'heroCarousel'
                or coalesce(s ->> 'id', '') in ('adBanner', 'martHero', 'foodHero', 'pharmaHero')
           ),
           count(*) filter (where s ? 'banners')
      into hero_sections, banner_fields
      from jsonb_array_elements(sections) as s;

    if hero_sections = 0 and banner_fields = 0 then
      continue;
    end if;

    has_hero := exists (
      select 1
        from jsonb_array_elements(widgets) as w
       where w ->> 'type' = 'HERO_PROMO_BANNER'
    );

    if not has_hero then
      select s
        into hero_src
        from jsonb_array_elements(sections) with ordinality as t(s, ord)
       where coalesce(s ->> 'kind', '') = 'heroCarousel'
          or coalesce(s ->> 'id', '') in ('adBanner', 'martHero', 'foodHero', 'pharmaHero')
       order by (coalesce(s ->> 'kind', '') = 'heroCarousel') desc, ord
       limit 1;

      if hero_src is not null then
        select b
          into slide
          from jsonb_array_elements(coalesce(hero_src -> 'banners', '[]'::jsonb))
               with ordinality as t(b, ord)
         where coalesce(b ->> 'imageUrl', '') like 'https://%'
           and coalesce(b ->> 'imageUrl', '') not ilike '%images.unsplash.com%'
         order by ord
         limit 1;

        if slide is not null then
          image_url := slide ->> 'imageUrl';
          route := btrim(coalesce(slide ->> 'route', ''));
          hero_widget := jsonb_build_object(
            'widget_id', canonical,
            'type', 'HERO_PROMO_BANNER',
            'slot', 'hero_banner',
            'priority', 1,
            'media', jsonb_build_object(
              'kind', 'image',
              'url', image_url,
              'aspect_ratio', '7:2'
            )
          );
          if route <> '' then
            hero_widget := hero_widget || jsonb_build_object(
              'action', jsonb_build_object('type', 'DEEP_LINK', 'route', route)
            );
          end if;
          widgets := jsonb_build_array(hero_widget) || widgets;
        end if;
      end if;
    end if;

    select coalesce(jsonb_agg(
             case when s ? 'banners' then s - 'banners' else s end
             order by ord
           ), '[]'::jsonb)
      into sections
      from jsonb_array_elements(sections) with ordinality as t(s, ord)
     where not (
       coalesce(s ->> 'kind', '') = 'heroCarousel'
       or coalesce(s ->> 'id', '') in ('adBanner', 'martHero', 'foodHero', 'pharmaHero')
     );

    patched := jsonb_set(payload, '{sections}', sections, true);
    if not has_hero and slide is not null then
      patched := jsonb_set(patched, '{widgets}', widgets, true);
    end if;

    if patched = payload then
      continue;
    end if;

    select coalesce(max(version_num), 0) + 1
      into next_ver
      from admins.sdui_layout_versions
     where vertical = r.vertical
       and screen = r.screen
       and district_id is not distinct from r.district_id;

    insert into admins.sdui_layout_versions
      (vertical, screen, district_id, version_num, schema_version, payload, note, published_by)
    values
      (r.vertical, r.screen, r.district_id, next_ver,
       coalesce(nullif(r.schema_version, ''), '1.2'), patched,
       'Retire hero sections: the SDUI hero widget is the only banner source',
       'migration0231')
    returning id into new_id;

    update admins.sdui_layout_pointers
       set version_id = new_id,
           epoch = epoch + 1,
           updated_by = 'migration0231',
           updated_at = now()
     where vertical = r.vertical
       and screen = r.screen
       and district_id is not distinct from r.district_id;
  end loop;
end $$;

commit;
