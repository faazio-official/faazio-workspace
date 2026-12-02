-- 0176 — Re-run the option backfill for the MART rows 0171 could not see.
--
-- Root cause: `0171_variant_option_backfill.sql` only grouped rows whose `store_id` was already
-- set (`p.store_id is not null`, needed for the sibling's ownership). 210 of those rows still had
-- no owner at that moment; `0175_catalog_store_ownership.sql` assigned the owners afterwards. As a
-- result the products those owners were assigned to (notably the Home `dealsOfDay` "Daily
-- Essentials" cards `md-1`…`md-6`, plus other MART size-bearing lines) stayed out of every variant
-- group, so the gateway reported `hasVariants = false` and the app correctly drew a plain "Add"
-- instead of "Add ⌃". Sponsored picks were unaffected because their rows already had an owner when
-- 0171 ran. The UI path was never at fault: `hasVariants` → `MartDealCard.hasOptions` →
-- `AddToCartControl` is already wired.
--
-- This migration re-applies 0171's *stated-size* rule (`1 L`, `500 g`, `12 pcs`, …) to the MART
-- rows that now have an owner but still no group. The pack parsing follows 0173/0174 (`ml` before
-- `l`) so a "250 ml" line can never become a "250 l" sibling, and the base row's structured pack
-- fields are written in the same pass. Price/MRP scale from the base by the quantity ratio and the
-- sibling gets its own copied `inventory.stock` row so its chip reports stock honestly.
--
-- Scope is deliberately MART only: FOOD's remaining `1 serving` lines need a serving decision (a
-- dish's options are add-ons, not only a "Large" size) and PHARMA's remaining lines are handled
-- separately. 0171's `1 piece` ladder is not re-run here because some of those rows are
-- miscategorised non-grocery items; only a row that states its own size is safe to derive from.
--
-- Idempotent: rows already in a group are skipped, siblings insert `on conflict do nothing`.
-- Authority: docs/architecture/db-schema.md §5.1. Apply from a dev terminal:
--   server/supabase/apply-migration.sh server/supabase/migrations/0176_variant_backfill_mart_after_ownership.sql

begin;

create temp table _vcand on commit drop as
with live as (
  select p.id, p.app, p.category, p.name, p.store_id, p.price_paisa, p.mrp_paisa,
         btrim(coalesce(p.unit, '')) as unit_txt,
         lower(btrim(coalesce(p.unit, ''))) as u
    from catalog.products p
   where p.deleted_at is null
     and p.status = 'ACTIVE'
     and p.app = 'MART'
     and p.variant_group_id is null
     and p.store_id is not null
),
parsed as (
  select l.id, l.app, l.category, l.name, l.store_id, l.price_paisa, l.mrp_paisa,
         l.unit_txt,
         substring(l.u from '^([0-9.]+)')::numeric as amt,
         regexp_replace(l.u, '^[0-9.]+ ?', '') as noun,
         case
           when l.u ~ '^[0-9.]+ ?kg$' then 'MASS'
           when l.u ~ '^[0-9.]+ ?g$' then 'MASS'
           when l.u ~ '^[0-9.]+ ?ml$' then 'VOL'
           when l.u ~ '^[0-9.]+ ?l$' then 'VOL'
           when l.u ~ '^[0-9.]+ ?(tablets?|capsules?|gummies|sachets?|strips?|lozenges?|dozen|pieces?|pcs|pc)$'
             then 'COUNT'
           when l.u ~ '^[0-9.]+ ?servings?$' then 'SERVING'
         end as kind,
         case when l.u ~ 'kg$' then 'KG'
              when l.u ~ 'ml$' then 'ML'
              when l.u ~ ' ?l$' then 'L'
              when l.u ~ ' ?g$' then 'G'
              when l.u ~ 'dozen$' then 'DOZEN'
              when l.u ~ 'tablets?$' then 'STRIP'
              when l.u ~ '^[0-9.]+ ?(pieces?|pcs|pc)$' then 'PIECE'
              when l.u ~ '^[0-9.]+ ?(capsules?|gummies|sachets?|strips?|lozenges?)$' then 'PACKET'
              when l.u ~ 'servings?$' then 'PACKET'
         end as form
    from live l
   where l.u ~ '^[0-9.]+ ?(kg|g|l|ml|tablets?|capsules?|gummies|sachets?|strips?|lozenges?|dozen|pieces?|pcs|pc|servings?)$'
     and not (l.u ~ '^1 ?(piece|pc|pieces)$')
),
canon as (
  select p.*,
         case p.kind
           when 'MASS' then case p.form when 'KG' then p.amt * 1000 else p.amt end
           when 'VOL' then case p.form when 'L' then p.amt * 1000 else p.amt end
           when 'COUNT' then case p.form when 'DOZEN' then p.amt * 12 else p.amt end
           else p.amt
         end as base_canon
    from parsed p
),
opt as (
  select c.*,
         case c.kind
           when 'MASS' then case when c.base_canon >= 1000 then c.base_canon / 2 else c.base_canon * 2 end
           when 'VOL' then case when c.base_canon >= 1000 then c.base_canon / 2 else c.base_canon * 2 end
           else c.base_canon * 2
         end as sib_canon
    from canon c
)
select o.id, o.app, o.category, o.name, o.store_id, o.price_paisa, o.mrp_paisa,
       o.unit_txt,
       case when o.sib_canon < o.base_canon then 2 else 1 end as base_order,
       case when o.sib_canon < o.base_canon then 1 else 2 end as sib_order,
       o.sib_canon / o.base_canon as price_ratio,
       case o.form
         when 'KG' then 'KG' when 'G' then 'G' when 'L' then 'L' when 'ML' then 'ML'
         when 'PIECE' then 'PIECE' when 'STRIP' then 'STRIP' when 'DOZEN' then 'DOZEN'
         when 'PACKET' then 'PACKET'
       end as base_pack,
       case o.form
         when 'KG' then o.base_canon / 1000
         when 'L' then o.base_canon / 1000
         else o.base_canon
       end as base_net,
       case o.form
         when 'KG' then 'kg' when 'G' then 'g' when 'L' then 'l' when 'ML' then 'ml'
         when 'PIECE' then 'piece' when 'STRIP' then 'tablet'
         else 'pack'
       end as base_nu,
       case o.kind
         when 'MASS' then
           case when o.sib_canon >= 1000 then trim_scale(o.sib_canon / 1000) || ' kg'
                else trim_scale(o.sib_canon) || ' g' end
         when 'VOL' then
           case when o.sib_canon >= 1000 then trim_scale(o.sib_canon / 1000) || ' l'
                else trim_scale(o.sib_canon) || ' ml' end
         when 'SERVING' then trim_scale(o.sib_canon) || ' servings'
         else trim_scale(o.sib_canon) || ' ' || o.noun
       end as sib_label,
       case
         when o.kind in ('MASS', 'VOL') then
           case when o.sib_canon >= 1000
                then case when o.kind = 'MASS' then 'KG' else 'L' end
                else case when o.kind = 'MASS' then 'G' else 'ML' end end
         when o.kind = 'SERVING' then 'PACKET'
         when o.form = 'DOZEN' then 'DOZEN'
         when o.form = 'PIECE' then 'PIECE'
         when o.form = 'STRIP' then 'STRIP'
         else 'PACKET'
       end as sib_pack,
       case
         when o.kind in ('MASS', 'VOL') then
           case when o.sib_canon >= 1000 then trim_scale(o.sib_canon / 1000) else o.sib_canon end
         when o.form = 'DOZEN' then o.sib_canon / 12
         else o.sib_canon
       end as sib_net,
       case
         when o.kind = 'MASS' then case when o.sib_canon >= 1000 then 'kg' else 'g' end
         when o.kind = 'VOL' then case when o.sib_canon >= 1000 then 'l' else 'ml' end
         when o.kind = 'SERVING' then 'pack'
         when o.form = 'PIECE' then 'piece'
         when o.form = 'STRIP' then 'tablet'
         else 'pack'
       end as sib_nu,
       case when o.kind = 'SERVING' then 'Large' end as sib_short
  from opt o;

-- sibling price/MRP, rounded to the rupee and never below the sibling price
alter table _vcand
  add column sib_price bigint,
  add column sib_mrp bigint;

update _vcand
   set sib_price = greatest(100, (round(price_paisa * price_ratio / 100) * 100)::bigint),
       sib_mrp = case
                   when mrp_paisa is null then null
                   else greatest(greatest(100, (round(price_paisa * price_ratio / 100) * 100)::bigint),
                                 (round(mrp_paisa * price_ratio / 100) * 100)::bigint)
                 end;

-- ── 1. put the base row into its group and write its structured pack fields ──────────────────
update catalog.products p
   set variant_group_id = 'vg-' || c.id,
       variant_label    = c.unit_txt,
       variant_order    = c.base_order,
       pack_type        = c.base_pack,
       net_qty          = c.base_net,
       net_unit         = c.base_nu
  from _vcand c
 where p.id = c.id
   and p.variant_group_id is null;

-- ── 2. the sibling SKU — same store, own price and stock ─────────────────────────────────────
insert into catalog.products (
  id, app, category, name, price_paisa, mrp_paisa, rating, reviews_count, emoji, image_url,
  image_key, desc_text, shop, unit, store_id, status, is_prescription, is_veg, brand,
  pack_type, net_qty, net_unit, variant_group_id, variant_label, variant_order,
  search_tokens, taxonomy_category_id
)
select c.id || '-v2', p.app, p.category,
       regexp_replace(p.name, '\s*\([^()]*\)\s*$', '') || ' (' ||
         coalesce(c.sib_short, c.sib_label) || ')',
       c.sib_price, c.sib_mrp, p.rating, p.reviews_count, p.emoji, p.image_url, p.image_key,
       p.desc_text, p.shop, c.sib_label, p.store_id, 'ACTIVE', p.is_prescription, p.is_veg,
       p.brand, c.sib_pack, c.sib_net, c.sib_nu, 'vg-' || c.id, c.sib_label, c.sib_order,
       p.search_tokens || c.sib_label, p.taxonomy_category_id
  from _vcand c
  join catalog.products p on p.id = c.id
 on conflict (id) do nothing;

-- ── 3. stock for the sibling, copied from the base row ──────────────────────────────────────
insert into inventory.stock
  (product_id, available, in_stock_qty, price_paisa, eta, is_prescription, batch_no, expiry_date)
select c.id || '-v2', true, coalesce(s.in_stock_qty, 40), c.sib_price,
       coalesce(s.eta, ''), coalesce(s.is_prescription, false), s.batch_no, s.expiry_date
  from _vcand c
  left join inventory.stock s on s.product_id = c.id
 on conflict (product_id) do nothing;

commit;
