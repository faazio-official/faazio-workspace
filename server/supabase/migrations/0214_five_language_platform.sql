-- 0214_five_language_platform.sql — English + Tamil + Kannada + Hindi + Malayalam across the
-- taxonomy, the directory and the catalogue, plus the language preference of every signed-in surface.
--
-- Authority: docs/architecture/db-schema.md §taxonomy / §directory / §catalog (§12.30, §12.4,
-- §12.5), docs/architecture/monolith-breakdown.md §1, docs/user-interaction-workflow/.
--
-- Why: the platform shipped one translated language (Tamil, 0107/0108) and one extra pair of
-- columns per sector (name_ml / name_te / name_hi on products + menus, 0161). Shoppers who read
-- Kannada, Hindi or Malayalam fell back to English on every category tile, store, dish and medicine.
-- This migration makes the five languages a first-class, uniform shape:
--
--   translations jsonb  {"ta": {"name": "...", "desc": "..."}, ...} — the canonical store, one
--                      object per language, keys ta / kn / hi / ml. A language that is absent or
--                      blank is "not translated yet" and reads fall back to English.
--   name_ta / name_kn / name_hi / name_ml  the per-language columns the portal forms and the
--                      catalogue already write. Added where missing (name_kn is new everywhere;
--                      categories gained only Tamil in 0107).
--
-- Both shapes are kept in sync by catalog.sync_entity_translations(), so neither a legacy client
-- that posts only name_ta nor a new client that posts only translations can leave a row with an
-- empty translation behind. The trigger is the dual-write: the column wins when it holds text, and a
-- translation with no column is copied back into the column so old readers keep working.
--
-- Search: every voice/typed index now covers all five languages — name, the four translated
-- name columns, the translations JSON and the phonetic_aliases column. `catalog.products.search_vec`
-- and the new `directory.menus.search_vec` index English + ta + kn + hi + ml at weight A, the
-- romanized alias/token bag at weight B and the category label at weight C.
--
-- Language preference: checkout.users (customer), admins.portal_users (seller/partner portal) and
-- delivery.delivery_boys (delivery partner) each store their own preferred_language. The rider app
-- keeps its own value, so a rider who also shops as a customer can read the cockpit in a different
-- language from the shop.
--
-- Idempotent: every column/index/constraint is guarded and the backfill only adds keys that are
-- missing. Safe to re-run. Rollback (single statement each, in this order):
--   drop trigger if exists <table>_translations_sync on <table>;      -- one per table below
--   drop function if exists catalog.sync_entity_translations();
--   drop function if exists catalog.localized_name(jsonb, text);
--   drop function if exists catalog.localized_desc(jsonb, text);
--   alter table <table> drop column if exists translations, name_kn, name_hi, name_ml, phonetic_aliases;
--   alter table <table> drop column if exists preferred_language;
--   -- indexes and search_vec are rebuilt from 0108 / 0161 by re-running them.

begin;

-- ============================================================ 0. read helpers
-- IMMUTABLE so they can sit inside an index expression and a generated column. A translation is
-- either an object ({"name": ..., "desc": ...}) — the shape this migration writes — or a bare
-- string (the compact form the portal may post); both resolve, blank means "fall back to English".
create or replace function catalog.localized_name(t jsonb, lang text)
returns text language sql immutable as $$
  select coalesce(nullif(t ->> lang, ''), nullif(t -> lang ->> 'name', ''), '')
$$;

create or replace function catalog.localized_desc(t jsonb, lang text)
returns text language sql immutable as $$
  select coalesce(nullif(t -> lang ->> 'desc', ''), '')
$$;

-- ============================================================ 1. translations + name_<lang>
alter table taxonomy.categories
  add column if not exists translations jsonb not null default '{}'::jsonb,
  add column if not exists name_kn text not null default '',
  add column if not exists name_hi text not null default '',
  add column if not exists name_ml text not null default '',
  add column if not exists phonetic_aliases text not null default '';

