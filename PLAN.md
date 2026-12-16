# Enterprise Food Menu, Store Sections, Dish Variants & Modifier Groups

## Goal and users
Restaurant sellers build a storefront menu (their own sections, variant groups like Half/Full, add-on
modifier groups) in the partner portal; customers see those sections and pick variants/modifiers in
the mobile app. "Working" = a seller saves a section and a dish with variants/modifiers; the gateway
persists it in Postgres; the public menu returns it; the mobile option sheet adds the priced selection
to the cart.

## Scope
In scope:
- `directory.store_menu_sections`, `directory.menus.store_section_id`, dish variant groups
  (`directory.dish_variant_groups` + `dish_variants`), modifier groups
  (`directory.dish_modifier_groups` + `dish_modifiers`).
- Facet groups (`ag-*`/`ao-*` in `taxonomy`) exposed as 1-click presets per leaf dish type.
- Gateway: seller section CRUD, preset read, menu upsert/read with groups, public dish options read.
- Web portal menu builder: sections tab, dish store-section select, variant/modifier editors + preset
  apply.
- Mobile: menu grouped by store section first; dish option sheet (required variant + modifiers) with
  price delta flowing into the cart.
Out of scope: checkout/order-line persistence of modifier snapshots beyond the cart's existing addon
fields (reuses existing line fields), admin moderation UI for sections.

## Architecture
- Stack: Go Chi monolith + Supabase Postgres (existing), Next.js portal, bare React Native app.
- Note: `0225` already exists (coupon caps), so the migration is `0234_enterprise_food_menu_system.sql` (0233 was taken upstream by `0233_multi_account_owner_phone.sql`).
- Data model: variants/modifiers are child rows of `directory.menus(venue_id, dish_id)` with cascade
  delete. Presets are derived read-only from `taxonomy.subcategory_attribute_groups/attribute_options`.
- Ownership: gateway enforces seller/district ownership of `directory.stores`; portal/client only
  display. Prices stored in paisa (`price_delta_paisa`), converted at the portal boundary.
- Routes: `GET/POST/PUT/DELETE /seller/menu-sections`, `GET /seller/menu-presets?subCategoryId=`,
  `GET /venues/{id}/menu/{dishId}/options`; existing `/seller/menus` and `/stores/{id}/menu` extended.

## Assumptions
- Variant prices are additive deltas (`price_delta_paisa`) on the base dish price; `min_select=1,
  max_select=1` for Half/Full.
- Dish options on writes replace the stored groups when the field is present (`null` = unchanged).
- Preset pricing starts at ₹0 and is editable after apply.

## Risks
- Migration file exists requirement conflicts with current repo state (0225 taken); documented above.
- Media/DB integration tests skip without `TEST_DATABASE_URL`; run `make verify` locally for compile
  + unit gates.

## Phase 1: Full vertical slice (all requested layers)
Goal: sections, variants, modifiers and presets work end to end from DB to both clients.
- [x] Migration 0234 + dbcheck probes
- [x] Gateway contracts, repo and handlers
- [x] Portal sections manager + dish customisation editors + presets
- [x] Mobile store sections + option sheet + quick-add options
- [x] Docs updated (db-schema, monolith-breakdown, workflow pages, flow guide)
Acceptance: seller creates a section + dish variants/modifiers in portal; public menu returns them;
mobile shows the section and adds a variant/modifier selection at the right price; `make verify` green.
