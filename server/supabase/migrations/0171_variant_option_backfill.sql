-- 0171 — Product option backfill: give the size-bearing lines in the live catalogue a sibling SKU.
--
-- The seller portal writes sibling SKUs into `variant_group_id` (0137) and until now only three
-- demo groups existed (server/supabase/seed/variant_demo_data.sql: milk, biryani, paracetamol), so
-- the PDP option chips only ever showed on those. This backfills the rest of the live catalogue for
-- the lines that genuinely have an alternate pack size.
--
-- Two sources, both grounded in the row's own data:
--   1. A size stated in `unit` ("200 g", "1 L", "30 tablets", "1 serving"): one sibling at the
--      adjacent standard size — half when the amount is already 1 kg / 1 L or more, double below
--      that; a counted unit doubles; a serving becomes "Large (2 servings)".
--   2. "1 piece" in a grocery or medicine category, where a piece is a pack but its size was never
--      written: the category's standard pack from `ladder`. That also repairs the base row (a milk
--      line reads "1 l  / 500 ml", not "1 piece").
--
-- Price and MRP scale linearly from the row's own price by the quantity ratio, rounded to the rupee;
-- MRP never falls below the sibling price. Each sibling gets its own inventory.stock row copied from
-- the base (quantity, ETA, prescription flag), so its chip reports stock honestly.
--
-- Idempotent: rows already in a group are skipped, siblings insert `on conflict do nothing`, and the
-- base update only touches rows with no group yet.
--
-- Authority: docs/architecture/db-schema.md §5.1, docs/user-interaction-workflow/customer/discovery/
-- product-detail.md. Apply from a dev terminal:
--   server/supabase/apply-migration.sh server/supabase/migrations/0171_variant_option_backfill.sql

begin;

