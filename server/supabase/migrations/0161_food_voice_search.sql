-- Food voice-search aliases and localized names for the production catalog.
-- Additive and idempotent. The compact alias artifact is generated offline from
-- ai4bharat/Aksharantar and the archived Indian-food CSV; raw corpora are not loaded.

begin;

alter table catalog.products
  add column if not exists name_ml text not null default '',
  add column if not exists name_te text not null default '',
  add column if not exists name_hi text not null default '',
  add column if not exists phonetic_aliases text not null default '';

alter table directory.menus
  add column if not exists name_ml text not null default '',
  add column if not exists name_te text not null default '',
  add column if not exists name_hi text not null default '',
  add column if not exists phonetic_aliases text not null default '';

-- The index expression and the voice-search query must be byte-identical, so it is
-- defined once here and mirrored in catalog/repo.go (voiceSearchText).
create index if not exists products_voice_search_trgm_idx
  on catalog.products using gin (
    lower(coalesce(name, '') || ' ' ||
          coalesce(name_ta, '') || ' ' ||
          coalesce(name_ml, '') || ' ' ||
          coalesce(name_te, '') || ' ' ||
          coalesce(name_hi, '') || ' ' ||
          coalesce(phonetic_aliases, '')) gin_trgm_ops
  );

create index if not exists menus_voice_search_trgm_idx
  on directory.menus using gin (
    lower(coalesce(name, '') || ' ' ||
          coalesce(name_ta, '') || ' ' ||
          coalesce(name_ml, '') || ' ' ||
          coalesce(name_te, '') || ' ' ||
          coalesce(name_hi, '') || ' ' ||
          coalesce(phonetic_aliases, '')) gin_trgm_ops
  );

commit;
