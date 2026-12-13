-- Diagnostics — which taxonomy rows still have no translation, and which words to teach next.
--
-- Not a migration and not run by CI: run it by hand after `deploy-migrations.yml` has applied 0214,
-- 0215 and 0216 (or against the live database through `server/supabase/apply-migration.sh`). It
-- answers exactly what the five-language seed still owes — the schema probe reports counts, not names.
--
--   1. per app, how many rows carry each language
--   2. every row that is missing a language
--   3. the distinct English words of those rows, most frequent first: add the missing ones to
--      `_five_lang_words` in the next seed migration and 0216's composition fills the row itself
--
-- Authority: docs/architecture/db-schema.md §taxonomy, migrations 0214 (translations + trigger),
-- 0215 (whole names) and 0216 (word composition).

-- ============================================================ 1. coverage per app
select app,
       count(*)                                                                        as rows,
       count(*) filter (where name_ta <> '')                                            as ta,
       count(*) filter (where name_kn <> '')                                            as kn,
       count(*) filter (where name_hi <> '')                                            as hi,
       count(*) filter (where name_ml <> '')                                            as ml,
       count(*) filter (where name_ta = '' or name_kn = ''
                          or name_hi = '' or name_ml = '')                             as any_missing
  from taxonomy.categories
 where deleted_at is null
 group by app
 order by app;

-- ============================================================ 2. the rows themselves
-- One row per missing language, so the list can be handed to whoever authors the copy.
select c.app,
       c.id,
       c.name,
       lang.code as missing_language
  from taxonomy.categories c
  cross join (values ('ta'), ('kn'), ('hi'), ('ml')) as lang(code)
 where c.deleted_at is null
   and case lang.code
         when 'ta' then c.name_ta = ''
         when 'kn' then c.name_kn = ''
         when 'hi' then c.name_hi = ''
         else c.name_ml = ''
       end
 order by c.app, c.name, lang.code;

-- ============================================================ 3. the words to teach next
-- Only the rows that need copy contribute, so a word already covered drops out by itself. Splitting
-- on whitespace mirrors 0216 exactly: a word still listed here is what blocks that row.
select word,
       count(*)                                                       as rows_blocked,
       array_agg(distinct c.app order by c.app)                        as apps
  from taxonomy.categories c
  cross join lateral unnest(string_to_array(lower(btrim(c.name)), ' ')) as t(word)
 where c.deleted_at is null
   and (c.name_ta = '' or c.name_kn = '' or c.name_hi = '' or c.name_ml = '')
   and word <> ''
 group by word
 order by rows_blocked desc, word
 limit 200;
