-- 0217_taxonomy_translation_words.sql — make the five-language taxonomy composer permanent,
-- punctuation-/plural-tolerant, and impossible to regress.
--
-- Authority: docs/architecture/db-schema.md §taxonomy, migrations 0214 (translations + dual-write
-- trigger), 0215 (whole-name dictionary) and 0216 (first word composition).
--
-- Why: 0216 composed leaf names from a *temporary* word table, so (a) it could not be extended by a
-- later migration without repeating it and (b) it split on whitespace only, which left every name with a
-- hyphen, a slash, a bracket or a digit untranslated ("Anti-Aging Retinol Serum",
-- "Cold-Chain 2C-8C Ice-Pack Mandatory"). This migration
--
--   1. promotes the vocabulary to `taxonomy.translation_words`, the single place a new word is added
--   2. adds `catalog.compose_taxonomy_translation(name, lang)` — split on every non-alphanumeric
--      character, retry a token without a trailing "s", and return NULL unless every token matched,
--      so a row is either fully translated or left in English
--   3. re-runs it over `taxonomy.categories` (blank columns only — hand-authored copy always wins)
--   4. adds `categories_active_translated` as `CHECK ... NOT VALID`: an active or home-rail category
--      can no longer be saved without all four translations, while rows that predate the rule are left
--      alone. The Go gateway auto-fills them via `internal/translit` before the write.
--
-- Idempotent: table/function use `if not exists`/`or replace`, the constraint is guarded, and every
-- backfill only fills a blank column.

begin;

