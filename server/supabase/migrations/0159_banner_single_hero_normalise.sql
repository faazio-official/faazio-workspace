-- Enforce a single hero per banner surface and apply the `0152`/`0153` data effects that never
-- reached production (migration 0159).
--
-- Why
--   `GET /sdui/layout` returns an ordered widget list and the app's `selectHeroWidget` renders the
--   first *live* hero by priority. A layout could therefore hold SEVERAL heroes, and the winner was
--   whichever legacy widget happened to carry the lowest priority - not the poster a super admin had
--   just published. In production the live `food` layout held three:
--     priority 1  hero_rush_091    (the `0148` FESTIVE40 bootstrap, no image)
--     priority 2  hero_default_001 (the `0148` fallback, no image)
--     priority 3  hero_food        (the poster uploaded on /admin/super/banners)
--   so a published Food banner could never appear: the two code-only heroes above it always won.
--   The Chennai override (`TCH`) was the same shape - still a hand-applied `hero_sim_002` test
--   creative, not the published poster.
--
--   `0152`/`0153` were meant to retire the ad-server banner pipeline and seed one canonical widget
--   per surface, but neither ran on the production database: `ads.placements` was still all active
--   and no `0153` seed rows were present. This migration applies those data effects and additionally
--   canonicalises every live layout to exactly one hero.
--
-- What it does
--   1. Retires the legacy banner + contextual placements and takes their LIVE campaigns out of
--      service (`REJECTED` is the existing takedown state, so rows stay readable for audit).
--   2. For every live layout: keeps only this surface's canonical `hero_<vertical>` widget at
--      priority 1 and appends a new immutable version pointing at it (history is never rewritten).
--   3. Drops a district override that has no canonical hero (a hand-applied/legacy creative), so the
--      district falls back to the PAN_INDIA layout instead of serving a test banner.
--
-- SAFETY: nothing is dropped except stale district POINTERS; every published version row is kept for
-- rollback from /admin/super/layouts. Idempotent: a layout already holding exactly one canonical hero
-- is left untouched, so a re-run appends nothing.

begin;

-- 1. Legacy placements out of service (0152 + 0153 step 3/4).
update ads.placements
   set is_active = false
 where placement in ('CATEGORY_TOP', 'STORE_TOP', 'HOME_HERO', 'MART_HERO', 'FOOD_HERO', 'PHARMA_HERO');

update ads.campaigns
   set status = 'REJECTED'
 where status = 'LIVE'
   and placement in ('CATEGORY_TOP', 'STORE_TOP', 'HOME_HERO', 'MART_HERO', 'FOOD_HERO', 'PHARMA_HERO');

-- 2 + 3. Collapse every live layout to a single canonical hero.
do $$
declare
  r         record;
  canonical text;
  kept      jsonb;
  pruned    jsonb;
  has_canon boolean;
  next_ver  int;
  new_id    uuid;
begin
  for r in
    select p.vertical, p.screen, p.district_id, v.payload, v.schema_version
      from admins.sdui_layout_pointers p
      join admins.sdui_layout_versions v on v.id = p.version_id
  loop
    canonical := 'hero_' || r.vertical;

    has_canon := exists (
      select 1
        from jsonb_array_elements(r.payload -> 'widgets') as w
       where w ->> 'widget_id' = canonical
    );

    -- A district override with no canonical hero is a hand-applied/legacy creative: drop the
    -- pointer so the district falls back to PAN_INDIA. The version rows remain for audit.
    if r.district_id is not null and not has_canon then
      delete from admins.sdui_layout_pointers
       where vertical = r.vertical
         and screen = r.screen
         and district_id is not distinct from r.district_id;
      continue;
    end if;

    -- Keep the canonical hero, else the highest-priority hero (renamed to canonical below).
    select w
      into kept
      from jsonb_array_elements(r.payload -> 'widgets') as w
     where w ->> 'type' = 'HERO_PROMO_BANNER'
     order by (w ->> 'widget_id' = canonical) desc, (w ->> 'priority')::int asc
     limit 1;

    if kept is null then
      continue;
    end if;

    kept := kept || jsonb_build_object('widget_id', canonical, 'priority', 1);
    pruned := jsonb_set(r.payload, '{widgets}', jsonb_build_array(kept));

    if pruned = r.payload then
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
      (r.vertical, r.screen, r.district_id, next_ver, r.schema_version, pruned,
       'Single canonical hero (' || canonical || ')', 'migration0159')
    returning id into new_id;

    update admins.sdui_layout_pointers
       set version_id = new_id,
           epoch = epoch + 1,
           updated_by = 'migration0159',
           updated_at = now()
     where vertical = r.vertical
       and screen = r.screen
       and district_id is not distinct from r.district_id;
  end loop;
end $$;

commit;