-- 0173 — Repair the pack fields and sibling prices written by 0171.
--
-- 0171 derived the sibling quantity correctly but left the BASE row's structured pack fields at
-- their old values (coalesce kept an auto-generated `pack_type='PIECE'`, `net_qty=1` on a row whose
-- unit already read "1 l"), so the ratio in 0172 divided by 1 and priced a 500 ml sibling of a 1 l
-- line at ₹295,500.
--
-- The display `unit` is the authoritative statement of pack size in this catalogue, so this parses it
-- and writes `pack_type` / `net_qty` / `net_unit` for every row in a variant group, then recomputes
-- each sibling's price from its base at the corrected ratio. MRP follows the same ratio and never
-- sits below the sibling price. inventory.stock's price copy is refreshed too.
--
-- Scope: variant groups only, so no unrelated catalogue row is touched. Idempotent.

begin;

with parsed as (
  select p.id,
         lower(btrim(coalesce(p.unit, ''))) as u,
         substring(lower(btrim(coalesce(p.unit, ''))) from '^([0-9.]+)')::numeric as amt
    from catalog.products p
   where p.deleted_at is null
     and p.variant_group_id is not null
),
norm as (
  select id,
         case
           when u ~ '^[0-9.]+ ?kg$' then 'KG'
           when u ~ '^[0-9.]+ ?g$' then 'G'
           when u ~ '^[0-9.]+ ?l$' then 'L'
           when u ~ '^[0-9.]+ ?ml$' then 'ML'
           when u ~ 'tablets?$' then 'STRIP'
           when u ~ 'dozen$' then 'DOZEN'
           when u ~ '^[0-9.]+ ?(piece|pieces|pcs|pc)$' then 'PIECE'
           when u ~ 'servings?$' then 'PACKET'
           when u ~ 'capsules?$' or u ~ 'gummies$' or u ~ 'sachets?$'
             or u ~ 'strips?$' or u ~ 'lozenges?$' then 'PACKET'
         end as pack_type,
         case
           when u ~ 'kg$' then amt
           when u ~ '^[0-9.]+ ?g$' then amt
           when u ~ '^[0-9.]+ ?l$' then amt
           when u ~ 'ml$' then amt
           when u ~ 'tablets?$' then amt
           when u ~ 'dozen$' then amt
           when u ~ '^[0-9.]+ ?(piece|pieces|pcs|pc)$' then amt
           when u ~ 'servings?$' then amt
           else amt
         end as net_qty,
         case
           when u ~ 'kg$' then 'kg'
           when u ~ '^[0-9.]+ ?g$' then 'g'
           when u ~ '^[0-9.]+ ?l$' then 'l'
           when u ~ 'ml$' then 'ml'
           when u ~ 'tablets?$' then 'tablet'
           when u ~ '^[0-9.]+ ?(piece|pieces|pcs|pc)$' then 'piece'
           else 'pack'
         end as net_unit
    from parsed
)
update catalog.products p
   set pack_type = n.pack_type,
       net_qty = n.net_qty,
       net_unit = n.net_unit
  from norm n
 where p.id = n.id
   and n.pack_type is not null
   and n.net_qty is not null
   and n.net_qty > 0
   and (p.pack_type is distinct from n.pack_type
        or p.net_qty is distinct from n.net_qty
        or p.net_unit is distinct from n.net_unit);

-- canonical pack quantity of a row, in grams / ml / count
create temp table _vq on commit drop as
select p.id, p.variant_group_id,
       case p.pack_type
         when 'KG' then p.net_qty * 1000
         when 'L' then p.net_qty * 1000
         when 'DOZEN' then p.net_qty * 12
         else p.net_qty
       end as qty
  from catalog.products p
 where p.deleted_at is null
   and p.variant_group_id is not null
   and p.net_qty is not null
   and p.net_qty > 0;

with priced as (
  select s.id,
         greatest(100, round(b.price_paisa::numeric * sq.qty / bq.qty / 100) * 100)::bigint as price,
         case
           when b.mrp_paisa is null then null
           else greatest(
             greatest(100, round(b.price_paisa::numeric * sq.qty / bq.qty / 100) * 100),
             round(b.mrp_paisa::numeric * sq.qty / bq.qty / 100) * 100
           )::bigint
         end as mrp
    from catalog.products b
    join catalog.products s on s.variant_group_id = b.variant_group_id and s.id <> b.id
    join _vq sq on sq.id = s.id
    join _vq bq on bq.id = b.id
   where b.deleted_at is null
     and s.deleted_at is null
     and b.variant_group_id = 'vg-' || b.id
     and sq.qty > 0
)
update catalog.products p
   set price_paisa = pr.price,
       mrp_paisa = pr.mrp
  from priced pr
 where p.id = pr.id
   and (p.price_paisa is distinct from pr.price or p.mrp_paisa is distinct from pr.mrp);

update inventory.stock st
   set price_paisa = p.price_paisa,
       updated_at = now()
  from catalog.products p
 where p.id = st.product_id
   and p.deleted_at is null
   and p.variant_group_id like 'vg-%'
   and st.price_paisa is distinct from p.price_paisa;

drop table _vq;

commit;
