-- 0172 — Correct the sibling prices written by 0171.
--
-- 0171 sized the sibling SKU correctly but divided the price the wrong way round for every group
-- where the sibling is the LARGER pack (a "300 g" sibling of a "150 g" line, a "5 kg" sibling of a
-- "1 kg" line, the "Large" portion of a dish), so those siblings were priced below the smaller pack.
--
-- This re-derives each sibling's price from its own structured pack fields and its base row's price:
--   sibling_price = base_price × (sibling_quantity ÷ base_quantity)
-- with quantities compared in one canonical unit (kg/l → grams/ml, dozen → 12) so a "500 ml" sibling
-- of a "1 l" line costs half and a "2 servings" sibling of a "1 serving" dish costs double.
--
-- Scope: only 0171's own groups — those whose id is `vg-<base product id>` — so the seeded demo
-- groups from 0137's seed keep their authored prices. Prices round to the rupee; MRP follows the same
-- ratio and never sits below the sibling price. Idempotent: re-running recomputes the same values.

begin;

with groups as (
  select b.id as base_id, b.price_paisa as base_price, b.mrp_paisa as base_mrp,
         case b.pack_type
           when 'KG' then b.net_qty * 1000
           when 'L' then b.net_qty * 1000
           when 'DOZEN' then b.net_qty * 12
           else b.net_qty
         end as base_qty
    from catalog.products b
   where b.deleted_at is null
     and b.net_qty is not null
     and b.net_qty > 0
     and b.variant_group_id = 'vg-' || b.id
),
priced as (
  select s.id, g.base_id,
         greatest(100, round(g.base_price::numeric * sib_q.qty / g.base_qty / 100) * 100)::bigint
           as price,
         case
           when g.base_mrp is null then null
           else greatest(
             greatest(100, round(g.base_price::numeric * sib_q.qty / g.base_qty / 100) * 100),
             round(g.base_mrp::numeric * sib_q.qty / g.base_qty / 100) * 100
           )::bigint
         end as mrp
    from catalog.products s
    join groups g on s.variant_group_id = 'vg-' || g.base_id
    join lateral (
      select case s.pack_type
               when 'KG' then s.net_qty * 1000
               when 'L' then s.net_qty * 1000
               when 'DOZEN' then s.net_qty * 12
               else s.net_qty
             end as qty
    ) sib_q on true
   where s.deleted_at is null
     and s.id <> g.base_id
     and sib_q.qty is not null
     and sib_q.qty > 0
)
update catalog.products p
   set price_paisa = pr.price,
       mrp_paisa = pr.mrp
  from priced pr
 where p.id = pr.id
   and (p.price_paisa is distinct from pr.price or p.mrp_paisa is distinct from pr.mrp);

-- inventory.stock carries a price copy for the product page's availability line
update inventory.stock st
   set price_paisa = p.price_paisa,
       updated_at = now()
  from catalog.products p
 where p.id = st.product_id
   and p.deleted_at is null
   and p.variant_group_id like 'vg-%'
   and st.price_paisa is distinct from p.price_paisa;

commit;