alter table taxonomy.subcategory_attribute_groups
  add column if not exists translations jsonb not null default '{}'::jsonb,
  add column if not exists name_kn text not null default '',
  add column if not exists name_hi text not null default '',
  add column if not exists name_ml text not null default '';

alter table taxonomy.attribute_options
  add column if not exists translations jsonb not null default '{}'::jsonb,
  add column if not exists name_kn text not null default '',
  add column if not exists name_hi text not null default '',
  add column if not exists name_ml text not null default '';

alter table directory.stores
  add column if not exists translations jsonb not null default '{}'::jsonb,
  add column if not exists name_kn text not null default '',
  add column if not exists name_hi text not null default '',
  add column if not exists name_ml text not null default '',
  add column if not exists phonetic_aliases text not null default '';

alter table directory.menus
  add column if not exists translations jsonb not null default '{}'::jsonb,
  add column if not exists name_kn text not null default '';

alter table directory.addons
  add column if not exists translations jsonb not null default '{}'::jsonb,
  add column if not exists name_kn text not null default '',
  add column if not exists name_hi text not null default '',
  add column if not exists name_ml text not null default '',
  add column if not exists phonetic_aliases text not null default '';

alter table catalog.products
  add column if not exists translations jsonb not null default '{}'::jsonb,
  add column if not exists name_kn text not null default '';

-- ============================================================ 2. backfill from the columns we have
-- Existing rows carry name_ta (0107/0108), name_ml / name_hi (0161) and the Tamil descriptions; the
-- backfill lifts them into `translations` without touching a key that is already set (|| keeps the
-- right-hand side on a duplicate key, so translations wins and the backfill is idempotent).
-- The description column is `description_ta` on some tables and `desc_text_ta` on others, so every
-- backfill reads the row as jsonb: `to_jsonb(t) ->> 'col'` yields NULL for a column the table does
-- not have instead of failing the migration.
update taxonomy.categories c set translations = jsonb_strip_nulls(jsonb_build_object(
    'ta', case when coalesce(to_jsonb(c) ->> 'name_ta', '') = ''
                 and coalesce(to_jsonb(c) ->> 'description_ta', '') = ''
               then null else jsonb_strip_nulls(jsonb_build_object(
                 'name', nullif(coalesce(to_jsonb(c) ->> 'name_ta', ''), ''),
                 'desc', nullif(coalesce(to_jsonb(c) ->> 'description_ta', ''), ''))) end
  )) || c.translations
 where c.translations = '{}'::jsonb and coalesce(to_jsonb(c) ->> 'name_ta', '') <> '';

update taxonomy.subcategory_attribute_groups g
   set translations = jsonb_build_object('ta', jsonb_build_object('name', g.name_ta)) || g.translations
 where g.translations = '{}'::jsonb and g.name_ta <> '';

update taxonomy.attribute_options o
   set translations = jsonb_build_object('ta', jsonb_build_object('name', o.name_ta)) || o.translations
 where o.translations = '{}'::jsonb and o.name_ta <> '';

update directory.stores s set translations = jsonb_strip_nulls(jsonb_build_object(
    'ta', case when coalesce(to_jsonb(s) ->> 'name_ta', '') = ''
                 and coalesce(to_jsonb(s) ->> 'desc_text_ta', '') = ''
               then null else jsonb_strip_nulls(jsonb_build_object(
                 'name', nullif(coalesce(to_jsonb(s) ->> 'name_ta', ''), ''),
                 'desc', nullif(coalesce(to_jsonb(s) ->> 'desc_text_ta', ''), ''))) end
  )) || s.translations
 where s.translations = '{}'::jsonb and coalesce(to_jsonb(s) ->> 'name_ta', '') <> '';

