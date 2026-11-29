-- Retire the CATEGORY_TOP and STORE_TOP banner placements.
--
-- Why: banners are consolidated into super-admin SDUI, and these two were the contextual /
-- per-store slots. Both are removed from the customer app, the seller wizard and the gateway
-- allow-list, so nothing can create or serve them again.
--
-- SAFETY: the `ad_placement` enum values and the `ads.campaigns` columns they used (`category`,
-- `store_id`, `sort_order`) are NOT dropped. Postgres cannot remove an enum value, and dropping the
-- columns would destroy historical rows silently. They are retained as DEAD columns — see
-- `docs/architecture/db-schema.md` §12.14 "Dead columns".
--
-- Effect of this migration:
--   1. Deactivate the two `ads.placements` rows so the seller wizard can no longer offer them.
--   2. Take any still-LIVE campaign on them out of service (status -> REJECTED) so no app read can
--      serve a retired surface, while keeping the row for audit.

-- 1. The placement catalogue is the wizard's only source of eligible placements.
update ads.placements
   set is_active = false
 where placement in ('CATEGORY_TOP', 'STORE_TOP');

-- 2. Retire the live creatives. `REJECTED` is the existing admin takedown state, so it reuses the
--    moderation path rather than inventing a new status; `sort_order`/`category`/`store_id` stay
--    populated, which keeps the rows readable in the audit log.
update ads.campaigns
   set status = 'REJECTED'
 where placement in ('CATEGORY_TOP', 'STORE_TOP')
   and status = 'LIVE';
