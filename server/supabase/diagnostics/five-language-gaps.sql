-- Diagnostics — which taxonomy rows still have no translation, and which words to teach next.
--
-- Read-only. Runs in the `Taxonomy language gaps` workflow against the live database, so it must
-- work on a schema that has not received 0214/0216/0217 yet: every language column is read through
-- `to_jsonb(row) ->> 'col'`, which yields NULL for a column the table does not have instead of
-- failing the query. A missing column reads as "not translated", which is the truth on that schema.
--
--   1. per app, how many rows carry each language
--   2. every row that is missing a language
--   3. the distinct English words of those rows, most frequent first — the next seed migration adds
--      them to `taxonomy.translation_words` and `catalog.compose_taxonomy_translation` fills the row

-- ============================================================ 1. coverage per app
select app,
       count(*)                                                              as rows,
       count(*) filter (where coalesce(to_jsonb(c) ->> 'name_ta', '') <> '')  as ta,
       count(*) filter (where coalesce(to_jsonb(c) ->> 'name_kn', '') <> '')  as kn,
       count(*) filter (where coalesce(to_jsonb(c) ->> 'name_hi', '') <> '')  as hi,
       count(*) filter (where coalesce(to_jsonb(c) ->> 'name_ml', '') <> '')  as ml,
       count(*) filter (where coalesce(to_jsonb(c) ->> 'name_ta', '') = ''
                           or coalesce(to_jsonb(c) ->> 'name_kn', '') = ''
                           or coalesce(to_jsonb(c) ->> 'name_hi', '') = ''
                           or coalesce(to_jsonb(c) ->> 'name_ml', '') = '') as any_missing
  from taxonomy.categories c
 where c.deleted_at is null
 group by app
 order by app;

-- ============================================================ 2. the rows themselves
select c.app,
       c.id,
       c.name,
       lang.code as missing_language
  from taxonomy.categories c
  cross join (values ('ta'), ('kn'), ('hi'), ('ml')) as lang(code)
 where c.deleted_at is null
   and coalesce(to_jsonb(c) ->> ('name_' || lang.code), '') = ''
 order by c.app, c.name, lang.code
 limit 500;

-- ============================================================ 3. the words to teach next
select word,
       count(*)                                 as rows_blocked,
       array_agg(distinct c.app order by c.app)  as apps
  from taxonomy.categories c
  cross join lateral unnest(string_to_array(
         regexp_replace(lower(coalesce(c.name, '')), '[^a-z0-9]+', ' ', 'g'), ' ')) as t(word)
 where c.deleted_at is null
   and (coalesce(to_jsonb(c) ->> 'name_ta', '') = ''
        or coalesce(to_jsonb(c) ->> 'name_kn', '') = ''
        or coalesce(to_jsonb(c) ->> 'name_hi', '') = ''
        or coalesce(to_jsonb(c) ->> 'name_ml', '') = '')
   and word <> ''
 group by word
 order by rows_blocked desc, word
 limit 200;