update directory.menus m set translations = jsonb_strip_nulls(jsonb_build_object(
    'ta', case when coalesce(to_jsonb(m) ->> 'name_ta', '') = ''
                 and coalesce(to_jsonb(m) ->> 'description_ta', '') = ''
               then null else jsonb_strip_nulls(jsonb_build_object(
                 'name', nullif(coalesce(to_jsonb(m) ->> 'name_ta', ''), ''),
                 'desc', nullif(coalesce(to_jsonb(m) ->> 'description_ta', ''), ''))) end,
    'ml', case when coalesce(to_jsonb(m) ->> 'name_ml', '') = '' then null
               else jsonb_build_object('name', to_jsonb(m) ->> 'name_ml') end,
    'hi', case when coalesce(to_jsonb(m) ->> 'name_hi', '') = '' then null
               else jsonb_build_object('name', to_jsonb(m) ->> 'name_hi') end
  )) || m.translations
 where m.translations = '{}'::jsonb
   and (coalesce(to_jsonb(m) ->> 'name_ta', '') <> ''
        or coalesce(to_jsonb(m) ->> 'name_ml', '') <> ''
        or coalesce(to_jsonb(m) ->> 'name_hi', '') <> '');

update directory.addons a set translations = jsonb_strip_nulls(jsonb_build_object(
    'ta', case when coalesce(to_jsonb(a) ->> 'name_ta', '') = ''
                 and coalesce(to_jsonb(a) ->> 'group_name_ta', '') = ''
               then null else jsonb_strip_nulls(jsonb_build_object(
                 'name', nullif(coalesce(to_jsonb(a) ->> 'name_ta', ''), ''),
                 'desc', nullif(coalesce(to_jsonb(a) ->> 'group_name_ta', ''), ''))) end
  )) || a.translations
 where a.translations = '{}'::jsonb and coalesce(to_jsonb(a) ->> 'name_ta', '') <> '';

update catalog.products p set translations = jsonb_strip_nulls(jsonb_build_object(
    'ta', case when coalesce(to_jsonb(p) ->> 'name_ta', '') = ''
                 and coalesce(to_jsonb(p) ->> 'desc_text_ta', '') = ''
               then null else jsonb_strip_nulls(jsonb_build_object(
                 'name', nullif(coalesce(to_jsonb(p) ->> 'name_ta', ''), ''),
                 'desc', nullif(coalesce(to_jsonb(p) ->> 'desc_text_ta', ''), ''))) end,
    'ml', case when coalesce(to_jsonb(p) ->> 'name_ml', '') = '' then null
               else jsonb_build_object('name', to_jsonb(p) ->> 'name_ml') end,
    'hi', case when coalesce(to_jsonb(p) ->> 'name_hi', '') = '' then null
               else jsonb_build_object('name', to_jsonb(p) ->> 'name_hi') end
  )) || p.translations
 where p.translations = '{}'::jsonb
   and (coalesce(to_jsonb(p) ->> 'name_ta', '') <> ''
        or coalesce(to_jsonb(p) ->> 'name_ml', '') <> ''
        or coalesce(to_jsonb(p) ->> 'name_hi', '') <> '');

-- ============================================================ 3. the dual-write trigger
-- One function for every translated entity. The sibling name_<lang> column wins when it holds text
-- (the portal forms and the legacy sellers API only post columns); a translations key with no column
-- is copied back into the column so an old reader still renders it. Blank languages are dropped, so
-- `translations` never carries an empty spelling that would hide the English fallback.
create or replace function catalog.sync_entity_translations()
returns trigger language plpgsql as $$
declare
  row_json jsonb := to_jsonb(new);
  lang     text;
  col      text;
  entry    jsonb;
  name_val text;
  desc_val text;
  merged   jsonb := '{}'::jsonb;
  filled   jsonb := '{}'::jsonb;
