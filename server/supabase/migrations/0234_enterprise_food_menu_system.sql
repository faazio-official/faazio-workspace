-- 0234_enterprise_food_menu_system.sql
-- Why: a FOOD shop needs its own storefront menu sections ("Starters", "Biryani & Combos") separate
-- from the platform taxonomy headers, plus Swiggy/Zomato-style variant groups (Half / Full) and
-- modifier / add-on groups on each dish. The seeded ag-* / ao-* taxonomy facet groups stay the
-- reusable 1-click presets per dish type and are exposed read-only through the gateway.

-- ---------------------------------------------------------------- store menu sections
create table if not exists directory.store_menu_sections (
  section_id  text primary key,
  store_id    text not null references directory.stores (id) on delete cascade,
  name        text not null check (octet_length(trim(name)) between 1 and 80),
  name_ta     text not null default '',
  sort_order  int not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists store_menu_sections_store_idx
  on directory.store_menu_sections (store_id, sort_order);
create unique index if not exists store_menu_sections_store_name_uniq
  on directory.store_menu_sections (store_id, lower(trim(name)));

alter table directory.menus
  add column if not exists store_section_id text
  references directory.store_menu_sections (section_id) on delete set null;
create index if not exists menus_store_section_idx
  on directory.menus (store_section_id);

-- ---------------------------------------------------------------- variant groups (Half / Full)
create table if not exists directory.dish_variant_groups (
  group_id    text primary key,
  venue_id    text not null,
  dish_id     text not null,
  name        text not null check (octet_length(trim(name)) between 1 and 80),
  min_select  int not null default 1 check (min_select >= 1),
  max_select  int not null default 1 check (max_select >= min_select),
  sort_order  int not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  foreign key (venue_id, dish_id) references directory.menus (venue_id, dish_id) on delete cascade
);
create index if not exists dish_variant_groups_dish_idx
  on directory.dish_variant_groups (venue_id, dish_id, sort_order);
create unique index if not exists dish_variant_groups_dish_name_uniq
  on directory.dish_variant_groups (venue_id, dish_id, lower(trim(name)));

create table if not exists directory.dish_variants (
  variant_id        text primary key,
  group_id          text not null references directory.dish_variant_groups (group_id) on delete cascade,
  label             text not null check (octet_length(trim(label)) between 1 and 80),
  price_delta_paisa int8 not null default 0,
  is_default        boolean not null default false,
  sort_order        int not null default 0,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now()
);
create index if not exists dish_variants_group_idx
  on directory.dish_variants (group_id, sort_order);
create unique index if not exists dish_variants_group_label_uniq
  on directory.dish_variants (group_id, lower(trim(label)));

-- ---------------------------------------------------------------- modifier / add-on groups
create table if not exists directory.dish_modifier_groups (
  group_id    text primary key,
  venue_id    text not null,
  dish_id     text not null,
  name        text not null check (octet_length(trim(name)) between 1 and 80),
  min_select  int not null default 0 check (min_select >= 0),
  max_select  int not null default 5 check (max_select >= min_select),
  sort_order  int not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  foreign key (venue_id, dish_id) references directory.menus (venue_id, dish_id) on delete cascade
);
create index if not exists dish_modifier_groups_dish_idx
  on directory.dish_modifier_groups (venue_id, dish_id, sort_order);
create unique index if not exists dish_modifier_groups_dish_name_uniq
  on directory.dish_modifier_groups (venue_id, dish_id, lower(trim(name)));

create table if not exists directory.dish_modifiers (
  modifier_id       text primary key,
  group_id          text not null references directory.dish_modifier_groups (group_id) on delete cascade,
  label             text not null check (octet_length(trim(label)) between 1 and 80),
  label_ta          text not null default '',
  price_delta_paisa int8 not null default 0,
  is_veg            boolean not null default true,
  sort_order        int not null default 0,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now()
);
create index if not exists dish_modifiers_group_idx
  on directory.dish_modifiers (group_id, sort_order);
create unique index if not exists dish_modifiers_group_label_uniq
  on directory.dish_modifiers (group_id, lower(trim(label)));

-- ---------------------------------------------------------------- RLS (Supabase only)
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'auth') then
    raise notice 'auth schema absent — skipping food menu system RLS (non-Supabase environment)';
    return;
  end if;
  execute 'alter table directory.store_menu_sections   enable row level security';
  execute 'alter table directory.dish_variant_groups  enable row level security';
  execute 'alter table directory.dish_variants         enable row level security';
  execute 'alter table directory.dish_modifier_groups enable row level security';
  execute 'alter table directory.dish_modifiers        enable row level security';
  execute 'drop policy if exists anon_read on directory.store_menu_sections';
  execute 'create policy anon_read on directory.store_menu_sections   for select to anon, authenticated using (true)';
  execute 'drop policy if exists anon_read on directory.dish_variant_groups';
  execute 'create policy anon_read on directory.dish_variant_groups  for select to anon, authenticated using (true)';
  execute 'drop policy if exists anon_read on directory.dish_variants';
  execute 'create policy anon_read on directory.dish_variants         for select to anon, authenticated using (true)';
  execute 'drop policy if exists anon_read on directory.dish_modifier_groups';
  execute 'create policy anon_read on directory.dish_modifier_groups for select to anon, authenticated using (true)';
  execute 'drop policy if exists anon_read on directory.dish_modifiers';
  execute 'create policy anon_read on directory.dish_modifiers        for select to anon, authenticated using (true)';
end;
$$;