create temp table _vcand on commit drop as
with live as (
  select p.id, p.app, p.category, p.name, p.store_id, p.price_paisa, p.mrp_paisa,
         p.pack_type, p.net_qty, p.net_unit,
         btrim(coalesce(p.unit, '')) as unit_txt,
         lower(btrim(coalesce(p.unit, ''))) as u
    from catalog.products p
   where p.deleted_at is null
     and p.status = 'ACTIVE'
     and p.variant_group_id is null
     and p.store_id is not null
),
-- Standard grocery/pharmacy pack for a line whose unit says only "1 piece".
ladder (app_txt, category, base_amt, sib_amt, base_disp, sib_disp, base_pack, base_net, base_nu,
        sib_pack, sib_net, sib_nu) as (
  values
    ('MART', 'Milk Dairy', 1000, 500, '1 l', '500 ml', 'L', 1::numeric, 'l',
     'ML', 500::numeric, 'ml'),
    ('MART', 'Fruits', 1000, 500, '1 kg', '500 g', 'KG', 1, 'kg', 'G', 500, 'g'),
    ('MART', 'Vegetable', 1000, 500, '1 kg', '500 g', 'KG', 1, 'kg', 'G', 500, 'g'),
    ('MART', 'Meat', 1000, 500, '1 kg', '500 g', 'KG', 1, 'kg', 'G', 500, 'g'),
    ('MART', 'Grain & pulses', 1000, 5000, '1 kg', '5 kg', 'KG', 1, 'kg', 'KG', 5, 'kg'),
    ('MART', 'Flour', 1000, 5000, '1 kg', '5 kg', 'KG', 1, 'kg', 'KG', 5, 'kg'),
    ('MART', 'Oil & Ghee', 1000, 500, '1 l', '500 ml', 'L', 1, 'l', 'ML', 500, 'ml'),
    ('MART', 'Beverages', 1000, 500, '1 l', '500 ml', 'L', 1, 'l', 'ML', 500, 'ml'),
    ('MART', 'Dry Fruits', 500, 250, '500 g', '250 g', 'G', 500, 'g', 'G', 250, 'g'),
    ('MART', 'Snacks', 100, 200, '100 g', '200 g', 'G', 100, 'g', 'G', 200, 'g'),
    ('MART', 'Biscuit & Cookies', 200, 400, '200 g', '400 g', 'G', 200, 'g', 'G', 400, 'g'),
    ('MART', 'Bakery Item', 500, 250, '500 g', '250 g', 'G', 500, 'g', 'G', 250, 'g'),
    ('MART', 'Home care (cleaning)', 1000, 500, '1 l', '500 ml', 'L', 1, 'l', 'ML', 500, 'ml'),
    ('PHARMA', 'Fever Analgesics', 10, 30, '10 tablets', '30 tablets',
     'STRIP', 10, 'tablet', 'STRIP', 30, 'tablet'),
    ('PHARMA', 'Pain Relief NSAIDs', 10, 30, '10 tablets', '30 tablets',
     'STRIP', 10, 'tablet', 'STRIP', 30, 'tablet'),
    ('PHARMA', 'Acidity Antacids', 10, 30, '10 tablets', '30 tablets',
     'STRIP', 10, 'tablet', 'STRIP', 30, 'tablet'),
    ('PHARMA', 'Anti-Allergic Antihistamines', 10, 30, '10 tablets', '30 tablets',
     'STRIP', 10, 'tablet', 'STRIP', 30, 'tablet'),
    ('PHARMA', 'Hypertension Antihypertensives', 10, 30, '10 tablets', '30 tablets',
     'STRIP', 10, 'tablet', 'STRIP', 30, 'tablet'),
    ('PHARMA', 'Laxatives', 10, 20, '10 sachets', '20 sachets',
     'PACKET', 10, 'pack', 'PACKET', 20, 'pack'),
    ('PHARMA', 'Prescription Multivitamins', 60, 120, '60 capsules', '120 capsules',
     'PACKET', 60, 'pack', 'PACKET', 120, 'pack'),
    ('PHARMA', 'Whey Protein Supplement', 1, 0.5, '1 kg', '500 g', 'KG', 1, 'kg', 'G', 500, 'g'),
    ('PHARMA', 'Pediatric Fever Drops', 30, 60, '30 ml', '60 ml', 'ML', 30, 'ml', 'ML', 60, 'ml'),
    ('PHARMA', 'Cough Syrups', 100, 200, '100 ml', '200 ml', 'ML', 100, 'ml', 'ML', 200, 'ml'),
    ('PHARMA', 'Antiseptic Liquid', 250, 500, '250 ml', '500 ml', 'ML', 250, 'ml', 'ML', 500, 'ml'),
    ('PHARMA', 'Medicated Nasal Spray', 30, 60, '30 ml', '60 ml', 'ML', 30, 'ml', 'ML', 60, 'ml'),
    ('PHARMA', 'Saline Nasal Drops', 20, 40, '20 ml', '40 ml', 'ML', 20, 'ml', 'ML', 40, 'ml'),
    ('PHARMA', 'Ayurvedic Churna', 100, 200, '100 g', '200 g', 'G', 100, 'g', 'G', 200, 'g'),
    ('PHARMA', 'Ayurvedic Lehyam', 250, 500, '250 g', '500 g', 'G', 250, 'g', 'G', 500, 'g'),
    ('PHARMA', 'Ayurvedic Medicated Oil', 100, 200, '100 ml', '200 ml', 'ML', 100, 'ml', 'ML', 200, 'ml'),
    ('PHARMA', 'Povidone-Iodine Ointment', 30, 60, '30 g', '60 g', 'G', 30, 'g', 'G', 60, 'g'),
    ('PHARMA', 'Anti-Bacterial Ointment', 30, 60, '30 g', '60 g', 'G', 30, 'g', 'G', 60, 'g'),
    ('PHARMA', 'OTC Herbal Toothpaste', 150, 300, '150 g', '300 g', 'G', 150, 'g', 'G', 300, 'g'),
    ('PHARMA', 'Pain Relief Balm', 30, 60, '30 g', '60 g', 'G', 30, 'g', 'G', 60, 'g'),
    ('PHARMA', 'Dermatological Sunscreen', 50, 100, '50 ml', '100 ml', 'ML', 50, 'ml', 'ML', 100, 'ml'),
    ('PHARMA', 'Adhesive Bandages', 20, 40, '20 pieces', '40 pieces',
     'PIECE', 20, 'piece', 'PIECE', 40, 'piece'),
    ('PHARMA', 'Condoms', 10, 30, '10 pieces', '30 pieces',
     'PIECE', 10, 'piece', 'PIECE', 30, 'piece')
),
-- Rule 1: the row states its own size.
stated as (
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
              when l.u ~ 'l$' then 'L'
              when l.u ~ 'g$' then 'G'
              when l.u ~ 'tablets?$' then 'STRIP'
              when l.u ~ 'dozen$' then 'DOZEN'
              when l.u ~ '^[0-9.]+ ?(pieces?|pcs|pc)$' then 'PIECE'
              when l.u ~ '^[0-9.]+ ?(capsules?|gummies|sachets?|strips?|lozenges?)$' then 'PACKET'
              when l.u ~ 'servings?$' then 'PACKET'
         end as form
    from live l
   where l.u ~ '^[0-9.]+ ?(kg|g|l|ml|tablets?|capsules?|gummies|sachets?|strips?|lozenges?|dozen|pieces?|pcs|pc|servings?)$'
     and not (l.u ~ '^1 ?(piece|pc|pieces)$')
),
st_canon as (
  select s.*,
         case s.kind
           when 'MASS' then case s.form when 'KG' then s.amt * 1000 else s.amt end
           when 'VOL' then case s.form when 'L' then s.amt * 1000 else s.amt end
           when 'COUNT' then case s.form when 'DOZEN' then s.amt * 12 else s.amt end
           else s.amt
         end as canon
    from stated s
),
st_opt as (
  select c.*,
         case c.kind
           when 'MASS' then case when c.canon >= 1000 then c.canon / 2 else c.canon * 2 end
           when 'VOL' then case when c.canon >= 1000 then c.canon / 2 else c.canon * 2 end
           else c.canon * 2
         end as sib_canon
    from st_canon c
),
cand as (
  -- stated-size rows
  select o.id, o.app, o.category, o.name, o.store_id, o.price_paisa, o.mrp_paisa,
         case when o.sib_canon < o.canon then 2 else 1 end as base_order,
         case when o.sib_canon < o.canon then 1 else 2 end as sib_order,
         o.sib_canon / o.canon as price_ratio,
         o.unit_txt as base_label,
         o.form as base_pack,
         case o.form
           when 'KG' then o.canon / 1000
           when 'L' then o.canon / 1000
           else o.canon
         end as base_net,
         case o.form
           when 'KG' then 'kg'
           when 'G' then 'g'
           when 'L' then 'l'
           when 'ML' then 'ml'
           when 'PIECE' then 'piece'
           when 'STRIP' then 'tablet'
           else 'pack'
         end as base_nu,
         case
           when o.kind = 'MASS' then
             case when o.sib_canon >= 1000
                  then trim_scale(o.sib_canon / 1000) || ' kg'
                  else trim_scale(o.sib_canon) || ' g' end
           when o.kind = 'VOL' then
             case when o.sib_canon >= 1000
                  then trim_scale(o.sib_canon / 1000) || ' l'
                  else trim_scale(o.sib_canon) || ' ml' end
           when o.form = 'DOZEN' then trim_scale(o.sib_canon / 12) || ' dozen'
           when o.kind = 'SERVING' then trim_scale(o.sib_canon) || ' servings'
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
             case when o.sib_canon >= 1000 then trim_scale(o.sib_canon / 1000)
                  else o.sib_canon end
           else o.sib_canon
         end as sib_net,
         case
           when o.kind = 'MASS' then
             case when o.sib_canon >= 1000 then 'kg' else 'g' end
           when o.kind = 'VOL' then
             case when o.sib_canon >= 1000 then 'l' else 'ml' end
           when o.kind = 'SERVING' then 'pack'
           when o.form = 'PIECE' then 'piece'
           when o.form = 'STRIP' then 'tablet'
           else 'pack'
         end as sib_nu,
         case when o.kind = 'SERVING' then 'Large' end as sib_short,
         false as replace_base_unit
    from st_opt o
  union all
  -- "1 piece" rows in a category with a standard pack
  select l.id, l.app, l.category, l.name, l.store_id, l.price_paisa, l.mrp_paisa,
         case when la.sib_amt < la.base_amt then 2 else 1 end,
         case when la.sib_amt < la.base_amt then 1 else 2 end,
         la.sib_amt / la.base_amt,
         la.base_disp, la.base_pack, la.base_net, la.base_nu,
         la.sib_disp, la.sib_pack, la.sib_net, la.sib_nu, null, true
    from live l
    join ladder la on la.app_txt = l.app::text and la.category = l.category
   where l.u in ('1 piece', '1 pc', '1 pieces')
)
select c.* from cand c;

-- sibling price/MRP, rounded to the rupee and never above MRP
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

-- ── 1. put the base row into its group (and repair "1 piece" labels) ─────────────────────────
update catalog.products p
   set variant_group_id = 'vg-' || c.id,
       variant_label    = c.base_label,
       variant_order    = c.base_order,
       pack_type        = coalesce(p.pack_type, c.base_pack),
       net_qty          = coalesce(p.net_qty, c.base_net),
       net_unit         = coalesce(p.net_unit, c.base_nu),
       unit             = case when c.replace_base_unit then c.base_label else p.unit end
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