begin
  foreach lang in array array['ta', 'kn', 'hi', 'ml'] loop
    col   := 'name_' || lang;
    entry := case
               when jsonb_typeof(coalesce(new.translations, '{}'::jsonb) -> lang) = 'object'
                 then coalesce(new.translations, '{}'::jsonb) -> lang
               when jsonb_typeof(coalesce(new.translations, '{}'::jsonb) -> lang) = 'string'
                 then jsonb_build_object('name', new.translations ->> lang)
               else '{}'::jsonb
             end;
    name_val := coalesce(entry ->> 'name', '');
    desc_val := coalesce(entry ->> 'desc', '');
    if row_json ? col and coalesce(row_json ->> col, '') <> '' then
      name_val := row_json ->> col;
    elsif name_val <> '' then
      filled := filled || jsonb_build_object(col, name_val);
    end if;
    if name_val <> '' or desc_val <> '' then
      merged := merged || jsonb_build_object(lang,
        (case when name_val <> '' then jsonb_build_object('name', name_val) else '{}'::jsonb end) ||
        (case when desc_val <> '' then jsonb_build_object('desc', desc_val) else '{}'::jsonb end));
    end if;
  end loop;
  if filled <> '{}'::jsonb then
    new := jsonb_populate_record(new, filled);
  end if;
  new.translations := merged;
  return new;
end $$;

drop trigger if exists categories_translations_sync on taxonomy.categories;
create trigger categories_translations_sync
  before insert or update on taxonomy.categories
  for each row execute function catalog.sync_entity_translations();

drop trigger if exists attribute_groups_translations_sync on taxonomy.subcategory_attribute_groups;
create trigger attribute_groups_translations_sync
  before insert or update on taxonomy.subcategory_attribute_groups
  for each row execute function catalog.sync_entity_translations();

drop trigger if exists attribute_options_translations_sync on taxonomy.attribute_options;
create trigger attribute_options_translations_sync
  before insert or update on taxonomy.attribute_options
  for each row execute function catalog.sync_entity_translations();

drop trigger if exists stores_translations_sync on directory.stores;
create trigger stores_translations_sync
  before insert or update on directory.stores
  for each row execute function catalog.sync_entity_translations();

drop trigger if exists menus_translations_sync on directory.menus;
create trigger menus_translations_sync
  before insert or update on directory.menus
  for each row execute function catalog.sync_entity_translations();

drop trigger if exists addons_translations_sync on directory.addons;
create trigger addons_translations_sync
  before insert or update on directory.addons
  for each row execute function catalog.sync_entity_translations();

drop trigger if exists products_translations_sync on catalog.products;
create trigger products_translations_sync
  before insert or update on catalog.products
  for each row execute function catalog.sync_entity_translations();

-- ============================================================ 4. five-language trigram indexes
-- The index expression and the voice-search query must be byte-identical, so the language list is
-- written once here and mirrored in catalog/repo.go and directory/repo.go (voiceSearchText).
create index if not exists categories_voice_search_trgm_idx
  on taxonomy.categories using gin (
    lower(coalesce(name, '') || ' ' ||
          coalesce(name_ta, '') || ' ' ||
          coalesce(name_kn, '') || ' ' ||
          coalesce(name_hi, '') || ' ' ||
          coalesce(name_ml, '') || ' ' ||
          catalog.localized_name(translations, 'ta') || ' ' ||
          catalog.localized_name(translations, 'kn') || ' ' ||
          catalog.localized_name(translations, 'hi') || ' ' ||
          catalog.localized_name(translations, 'ml') || ' ' ||
          coalesce(phonetic_aliases, '')) gin_trgm_ops
  );

create index if not exists stores_voice_search_trgm_idx
  on directory.stores using gin (
    lower(coalesce(name, '') || ' ' ||
          coalesce(name_ta, '') || ' ' ||
          coalesce(name_kn, '') || ' ' ||
          coalesce(name_hi, '') || ' ' ||
          coalesce(name_ml, '') || ' ' ||
          catalog.localized_name(translations, 'ta') || ' ' ||
          catalog.localized_name(translations, 'kn') || ' ' ||
          catalog.localized_name(translations, 'hi') || ' ' ||
          catalog.localized_name(translations, 'ml') || ' ' ||
          coalesce(phonetic_aliases, '')) gin_trgm_ops
  );

