-- 0220_taxonomy_translation_last_pharma_words.sql — the two PHARMA head words the post-0219 live
-- report still named, and the composer pass that closes the last rows.
--
-- Authority: docs/architecture/db-schema.md §taxonomy, migrations 0214 (translations + dual-write
-- trigger), 0217 (permanent `taxonomy.translation_words`, composer, active/home-rail guard), 0218 and
-- 0219 (the vocabulary of the first two live reports).
--
-- Why: after 0219 the live report (`server/supabase/diagnostics/five-language-gaps.sql`) listed two
-- PHARMA rows out of 284 — `Knee Cap Support` and `Pediatric Antibiotic Suspension` — because the
-- composer needs *every* token of a name and `support` and `suspension` were not in the table. A row
-- that is not fully composable stays in English rather than half-translated, which is why 163 of 165
-- PHARMA rows closed and these two did not.
--
-- Idempotent: `on conflict (en) do nothing` keeps an existing spelling, a re-run is free, and the four
-- updates only fill a blank column.

begin;

insert into taxonomy.translation_words (en, ta, kn, hi, ml)
select distinct on (en) en, ta, kn, hi, ml from (values
  ('support',    'ஆதரவு',     'ಬೆಂಬಲ',       'सहारा',      'പിന്തുണ'),
  ('suspension', 'குழம்பு',    'ಸಸ್ಪೆನ್ಷನ್',   'सस्पेंशन',    'സസ്പെൻഷൻ')
) as v(en, ta, kn, hi, ml)
on conflict (en) do nothing;

update taxonomy.categories c
   set name_ta = catalog.compose_taxonomy_translation(c.name, 'ta'), updated_at = now(),
       updated_by = 'migration:0220'
 where c.deleted_at is null and btrim(c.name_ta) = ''
   and catalog.compose_taxonomy_translation(c.name, 'ta') is not null;

update taxonomy.categories c
   set name_kn = catalog.compose_taxonomy_translation(c.name, 'kn'), updated_at = now(),
       updated_by = 'migration:0220'
 where c.deleted_at is null and btrim(c.name_kn) = ''
   and catalog.compose_taxonomy_translation(c.name, 'kn') is not null;

update taxonomy.categories c
   set name_hi = catalog.compose_taxonomy_translation(c.name, 'hi'), updated_at = now(),
       updated_by = 'migration:0220'
 where c.deleted_at is null and btrim(c.name_hi) = ''
   and catalog.compose_taxonomy_translation(c.name, 'hi') is not null;

update taxonomy.categories c
   set name_ml = catalog.compose_taxonomy_translation(c.name, 'ml'), updated_at = now(),
       updated_by = 'migration:0220'
 where c.deleted_at is null and btrim(c.name_ml) = ''
   and catalog.compose_taxonomy_translation(c.name, 'ml') is not null;

commit;