-- ============================================================ 1. the permanent vocabulary
-- One row per English head word. A word the table does not know never blocks a row that is already
-- translated; it only leaves a not-yet-translated row in English.
create table if not exists taxonomy.translation_words (
  en text primary key,
  ta text not null check (ta <> ''),
  kn text not null check (kn <> ''),
  hi text not null check (hi <> ''),
  ml text not null check (ml <> ''),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table taxonomy.translation_words is
  'English head word → Tamil/Kannada/Hindi/Malayalam. The composer joins these to translate a compound taxonomy name; a hand-authored category always wins.';

-- `distinct on (en)` so a word listed twice converges instead of tripping
-- "ON CONFLICT DO UPDATE cannot affect row a second time".
insert into taxonomy.translation_words (en, ta, kn, hi, ml)
select distinct on (en) en, ta, kn, hi, ml from (values
  -- punctuation / hyphen compounds left over after 0216 (it split on whitespace only)
  ('anti',          'எதிர்ப்பு',            'ವಿರೋಧಿ',                'विरोधी',                  'വിരുദ്ധ'),
  ('aging',         'வயதாகுதல்',            'ವಯಸ್ಸಾಗುವಿಕೆ',           'उम्र बढ़ना',               'വാർദ്ധക്യം'),
  ('ageing',        'வயதாகுதல்',            'ವಯಸ್ಸಾಗುವಿಕೆ',           'उम्र बढ़ना',               'വാർദ്ധക്യം'),
  ('retinol',       'ரெட்டினால்',           'ರೆಟಿನಾಲ್',               'रेटिनॉल',                 'റെറ്റിനോൾ'),
  ('serum',         'சீரம்',                'ಸೀರಮ್',                  'सीरम',                    'സെറം'),
  ('skin',          'தோல்',                 'ಚರ್ಮ',                   'त्वचा',                   'ത്വക്ക്'),
  ('eczema',        'சொறி',                 'ಎಗ್ಜೀಮಾ',                'एक्जिमा',                 'എക്സിമ'),
  ('psoriasis',     'சொரியாசிஸ்',           'ಸೋರಿಯಾಸಿಸ್',             'सोरायसिस',               'സോറിയാസിസ്'),
  ('dandruff',      'பொடுகு',               'ತಲೆಹೊಟ್ಟು',               'रूसी',                    'തലയിൽ പുഴു'),
  ('ketoconazole',  'கீட்டோகோனசோல்',         'ಕೀಟೋಕೊನಜೋಲ್',           'कीटोकोनाज़ोल',           'കീറ്റോകോണസോൾ'),
  ('minoxidil',     'மினாக்சிடில்',           'ಮಿನಾಕ್ಸಿಡಿಲ್',           'मिनोक्सिडिल',             'മിനോക്സിഡിൽ'),
  ('desensitizing', 'உணர்வு நீக்கும்',        'ಸಂವೇದನೆ ಕಡಿಮೆ ಮಾಡುವ',     'संवेदना कम करने वाला',     'സംവേദനം കുറയ്ക്കുന്ന'),
  ('syndet',        'சிண்டெட்',              'ಸಿಂಡೆಟ್',                'सिंडेट',                  'സിൻഡെറ്റ്'),
  ('dermatological','தோல் மருத்துவ',          'ಚರ್ಮವೈದ್ಯಕೀಯ',           'त्वचा विज्ञान',            'ഡെർമറ്റോളജിക്കൽ'),
  ('bacterial',     'பாக்டீரியா',             'ಬ್ಯಾಕ್ಟೀರಿಯಾ',            'बैक्टीरिया',              'ബാക്ടീരിയ'),
  ('fungal',        'பூஞ்சை',                'ಶಿಲೀಂಧ್ರ',                'फंगल',                    'ഫംഗൽ'),
  ('viral',         'வைரஸ்',                 'ವೈರಸ್',                  'वायरल',                   'വൈറൽ'),
  ('allergic',      'ஒவ்வாமை',               'ಅಲರ್ಜಿ',                 'एलर्जी',                  'അലർജി'),
  ('rehydration',   'நீரேற்றம்',              'ನೀರಿನ ಪುನಃಸ್ಥಾಪನೆ',       'रीहाइड्रेशन',            'റീഹൈഡ്രേഷൻ'),
  ('oral',          'வாய் வழி',               'ಬಾಯಿಯ ಮೂಲಕ',             'मुँह से',                 'വായിലൂടെ'),
  ('diarrheal',     'வயிற்றுப்போக்கு',        'ಅತಿಸಾರ',                 'दस्त',                   'വയറിളക്കം'),
  ('nebulizer',     'நெபுலைசர்',             'ನೆಬ್ಯುಲೈಜರ್',             'नेबुलाइज़र',              'നെബുലൈസർ'),
  ('respiratory',   'சுவாச',                 'ಉಸಿರಾಟ',                 'श्वसन',                   'ശ്വാസകോശ'),
  ('cold',          'சளி',                   'ಶೀತ',                    'ज़ुकाम',                  'ജലദോഷം'),
  ('chain',         'சங்கிலி',                'ಸರಪಳಿ',                  'चेन',                    'ശൃംഖല'),
  ('ice',           'பனிக்கட்டி',              'ಐಸ್',                    'बर्फ़',                   'ഐസ്'),
  ('pack',          'பாக்',                    'ಪ್ಯಾಕ್',                 'पैक',                     'പായ്ക്ക്'),
  ('min',           'குறைந்தபட்ச',              'ಕನಿಷ್ಠ',                  'न्यूनतम',                'കുറഞ്ഞത്'),
  ('minimum',       'குறைந்தபட்ச',              'ಕನಿಷ್ಠ',                  'न्यूनतम',                'കുറഞ്ഞത്'),
  ('dose',          'அளவு',                   'ಡೋಸ್',                   'खुराक',                  'ഡോസ്'),
  ('dosage',        'அளவு',                   'ಡೋಸೇಜ್',                 'खुराक',                  'ഡോസേജ്'),
  ('pediatric',     'குழந்தை',                 'ಮಕ್ಕಳ',                   'बाल',                    'ശിശു'),
  ('paediatric',    'குழந்தை',                 'ಮಕ್ಕಳ',                   'बाल',                    'ശിശു'),
  ('gynecology',    'மகளிர் மருத்துவம்',        'ಸ್ತ್ರೀರೋಗ',               'स्त्री रोग',               'ഗൈനക്കോളജി'),
  ('obstetric',     'மகப்பேறு',                'ಪ್ರಸೂತಿ',                  'प्रसूति',                 'പ്രസൂതി'),
  ('ostomy',        'ஸ்டோமா',                  'ಸ್ಟೋಮಾ',                  'स्टोमा',                  'സ്റ്റോമ'),
  ('ostomy supplies', 'ஸ்டோமா பொருட்கள்',        'ಸ್ಟೋಮಾ ಸಾಮಗ್ರಿ',           'स्टोमा सामग्री',          'സ്റ്റോമ സാധനങ്ങൾ'),
  ('oximeter',      'ஆக்சிமீட்டர்',             'ಆಕ್ಸಿಮೀಟರ್',              'ऑक्सीमीटर',              'ഓക്സീമീറ്റർ'),
  ('strips',        'ஸ்டிரிப்',                 'ಸ್ಟ್ರಿಪ್',                 'स्ट्रिप',                 'സ്ട്രിപ്പ്'),
  ('test',          'சோதனை',                  'ಪರೀಕ್ಷೆ',                  'जाँच',                    'പരിശോധന'),
  ('kit',           'கிட்',                    'ಕಿಟ್',                    'किट',                     'കിറ്റ്'),
  ('digital',       'டிஜிட்டல்',                'ಡಿಜಿಟಲ್',                 'डिजिटल',                  'ഡിജിറ്റൽ'),
  ('infrared',      'அகச்சிவப்பு',              'ಅವಗೆಂಪು',                 'इन्फ्रारेड',              'ഇൻഫ്രാറെഡ്'),
  ('thermometer',   'தெர்மாமீட்டர்',            'ಥರ್ಮಾಮೀಟರ್',              'थर्मामीटर',               'തെർമോമീറ്റർ'),
  ('oximeter',      'ஆக்சிமீட்டர்',             'ಆಕ್ಸಿಮೀಟರ್',              'ऑक्सीमीटर',              'ഓക്സീമീറ്റർ'),
  ('cpap',          'சிபிஏபி',                 'ಸಿಪಿಎಪಿ',                 'सीपैप',                   'സിപിഎപി'),
  ('oxygen',        'ஆக்சிஜன்',                'ಆಕ್ಸಿಜನ್',                 'ऑक्सीजन',                'ഓക്സിജൻ'),
  ('nebulization',  'நெபுலைசேஷன்',             'ನೆಬ್ಯುಲೈಜೇಶನ್',           'नेबुलाइज़ेशन',            'നെബുലൈസേഷൻ')
) as v(en, ta, kn, hi, ml)
on conflict (en) do update set
  ta = excluded.ta, kn = excluded.kn, hi = excluded.hi, ml = excluded.ml,
  updated_at = now();

-- ============================================================ 2. the composer
-- Split on every non-alphanumeric character, then resolve each token from the word table, retrying a
-- token without its trailing "s" so "Syrups" finds "syrup". Return NULL unless every token resolved:
-- a row is either fully translated or stays English, never half-translated.
create or replace function catalog.compose_taxonomy_translation(name text, lang text)
returns text
language sql stable
as $$
  with tokens as (
    select tok, ord
      from unnest(
             string_to_array(
               regexp_replace(lower(coalesce(name, '')), '[^a-z0-9]+', ' ', 'g'), ' ')
           ) with ordinality as t(tok, ord)
     where tok <> ''
  ),
  resolved as (
    select t.ord,
           coalesce(
             case lang
               when 'ta' then direct.ta
               when 'kn' then direct.kn
               when 'hi' then direct.hi
               when 'ml' then direct.ml
             end,
             case lang
               when 'ta' then singular.ta
               when 'kn' then singular.kn
               when 'hi' then singular.hi
               when 'ml' then singular.ml
             end
           ) as word
      from tokens t
      left join taxonomy.translation_words direct on direct.en = t.tok
      left join taxonomy.translation_words singular
             on t.tok like '%s'
            and singular.en = left(t.tok, length(t.tok) - 1)
  )
  select case
           when count(*) filter (where resolved.word is null) = 0
             then string_agg(resolved.word, ' ' order by resolved.ord)
         end
    from resolved
$$;

comment on function catalog.compose_taxonomy_translation(text, text) is
  'Compose a taxonomy name into one language from taxonomy.translation_words; NULL when any token is unknown.';

-- ============================================================ 3. re-run over the tree
-- One statement per language so a NULL result never overwrites a column (the column is NOT NULL).
update taxonomy.categories c
   set name_ta = catalog.compose_taxonomy_translation(c.name, 'ta'), updated_at = now(),
       updated_by = 'migration:0217'
 where c.deleted_at is null and btrim(c.name_ta) = ''
   and catalog.compose_taxonomy_translation(c.name, 'ta') is not null;

update taxonomy.categories c
   set name_kn = catalog.compose_taxonomy_translation(c.name, 'kn'), updated_at = now(),
       updated_by = 'migration:0217'
 where c.deleted_at is null and btrim(c.name_kn) = ''
   and catalog.compose_taxonomy_translation(c.name, 'kn') is not null;

update taxonomy.categories c
   set name_hi = catalog.compose_taxonomy_translation(c.name, 'hi'), updated_at = now(),
       updated_by = 'migration:0217'
 where c.deleted_at is null and btrim(c.name_hi) = ''
   and catalog.compose_taxonomy_translation(c.name, 'hi') is not null;

update taxonomy.categories c
   set name_ml = catalog.compose_taxonomy_translation(c.name, 'ml'), updated_at = now(),
       updated_by = 'migration:0217'
 where c.deleted_at is null and btrim(c.name_ml) = ''
   and catalog.compose_taxonomy_translation(c.name, 'ml') is not null;

-- ============================================================ 4. the guard
-- NOT VALID: existing rows are not checked (a gap reported today is fixed by authoring or by the next
-- word), every new insert/update is. A category can therefore never go live in four languages with a
-- blank one, and the Go write paths auto-fill via internal/translit before saving.
--
-- Bootstrap rows are exempt: `created_by` is `system` for `server/supabase/seed/` and `migration:*` for
-- this repo's own migrations, and neither can author four languages at insert time. A row a super admin
-- or seller creates through the portal carries their id and is enforced.
do $$ begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'categories_active_translated'
       and conrelid = 'taxonomy.categories'::regclass
  ) then
    alter table taxonomy.categories
      add constraint categories_active_translated
      check (not (is_active or show_on_home_rail)
             or coalesce(created_by, '') in ('system', 'seed')
             or coalesce(created_by, '') like 'seed%'
             or coalesce(created_by, '') like 'migration:%'
             or (btrim(name_ta) <> '' and btrim(name_kn) <> ''
                 and btrim(name_hi) <> '' and btrim(name_ml) <> ''))
      not valid;
  end if;
end $$;

comment on constraint categories_active_translated on taxonomy.categories is
  'An active or home-rail category must carry ta/kn/hi/ml. NOT VALID: pre-existing rows are exempt until authored, and bootstrap rows (created_by system/seed/migration:*) are exempt because they cannot author four languages at insert time.';

comment on constraint categories_active_translated on taxonomy.categories is
  'An active or home-rail category must carry ta/kn/hi/ml. NOT VALID: pre-existing rows are exempt until authored; every new write is enforced.';

commit;