create index if not exists addons_voice_search_trgm_idx
  on directory.addons using gin (
    lower(coalesce(name, '') || ' ' ||
          coalesce(name_ta, '') || ' ' ||
          coalesce(name_kn, '') || ' ' ||
          coalesce(name_hi, '') || ' ' ||
          coalesce(name_ml, '') || ' ' ||
          catalog.localized_name(translations, 'ta') || ' ' ||
          catalog.localized_name(translations, 'kn') || ' ' ||
          catalog.localized_name(translations, 'hi') || ' ' ||
          catalog.localized_name(translations, 'ml') || ' ' ||
          coalesce(phonetic_aliases, '')) gin_trgm_ops
  );

-- The old index lives in the table's own schema (catalog / directory), which is not on the search
-- path the migrator uses, so the drop is schema-qualified — an unqualified `drop index` silently
-- skips and the create then collides with it.
drop index if exists catalog.products_voice_search_trgm_idx;
create index products_voice_search_trgm_idx
  on catalog.products using gin (
    lower(coalesce(name, '') || ' ' ||
          coalesce(name_ta, '') || ' ' ||
          coalesce(name_kn, '') || ' ' ||
          coalesce(name_hi, '') || ' ' ||
          coalesce(name_ml, '') || ' ' ||
          catalog.localized_name(translations, 'ta') || ' ' ||
          catalog.localized_name(translations, 'kn') || ' ' ||
          catalog.localized_name(translations, 'hi') || ' ' ||
          catalog.localized_name(translations, 'ml') || ' ' ||
          coalesce(phonetic_aliases, '')) gin_trgm_ops
  );

drop index if exists directory.menus_voice_search_trgm_idx;
create index menus_voice_search_trgm_idx
  on directory.menus using gin (
    lower(coalesce(name, '') || ' ' ||
          coalesce(name_ta, '') || ' ' ||
          coalesce(name_kn, '') || ' ' ||
          coalesce(name_hi, '') || ' ' ||
          coalesce(name_ml, '') || ' ' ||
          catalog.localized_name(translations, 'ta') || ' ' ||
          catalog.localized_name(translations, 'kn') || ' ' ||
          catalog.localized_name(translations, 'hi') || ' ' ||
          catalog.localized_name(translations, 'ml') || ' ' ||
          coalesce(phonetic_aliases, '')) gin_trgm_ops
  );

-- ============================================================ 5. five-language FTS
-- The view is defined over search_vec, so it is dropped and recreated (same pattern as 0002/0108).
drop view if exists catalog.products_search;

