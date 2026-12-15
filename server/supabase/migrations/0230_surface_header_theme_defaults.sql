-- Give live Mart and Pharma layouts their own built-in header colours (migration 0230).
--
-- Why
--   The app now paints the published `header_theme` on the Mart and Pharma sub-app headers, the way
--   Home and Food already did. Every layout published before this carried the Studio's single global
--   default theme (`#1627E9` / `#2F80ED` / `light`) — the Home hub blue — because the Studio had one
--   default for every surface. Rendering that on Mart would repaint its yellow brand band blue as
--   soon as the build shipped, which nobody authored.
--
-- What this does
--   For every live layout on `mart` and `pharma` whose `header_theme` is STILL exactly that untouched
--   default (same background, same search bar, `light` status bar, no search placeholders, no sector
--   tiles), append a new immutable version carrying the surface's own built-in header and repoint at
--   it. A theme an admin has customised is never touched: the match is exact, field for field.
--
--   mart    background #FFC107, search bar #FFFFFF, status bar dark  (the app's Mart band)
--   pharma  background #14B8A6, search bar #FFFFFF, status bar dark  (the app's Pharma band)
--
-- SAFETY: nothing is dropped or rewritten — history stays readable in `admins.sdui_layout_versions`
-- for rollback from /admin/super/layouts, only the pointer moves. Idempotent: a layout already on a
-- non-default theme (including one this migration wrote) is left alone, so a re-run appends nothing.

begin;

do $$
declare
  r        record;
  surface_theme jsonb;
  patched  jsonb;
  next_ver int;
  new_id   uuid;
begin
  for r in
    select p.vertical, p.screen, p.district_id, v.payload, v.schema_version
      from admins.sdui_layout_pointers p
      join admins.sdui_layout_versions v on v.id = p.version_id
     where p.vertical in ('mart', 'pharma')
       and p.screen = 'home'
  loop
    -- Only the untouched Studio default: exact colours, light status bar, no authored hints/tiles.
    if not (
      (r.payload -> 'header_theme') = jsonb_build_object(
        'background_hex', '#1627E9',
        'search_bar_bg_hex', '#2F80ED',
        'status_bar_style', 'light'
      )
    ) then
      continue;
    end if;

    surface_theme := jsonb_build_object(
      'background_hex', case when r.vertical = 'mart' then '#FFC107' else '#14B8A6' end,
      'search_bar_bg_hex', '#FFFFFF',
      'status_bar_style', 'dark'
    );

    patched := jsonb_set(r.payload, '{header_theme}', surface_theme);

    select coalesce(max(version_num), 0) + 1
      into next_ver
      from admins.sdui_layout_versions
     where vertical = r.vertical
       and screen = r.screen
       and district_id is not distinct from r.district_id;

    insert into admins.sdui_layout_versions
      (vertical, screen, district_id, version_num, schema_version, payload, note, published_by)
    values
      (r.vertical, r.screen, r.district_id, next_ver, r.schema_version, patched,
       'Surface header theme: replace the untouched Studio default with the ' || r.vertical || ' brand header',
       'migration0230')
    returning id into new_id;

    update admins.sdui_layout_pointers
       set version_id = new_id,
           epoch = epoch + 1,
           updated_by = 'migration0230',
           updated_at = now()
     where vertical = r.vertical
       and screen = r.screen
       and district_id is not distinct from r.district_id;
  end loop;
end $$;

commit;
