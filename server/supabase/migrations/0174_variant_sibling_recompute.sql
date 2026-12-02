-- 0174 — Re-derive every backfilled sibling SKU from its base row.
--
-- 0171 read a pack size's unit with patterns ordered `l$` before `ml$`, so "250 ml" was read as
-- 250 litres: a handful of pharmacy volumes got siblings labelled "100 l", "250 l" and prices in the
-- tens of thousands of rupees. 0173 repaired the rows' structured pack fields; this rebuilds the
-- siblings from those corrected base rows, so label, name, pack, price and stock all agree again.
--
-- Rule per base row (the same rule 0171 intends, now parsing ml before l):
--   mass / volume  → sibling is half the base when the base is 1 kg / 1 l or more, double below that
--   counted pack   → sibling is double the count
--   dish serving   → sibling is "Large", two servings
-- Price is the base price scaled by the quantity ratio, rounded to the rupee; MRP follows and never
-- sits below the sibling price.
--
-- Scope: only groups whose id is `vg-<base product id>` (0171's own groups), so the seeded demo
-- groups keep their authored copy. Idempotent: re-running recomputes the same values.

begin;

create temp table _vfix on commit drop as
with base as (
  select b.id as base_id, b.app, b.price_paisa, b.mrp_paisa, b.name, b.unit,
         b.pack_type, b.net_qty, b.net_unit,
         case b.pack_type
           when 'KG' then b.net_qty * 1000
           when 'L' then b.net_qty * 1000
           when 'DOZEN' then b.net_qty * 12
           else b.net_qty
         end as canon,
         case
           when b.pack_type in ('KG', 'G') then 'MASS'
           when b.pack_type in ('L', 'ML') then 'VOL'
           when b.app = 'FOOD' and b.pack_type = 'PACKET' then 'SERVING'
           else 'COUNT'
         end as kind
    from catalog.products b
   where b.deleted_at is null
     and b.net_qty is not null
     and b.net_qty > 0
     and b.pack_type is not null
     and b.variant_group_id = 'vg-' || b.id
),
sized as (
  select base_id, app, price_paisa, mrp_paisa, name, unit, pack_type, net_qty, net_unit,
         kind, canon,
         regexp_replace(lower(btrim(coalesce(unit, ''))), '^[0-9.]+ ?', '') as noun,
         case
           when kind in ('MASS', 'VOL') then case when canon >= 1000 then canon / 2 else canon * 2 end
           when kind = 'SERVING' then canon * 2
           else canon * 2
         end as sib_canon
    from base
)
select s.base_id, s.kind, s.canon, s.sib_canon,
       s.sib_canon / s.canon as ratio,
       s.price_paisa, s.mrp_paisa,
       regexp_replace(s.name, '\s*\([^()]*\)\s*$', '') as clean_name,
       case s.kind
         when 'MASS' then
           case when s.sib_canon >= 1000 then trim_scale(s.sib_canon / 1000) || ' kg'
                else trim_scale(s.sib_canon) || ' g' end
         when 'VOL' then
           case when s.sib_canon >= 1000 then trim_scale(s.sib_canon / 1000) || ' l'
                else trim_scale(s.sib_canon) || ' ml' end
         when 'SERVING' then trim_scale(s.sib_canon) || ' servings'
         else trim_scale(s.sib_canon) || ' ' || s.noun
       end as sib_label,
       case s.kind
         when 'MASS' then case when s.sib_canon >= 1000 then 'KG' else 'G' end
         when 'VOL' then case when s.sib_canon >= 1000 then 'L' else 'ML' end
         when 'SERVING' then 'PACKET'
         else s.pack_type
       end as sib_pack,
       case
         when s.kind in ('MASS', 'VOL') then
           case when s.sib_canon >= 1000 then s.sib_canon / 1000 else s.sib_canon end
         when s.kind = 'SERVING' then s.sib_canon
         when s.pack_type = 'DOZEN' then s.sib_canon / 12
         else s.sib_canon
       end as sib_net,
       case
         when s.kind = 'MASS' then case when s.sib_canon >= 1000 then 'kg' else 'g' end
         when s.kind = 'VOL' then case when s.sib_canon >= 1000 then 'l' else 'ml' end
         when s.kind = 'SERVING' then 'pack'
         when s.pack_type = 'DOZEN' then 'pack'
         else coalesce(s.net_unit, 'pack')
       end as sib_nu,
       case when s.kind = 'SERVING' then 'Large' end as sib_short,
       case when s.sib_canon < s.canon then 1 else 2 end as sib_order,
       case when s.sib_canon < s.canon then 2 else 1 end as base_order
  from sized s;

-- the base row's place in the option order
update catalog.products p
   set variant_order = f.base_order
  from _vfix f
 where p.id = f.base_id
   and p.deleted_at is null
   and p.variant_order is distinct from f.base_order;

-- the sibling SKU
update catalog.products p
   set name = f.clean_name || ' (' || coalesce(f.sib_short, f.sib_label) || ')',
       unit = f.sib_label,
       variant_label = f.sib_label,
       variant_order = f.sib_order,
       pack_type = f.sib_pack,
       net_qty = f.sib_net,
       net_unit = f.sib_nu,
       price_paisa = greatest(100, round(f.price_paisa::numeric * f.ratio / 100) * 100)::bigint,
       mrp_paisa = case
                     when f.mrp_paisa is null then null
                     else greatest(
                       greatest(100, round(f.price_paisa::numeric * f.ratio / 100) * 100),
                       round(f.mrp_paisa::numeric * f.ratio / 100) * 100
                     )::bigint
                   end
  from _vfix f
 where p.variant_group_id = 'vg-' || f.base_id
   and p.id <> f.base_id
   and p.deleted_at is null;

-- inventory.stock keeps a price copy for the availability line
update inventory.stock st
   set price_paisa = p.price_paisa,
       updated_at = now()
  from catalog.products p
 where p.id = st.product_id
   and p.deleted_at is null
   and p.variant_group_id like 'vg-%'
   and st.price_paisa is distinct from p.price_paisa;

drop table _vfix;

commit;