alter table catalog.products drop column if exists search_vec;
alter table catalog.products
  add column search_vec tsvector generated always as (
    setweight(to_tsvector('simple', catalog.immutable_unaccent(coalesce(name, ''))), 'A') ||
    setweight(to_tsvector('simple', coalesce(name_ta, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(name_kn, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(name_hi, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(name_ml, '')), 'A') ||
    setweight(to_tsvector('simple', catalog.localized_name(translations, 'ta')), 'A') ||
    setweight(to_tsvector('simple', catalog.localized_name(translations, 'kn')), 'A') ||
    setweight(to_tsvector('simple', catalog.localized_name(translations, 'hi')), 'A') ||
    setweight(to_tsvector('simple', catalog.localized_name(translations, 'ml')), 'A') ||
    setweight(to_tsvector('simple', catalog.immutable_unaccent(
      coalesce(catalog.immutable_array_to_string(search_tokens, ' '), ''))), 'B') ||
    setweight(to_tsvector('simple', catalog.immutable_unaccent(coalesce(phonetic_aliases, ''))), 'B') ||
    setweight(to_tsvector('simple', catalog.immutable_unaccent(coalesce(category, ''))), 'C')
  ) stored;

create index products_search_vec_idx on catalog.products using gin (search_vec);

create view catalog.products_search as
  select
    p.id, p.app, p.category, p.name, p.name_ta, p.name_kn, p.name_hi, p.name_ml, p.search_tokens,
    p.price_paisa, p.rating, p.reviews_count,
    p.emoji, p.image_url, p.desc_text, p.desc_text_ta, p.badge, p.shop, p.unit,
    p.attributes, p.store_id, p.is_prescription, p.is_veg,
    p.updated_at, p.search_vec
  from catalog.products p;

-- directory.menus had a Tamil trigram index only (0161); give it the same generated FTS column so
-- the Food dish search matches type-ahead and spoken queries in all five languages.
alter table directory.menus drop column if exists search_vec;
alter table directory.menus
  add column search_vec tsvector generated always as (
    setweight(to_tsvector('simple', catalog.immutable_unaccent(coalesce(name, ''))), 'A') ||
    setweight(to_tsvector('simple', coalesce(name_ta, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(name_kn, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(name_hi, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(name_ml, '')), 'A') ||
    setweight(to_tsvector('simple', catalog.localized_name(translations, 'ta')), 'A') ||
    setweight(to_tsvector('simple', catalog.localized_name(translations, 'kn')), 'A') ||
    setweight(to_tsvector('simple', catalog.localized_name(translations, 'hi')), 'A') ||
    setweight(to_tsvector('simple', catalog.localized_name(translations, 'ml')), 'A') ||
    setweight(to_tsvector('simple', catalog.immutable_unaccent(coalesce(phonetic_aliases, ''))), 'B') ||
    setweight(to_tsvector('simple', catalog.immutable_unaccent(coalesce(description, ''))), 'C')
  ) stored;

create index if not exists menus_search_vec_idx on directory.menus using gin (search_vec);

-- ============================================================ 6. preferred_language per surface
-- The list is the same everywhere, so a new language is added in one place (here and the CHECKs below).
alter table checkout.users
  add column if not exists preferred_language text not null default 'en';
alter table admins.portal_users
  add column if not exists preferred_language text not null default 'en';
alter table delivery.delivery_boys
  add column if not exists preferred_language text not null default 'en';

do $$
declare
  target text;
begin
  foreach target in array array['checkout.users', 'admins.portal_users', 'delivery.delivery_boys'] loop
    if not exists (
      select 1 from pg_constraint
       where conname = 'preferred_language_in_five'
         and conrelid = target::regclass
    ) then
      execute format(
        'alter table %s add constraint preferred_language_in_five
           check (preferred_language in (''en'', ''ta'', ''kn'', ''hi'', ''ml''))', target);
    end if;
  end loop;
end $$;

comment on column checkout.users.preferred_language is
  'Customer app language: en (default) / ta / kn / hi / ml. Stored so a new device keeps the choice.';
comment on column admins.portal_users.preferred_language is
  'Seller + admin portal language: en (default) / ta / kn / hi / ml.';
comment on column delivery.delivery_boys.preferred_language is
  'Delivery partner app language, independent of the same person''s customer-app choice: en/ta/kn/hi/ml.';

-- ============================================================ 7. SDUI: one layout, five languages
-- A published payload carries its localized text as *_i18n maps (title_i18n, subtitle_i18n, cta_i18n,
-- search_placeholders_i18n, sector_tiles_i18n ...). These two columns record which languages a
-- version carries, so the gateway can answer a rollback/kill-switch check without parsing the payload.
alter table admins.sdui_layout_versions
  add column if not exists default_locale text not null default 'en',
  add column if not exists locales text[] not null default array['en', 'ta', 'kn', 'hi', 'ml']::text[];

do $$ begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'sdui_layout_versions_default_locale_check'
       and conrelid = 'admins.sdui_layout_versions'::regclass
  ) then
    alter table admins.sdui_layout_versions
      add constraint sdui_layout_versions_default_locale_check
      check (default_locale in ('en', 'ta', 'kn', 'hi', 'ml'));
  end if;
end $$;

comment on column admins.sdui_layout_versions.default_locale is
  'Locale a payload falls back to when a *_i18n map has no value for the requested language.';

-- Existing payloads are English-only plus Tamil; KANNADA / HINDI / MALAYALAM copy is authored later,
-- so the arrays stay truthful about what is actually in the payload rather than promising five.
update admins.sdui_layout_versions
   set locales = array['en']::text[]
 where payload::text not like '%_i18n%';

commit;
