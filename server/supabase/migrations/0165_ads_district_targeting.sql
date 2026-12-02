-- 0165: District targeting for CPC ad campaigns.
--
-- ad_orders.district_codes lists the shopper districts (sellers.sellers.district_code codes,
-- e.g. '{TCH}') a campaign serves in. '{}' (the default) means every district — the previous
-- behaviour, so existing campaigns keep serving everywhere. The ads engine filters LIVE ads by
-- the shopper's district (`GET /ads/live?slot=…&district=…`); sellers pick targeting in the
-- wizard (all districts or their own district).
alter table ads.ad_orders
  add column if not exists district_codes text[] not null default '{}';

comment on column ads.ad_orders.district_codes is
  'Shopper district codes the campaign serves in; empty array = all districts.';
