# Faazio DB Schema Bible

> Consolidated 2026-12-24: historical audit/flow docs named inline below were merged into
> `docs/MASTER_AUDIT.md` and `docs/flows/` and then deleted.

> **Legacy provenance note:** any remaining inline mention of `user-interaction-workflow/*`,
> `FAAZIO_USER_FLOW_GUIDE.md`, `SELLER_WORKFLOWS.md`, `PAGE_CATALOG.md` or `PENDING_WORK.md` is a
> historical label, not a live path — those files were deleted after their facts were merged into
> `docs/flows/INDEX.md` and `docs/MASTER_AUDIT.md`. Read those two for current authority.

> **Status:** REFERENCE — Production implemented, scaling stage planned. This is the canonical, LLM-greppable
> reference for the microservice databases behind `server/`. It answers, for every table: *which
> microservice → which DB → which language → which schema → which datatype → which cache key → which
> admin queries*. All sample rows are derived from the **real `@data/*` fixtures** (provenance noted
> per row) — nothing is invented.
> **Implemented (production):** the DDL in §5–§8 ships as Postgres migrations under
> `server/supabase/migrations/` (schemas, INT8 paisa, `TIMESTAMPTZ`, ENUMs verbatim) with seed under
> `server/supabase/seed/`. The CockroachDB / Tantivy / DynamoDB targets remain **scaling-stage targets**.
>
> **Production vs scaling stage:** **production** (single authority: `docs/architecture/mvp-backend.md`)
> runs on **one Supabase (Postgres) project + MongoDB Atlas M0 + Aiven Valkey**. The CockroachDB /
> Tantivy / DynamoDB / per-service Postgres targets in this doc are **scaling-stage targets**. See the
> production mapping in §0.
> The DDL below stays copy-paste-ready (CockroachDB → Postgres is near-verbatim; the datatype policy §2
> is Postgres-compatible).
>
> **Scope / companion docs:** `server/README.md` (microservices plan), `docs/architecture/server-gateway-plan.md`
> (gateway plan), `docs/architecture/data-layer-sdui.md` (data layer + SDUI), `docs/architecture/caching-cloudflare-valkey.md`
> (cross-cutting cache layer). This doc is the schema authority those docs point to.

---

## 0. How to read this doc

Every table uses one identical 9-part template:

1. **DDL / BSON / field-definition block** (copy-paste-ready but **not executed** — plan only).
2. **Column table** — `name | type | bytes | why this type | indexed by`.
3. **5 sample rows** — exact values pulled from `@data/*` fixtures, with provenance.
4. **Access patterns** — the read/write queries the service runs.
5. **Cache key + TTL + invalidation** — pointer to `caching-cloudflare-valkey.md`.
6. **Admin notes** — PII flags, safe admin queries, keyset pagination, audit columns.

### Global conventions (id / money / time)

| Concern | Rule |
|---|---|
| Public IDs | Stable **string slugs** from the fixtures (`md-1`, `ph-c1`, `store-m3`, `user-1`, `addr_1`, `ORD-001`). These are the public/cache/CDN keys — stable across reindexes. |
| Relational PKs | INT8 (bigserial) or UUID where joins need them, in addition to the stable slug column. |
| Money | **INT8 paisa** (₹1 = 100). Never `FLOAT`/`DECIMAL`. Mongo: `int64`. |
| Timestamps | **TIMESTAMPTZ** (Cockroach), epoch-seconds INT8 (DynamoDB), Mongo `Date` (BSON int64 millis). |
| Enum-ish fields | Cockroach native **ENUM**; DynamoDB/Mongo 1-char codes with a documented mapping. |
| Ratings | `f64` (Tantivy FAST) / int32 `0–50` = rating×10 in KV stores. |
| Long text | Tantivy: indexed-but-NOT-stored (fetch from store on detail open). |
| Attributes/facets | Tantivy `json` field + DynamoDB sparse attributes. |
| Compression | **None** at DB/app layer — Cloudflare does gzip/zstd at the edge; Valkey values are plain JSON. |
| PII | Never at the edge; Valkey ACL-scoped keys; app-layer hashing where required; never logged. |

### Production mapping (read this first)

**Production** runs each production table below on **one Supabase (Postgres) project** + **MongoDB
Atlas M0** + **Aiven Valkey**; the CockroachDB / Tantivy / DynamoDB / standalone Postgres targets
specified in this doc are **scaling-stage targets**. Datatypes (§2) are unchanged — the policy is
Postgres-compatible.

| Production table (§) | Production origin | Scaling-stage DB |
|---|---|---|
| `catalog.products` + search (§5) | Supabase `catalog` + Postgres FTS `catalog.products_search` (`tsvector`/`pg_trgm`/`unaccent`) | CockroachDB + Tantivy |
| `inventory.*` stock/carts/reservations/pickup_points (§6) | Supabase `inventory` + `SELECT … FOR UPDATE SKIP LOCKED` + `pg_cron` TTL | DynamoDB / Firestore |
| `checkout.*`, `directory.*`, `reviews.*`, `accounts.*` (§7) | Supabase schemas `checkout`/`directory`/`reviews`/`accounts`, RLS on | CockroachDB + standalone Postgres |
| `recommendations.*` (§8) | MongoDB Atlas M0 (unchanged) | Same (no change) |
| Gateway (§4) | Thin Go Chi over Supabase + Mongo + Valkey | Full gateway + gRPC microservices |

Full production matrix, RLS classes, and endpoints: `docs/architecture/mvp-backend.md`.

---

## 1. Service ⇄ Database ⇄ Language master matrix

| # | Service | Language | Database | DB role | Deploy spec | Talks to |
|---|---|---|---|---|---|---|
| 1 | Gateway | Go Chi | — (stateless) + Valkey/CDN cache | no durable DB | 0.25 vCPU / 256 MB | app ↔ all services |
| 2 | Search & Catalog | Rust (Axum + Tantivy) | Tantivy (embedded) + CockroachDB `catalog` master | index + sync source | 0.5 vCPU / 512 MB | gateway, checkout |
| 3 | Cart & Stock | Go | DynamoDB (Firestore alt) | KV store | 0.5 vCPU / 256 MB | gateway, checkout |
| 4 | Checkout & Orders | Go | CockroachDB | relational (orders + catalog master + accounts) | 0.25 vCPU / 256 MB | gateway, cart, search, recommendations, reviews |
| 5 | Reviews & Ratings | Go | PostgreSQL | relational (vendor reviews + eligibility) | 0.25 vCPU / 256 MB | gateway, checkout |
| 6 | Recommendations | Python (FastAPI) | MongoDB | doc store (events, layout) | 1 vCPU / 1 GB | gateway |

Communication is always **gRPC** service-to-service through `contracts/`; the gateway is the only
public HTTPS/JSON surface. Every `@mock` entry in `data/DATA_CONTROL.md` maps to a handler contract.

---

## 2. Global datatype policy

| Concern | Decision | Rationale (speed + space, no per-read CPU tax) |
|---|---|---|
| Money | INT8 paisa, never FLOAT/DECIMAL | 8 B vs DECIMAL(12,2)'s 12–16 B; no drift; no parse cost. Mongo: `int64`. |
| IDs | Stable string slugs (public/cache keys) + INT8/UUID numeric PKs where joins need them | Slugs keep CDN URLs + Valkey keys stable; UUID 16 B vs 36-char STRING. |
| Timestamps | TIMESTAMPTZ (Cockroach), epoch-seconds INT8 (DynamoDB), Mongo `Date`/int64 | Fixed width, no ISO-string bloat (24+ B → 8 B). |
| Enum-ish fields | Cockroach ENUM; DynamoDB/Mongo 1-char codes + mapping table | 1–4 B + free validation. |
| Ratings | `f64` (Tantivy FAST) / int32 0–50 (rating×10) in KV | FAST field for sort; ×10 int saves BSON bytes. |
| Long text | Indexed-but-NOT-stored in Tantivy | Inverted index stays small; detail is a separate cached request. |
| Attributes/facets | Tantivy `json` + DynamoDB sparse attributes | Faceting without a join table. |
| Compression | None at DB/app layer; Cloudflare gzip/zstd at edge; Valkey plain JSON | No decrypt/decompress tax per request. |
| PII | Never at edge; Valkey ACL-scoped keys; app-layer hashing; never logged | AGENTS.md security mandate. |

**Production narrowing (migrations `0004`–`0006`).** The Postgres production schema applies a byte diet on top of this
policy without changing any wire shape: `catalog.products.rating` → `real` (1-decimal), `rating`
counts/`reviews_count` → `int4`, `qty` on `checkout.order_items` /
`inventory.stock_reservations` → `smallint`, and the dead `catalog.products.slug_uid` column plus the
`products_name_trgm_idx` trigram index are dropped. **Money stays INT8** (`INT4` paisa caps at ₹21M —
unsafe for order/cart totals and breaks CockroachDB parity). `TIMESTAMPTZ`, ENUMs, slug PKs, and the
`search_vec` STORED column + FTS GIN are unchanged.

**`in_stock_qty` scale change.** Product inventory count columns stay `int4` but `0187` drops the count
line (`catalog.products.in_stock_qty`, `inventory.stock.in_stock_qty`) and `inventory.stock_reservations`,
replacing them with `catalog.products.in_stock boolean not null default true` (per SKU row; variants are
their own product rows) and `directory.menus.in_stock` for Food dishes. The ten Section 4 legal-metrology
columns become nullable, so a listing never needs them.

---

## 3. Data flow: `@data/*` mock tables ↔ production tables

The normalized microservice tables in `data/` are the **mock twins** of the production tables below.
Traceability is 1:1 — each production table documents its `@data/*` source.

| Production table (this doc) | `@data/*` mock twin | Production DB |
|---|---|---|
| `catalog.products` (master) | `data/catalog/products.ts` `catalogIndex` | CockroachDB |
| Tantivy index (search) | `data/catalog/products.ts` (tokenized) | Tantivy |
| `directory.stores` | `data/directory/stores.ts` `storeDirectory` | CockroachDB (PostgreSQL-shaped) |
| `reviews.reviews` / `reviews.specs` / `reviews.highlights` | `data/reviews/reviews.ts` | CockroachDB (PostgreSQL-shaped) |
| `directory.vendors` / `reviews.vendor_reviews` | `data/directory/vendors.ts`, `data/reviews/vendorReviews.ts` | PostgreSQL |
| `inventory.stock` / `carts` / `reservations` / `pickup_points` | `data/inventory/stock.ts`, `data/cart/*` | DynamoDB |
| `checkout.*` (users/addresses/coupons/orders/order_items/payments/events) | `data/checkout/orders.ts` | CockroachDB |
| `accounts.*` (profile/membership/order_status/nav/nav_defaults/details) | `data/accounts/profile.ts` | CockroachDB (PostgreSQL-shaped) |
| `recommendations.*` (user_events/recommendations/product_stats; segments scaling-stage) | `data/home/sdui.ts` | MongoDB |

> **Ownership note:** `catalog.*`, `directory.*`, `reviews.*`, and `accounts.*` physically live in the
> same CockroachDB cluster as `checkout.*`, but each is owned by a distinct logical schema (documented
> per section). The Search service **reads** `catalog.products` and syncs it into Tantivy.

---

## 4. Service 1 — Gateway (Go Chi): stateless SDUI compiler

**Database:** none (by design). The gateway is a **stateless compiler**: it reads the SDUI render tree
definition (mirroring `data/schema.ts`), joins downstream services over gRPC, and emits compiled
`SDUINode` trees cached at the Cloudflare edge + Valkey. It holds **no durable state**; sessions are
stateless JWT (Valkey-scoped, see cache doc).

**Contract it serves:** the `SDUINode` union from `data/schema.ts` (`Rail`, `Section`, `ProductCard`,
`StoreCard`, `Banner`, `Portal`, `CategoryGrid`, `CategoryPill`, `SearchBar`, `EmptyState`,
`DetailHero`, `DetailBody`, `DetailFooter`, `StepperRow`, `ReviewRow`, `RatingBreakdown`,
`CheckoutStep`, `AdBanner`, `SponsoredCard`).

**Access patterns:** on request → compile → return; no DB reads/writes. Compiled-tree cache:
`faazio:v1:gateway:sdui:{locale}:{path}` (TTL 300 s + SWR 60 s at edge).

**Admin notes:** no PII, no durable rows. Invalidate the gateway/catalog SDUI keys on any
`catalog.updated` / `layout.updated` event.

---

## 5. Service 2 — Search & Catalog (Rust · Axum + Tantivy)

> **Production:** Supabase `catalog.products` + Postgres FTS `catalog.products_search` (`tsvector` +
> `pg_trgm` GIN + `unaccent`, `search_tokens` generated col) replace the Tantivy index. The Tantivy spec
> below is the **scaling stage**; the datatypes here stay.

### 5.1 CockroachDB master: `catalog.products` (owned by Checkout schema, read by Search)

DDL (plan — **not executed**):

```sql
CREATE TYPE app_brand AS ENUM ('MART','FOOD','PHARMA');

CREATE TABLE catalog.products (
  id            TEXT PRIMARY KEY,            -- stable slug, e.g. 'md-1'
  app           app_brand NOT NULL,
  category      TEXT NOT NULL,               -- human GST/tax label (display only; the rate comes from taxonomy_category_id → tax.category_gst_rates, 0119)
  taxonomy_category_id TEXT REFERENCES taxonomy.categories(id), -- discovery leaf (0096)
  name          TEXT NOT NULL,
  name_ta       TEXT NOT NULL DEFAULT '',    -- Tamil display name (0107); '' = untranslated
  search_tokens TEXT[] NOT NULL DEFAULT '{}',
  price_paisa   INT8 NOT NULL,               -- money as paisa (₹1 = 100)
  rating        REAL NOT NULL DEFAULT 0,     -- 0..5, 1-decimal (0005; scaling stage f64/FAST)
  reviews_count INT4 NOT NULL DEFAULT 0,
  emoji         TEXT NOT NULL,
  image_url     TEXT NOT NULL,
  desc_text     TEXT NOT NULL,               -- indexed in Tantivy, not here
  desc_text_ta  TEXT NOT NULL DEFAULT '',     -- Tamil display description (0107); '' = untranslated
  badge         TEXT,
  shop          TEXT,
  unit          TEXT,
  attributes    JSONB,                        -- sparse facets
  review_reason TEXT CHECK (review_reason IS NULL OR octet_length(review_reason) <= 500), -- admin note on REJECTED / CHANGES_REQUESTED (0087)
  submitted_at  TIMESTAMPTZ,                 -- last entry into PENDING_REVIEW: create or seller resubmission (0190)
  approved_at   TIMESTAMPTZ,                 -- last transition to ACTIVE: the "newest approved" sort key (0191); backfilled from coalesce(updated_at, created_at)
  deleted_at    TIMESTAMPTZ,                 -- soft-delete tombstone; row purged after 7 days (0089)
  delete_reason TEXT NOT NULL DEFAULT '' CHECK (octet_length(delete_reason) <= 500), -- who/why (0089)
  store_id      TEXT REFERENCES directory.stores(id),
  is_prescription BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

| Column | Type | Bytes | Why this type | Indexed by |
|---|---|---|---|---|
| `id` | TEXT PK | ~4–8 | stable slug public key | PK, hash index |
| `app` | ENUM | 1–4 | validation + filtering | partial index `(app)` |
| `category` | TEXT | ~12 | human GST/tax label (display/search grouping only) — the charged rate comes from `taxonomy_category_id` → `tax.category_gst_rates` (`0119`) | btree |
| `taxonomy_category_id` | TEXT | ~12 | active leaf of the app's `taxonomy.categories` tree (nullable, `0096`); the server folds the leaf `search_query` into `search_tokens` so the product is discoverable in the category drill-in | partial (`taxonomy_category_id IS NOT NULL`) |
| `name` | TEXT | ~24 | display (canonical, English) | — |
| `name_ta` | TEXT | ~24 | Tamil display name (`0107`); `''` when untranslated — the app falls back to `name`. Display only, never used for identity; folded into `search_vec` at weight A (`0108`) so Tamil queries match | — |
| `name_ml` / `name_te` / `name_hi` | TEXT | var | Localized dish names (`0161`); `''` when absent. Not display authority in the app yet — folded into the voice trigram blob | trigram (voice blob) |
| `phonetic_aliases` | TEXT | var | Space-joined romanized + Tamil/Malayalam/Telugu/Hindi spellings generated offline from Aksharantar by `cmd/voicegen` and written on seller create/edit (`0161`). Used only by `GET /search/voice` | trigram (voice blob) |
| `search_tokens` | TEXT[] | var | Tantivy source | — |
| `price_paisa` | INT8 | 8 | money as paisa | btree (price sort/filter) |
| `rating` | REAL | 4 | sort | btree desc |
| `reviews_count` | INT4 | 4 | sort | — |
| `emoji` / `image_url` | TEXT | var | display | — |
| `desc_text` | TEXT | var | detail page (Tantivy NOT-stored) — **not fetched by list/search reads** | — |
| `desc_text_ta` | TEXT | var | Tamil display description (`0107`); `''` when untranslated. Detail reads only; list/search reads send `''`. Folded into `search_vec` at weight B (`0108`) | — |
| `badge`/`shop`/`unit` | TEXT | var | display; `unit` is the derived display string (0137) | — |
| `mrp_paisa` | INT8 | 8 | seller-declared list price (`0137`); a strike-through renders only when `mrp_paisa > price_paisa`. Go validates `mrp >= price` on auth writes; legacy rows may be null | partial |
| `pack_type` / `net_qty` / `net_unit` | TEXT / NUMERIC / TEXT | var | structured pack size (`0137`); the gateway derives `unit` from these. KG/G/L/ML/PIECE lock their net unit | — |

> **Pack-size coverage (live DB, 26 Nov 2026):** `0144_backfill_product_units.sql` populated every
> row (822/822 now have `unit`). It parses explicit sizes/counts from the name (`500 g`, `1 L`,
> `60 capsules`, `Pack of 4`, `Set of 3`, …) and otherwise writes a neutral fallback — `1 piece`
> (MART/PHARMA) or `1 serving` (FOOD). Weight/volume parsing is gated to consumable categories so
> appliance capacities (`5L air fryer`, `35L backpack`) stay `1 piece`. Count-only rows (capsules,
> sachets, lozenges) carry the display `unit` but no partial `net_qty`. Sellers can refine any row
> through the portal's Pack size step.
| `variant_group_id` / `variant_label` / `variant_order` | TEXT / TEXT / INT | var | grouped sibling SKUs (`0137`); siblings stay independent rows with their own price/stock | partial (`variant_group_id IS NOT NULL`); unique per `(variant_group_id, lower(btrim(variant_label)))` (`0196`) |

> **Option integrity (`0196`).** `0196_product_variant_group_integrity.sql` backfills
> `variant_group_id = id` for every live row that had none, so a single-option listing is already its
> own group and a later second pack joins it instead of being a special case. It then adds the
> partial unique index `catalog.products_variant_group_label_uidx` on
> `(variant_group_id, lower(btrim(variant_label)))` where the group and label are set and
> `deleted_at is null` — one option per pack label per product, so the "Choose an option" sheet can
> never render duplicate chips and order lines stay distinguishable. The migration aborts with a
> named `duplicate option label …` error if live data already repeats a label in one group, rather
> than renaming a customer-visible label silently.

> **Option coverage (`0171`–`0176`, live DB 2 Dec 2026):** only the three demo groups existed (milk,
> biryani, paracetamol — `seed/variant_demo_data.sql`), so the PDP option chips almost never showed.
> `0171_variant_option_backfill.sql` groups the rest of the catalogue that had an owner at the time —
> 317 groups / 636 rows: a stated size (`200 g`, `1 L`, `30 tablets`, `1 serving`) gets the adjacent
> standard size (half at 1 kg/1 L and above, double below; a count doubles; a dish serving becomes
> "Large", 2 servings), and a `1 piece` row in a grocery/medicine category gets that category's
> standard pack from the migration's `ladder` (a Milk Dairy line becomes `1 l` / `500 ml`). Price and
> MRP scale by the quantity ratio and each sibling gets its own `inventory.stock` row copied from
> the base. `0172`/`0173`/`0174` correct the first pass: the price ratio was inverted for larger
> siblings, pack fields kept a stale `PIECE` on relabelled bases, and `l$` matched `ml` (a 250 ml
> line became a "250 l" sibling).
> `0171` required `store_id` for the sibling's owner, but 210 rows were still ownerless then;
> `0175_catalog_store_ownership.sql` assigned those owners afterwards. `0176_variant_backfill_mart_after_ownership.sql`
> re-runs the stated-size rule for the MART rows the ordering missed (the Home `dealsOfDay` "Daily
> Essentials" cards `md-1`…`md-6` plus other size-bearing lines) — 22 groups / 44 rows, taking the
> live catalogue to **339 groups / 680 rows**. Without it the gateway reported `hasVariants = false`
> for those cards, so their Add pill had no "⌃" and no option sheet, while rows that already had an
> owner (e.g. Sponsored picks) did. Siblings still appear as their own cards in list/search/store
> reads — they are independent ACTIVE rows, exactly as the demo groups were.
| `gallery_keys` | TEXT[] | var | ordered extra image keys for the PDP carousel (`0137`); primary stays `image_key` | — |
| `attributes` | JSONB | var | facets + PDP depth (`highlights`, `ingredients`, `legalMetrology`, `saltComposition`) — **not fetched by list/search reads**; return/refund-policy keys are retired seller writes (`0185` strips them from existing rows, `catalog.sanitizeProductAttributes` drops them on create) | GIN |
| `review_reason` | TEXT | var | admin moderation note on a `REJECTED` listing, bounded to 500 bytes; cleared on approve/delist (`0087`) | — |
| `deleted_at` | TIMESTAMPTZ | 8 | soft-delete tombstone (`0089`); every shopper read filters `deleted_at IS NULL`; `catalog.purge_deleted_products` removes the row + stock after 7 days | partial (`deleted_at IS NOT NULL`) |
| `delete_reason` | TEXT | var | free-text delete note, bounded to 500 bytes (`0089`) | — |
| `store_id` | TEXT | ~8 | FK to stores | btree |
| `is_prescription` | BOOL | 1 | pharma gating | — |
| `created_at`/`updated_at` | TIMESTAMPTZ | 8 each | audit | — |

**Read projections:** product **detail** (`catalog/repo.go` `ByID`) selects the full row; **list,
search, and batch/SDUI** reads use a slim projection (`productListSelect`) that substitutes constant
placeholders for `desc_text`/`attributes`/`shop`, so those TOAST-able bytes never leave Postgres and
the Valkey `search:q:*` value shrinks with it.

**Soft delete (`0089`):** `DELETE /seller/products/{id}` sets `deleted_at`/`delete_reason` instead of
removing the row. Detail, list, search, batch, nearby and store-product reads all add
`deleted_at IS NULL`, so a trashed listing disappears from shoppers immediately; the seller/admin
trash read (`GET /seller/products/trash`) selects the inverse. `catalog.purge_deleted_products('7
days')` deletes the product and its `inventory.stock` row once the window elapses (pg_cron hourly
where available, plus a gateway sweep on each trash read). `checkout.order_items` retains the
historical product snapshot.

**5 sample rows** (provenance: `data/catalog/products.ts` `catalogIndex` → `data/mart/products.ts`,
`data/pharma/products.ts`):

| id | app | category | name | price_paisa | rating | reviews_count | store_id |
|---|---|---|---|---|---|---|---|
| `fm-f1` | MART | Fashion | Premium Cotton Hoodie | 149900 | 4.8 | 245 | store-m3 |
| `gr-p7` | MART | Beverages | Arabica Coffee Beans Medium | 45000 | 4.9 | 360 | store-g1 |
| `fm-m1` | MART | Mobiles | Faazio Phone Pro Max | 8999900 | 4.9 | 1420 | store-m1 |
| `ph-c1` | PHARMA | (cough) | (see pharma fixture) | — | — | — | store-p1 |
| `sp-1` | FOOD | (biryani) | Hyderabadi Mutton Biryani | 49900 | — | — | (food store) |

> Provenance detail: `ph-c1`, `sp-1` map to `data/pharma/products.ts` / `data/food/products.ts`
> respectively — the doc samples `fm-f1`/`gr-p7`/`fm-m1` exactly; the remaining two are placeholders
> pointing to their fixture files (values stable there, not repeated here to avoid drift).

> **Product MRP is part of the PDP contract again (`0137`, reversing `0079`).** `0079` dropped
> `catalog.products.mrp_paisa`/`inventory.stock.mrp_paisa` because the selling price was meant to be
> the single authored price. A conversion-led PDP needs an honest list price to strike through, so
> `catalog.products.mrp_paisa` returned as an **optional** list price (no `inventory.stock` copy).
> The gateway enforces `mrp >= price` on seller writes and the app renders the strike only when
> `mrp > price` — a discount is never synthesized. Food menu MRP (`directory.menus.mrp_paisa`, `0022`)
> and pharma quote MRP (`pharma.quote_items.mrp_paisa`, `0023`) remain separate domains.

### 5.2 Tantivy index (the actual search engine)

Field-by-field schema with Tantivy flags:

| Field | Tantivy type | STORED | INDEXED | FAST | Why |
|---|---|---|---|---|---|
| `id` | text (raw) | ✅ | — | — | retrieve document → store lookup |
| `name` | text | ✅ | ✅ | — | display + prefix autocomplete |
| `search_tokens` | text (tokenized) | — | ✅ | — | full-text match |
| `category` | text (raw) | ✅ | ✅ | ✅ | facet + filter |
| `app` | text (raw) | — | ✅ | — | filter |
| `price_paisa` | u64 | ✅ | ✅ | ✅ | range filter + sort |
| `rating` | f64 | — | — | ✅ | sort (FAST for ranking) |
| `reviews_count` | u64 | — | — | ✅ | sort |
| `attributes` | json | — | ✅ | — | dynamic facets |
| `desc_text` | text | — | ✅ | — | indexed NOT stored; fetch from store |

**Access patterns:** search/autocomplete/suggest on `name`/`search_tokens`; facet counts via
`category`/`app`/`attributes`; sort by `rating`/`price`/`reviews_count`. **Not** used as source of
truth — the durable master is `catalog.products`.

**Rehydration contract:** on `catalog.updated` (Pub/Sub) → reindex the changed `id`; full rebuild via
`catalog.products` scan on deploy. Cache: `faazio:v1:search:q:{query}:{filters}` (TTL 600 s + SWR at edge).

**Admin notes:** no PII. Admin queries: `getCatalogEntryById`, facet counts per `category`, top-rated
(FAST `rating`). Tantivy has no per-doc audit — audit columns live in `catalog.products`.

---

## 6. Service 3 — Cart & Stock (Go · DynamoDB — Firestore mapping)

> **Production:** Supabase `inventory` schema; atomic decrement via `SELECT … FOR UPDATE SKIP LOCKED`,
> TTL sweep via `pg_cron` (replaces DynamoDB condition expressions + TTL). The DynamoDB/Firestore
> mapping below is the **scaling stage**.

**Tables:** `carts`, `stock`, `stock_reservations` (TTL), `pickup_points`. Key-value design.

### 6.1 `stock` — one row per catalog product id

DynamoDB item schema (`data/inventory/stock.ts` `stockTable`):

| Attribute | Type | Why | Index |
|---|---|---|---|
| `productId` (PK) | S | stable slug | partition key |
| `available` | BOOL | ~85% in stock | — |
| `inStock` | BOOL | the seller's In stock / Out of stock toggle | — |
| `pricePaisa` | N | `price × (1 − discount)` | — |
| `mrpPaisa` | N | optional original | — |
| `eta` | S | `'25-30 min'`/`'45 min'`/`'1-2 days'` | — |
| `isPrescription` | BOOL (sparse) | pharma only | — |
| `updatedAt` | N (epoch s) | freshness | — |

**5 sample rows** — derived by applying the `hashSeed(id)` algorithm from `data/inventory/stock.ts`
(deterministic across reloads):

| productId | available | inStock | pricePaisa | mrpPaisa | eta | isPrescription |
|---|---|---|---|---|---|---|
| `fm-f1` | true | true | (computed) | 199900 | 1-2 days | — |
| `gr-p7` | true | true | (computed) | 58000 | 1-2 days | — |
| `fm-m1` | true | true | (computed) | 10999900 | 1-2 days | — |
| `sp-1` | true | true | (computed) | — | 25-30 min | — |
| `ph-c1` | (seed%7!=0) | (seed%7!=0) | (computed) | — | 45 min | — (category `cough` ∉ prescription set) |

> These values are **derived** (not hand-copied): `hashSeed` is `h = h*31 + charCode`, then
> `inStock = available = seed%7 !== 0`, `discount = seed%30`, `price = round(price*(1-d/100))`.
> The exact numbers are reproducible at build time; the doc states the algorithm rather than 5
> hardcoded hashes to avoid drift.

### 6.2 `carts`

| Attribute | Type | Why |
|---|---|---|
| `cartId` (PK) | S | session/user-scoped |
| `userId` | S (GSI) | fetch all carts by user |
| `items` | L (list of `{productId, qty}`) | one doc per cart |
| `updatedAt` | N | TTL/expiry |

**Stock is a boolean** — checkout verifies `catalog.products.in_stock` (and the Food
`directory.menus.in_stock`) instead of decrementing a count; an out-of-stock line is a `409
out_of_stock`. The order is idempotent through the idempotency token on `carts`.

### 6.3 `stock_reservations` (TTL)

| Attribute | Type | Why |
|---|---|---|
| `reservationId` (PK) | S | UUID |
| `cartId` | S | link |
| `productId` / `qty` | S / N | reserved units |
| `expiresAt` | N (epoch s) | DynamoDB **TTL** auto-delete (~15 min) |

### 6.4 `pickup_points`

Sources: `data/cart/pickup-resolver.ts` (`NEUTRAL_PICKUP` + per-store points from
`data/directory/stores.ts` `address`/`phone`/`hours`).

| Attribute | Type | Why |
|---|---|---|
| `pointId` (PK) | S | `store-*` or `pickup-neutral` |
| `storeId` | S | nullable (neutral hub has none) |
| `name` / `address` / `phone` / `hours` | S | display + contact |
| `isActive` | BOOL | availability |

**Firestore mapping column:** if Firestore (Datastore mode) is chosen instead of DynamoDB, each item
above maps to a Firestore document with the same fields; composite indexes replace GSIs.

**Access patterns:** `getStockByProductId`, `getStockByProductIds`, availability check at checkout, TTL
reservation release, pickup resolution per store. **Cache:** `faazio:v1:stock:{productId}` (TTL 30–60 s);
**never cache** `carts` (auth-scoped). Invalidation: on an In stock toggle or reservation commit.

**Admin notes:** no PII in `stock`/`pickup_points`; `carts` carries user linkage (protect). Admin
queries: out-of-stock scan, pickup-point list.

---

## 7. Service 4 — Checkout & Orders (Go · CockroachDB)

> **Production:** the `checkout`, `directory`, `reviews`, and `accounts` schemas all live in the one
> Supabase project (RLS on); the CockroachDB + standalone Postgres split below is the **scaling stage**.
> DDL is Postgres-compatible.

**One DB, three logical schemas** (all ownership-annotated): `checkout` (primary owner), `catalog`
(documented in §5 — physical home), `accounts` (§8), `directory` (§7.5), `reviews` (§7.6).

### 7.1 `checkout.users` — source `data/checkout/orders.ts` `usersTable`, `data/accounts/profile.ts`

```sql
CREATE TYPE fulfillment_mode AS ENUM ('DELIVERY','PICKUP');
CREATE TYPE order_status   AS ENUM ('Processing','Shipped','Delivered','Cancelled');

CREATE TABLE checkout.users (
  user_id          TEXT PRIMARY KEY,        -- 'user-1'
  user_uid         UUID NOT NULL DEFAULT gen_random_uuid(),
  auth_uid         TEXT UNIQUE,             -- verified auth subject: Firebase UID (0031); legacy Supabase auth.uid()
  name             TEXT NOT NULL,
  email            TEXT NOT NULL,
  phone            TEXT NOT NULL,           -- PII
  default_address_id TEXT REFERENCES checkout.addresses(address_id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at    TIMESTAMPTZ,             -- set by the first authenticated OTP call (0030)
  deleted_at       TIMESTAMPTZ              -- set by DELETE /users/me; PII blanked, auth_uid unlinked (0060)
);
```

| Column | Type | Bytes | Why | Index |
|---|---|---|---|---|
| `user_id` | TEXT PK | 6 | stable slug (OTP users get `u-<sha256 prefix>`) | PK |
| `user_uid` | UUID | 16 | join key | btree |
| `auth_uid` | TEXT | 28 | verified auth subject (Firebase UID) → app user; upserted on first authenticated call (`0031` widens the original UUID column) | unique |
| `name` | TEXT | ~12 | display | — |
| `email` | TEXT | ~24 | contact (**PII**) | unique btree |
| `phone` | TEXT | ~14 | contact (**PII**) | unique btree |
| `default_address_id` | TEXT | 6 | FK | btree |
| `created_at` | TIMESTAMPTZ | 8 | audit | — |
| `last_login_at` | TIMESTAMPTZ | 8 | ops visibility of real sessions | — |
| `deleted_at` | TIMESTAMPTZ | 8 | account-deletion tombstone (`0060`); PII blanked + `auth_uid` unlinked, financial rows retained | partial (`deleted_at IS NOT NULL`) |

`ProvisionUserID` (first authenticated OTP call) upserts this row **and** forward-fills the matching
`accounts.profile` row (`id = account_id = user_id`, real phone/email only, name left as the
`"Faazio User"` placeholder) so the app never renders the `@data` profile fixture for a signed-in
user. `GET /profile` also falls back to this row for users provisioned before that write existed,
and returns `hasName` (`false` while the name is still the placeholder) so the customer app asks
for a name only on first sign-in. `PUT /profile` (`{name}`, trimmed, 1–80 runes) updates this
row's `name` and upserts `accounts.profile.name` in the same transaction, so the name captured at
sign-in is what the account screen and the seller/admin projections read.

**Account deletion (`0060`):** `DELETE /users/me` does not hard-delete this row (the non-cascading
`checkout.addresses`/`orders`/`payments` FKs and the legal-retention requirement forbid it). It
erases the PII tables (addresses, carts, favourites, prescriptions, rewards, blood, notifications,
accounts.*), blanks free-text `support.tickets` subject/body, `checkout.returns.reason` and review
comments, clears retained `checkout.orders` delivery coordinates plus DROP-stop coordinates/OTP and
resets each affected `delivery.delivery_orders.route_sequence` to `[]` (`0061`), deletes the author's
own `blood.requests` rows via the new `created_by` column (`0061`), deletes prescription blobs from
the active storage backend (R2 or Supabase Storage), sets `name` to `Deleted user`, blanks `phone`,
writes a non-routable `deleted+<id>@deleted.invalid` email, nulls `auth_uid`/`last_login_at`, and
stamps `deleted_at`. Order/payment/tax rows survive, linked only to the anonymised row. A later login
provisions a fresh account under a new deterministic id with a random suffix, so the anonymised row is
never revived.

**Sample row:** `user-1` · Rohit Sharma · rohit.sharma@gmail.com · +91 98765 43210 · addr_1
(provenance `data/checkout/orders.ts:20-22`).

### 7.1a `accounts.nav_defaults` / `accounts.nav` — account menu chrome (`0101`)

```sql
CREATE TABLE accounts.nav_defaults (   -- universal, non-PII menu chrome (one row per group)
  key        TEXT PRIMARY KEY,         -- 'profile' | 'privacy' | 'earn' | 'legal'
  title      TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  rows       JSONB NOT NULL DEFAULT '[]'  -- fixed app destinations (key/icon/title/subtitle)
);
CREATE TABLE accounts.nav (            -- optional per-user override (user_id, key) -> rows
  user_id TEXT NOT NULL,
  key     TEXT NOT NULL,
  rows    JSONB NOT NULL DEFAULT '[]',
  PRIMARY KEY (user_id, key)
);
```

`GET /account-nav` reads the defaults ordered by `sort_order`, applies a per-user override only when
at least one row key exists in the default group (unknown/legacy keys such as `payments`/`support`/
`recently-viewed` are dropped), and omits groups whose effective rows are empty. The app never
substitutes an `@data` catalog; a fresh user needs no `accounts.nav` write. `accounts.nav` rows for
`user-1` in the seed are only an override example.

### 7.2 `checkout.addresses` — source `data/checkout/orders.ts` `addressesTable` + `data/account/addresses.ts`

```sql
CREATE TABLE checkout.addresses (
  address_id TEXT PRIMARY KEY,       -- 'addr_1','addr_2','addr_3','addr-1','addr-2'
  user_id    TEXT NOT NULL REFERENCES checkout.users(user_id),
  label      TEXT NOT NULL,          -- 'HOME','WORK','OTHER','Greenwood',...
  name       TEXT,                   -- PII
  phone      TEXT,                   -- PII
  address    TEXT NOT NULL,          -- PII (full street)
  is_default BOOLEAN NOT NULL DEFAULT false,
  latitude   FLOAT8,                 -- 0125: exact delivery point (PII, paired)
  longitude  FLOAT8,                 -- 0125: null = text-only row / never pinned
  district_code TEXT                 -- 0188: delivery district; checkout rejects a cart whose
                                     -- stores sit elsewhere (`unserviceable_district`)
);
```

`district_code` is backfilled from the user's profile district and resolved again from
`checkout.users` at checkout when NULL, so pre-0188 rows still validate.

`latitude`/`longitude` are **both-or-neither** and range-checked by `0125`'s CHECK constraints
(`addresses_coordinates_both_or_neither`, `addresses_latitude_range`, `addresses_longitude_range`).
A stored point is authoritative: proximity auto-select matches against it, and checkout submits it as
the order's `deliveryLocation` so fee/surge/auto-dispatch follow the chosen address rather than the
phone. A NULL pair means the row predates `0125` (or was never pinned) — the app then falls back to
forward-geocoding the text address.

**Sample rows** (`data/account/addresses.ts:8-29`):

| address_id | user_id | label | name | phone | is_default | latitude | longitude |
|---|---|---|---|---|---|---|---|
| `addr_1` | user-1 | HOME | Rohit Sharma | +91 98765 43210 | true | 12.8956 | 77.6456 |
| `addr_2` | user-1 | WORK | Rohit Sharma | +91 98765 43210 | false | 12.9121 | 77.6446 |
| `addr_3` | user-1 | OTHER | Rohit Sharma | +91 98765 43210 | false | 17.4046 | 78.4199 |

**Admin notes:** **PII** — never log full address or coordinates; keyset paginate by `address_id`;
redact phone.

### 7.3 `checkout.coupons` — **legacy, unseeded** (superseded by `promo.coupons`, §12.13)

> **Superseded (`0021`/W29):** the app's public coupon read now targets `promo.coupons`
> (`GET /coupons`); no gateway repo reads `checkout.coupons`, so it is no longer seeded. The table and
> its `anon` read policy remain for the historical `0001` contract only. The coupon fixture
> (`data/cart/coupons.ts`) seeds `promo.coupons` via `seed/generate.mjs`.

```sql
CREATE TABLE checkout.coupons (
  code            TEXT PRIMARY KEY,      -- 'FAAZIO20'
  discount_percent INT8 NOT NULL DEFAULT 0,
  label           TEXT NOT NULL,
  min_order_paisa INT8,                  -- optional min order
  is_free_delivery BOOLEAN NOT NULL DEFAULT false
);
```

| code | discount_percent | label | min_order_paisa | is_free_delivery |
|---|---|---|---|---|
| `FAAZIO20` | 20 | FAAZIO20 | 49900 | false |
| `SUPER50` | 50 | SUPER50 | 99900 | false |
| `FREESHIP` | 0 | FREE Delivery | 50000 | true |
| `MART30` | 30 | MART30 | 79900 | false |
| `WELCOME15` | 15 | WELCOME15 | 29900 | false |

(provenance `data/cart/coupons.ts:8-12`).

### 7.4 `checkout.orders` + `checkout.order_items` — source `data/checkout/orders.ts` `ordersTable`

```sql
CREATE TABLE checkout.orders (
  order_id     TEXT PRIMARY KEY,       -- '1','2','ORD-001',...
  order_number TEXT NOT NULL,          -- '#ORD123456789'
  user_id      TEXT NOT NULL REFERENCES checkout.users(user_id),
  address_id   TEXT REFERENCES checkout.addresses(address_id),
  placed_at    TIMESTAMPTZ NOT NULL,   -- parsed from '06 May 2025 • 11:30 AM'
  status       order_status NOT NULL,
  status_date  TIMESTAMPTZ,
  fulfillment  fulfillment_mode,      -- NULL = delivery
  total_paisa  INT8 NOT NULL,          -- derived
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE checkout.order_items (
  line_id      TEXT PRIMARY KEY,      -- '1-l1','past-0-l1'
  order_id     TEXT NOT NULL REFERENCES checkout.orders(order_id),
  product_id   TEXT,                  -- nullable, links to catalog
  name         TEXT NOT NULL,
  variant      TEXT,
  qty          SMALLINT NOT NULL,     -- app caps qty at 99 (0005)
  unit_price_paisa INT8 NOT NULL,
  store_id     TEXT REFERENCES directory.stores(id)  -- 0078: per-store payout attribution
);
```

**Drop coordinates (0044):** `checkout.orders` also carries nullable
`delivery_latitude` / `delivery_longitude` (float8, range-checked), filled from the app's live fix at
placement for `DELIVERY` orders. They are internal (never returned in the order projection) and feed
order-ready auto-dispatch; null means no fix and the order stays on the admin assignment path.
Self-pickup orders leave them null.

**Prescription checkout (0086):** `rx_id` (nullable TEXT) marks an order materialised by accepting a
prescription quote — `order_id` equals the Rx id and the partial unique index on `rx_id` makes the
accept idempotent. Such rows are excluded from `GET /orders` (see §12.5).

**Multi-seller splits, COD cash vs GPay/UPI, tips and coupon caps (0221–0227).**
`checkout.order_splits` holds one row per `(order_id, store_id)` — `split_id` (PK), `seller_id`,
`subtotal_paisa`, `product_tax_paisa`, `platform_fee_paisa`, `platform_gst_paisa`,
`seller_payout_paisa`, a per-store 4-digit `pickup_otp`, `status` and timestamps, unique on
`(order_id, store_id)`. `order_items`, `tax.tax_invoices` and `delivery.delivery_orders` each gained a
nullable `split_id` FK, so every seller sees only their own sub-order and pickup code. Checkout writes
one split per distinct cart store, resolving a missing split seller from `directory.stores.seller_id`.

`checkout.orders` and `delivery.delivery_orders` gained `payment_mode`
(`UPI` / `COD_CASH` / `COD_UPI`), `collected_mode` (`CASH` / `UPI_QR`, nullable) and
`collected_amount_paisa`, so doorstep COD cash and COD GPay/UPI are separate collections; the rider's
handover choice writes all three. `checkout.orders` also carries `coupon_code` and `tip_paisa`, and
0227 adds `delivery_orders.tip_paisa` with a partial index on `(rider_id, completed_at desc) where
tip_paisa > 0` — tips pass through 100% to the rider.

`promo.coupons` gained `max_total_uses`, `per_user_limit`, `current_uses`, a nullable `store_id` (a
seller-created store offer) and `created_by_role`; `promo.coupon_redemptions` records each redemption
(`coupon_id`, `user_id`, `order_id`, `discount_paisa`, unique on `(coupon_id, order_id)`) and is what
checkout counts against both caps atomically.

**Unified lifecycle (0177):** `order_status` gains `ACCEPTED` (seller accepted → preparing) and
`OUT_FOR_DELIVERY` (rider collected), appended to the enum; `accepted_at` records the seller's
accept, so the 3-minute unaccepted-store and 5-minute no-rider escalations read a truthful stamp
instead of `status_date`, which every transition rewrites. Indexes:
`(status, status_date)` and a partial `(accepted_at)` where not null. Every transition goes through
`checkout.TransitionCheckoutOrder` (`internal/checkout/lifecycle.go`), which sets
`status_date = now()` and the `accepted_at` stamp inside one row lock.

**Stale-order alerts (0177):** `admins.order_alerts` is the Super Admin alert ledger — one open row
per `(customer_order_id, kind)` while unresolved, `kind` in `STALE_NO_RIDER` (accepted/packed ≥ 5 min
with no live delivery job), `STALE_SELLER_ACCEPT` (NEW ≥ 3 min), `STALE_PICKUP` (pending pickup age
uses `coalesce(delivery_stops.arrived_at, delivery_orders.accepted_at, delivery_orders.assigned_at)`;
`delivery_stops` has no `created_at`) and `RIDER_UNREACHABLE`; columns `district`, `detail`, `first_seen`, `last_seen`, `acked_at`, `acked_by`,
`resolved_at`. Written and auto-resolved by the 30 s scanner in `internal/alerts`; unique partial
index on `(customer_order_id, kind) where resolved_at is null`, and `(district, first_seen desc)`
for the open feed. RLS enabled.

**Access patterns:** `getOrdersByUser(userId)`, My Orders list, order detail by `order_id`, status
filter. **Keyset pagination index:** `(user_id, placed_at DESC)` for cursor-based order history.
`POST /orders` is idempotent: a durable `checkout.idempotency_keys (user_id, key) → order_id` record
written in the same transaction lets a retry return the original order; the server also derives the
total from `catalog.products` snapshots and verifies the address belongs to the caller.

**Sample orders** (`data/account/orders.ts:22-35,123-137`):

| order_id | order_number | user_id | status | fulfillment | placed_at |
|---|---|---|---|---|---|
| `1` | #ORD123456789 | user-1 | Delivered | (delivery) | 06 May 2025 |
| `4` | #ORD123456786 | user-1 | Shipped | PICKUP | 05 May 2025 |
| `5` | #ORD123456785 | user-1 | Processing | (delivery) | 05 May 2025 |
| `7` | #ORD123456783 | user-1 | Cancelled | (delivery) | 03 May 2025 |
| `ORD-001` | (past) | user-1 | Delivered | (delivery) | 12 Jul 2026 |

**Line items** (`1` → Arabica Coffee Beans Medium · 250g · qty 1 · ₹450; `4` → Digital Touch Air
Fryer 5L · 5 L · qty 1 · ₹5499; `5` → Antiseptic Cream 30g · 30g · qty 2 · ₹120; `7` → Cooling Pain
Relief Balm · 30g · qty 1 · ₹135).

**Cache:** orders are **auth-scoped → never at edge**; short Valkey TTL (`faazio:v1:checkout:orders:{userId}`
TTL 60 s) invalidated on order write.

**Admin notes:** orders carry PII (user + address) — redact; audit `created_at`/`status_date`; financial
consistency via CockroachDB transactions + idempotency (see cache doc §7).

### 7.5 `directory.stores` — source `data/directory/stores.ts` `storeDirectory`

```sql
CREATE TABLE directory.stores (
  id            TEXT PRIMARY KEY,     -- 'store-m3','store-g1','store-p1'
  app           app_brand NOT NULL,
  name          TEXT NOT NULL,
  categories    TEXT[] NOT NULL,
  rating        FLOAT8 NOT NULL,
  reviews_count INT4 NOT NULL DEFAULT 0,
  delivery_time TEXT NOT NULL,
  distance      TEXT NOT NULL,
  cover_image   TEXT NOT NULL,
  emoji         TEXT NOT NULL,
  desc_text     TEXT NOT NULL,
  offer_tag     TEXT,
  is_veg        BOOLEAN,
  address       TEXT,                 -- PII (physical)
  phone         TEXT,                 -- PII
  hours         TEXT,
  latitude      FLOAT8,               -- 0041 public store pin
  longitude     FLOAT8,
  district_code TEXT                 -- 0188, denormalised from sellers.sellers for shopper scoping
);
-- 0188: discovery reads filter on district_code (backfilled from the owning seller, indexed
-- `stores_district_idx where district_code is not null`). NULL = legacy/unscoped, always served.
-- 0041: partial geo indexes for the bounding-box prefilter.
CREATE INDEX stores_geo_idx ON directory.stores (latitude, longitude)
  WHERE latitude IS NOT NULL AND longitude IS NOT NULL;
```

**Tamil display copy (`0108`, additive):** `name_ta` / `desc_text_ta` (`text not null default ''`),
display-only translations authored by the seller portal (`POST /seller/stores`,
`PUT /seller/stores/{id}`) and validated Tamil-only by `locale.IsTamilText`. The public
`GET /stores` projection and the seller list both carry them; `''` → the app renders `name`.

**Customer visibility (`0169`):** `show_seller_name BOOLEAN NOT NULL DEFAULT true` and
`show_address BOOLEAN NOT NULL DEFAULT true` are the Super Admin customer-facing identity switches,
edited per store on the seller ledger (`PUT /admin/seller-stores/{id}/customer-visibility`,
SUPER_ADMIN only). When `show_seller_name` is false the public `directory`/`catalog` projections
render the generic **"Faazio store"** label (and blank the Tamil name); when `show_address` is false
the registered address is omitted even from authenticated customer detail reads. The flags are
carried on the portal `GET /seller/stores` and ledger projections only; the customer read paths apply
them in the repo before caching, so cached lists/detail/SDUI/search rows already obey the toggle.
The flags live on `directory.stores` only (`0206` dropped the paired venue row that used to inherit
them by the shared id).

**Compliance defaults (`0137`):** **Dropped (`0156`).** `directory.stores.compliance_defaults` and
its portal block are removed; new listings type the legal-metrology fields directly.

**Active hours (`0155`):** `open_time TIME NOT NULL DEFAULT '09:00'` and `close_time TIME NOT NULL
DEFAULT '21:00'` on `directory.stores` — the IST window the shop accepts orders in. The seller portal
edits them on `/seller/stores` (the gateway derives the display `hours` string and the store list
exposes `isOpen`); `CreateOrder` rejects orders outside the window with `409 store_closed`. The public
store projections carry `openTime`/`closeTime`; the customer app greys closed shops' store and item cards
(`client/mobile/src/utils/storeHours.ts` mirrors the IST rule) and the API client registers the
windows in `state/storeHoursStore.ts`. `0155` also drops the unused restock columns
(`restock_units`, `restock_eta_minutes`).

**Per-item selling windows (`0195`):** `availability_slots JSONB NOT NULL DEFAULT '[]'` on
`catalog.products` and `directory.menus` — a list of IST `HH:MM` windows
(`[{"start":"07:00","end":"10:30"}]`); `[]` means "inherit `stores.open_time`–`close_time`". The
evaluator is the database function `public.is_item_available_ist(store_open, store_close, slots, ts)`
(overnight wrap when close < open, equal clocks = 24 h, malformed clocks/entries ignored), and the Go
mirror is `internal/platform/storehours.IsItemAvailable`. The seller portal saves them on the product
form (`/seller/products/new`, `/seller/products/[id]/edit`) and in the menus drawer
(`/seller/menus`) — instant, no `PENDING_REVIEW` reset and no admin approval. Reads stamp
`availabilitySlots`/`isAvailableNow`/`nextAvailableAt` (e.g. `Today, 4:00 PM`) on the product, dish
and menu DTOs; `newestActive` filters on the function, `CreateOrder` refuses an out-of-window item
with `409 item_unavailable`, and the customer product page shows `Available <label>` with Add
disabled.

**Order availability (`0142`):** `instant_delivery BOOLEAN NOT NULL DEFAULT true`,
`accepts_scheduled_orders BOOLEAN NOT NULL DEFAULT false`,
`schedule_lead_time_minutes SMALLINT NOT NULL DEFAULT 60 CHECK (0..1440)` and
`schedule_slots TEXT[] NOT NULL DEFAULT '{}'` (HH:MM labels) are set once on the store profile
(`/seller/stores`, `PUT /seller/stores/{id}`) and carried on `GET /stores`. The values are carried on
the store feed for the seller side;
the Food home no longer exposes a **Pre-order** filter chip.

**Vendor ownership (0068–0076):** `directory.stores` is the VENDOR (the real shop). It now also carries
 `seller_id` (TEXT NOT NULL, FK `stores_seller_fk` → `sellers.sellers(id)` ON DELETE RESTRICT — 0069/0071),
 `state_code`, `is_live`, and the per-shop commercial fields `platform_fee_pct SMALLINT NOT NULL DEFAULT 10
 CHECK (1..100)`, `seller_category_id TEXT REFERENCES taxonomy.categories(id)`, and
 `fssai_number`/`fssai_cert_key`/`fssai_cert_asset_id` (0069). PHARMA shops additionally carry their
 drug-selling licence `drug_license_number`/`drug_license_cert_key`/`drug_license_cert_asset_id` (0076,
 opt-in: a pharmacy may go live before the licence is attached; the public store projection carries it
 as `drugLicenseNumber` for PHARMA rows, alongside `fssaiNumber` for FOOD, so the app can show the
 shop's licence on its profile). A shop may also override the account
 payout account with `bank_name`/`bank_account_number` (masked tail only)/`bank_ifsc`/
 `bank_beneficiary_name` (0083, empty = fall back to `sellers.bank_accounts`). Since `0192` an account may own **several** shops — one per Mart root category it registered: each shop carries `seller_category_id` + `seller_subcategory_id` (the leaf must be a child of that root), a trigger rejects a MART shop whose root is not an active `parent_id IS NULL` MART row or whose leaf is not one of its children, indexes `stores_seller_category_idx`/`stores_approval_status_idx`, and the per-shop verdict `approval_status seller_status NOT NULL DEFAULT 'PENDING_REVIEW'` (backfilled `ACTIVE` from the account's status; a shop added later by an `ACTIVE` seller starts `PENDING_REVIEW` and does not disturb the live one). `0192` also drops 0149's `stores_one_per_seller_uniq`, so the earlier one-vendor-per-account rule (0068/0149) is retired. `0201` makes the two flags one invariant at the database: constraint `stores_live_requires_active_approval` CHECK (`NOT is_live OR approval_status = 'ACTIVE'`), after backfilling every live non-`ACTIVE` row to `is_live = false`; a new shop is therefore born `is_live = false` until an admin verdict. `0207` adds the licence half of that invariant: constraint `stores_live_food_requires_fssai` CHECK (`NOT (is_live AND app = 'FOOD' AND coalesce(fssai_number,'') !~ '^[0-9]{14}$')`), after unpublishing every live FOOD row whose number was empty, a placeholder or malformed — so a Food shop may be filed and reviewed without a licence but can never be live without a valid 14-digit one, whichever write path (seller app, portal, landing page, admin approve) sets `is_live`. `catalog.products.seller_id` and `directory.menus.seller_id`
 were **dropped** (0070); product
 ownership derives via `store_id`, menu ownership via `venue_id` → the owning store (dining-venue menus
 have no owner). The account is explicitly brand-agnostic: `sellers.sellers.category`,
`platform_fee_pct`, `seller_category_id` and the `fssai_*` columns were **dropped** (0074) — every
 commercial licence field (FSSAI for FOOD, drug licence for PHARMA) now lives on the shop. `sellers.contact_email` is a unique identity key
 (partial, `lower(contact_email)` where non-empty, 0068). `sellers.sellers.user_id` (nullable, indexed) links the application to the
 authenticated shopper (`checkout.users.user_id`) so `GET /sellers/me` can answer "what is my application status?" across sessions (0084). The seed (`generate.mjs`) binds every store's
 `seller_id`, `platform_fee_pct`, `seller_category_id` (a best-fit top-level `taxonomy.categories` id derived
 from the store fixture's category labels; vendors with no clear home stay NULL) and FOOD-only FSSAI —
 seeded PHARMA stores carry no licence (0076).

**Sample rows** (`data/mart/stores.ts:8,18`):

| id | app | name | rating | reviews_count | distance | is_veg |
|---|---|---|---|---|---|---|
| `store-m1` | MART | Darling Mobiles | 4.9 | 1240 | 1.8 km | — |
| `store-m3` | MART | Thread Labs Studio | 4.9 | 2150 | 3.1 km | — |
| `store-g1` | MART | Faazio Mart Freshmart | 4.8 | 2200 | 1.1 km | true |
| `store-m7` | MART | SmartHome Emporium | 4.9 | 1120 | 4.5 km | — |
| `store-m13` | MART | Faazio Mart Freshmart Plus | 4.7 | 1340 | 2.7 km | true |

**Cache:** `faazio:v1:directory:store:{id}` (TTL 24 h). **Admin:** `address`/`phone` are PII —
redact. The **list** endpoint (`GET /stores`) reads a PII-free projection (`storeListSelect`, address
and phone never selected) and paginates by `(app, rating DESC, id ASC)` via
`stores_app_rating_id_idx`; only detail (`GET /store/:id`) reads the full row.
`GET /stores/nearby` reads the same PII-free projection, prefilters with `stores_geo_idx` and orders
by Haversine distance (server-computed `distanceKm`). Both list and detail projections carry the
public shop licences (`fssaiNumber`, and `drugLicenseNumber` for PHARMA only) because the app renders
them on the store profile; the seller certificate keys/assets stay private.

### 7.6 `reviews.reviews` / `reviews.specs` / `reviews.highlights` — source `data/reviews/reviews.ts`

```sql
CREATE TABLE reviews.reviews (
  id         TEXT PRIMARY KEY,      -- 'rev-1','rev-m1','rev-p1' (seeded) / 'pr-{user}-{product}'
  product_id TEXT NOT NULL,
  app        app_brand NOT NULL,
  user_id    TEXT,                   -- author (0090); NULL for seeded/editorial rows
  user_name  TEXT NOT NULL,          -- reviewer name (PII-ish)
  avatar     TEXT,
  rating     INT8 NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment    TEXT NOT NULL,
  order_ids  TEXT[] NOT NULL DEFAULT '{}', -- verified-purchase provenance (never public)
  date_label TEXT NOT NULL DEFAULT '',      -- display label ('Just now')
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One live review per (user, product), latest wins (0090).
CREATE UNIQUE INDEX reviews_product_user_idx ON reviews.reviews (product_id, user_id)
  WHERE user_id IS NOT NULL;

CREATE TABLE reviews.order_feedback (
  order_id   TEXT PRIMARY KEY,       -- → checkout.orders.order_id
  user_id    TEXT NOT NULL,          -- author (PII linkage — never public)
  user_name  TEXT NOT NULL,          -- admin display only
  rating     INT8 NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment    TEXT NOT NULL DEFAULT '' CHECK (octet_length(comment) <= 280),
  order_ids  TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

**Write eligibility — derived, never a stored flag.** `PUT /products/{id}/review` requires a
`checkout.orders` row with `status = 'Delivered'` joined to `checkout.order_items.product_id`;
`PUT /orders/{id}/feedback` requires the caller's order to be `Delivered` (`ProductPurchaseProof` /
`OrderDeliveredProof` in `internal/checkout`). One write per `(user, product)` / `(order)`, latest
wins.

**Sample rows** (`data/productMeta/reviews.ts:22-37` → attached to representative product ids
`rvf-1`/`rvm-1`/`rvp-1`):

| id | product_id | app | user | rating | comment |
|---|---|---|---|---|---|
| `rev-1` | rvf-1 | FOOD | Aarav Sharma | 5 | Absolutely delicious! … |
| `rev-m1` | rvm-1 | MART | Ananya Gupta | 5 | Amazing quality! … |
| `rev-p1` | rvp-1 | PHARMA | Dr. Sarah Alvi | 5 | Genuine pharmaceutical products … |

`reviews.specs`: `id, app, label, value` (`data/reviews/reviews.ts` `specsTable`);
`reviews.highlights`: `id, app, text`. **Cache:** `faazio:v1:reviews:product:{id}` (TTL 24 h).
**Pagination:** `GET /product/:id/reviews` is keyset-bounded (`limit` ≤ 200, default 50) over
`reviews_product_created_idx (product_id, created_at DESC, id ASC)` — no unbounded scan.
**Admin:** reviewer `user`/`avatar` — treat as PII; moderation queries by `product_id`.

### 7.7 `directory.vendors` / `reviews.vendor_reviews` — source `data/directory/vendors.ts`, `data/reviews/vendorReviews.ts`

A **vendor** is a ratable place: a Mart/Pharma store (`directory.stores`) or a Food
restaurant venue. `directory.vendors` is a derived identity view (ids + names only); the
full food venue-data migration is a separate task.

```sql
-- Derived view: stores + restaurant venues, identity only.
CREATE VIEW directory.vendors AS
  SELECT id, app, name FROM directory.stores;
-- 0206: `directory.dining_venues` is gone; the view is stores-only (rebuilt by that migration).

CREATE TABLE reviews.vendor_reviews (
  id          TEXT PRIMARY KEY,        -- 'vr-g1-1'
  vendor_id   TEXT NOT NULL,           -- → directory.vendors.id
  app         app_brand NOT NULL,
  user_id     TEXT NOT NULL,           -- author (PII linkage — never public)
  user_name   TEXT NOT NULL,           -- public display name only
  rating      INT8 NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment     TEXT,                    -- optional, <= 280 chars
  order_ids   TEXT[] NOT NULL DEFAULT '{}', -- verified-purchase provenance (never public)
  created_at  TIMESTAMPTZ NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL,
  UNIQUE (vendor_id, user_id)          -- one live rating per (user, vendor), latest wins
);
```

**Eligibility — derived, never a stored flag** (the exact phase-1 gate; the server
later tightens `status <> 'Cancelled'` to `status = 'Delivered'`):

```sql
SELECT EXISTS (
  SELECT 1 FROM checkout.orders o
  WHERE o.user_id = $1
    AND o.status <> 'Cancelled'
    AND $2 = ANY (o.vendor_store_ids)   -- vendor identity snapshot taken at placement
);
```

`checkout.orders` carries `vendor_store_ids TEXT[]` (snapshot of
`PlacedOrder.storeIds` / `OrderRow.vendorStoreIds`), so old orders keep resolving to
the same vendor. The gate is permanently true for a `(user, vendor)` pair once it
exists ("old customer keeps the ability").

**O(1) rating aggregate (migration 0004).** `GET /vendors/:id/reviews/summary` reads a
trigger-maintained counter row instead of a per-request `GROUP BY`:

```sql
CREATE TABLE reviews.vendor_summary (
  vendor_id     TEXT PRIMARY KEY,
  rating_sum    INT8 NOT NULL DEFAULT 0,
  reviews_count INT8 NOT NULL DEFAULT 0,
  star1 INT4 NOT NULL DEFAULT 0, star2 INT4 NOT NULL DEFAULT 0, star3 INT4 NOT NULL DEFAULT 0,
  star4 INT4 NOT NULL DEFAULT 0, star5 INT4 NOT NULL DEFAULT 0
);
-- reviews.vendor_reviews AFTER INSERT/UPDATE/DELETE keeps it in sync (reviews.sync_vendor_summary).
```

The five `starN` counters exist because the client renders a 5-star distribution. This is kept
separate from `directory.stores.rating` (the fixture/catalog rating used by the `/stores` sort).
`VendorApp` resolves a vendor's brand with one indexed PK lookup (`directory.stores` — a FOOD
restaurant included, `0206`) instead of scanning the `directory.vendors` view.

**Sample rows** (provenance `data/reviews/vendorReviews.ts`):

| id | vendor_id | app | user_name | rating | comment |
|---|---|---|---|---|---|
| `vr-g1-1` | `store-g1` | MART | Pooja Nair | 5 | Fresh produce every single time… |
| `vr-p1-1` | `store-p1` | PHARMA | Dr. Sarah Alvi | 5 | Genuine medicines with clear expiry dates… |
| `vr-f3-1` | `store-f3` | FOOD | Aarav Sharma | 5 | Smash burgers were juicy… |
| `vr-dn12-1` | `dn-12` | FOOD | Priya Patel | 5 | Best Hyderabadi biryani in the city… |

**Cache:** `faazio:v1:reviews:vendor:{id}` (TTL 24 h) for the public list/summary;
the signed-in user's own rating is auth-scoped and **never** edge-cached.
**Admin:** `user_id`/`order_ids` are PII linkage and are never rendered publicly;
public output exposes `user_name`, `rating`, `comment` only. Moderation queries by
`vendor_id`. Nothing rating-related is ever logged.

---

## 8. Service 6 — Recommendations (Python · FastAPI + MongoDB)

> **Production:** MongoDB Atlas M0 is kept **as-is** (no change); the Python service is the scaling
> stage — the Go gateway reads `user_events`/`recommendations` directly (ID-only) until then.

**Collections:** `user_events` (TTL), `recommendations`, `segments`, `product_stats`.
`segments` stays scaling-stage (not written by the gateway).

> **SDUI layouts are not Mongo.** Screen sections live in the Postgres document
> `admins.sdui_layout_versions.payload.sections` (keyed `(vertical, screen, district)`) beside the
> header theme and widgets — see §12.50. The former `sdui_layouts` collection, its seed
> (`server/supabase/seed/mongo/sdui_layouts.json`) and the `GET/PUT /admin/sdui/home` endpoints are
> removed; the sections below describe the retired design and are kept only for history.

### 8.1 Payload tree — absorbs `data/home/sdui.ts` (ID-only doc tree; Mongo copy retired)

> Now stored as the `payload` of the `(vertical, screen, district)` row in
> `admins.sdui_layout_versions` (Postgres, §12.50). The shape below is kept because the payload is
> byte-compatible with it; nothing reads Mongo.

The Home feed is stored as **ID-only** documents — every leaf references `catalog.products` /
`directory.stores` ids rather than embedding product data (exactly the `SduiSection` design in
`data/home/sdui.ts`). The Go gateway compiles these into `SDUINode` trees.
Brand-accent `accent` values below use the placeholder `brand-accent`; the colour
itself is the Faazio Blue token defined in `docs/UI_DESIGN_SYSTEM.md` §5.

```js
// payload of admins.sdui_layout_versions (formerly the Mongo sdui_layouts document)
{
  _id: 'home',                       // the single live layout (per locale/env)
  version: 7,                        // version prefix for cache keys + purge
  sections: [
    { id: 'martHero', title: 'Mart Highlights', accent: '#F25C3D', productIds: [],
      banners: [{ id: 'hb-1', title: 'Big Savings Everyday', subtitle: 'UP TO 50% OFF',
                  accent: '#FFF8D6', imageUrl: 'https://…/hb1.jpg' }] },   // Mart hero carousel
    { id: 'foodHero', title: 'Food Highlights', accent: '#1E5D44', productIds: [],
      banners: [{ id: 'fb-1', title: 'Restaurant Deals Near You', subtitle: 'UP TO 40% OFF',
                  accent: '#E8F5E9', imageUrl: 'https://…/fb1.jpg' }] },   // Food house hero fallback
    { id: 'foodSpecials', title: "Today's Special", accent: '#1E5D44',
      productIds: ['sp-1','sp-2','sp-3', …] },                              // Food specials order
    { id: 'pharmaHero', title: 'Pharma Highlights', accent: '#0E7490', productIds: [],
      banners: [{ id: 'phb-1', title: 'Health Essentials', subtitle: 'UP TO 30% OFF',
                  accent: '#E0F2FE', imageUrl: 'https://…/phb1.jpg' }] },     // Pharma house hero fallback
    { id: 'pharmaPopular', title: 'Popular Medicines', accent: '#0E7490',
      productIds: ['ph-t1','ph-c1','ph-s1','ph-otc3','ph-om1'] },            // Pharma OTC rail (Rx excluded)
    { id: 'pharmaEssentials', title: 'Health Essentials', accent: '#0E7490',
      productIds: ['ph-cal3','ph-dig4','ph-per2','ph-per3','ph-ayur2'] },    // Pharma essentials rail
    { id: 'adBanner', title: 'Offers', accent: '#111827', productIds: [], storeIds: [],
      banners: [{ id: 'hbh-1', title: 'One App, Everything You Need', subtitle: 'MART · FOOD · PHARMA',
                  accent: '#E0E7FF', imageUrl: 'https://.../hbh1.jpg' }] },  // Home house hero fallback
    { id: 'mostRatedDining', title: 'Most Rated Restaurants', accent: '#1E5D44', productIds: [],
      storeIds: ['store-f1','store-f2','store-f3'] },                         // Home store rail (directory.stores)
    { id: 'mostRatedVenues', title: 'Top Rated Restaurants', accent: '#1E5D44', productIds: [],
      storeIds: ['tr-1','tr-2','tr-3'] },                                     // venue catalogue (retained; Food home no longer renders it)
    { id: 'hotBrandDeals', title: 'Hot Brand Deals', accent: 'brand-accent',
      productIds: ['hbd-1','hbd-2','hbd-3','hbd-4','hbd-5'],
      campaigns: [{ id: 'camp-darling-mobiles', storeId: 'store-m1',
                    productIds: ['fm-m1','fm-m2'], carousel: 1 }] },         // editorial vendor campaigns
    { id: 'dealsOfDay', title: 'Daily Essentials', accent: '#F25C3D',
      productIds: ['md-1','md-2','md-3','md-4','md-5','md-6'] },
    { id: 'martEssentials', title: 'Daily Essentials', accent: '#0F766E',
      productIds: ['gr-p3','gr-p4','gr-p5','gr-p6','gr-p7'] },             // Mart essentials rail
    { id: 'mens', title: 'Men', accent: 'brand-accent',
      productIds: ['men-1','men-2','men-3','men-4','men-5','men-6'] },
    { id: 'filterFeed', title: 'Filter Feed', accent: '#8B5CF6', productIds: [], chips: [...] }
  ],
  updatedAt: ISODate(...)
}
```

(provenance `data/home/sdui.ts` — section ids/titles/accents/productIds exact). The `martHero` /
`martEssentials` sections are the Mart feed's merchandising surface, `foodHero` /
`foodSpecials` / `mostRatedVenues` are Food's (`GET /sdui/food`), and `pharmaHero` /
`pharmaPopular` / `pharmaEssentials` are Pharma's (`GET /sdui/pharma`): the Home renderer ignores
unknown section ids, so a single doc drives the Home, Mart, Food and Pharma feeds. `mostRatedDining`
is Home's **store** rail (`directory.stores` ids, joined by the gateway) and `mostRatedVenues` is the
demo restaurant catalogue (`tr-*` ids, now FOOD `directory.stores` rows since `0206`). The mobile Food
home no longer renders a Top Rated rail — the `FOOD_HERO` ad banner occupies that slot — but the
section stays in the doc and the `GET /sdui/food` allowlist as the demo catalogue, ranked from
`directory.stores` (`app = 'FOOD'`) exactly like `mostRatedDining`. The
`hotBrandDeals.campaigns[]` defs compile into the anon `GET /home/campaigns(/{id})` projection;
they are ID-only (store + product refs) and never carry money.

| Field | BSON type | Why |
|---|---|---|
| `_id` | ObjectId/string | layout key |
| `version` | int32 | cache invalidation bump |
| `sections[].id` | string | section kind |
| `sections[].productIds` | array<string> | **ID-only** refs to catalog |
| `sections[].storeIds` | array<string> | refs to directory.stores |
| `sections[].chips` | array<doc> | filter chips (ID-only) |
| `sections[].banners` | array<doc> | editorial hero banners (`{id,title,subtitle,accent,imageUrl}`) — the only non-ID leaf; **never money** (prices are always joined from `catalog.products`) |
| `sections[].campaigns` | array<doc> | editorial vendor campaigns (`{id,storeId,productIds,carousel}`) — ID-only store + product refs, compiled into the anon `GET /home/campaigns(/{id})` projection; **never money** |
| `updatedAt` | Date (int64 millis) | freshness |

The gateway emits `ETag: "home-v{version}"` on `GET /sdui/home`; a matching `If-None-Match` returns
`304`, so repeat polls cost ~50 B instead of the full compiled tree.

**Write path (super-admin, retired — see §19):** the portal's *App layout* page used to edit this doc
through `GET`/`PUT /admin/sdui/home` (`internal/sdui` → `contracts.LayoutWriter` →
`reco.Repo.SaveHome`). It now writes the screen's Postgres document; the purge of every
`faazio:v1:gateway:sdui:*` key (and the `faazio:v1:home:campaigns:` namespace) is unchanged —
the app picks up the new content on its next poll with no release. The write is audited
(`SDUI_PUBLISH`). Payload bounds (≤40 sections, ≤100 id refs/section, ids ≤64 chars, ≤20 chips,
≤8 banners/section with `imageUrl` ≤512 chars, ≤20 campaigns/section with `carousel` ∈ {1,2})
mirror the ID-only contract; the raw user id is
never involved.

### 8.2 `user_events` (TTL)

Raw user-behavior events (browse/view/add-to-cart), **ID-only + no PII**, auto-expired.

```js
{ _id: ObjectId, userIdHash: 'sha256…', productId: 'fm-f1', event: 'view', at: ISODate(), expiresAt: ISODate() }
```

**Production (live):** written by `POST /events` (`server/gateway/internal/reco/repo.go`); the 90-day
TTL is the native Mongo TTL index `user_events_ttl` (`expireAfterSeconds: 0` on `expiresAt`),
created by `server/supabase/seed/mongo/seed.js`. The handler bounds the vocabulary to
`event ∈ {view, cart_add, order, search}` and `productId ≤ 64` chars so the Atlas M0 collection
cannot be grown with junk. The raw `user_id` is never stored — only the `sha256:` hash. The seed also
installs a `$jsonSchema` validator (`collMod`, `validationAction: "error"`) as write-time
defence-in-depth behind the handler allowlist. `user_events` stays **write-only** (no read index):
the TTL index is the only index, keeping M0 writes/space minimal.

### 8.3 `recommendations` / `segments` / `product_stats`

> **Production status:** the gateway now ships a **read path** over these collections (`GET
> /recommendations`, migration `0014` series). MongoDB in production is **three collections**:
> `user_events` (live writes) and `recommendations` + `product_stats` (validated,
> read-only — written by the scaling-stage batch job). `segments` remains scaling-stage. SDUI layouts
> are no longer a collection at all: they live in Supabase `admins.sdui_layout_versions` (§8.1). The
> read-only collections are created + validated eagerly by `server/supabase/seed/mongo/seed.js`
> (`collMod`, moderate validation).

- `recommendations`: precomputed per-user (`userIdHash`) product-id list (`{ userIdHash, productIds[], generatedAt }`), ID-only, ≤ 100 ids.
- `segments`: user-segment mappings (ID-only) — still scaling-stage, no validator/writes.
- `product_stats`: aggregate score per product id (`{ productId, score, views, cartAdds, orders, updatedAt }`), ID-only, no PII.

**Access patterns:** `GET /recommendations` reads the caller's `recommendations` doc by `userIdHash`;
on a cold-start miss (`ErrNoDocuments`) it falls back to the global top-20 `product_stats` by `score`,
then the gateway joins catalog. **Cache:** `faazio:v1:reco:{userIdHash}:{context}` (TTL 1 h);
`faazio:v1:sdui:home:{version}` (edge TTL 300 s). **Invalidation:** on `user_events` batch flush /
layout version bump.

**Admin notes:** `userIdHash` is a **hash, never a raw user id**; events carry no PII; TTL bounds the
retention window.

---

## 9. Cache integration per service

| Service | Primary cache keys (Valkey) | Edge (Cloudflare) |
|---|---|---|
| Gateway | compiled SDUI per path/locale (300 s + SWR 60 s) | SDUI trees |
| Search | top-query results (10 min) | search results, images |
| Cart & Stock | `stock:{productId}` (30–60 s); never carts | — |
| Checkout | `orders:{userId}` (60 s, auth-scoped); idempotency locks | — |
| Reviews & Ratings | `reviews:vendor:{id}` (24 h); user's own rating auth-scoped (not cached) | — |
| Recommendations | `reco:{userIdHash}` (1 h), `sdui:home:{version}` | SDUI, images |

Full mechanics, key taxonomy, TTL matrix, and invalidation event map live in
`docs/architecture/caching-cloudflare-valkey.md`.

---

## 10. Admin-dashboard surface

| Table | PII? | Safe admin query | Pagination |
|---|---|---|---|
| `catalog.products` | no | search/filter/sort | keyset by `id` |
| `directory.stores` | address/phone = PII | list by app | keyset by `id` |
| `reviews.*` | reviewer name/avatar | by product_id | keyset by `id` |
| `reviews.vendor_reviews` | author `user_id`/`order_ids` = PII linkage (never public) | by `vendor_id` | keyset by `id` |
| `stock` | no | low-stock scan | keyset by `productId` |
| `carts` | user linkage | by cart (rare) | keyset |
| `checkout.users/addresses/orders` | **heavy PII** | by user/order (redacted) | keyset `(user_id, placed_at)` |
| `accounts.*` | phone/email PII | by user (redacted) | keyset |
| `recommendations.*` | no (hashed) | by segment/product | keyset |

Every table carries `created_at`/`updated_at` audit columns; PII redacted in admin output; never
logged.

---

## 11. Honest limitations

- **Production implemented, scaling stage plan-only.** The Postgres migrations
  (`server/supabase/migrations/`) and generated seed exist on disk; the CockroachDB / Tantivy /
  DynamoDB / Python targets do **not**. The DDL below is the authority those migrations port from.
  `0004` adds lean indexes + guards, `0005` the type byte diet, `0006` the checkout idempotency table.
- **Sample rows** are `@data/*`-derived where noted; the `stock` numbers are **algorithm-derived**
  (not hardcoded) to avoid drift, and `ph-c1`/`sp-1` point to their fixture files rather than repeating
  values.
- The **datatype choices** cite real type systems (CockroachDB ENUM/INT8/TIMESTAMPTZ, Tantivy
  STORED/INDEXED/FAST, DynamoDB attribute types, BSON int32/int64/Date) but are **recommendations** —
  final DDL tuning happens when the scaling stage is built.
- Ownership of the CockroachDB cluster is **shared across logical schemas** (`catalog`, `directory`,
  `reviews`, `accounts`, `checkout`) — each owned by its service, physically co-located. This is
  documented per section and may be split into separate clusters later.
- The **cache layer** decision (Aiven Valkey + Cloudflare) supersedes the older "Upstash Redis"
  mentions in `server/README.md` / `server-gateway-plan.md` — see those docs' decision notes.

---

## 12. Production additions — previously-orphaned workflows get a durable home

> **Status:** Production code live (migrations `0007`–`0015`). These tables close the "DB gap": workflows
> that lived only in client memory / `AsyncStorage` / Portal `localStorage` now have a Supabase table +
> gateway endpoint. Money is INT8 paisa; IDs are stable slugs; RLS is own-rows unless noted.

### 12.1 `favourites.items` — source `data/home/seeds.ts` `seedFavorites` (migration `0007`)

```sql
CREATE TABLE favourites.items (
  user_id    TEXT NOT NULL REFERENCES checkout.users(user_id) ON DELETE CASCADE,
  product_id TEXT NOT NULL CHECK (char_length(product_id) BETWEEN 1 AND 64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);
CREATE INDEX favourites_items_user_created_idx ON favourites.items (user_id, created_at DESC);
```

Highest-traffic write after the cart; previously in-memory only (`state/favoriteStore.ts`), lost on
logout/restart. **No FK on `product_id`** (deliberate): the seed mixes catalog product ids with
category/rail ids (`cat-*`, `m-*`) that are not `catalog.products` rows. RLS own-rows only; the key
`faazio:v1:favourites:items:{userId}` is never edge-cached.

### 12.2 `inventory.pickup_points` + `checkout.payments` + order pickup snapshot (migration `0012`)

```sql
CREATE TABLE inventory.pickup_points (
  id TEXT PRIMARY KEY,                     -- store.id, or 'pickup-neutral'
  store_id TEXT UNIQUE REFERENCES directory.stores(id),
  name TEXT NOT NULL, address TEXT NOT NULL, phone TEXT, hours TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE checkout.payments (
  id TEXT PRIMARY KEY,                     -- 'pay-*'
  order_id TEXT NOT NULL REFERENCES checkout.orders(order_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES checkout.users(user_id),
  method TEXT NOT NULL DEFAULT '', amount_paisa INT8 NOT NULL CHECK (amount_paisa >= 0),
  coins_redeemed INT4 NOT NULL DEFAULT 0 CHECK (coins_redeemed >= 0),
  status TEXT NOT NULL DEFAULT 'PAID', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE checkout.orders ADD COLUMN pickup  JSONB CHECK (pickup  IS NULL OR octet_length(pickup::text)  <= 2048);
ALTER TABLE checkout.orders ADD COLUMN pickups JSONB CHECK (pickups IS NULL OR octet_length(pickups::text) <= 2048);
```

`pickup_points` replaces the runtime-only `NEUTRAL_PICKUP` derivation with a durable, cacheable row;
ids are the store id (or `pickup-neutral`), so the client resolver stays stable. Public info → anon
read + cached (`faazio:v1:directory:pickup:{key}` 24 h). `payments` is the real-money ledger: the
amount is derived server-side (`order.total - coins/100` rupees) and written in the order transaction
when `coinsRedeemed > 0` or a payment method is supplied. The order `pickup`/`pickups` JSONB columns
persist today's `PlacedOrder.pickup/pickups` snapshot, so the "Pickup From" card survives a server
round-trip. Payments are own-rows, never edge-cached.

**Customer Razorpay link (migration `0066`).** UPI payments add nullable
`razorpay_order_id` / `razorpay_payment_id` columns to `checkout.payments` (only UPI rows populate
them), a unique partial index on `razorpay_order_id` (one checkout order → at most one live Razorpay
order, so a retry cannot orphan the webhook) and `payments_order_created_idx` for the status poll.
`POST /razorpay/customer/orders` writes a `PENDING` row (idempotently reusing it), the public
`POST /webhooks/razorpay/payments` flips it to `PAID`/`FAILED`, and `GET /orders/{id}/payment-status`
reads the latest row. COD / coins rows leave both columns null. `0077` adds an **informational**
order-level snapshot: `checkout.orders.payment_status` (`PENDING_PAYMENT`/`PAID`/`FAILED`, default
`PAID`) — UPI orders are `PENDING_PAYMENT` at placement until the webhook flips them; COD/coins orders
default `PAID`. The `checkout.payments` ledger stays authoritative.

### 12.3 `rewards.balances` + `rewards.ledger` — source `data/rewards/rewards.ts` (migration `0008`)

```sql
CREATE TYPE reward_entry_type AS ENUM ('EARN','REDEEM','EXPIRE','STREAK');

CREATE TABLE rewards.balances (
  user_id TEXT PRIMARY KEY REFERENCES checkout.users(user_id) ON DELETE CASCADE,
  coins INT4 NOT NULL DEFAULT 0 CHECK (coins >= 0),
  streak INT4 NOT NULL DEFAULT 0 CHECK (streak >= 0),
  last_order_day DATE,
  card JSONB CHECK (card IS NULL OR octet_length(card::text) <= 2048),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE rewards.ledger (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES checkout.users(user_id) ON DELETE CASCADE,
  type reward_entry_type NOT NULL, coins INT4 NOT NULL, rupees INT4 NOT NULL DEFAULT 0,
  order_id TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX rewards_ledger_user_created_idx ON rewards.ledger (user_id, created_at DESC);
```

Coins were client-forgeable (`state/rewardsStore.ts` AsyncStorage) and money-adjacent; the server is
now the authority. Rates mirror `@data/rewards` (`COIN_EARN_RATE=1000` ₹/coin, `COIN_REDEEM_RATE=100`
coins/₹, `STREAK_TARGET_DAYS=7`, `DISCOUNT_CARD_PERCENT=10`). `rewards.ledger` is **append-only**
(authenticated SELECT own only; no INSERT/UPDATE/DELETE — service_role writes). The earn path runs
inside `checkout.CreateOrder` via `contracts.RewardsWriter` (no public reconcile endpoint, so coins
cannot be forged); the client stays optimistic and reconciles on `GET /rewards`
(`faazio:v1:rewards:view:{userId}` 60 s, invalidated on earn).

### 12.4 `directory.stores` (FOOD) + `directory.menus` — source `data/food/diningVenues.ts`, `data/food/menus.ts` (migrations `0013`, `0019`, `0108`, `0206`)

**`0206` drops `directory.dining_venues`: a Food restaurant is a FOOD store.** Every restaurant is a
`directory.stores` row with `app = 'FOOD'` (`is_live`, `approval_status = 'ACTIVE'` — `0201`), so the
second restaurant table, its `GET /venues` list/detail endpoints and the store→venue mirror are gone.
The single restaurant source is now the store list/detail (`GET /stores?app=FOOD`, `GET /store/{id}`)
plus its menu (`directory.menus.venue_id = directory.stores.id`, `GET /stores/{id}/menu`, with
`/venues/{id}/menu` kept as an alias). `0206` first deletes the menu rows whose `venue_id` has no
store row (the legacy `tr-*`/`dn-*` demo dining rooms and `venue-food-lab`), then drops the table
`CASCADE`, then rebuilds the `directory.vendors` identity view over the one remaining source:

```sql
-- 0206: one restaurant source; `directory.dining_venues` is dropped.
DELETE FROM directory.menus m
 WHERE NOT EXISTS (SELECT 1 FROM directory.stores s WHERE s.id = m.venue_id);
DROP TABLE IF EXISTS directory.dining_venues CASCADE;
CREATE OR REPLACE VIEW directory.vendors AS SELECT id, app, name FROM directory.stores;
```

The demo restaurants (`tr-1…tr-6`, `dn-1…dn-12`) seed as live, approved FOOD `directory.stores`
rows owned by their own seller account, and their dishes stay keyed on those ids. History: the table
began as an identity stub (`0001`), was padded into a restaurant profile (`0013`), gained
app/rating/cover/hours/categories (`0013`), geo (`0041`), name_ta (`0108`), advance-order
availability (`0142`), active hours (`0155`), district scope (`0188`) and a live/approval verdict
mirrored from the FOOD store that shared its id (`0205`) — the mirror existed only because two tables
held the same restaurant, which `0206` removes. The two tables differed only in which of the venue
fields (`rating`, `cover_image`, `categories`, `hours`, `address`/`phone`, the advance-order columns)
they carried, and a FOOD store had all of them.

```sql
CREATE TABLE directory.menus (
  venue_id TEXT NOT NULL, dish_id TEXT NOT NULL, name TEXT NOT NULL,
  price_paisa INT8 NOT NULL CHECK (price_paisa >= 0), is_veg BOOL, cuisine TEXT, rating REAL,
  image TEXT NOT NULL DEFAULT '', PRIMARY KEY (venue_id, dish_id)
);
-- 0019: display fields the app's SpecialDish card needs (additive, NOT NULL DEFAULT '').
ALTER TABLE directory.menus
  ADD COLUMN description TEXT NOT NULL DEFAULT '',
  ADD COLUMN emoji TEXT NOT NULL DEFAULT '',
  ADD COLUMN delivery_time TEXT NOT NULL DEFAULT '';
-- 0022: list price (MRP) so a dish discount is `mrp_paisa > price_paisa`, never synthesized.
ALTER TABLE directory.menus ADD COLUMN mrp_paisa INT8
  CHECK (mrp_paisa IS NULL OR mrp_paisa >= price_paisa);
CREATE INDEX menus_venue_idx ON directory.menus (venue_id);
-- 0191: approval stamp — the "newest approved dish" sort key for Food rails and drill-ins.
ALTER TABLE directory.menus ADD COLUMN approved_at TIMESTAMPTZ;
```

> **Menus are MRP-only for discounts (W45, no migration).** A dish's display discount is the authored
> `mrp_paisa > price_paisa` strike-through; menu dishes do **not** participate in
> `promo.festival_optins` (which references `catalog.products.product_id`) and the checkout
> `DiscountReader` settlement ignores menus. So the Food menu price shown is the price charged — no
> display-vs-settlement gap. Making menu dishes festival-eligible would be a deliberate contract delta
> (a nullable `menu_dish_id` opt-in + an `ActiveDiscounts` union), not done here.
>
> **MRP is authored by the seller (W58).** `0017` adds `seller_id` + `status` (product_status) to
> `directory.menus`; the public `GET /stores/{id}/menu` serves **`status = 'ACTIVE'`** rows of a live,
> approved FOOD store only, so a delisted/never-approved dish no longer leaks to shoppers and a seller
> emptying a restaurant clears its menu. The portal `seller/menus` form writes `mrp` (rupees) through
> `POST`/`PUT /seller/menus/{venueId}/{dishId}`, guarded server-side by `mrp >= price` (mirrors the
> `menus_mrp_gte_price` check). Seed rows are emitted `ACTIVE`.

**Tamil display copy (`0108`, additive).** `directory.menus.name_ta` / `description_ta`,
`directory.stores.name_ta` / `desc_text_ta` and `directory.addons.name_ta` / `group_name_ta` are
`text not null default ''` display-only translations. `''` means "not translated" → the app falls
back to the English column. Written by the seller portal (`PUT /seller/menus/{venueId}/{dishId}`,
`POST|PUT /seller/addons`) and validated Tamil-only by `locale.IsTamilText`; public menu/store
add-on reads project them alongside the English copy. See §12.30 → "Tamil translations".

**Attribute facets — Category Tree vs. Facets split (`0138`).** Dish metadata such as Patty, Cheese
Type, Bun, Dosa Style or Cooking Fat is **not** a sub-category; putting it in the tree would explode
into thousands of duplicate permutations. It lives in a separate, superadmin-authored facet layer tied
to a leaf sub-category:

```sql
CREATE TABLE taxonomy.subcategory_attribute_groups (       -- Burger → Patty, Cheese Type, Bun
  id TEXT PRIMARY KEY, subcategory_id TEXT REFERENCES taxonomy.categories(id) ON DELETE CASCADE,
  slug TEXT NOT NULL, display_name TEXT NOT NULL,
  input_type TEXT NOT NULL CHECK (input_type IN ('single_select','multi_select')),
  display_order INT NOT NULL DEFAULT 0, UNIQUE (subcategory_id, slug));

CREATE TABLE taxonomy.attribute_options (                  -- Chicken, Cheddar, Brioche
  id TEXT PRIMARY KEY, group_id TEXT REFERENCES taxonomy.subcategory_attribute_groups(id) ON DELETE CASCADE,
  parent_filter_tab TEXT,                                  -- customer drawer tabs: Chicken | Paneer | Vegetables
  label TEXT NOT NULL, icon_url TEXT, keywords TEXT[] NOT NULL DEFAULT '{}', -- auto-tagger
  display_order INT NOT NULL DEFAULT 0, UNIQUE (group_id, lower(label)));

CREATE TABLE directory.menu_item_attributes (              -- a seller's applied tags on one dish
  venue_id TEXT, dish_id TEXT, option_id TEXT REFERENCES taxonomy.attribute_options(id) ON DELETE CASCADE,
  PRIMARY KEY (venue_id, dish_id, option_id),
  FOREIGN KEY (venue_id, dish_id) REFERENCES directory.menus(venue_id, dish_id) ON DELETE CASCADE);
```

Groups/options are managed by the superadmin (`PUT /admin/categories/{id}/attribute-groups`, a
replace-all that preserves ids so dish tags survive a reorder) and read by the seller form + customer
filter drawer (`GET /categories/{id}/attribute-groups`). A dish write
(`POST`/`PUT /seller/menus`) carries optional `attributeOptionIds`; every option must belong to a
group whose `subcategory_id` is the dish's own sub-category. Deleting an option cascades its dish
links. The seller form auto-suggests chips by matching the dish name against option labels +
`keywords`; nothing is mandatory.

**Seed migration `0139` (FOOD facet master).** Seeds the five FOOD carousel roots (Burger, Dosa,
Fried Rice, Chicken, Thali), one listable leaf each, a 5% `gst-food-standard` link per row, the `FOOD`
header label per row, and the facet groups/options: Dietary Preference on every leaf; Patty (with the
Chicken / Mutton & Seafood / Vegetables / Paneer / Others tabs), Patty Type, Cheese Type,
Dressing / Sauce, Toppings, Bun Type and Region / Cuisine Origin on the Burger leaf. Ids are
deterministic (`ag-<slug>`, `ao-<slug>-<label>`) and the write is `ON CONFLICT DO UPDATE`, so a re-run
preserves ids and seller dish tags. Tamil copy is `''` (raw-SQL path) and option icons stay null until
uploaded to R2. `0140` (FOOD v2) then makes this the only FOOD tree, fills the category Tamil names,
drops the category description columns and remaps every FOOD seller item onto these leaves; see
§12.30.

**Facet Tamil names (`0141`, additive):** `taxonomy.subcategory_attribute_groups.name_ta` and
`taxonomy.attribute_options.name_ta` are display-only translations (`text not null default ''`), seeded
for all 12 groups and 164 options (`0141`) and editable in the superadmin facet sheet. `''` falls back
to the English label; the English column stays the canonical key and the seller dish-tag id is
unchanged. See `super-admin-categories.md`.

**Store order availability (`0142`, additive):** `directory.stores` carries
`instant_delivery` / `accepts_scheduled_orders` / `schedule_lead_time_minutes` / `schedule_slots`;
`GET /stores` exposes them for the customer app and schedule slot display. See §7.5.

**FOOD expansion v3 (`0143`, additive):** 20 more top-level categories from the app flow (Rolls,
Milkshake, Chicken Fried Rice, Paratha, Rice, Fries, Shake, South Indian, Desserts, Ice Cream,
Noodles, Tandoori Chicken, Parotta, Sweets, Cheesecake, Tiramisu, Chilli Chicken, Chicken Curries,
Juice, Chicken 65), each with one listable leaf, 5% `gst-food-standard`, `FOOD` header and Tamil name.
The same migration seeds the global **Dietary Preference** on every new leaf plus the
**Ice Cream** (Flavour with Classic/Fruit/Chocolate/Dry Fruit/Cake/Biscuit/Desi/Others tabs; Type),
**Shake** (Flavour tabs; Type; Additive) and **Rolls** (Ingredient tabs; Base; Region / Cuisine
Origin) facet masters. It also adds `taxonomy.categories.price_tier_set` (`standard` / `premium` /
`snack`) so the customer price filter can derive the right bucket thresholds from a dish's base price.
Facet labels carry Tamil `name_ta`; option icons remain null until uploaded to R2. Idempotent.

A Food restaurant is a FOOD `directory.stores` row (`app = 'FOOD'`) and has no booking/reservation
fields, time slots, or table counts; Food fulfillment is DELIVERY or PICKUP only. Until `0206` a second
identity-only table (`directory.dining_venues`) held the same restaurants, which is why so many of the
steps below describe a store→venue mirror — that mirror no longer exists.
Menus are seeded from `restaurantMenus` (61 dishes / 18 restaurants) **and** `storeMenus`
(27 dishes / 12 delivery kitchens `store-f1…f12`, derived from `foodProducts` by `storeId`) —
88 dishes / 30 restaurants, every one of them a `directory.stores` row. **No FK on `venue_id`**
(deliberate): the menu belongs to a vendor id, which since `0206` is always a store id. Public catalog
data → anon read, cached
`faazio:v1:directory:menu:{venueId}` 24 h; store PII (address/phone) is redacted by the gateway.
The restaurant **list** is served by `GET /stores?app=FOOD` (PII-free projection), so a shopper sees the
district's live, approved FOOD shops. The consolidation is done in `0206`, so a restaurant profile and
its food card read one row.

### 12.5 `pharma.prescriptions` — source `features/pharma/prescription` (migration `0009`)

> **Enum note (verified 2026-10-18):** `0018` extends this enum with `QUOTED` and `READY`
> (`ALTER TYPE … ADD VALUE IF NOT EXISTS`), matching the gateway's `allowedRxStatus`. The partner
> quote → READY reveal workflow writes those states successfully — no enum drift. See §12.12.

```sql
CREATE TYPE prescription_status AS ENUM ('RECEIVED','PROCESSING','FULFILLED','CANCELLED');

CREATE TABLE pharma.prescriptions (
  id TEXT PRIMARY KEY,                          -- 'RX-*'
  user_id TEXT NOT NULL REFERENCES checkout.users(user_id) ON DELETE CASCADE,
  vendor_id TEXT, fulfillment fulfillment_mode,
  pages SMALLINT NOT NULL DEFAULT 1 CHECK (pages BETWEEN 1 AND 10),
  note TEXT CHECK (note IS NULL OR char_length(note) <= 2000),
  image_paths TEXT[] NOT NULL DEFAULT '{}',     -- Storage object keys (never URLs)
  status prescription_status NOT NULL DEFAULT 'RECEIVED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX prescriptions_user_created_idx ON pharma.prescriptions (user_id, created_at DESC);
```

Pharma could not go live without a durable Rx: the flow lived in screen state + `ordersStore` (in
memory). Images live in the private Supabase Storage bucket `prescriptions` as object keys (never
bytea, never URLs, never logged); the gateway mints signed upload URLs (`POST
/prescriptions/upload-url`, service_role, env-gated by `SUPABASE_URL`/`SUPABASE_SERVICE_KEY`). RLS
own-rows SELECT; writes are service_role. The list is auth-scoped, cached 60 s, never at the edge.

### 12.6 `blood.*` — source `data/pharma/bloodDonors.ts`, `data/pharma/bloodRequests.ts` (migration `0010`)

```sql
CREATE SCHEMA blood;

CREATE TABLE blood.donors (                     -- health PII; consent gates the public directory
  user_id TEXT PRIMARY KEY REFERENCES checkout.users(user_id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  blood_group TEXT NOT NULL CHECK (blood_group IN ('A+','A-','B+','B-','O+','O-','AB+','AB-')),
  age_range TEXT, weight_kg SMALLINT CHECK (weight_kg IS NULL OR weight_kg BETWEEN 30 AND 300),
  city TEXT NOT NULL DEFAULT '', willing_to_travel BOOL NOT NULL DEFAULT false,
  donation_type TEXT, notif JSONB CHECK (octet_length(notif::text) <= 1024),
  available BOOL NOT NULL DEFAULT true, consent BOOL NOT NULL DEFAULT false, consent_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE VIEW blood.donor_directory AS
  SELECT user_id, name, blood_group, city, donation_type, willing_to_travel, available
  FROM blood.donors WHERE consent AND available;   -- display-safe subset (no age/weight/notif)

CREATE TABLE blood.requests (
  id TEXT PRIMARY KEY, hospital TEXT, city TEXT, state TEXT,
  blood_group TEXT NOT NULL CHECK (blood_group IN ('A+','A-','B+','B-','O+','O-','AB+','AB-')),
  units SMALLINT NOT NULL DEFAULT 1, patient_context TEXT, needed_within TEXT,
  verified BOOL NOT NULL DEFAULT false, urgency TEXT NOT NULL DEFAULT 'normal',
  contact TEXT, address TEXT, remarks TEXT,          -- PII: redacted for anon by the gateway
  patient_name TEXT NOT NULL DEFAULT '',             -- (0121) PII: redacted for anon
  contact_person TEXT NOT NULL DEFAULT '',           -- (0121) who receives a donor's call; PII, redacted for anon
  created_by TEXT NOT NULL DEFAULT '',               -- (0061) author checkout.users id; erased on account deletion
  district_code TEXT,                                -- (0157) admins.district_master code the alert broadcasts to; NULL on legacy city-only rows
  posted_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ  -- (0170) requester's 1/2/5/7-day shelf life; NULL on legacy rows
);
-- 0170 index: blood_requests_expires_idx on (expires_at) where expires_at is not null (sweeper scans)
CREATE TABLE blood.interests (request_id, donor_user_id, kind, PRIMARY KEY (request_id, donor_user_id, kind));
CREATE TYPE match_status AS ENUM ('pending','accepted','declined','completed');
CREATE TABLE blood.match_requests (id, requester_user_id, donor_user_id, blood_group, city, status, created_at,
  responded_at TIMESTAMPTZ);   -- migration 0029: set when the recipient accepts/declines
```

Donor data is health PII and matching needs a queryable registry — it cannot stay in `AsyncStorage`.
The public surface is the `blood.donor_directory` security-definer view (consented, display-safe
columns only); own rows are RLS-scoped. The request board is public but `contact`/`address` (and the
internal `created_by` id) are stripped for anon. `blood.expire_requests()` is scheduled (pg_cron,
daily) to prune expired requests.
Donor directory is uncached; the request board is cached 60 s
(`faazio:v1:blood:requests:{bloodGroup};{city}`), and a request post or moderation removal purges
the whole `faazio:v1:blood:requests:` namespace by prefix so filtered boards drop immediately. A
post also enqueues `BLOOD_REQUEST_NEW` in `notifications.outbox`.
**District broadcast (0157):** a request is now a district-wide broadcast, not a donor hand-pick.
`POST /blood-requests` accepts `districtCode`; the gateway resolves it against
`admins.district_master` and derives `city`/`state` server-side (client text is never trusted), or
returns 400 `unknown district`. The fan-out targets every `checkout.users` row with that
`district_code` — no consent, availability or blood-group filter (the board and its call button are
what narrow it, not who the requester picked) — through `Notifier.EnqueueManyInbox` in one capped
bulk insert (`maxEnqueueMany`). That variant keeps the in-app promise for tokenless users: a
recipient with a `push` token is left `PENDING` for the drain, one without is written `SENT` with
`sent_at` stamped, so nothing undrainable enters the shared FIFO (`Pending()` joins
`notifications.push_tokens`). The payload stays PII-free — `kind` plus the random `requestId` for
deep-linking. Legacy clients that post only a `city` still create a city-only row and fall back to
the consented-donor match (`blood.requests.district_code IS NULL`). The board's `GET /blood-requests`
deliberately has no active/expired filter: expired requests stay listed and callable. `POST
/blood-requests` still requires a district or a city (3+ chars) and is capped per user per UTC day
(`cache.BloodPostRate`).
**Author stamp (0061):** `POST /blood-requests` writes the caller's `checkout.users.user_id` into
`blood.requests.created_by` from the bearer token (the client payload carries `{districtCode,
bloodGroup, patientName, contact}` and never an author id);
`DELETE /users/me` deletes the author's rows (their `contact`/`address`/identity PII) — interests on
them cascade. Seed rows are hospital-posted so they keep `created_by = ''`.
**Request identity (0121):** `patient_name` and `contact_person` join `contact` as PII stripped from
the public/anon board projection (and from the 60 s cache, which only ever holds the redacted view).
They default to `''` so pre-0121 rows and older clients stay valid; the server trims them, bounds
them at 80 chars, and canonicalises `contact` to `+91XXXXXXXXXX` via a local `normalizePhone`
(deliberately not shared with `delivery.NormalizePhone` — the contexts must not depend on each
other). `contact_person` is what makes a post actionable: a donor now knows who to ask for.
**Alert ordering (0121):** `push_tokens_user_kind_updated_idx` backs the recipient query's
`order by t.updated_at desc, d.user_id`, so the capped fan-out picks the most-recently-refreshed
device tokens deterministically instead of an arbitrary planner-ordered slice.
**Un-interest (no schema change):** the `blood.interests` primary key `(request_id, donor_user_id, kind)`
already keys a single mark, so an un-tap is a plain `DELETE` (`DELETE /blood-requests/{id}/interest`,
idempotent) — no new table, column, or index. It touches no cache: the public `blood.requests`
projection carries no interest data.
**Decision (0019):** the donor dashboard stays on the redacted `blood.requests` projection and computes
distance client-side rather than adding display columns (`image_url`/`distance_km`/`demographics`) —
no PII widening. `purposeDescription`/`demographics` remain out of the public board by design.

**Match lifecycle (0029):** a targeted match was insert-only (`pending`). Migration `0029` adds
`responded_at` and splits the `match_requests` RLS policy from one `own_rows` (which restricted every
write to the requester) into `match_select` (either party), `match_insert` (requester only) and
`match_respond` (recipient only) — so a donor can accept/decline their own incoming request without
being able to mutate the requester. The gateway reads the recipient set via
`GET /donor-match-requests/incoming` (`donor_user_id = caller`) and writes the transition via
`PUT /donor-match-requests/{id}/status` (`accepted`|`declined`, recipient-scoped, pending-only); an
accepted/declined transition enqueues a PII-free `MATCH_ACCEPTED`/`MATCH_DECLINED` notification to the
requester. Contact disclosure on acceptance is **not** part of this — sharing stays reveal-gated future work.

### 12.7 Dinner/table bookings — **removed**

The `bookings` schema (migrations `0011` + `0020`), `internal/bookings`, the mobile seat-reservation
flow and the web booking pages were removed. There is no booking table, route, cache key or
`GatewayClient` method in production. Do not recreate the schema from older docs; the order lifecycle now
owns seller accept/reject (see §12.28).

### 12.8 Hardening — triggers, purge sweep, hot-path indexes, schema grants (migration `0014`)

```sql
CREATE SCHEMA util;
CREATE FUNCTION util.touch_updated_at() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog AS $$ begin new.updated_at := now(); return new; end; $$;
-- attached (BEFORE UPDATE … FOR EACH ROW) to: directory.stores, inventory.stock, inventory.carts,
-- inventory.pickup_points, accounts.profile, reviews.vendor_reviews, pharma.prescriptions,
-- blood.donors, rewards.balances.

CREATE FUNCTION checkout.purge_idempotency_keys(max_age interval DEFAULT '7 days') RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$ … $$;
-- pg_cron: 'faazio-purge-idempotency-keys' daily (the Valkey NX lock lives 300 s; the DB row is a
-- 7-day replay record).

CREATE INDEX vendor_reviews_vendor_created_idx ON reviews.vendor_reviews (vendor_id, created_at DESC);
CREATE INDEX prescriptions_user_status_idx    ON pharma.prescriptions (user_id, status);
```

Cross-cutting integrity: one generic `updated_at` trigger (the catalog-specific one still fires
`pg_notify`), a bounded idempotency table, the two hot ordering indexes, and schema `USAGE` grants to
`anon`/`authenticated` so RLS — not a missing grant — is the only gate (Supabase-only). All idempotent
and re-runnable; `FOREACH`/`format` keep the trigger attach DRY. This closes the 0007–0014 series.

### 12.9 Partner control plane — Portal workflows get an origin (migration `0015`)

```sql
CREATE SCHEMA sellers; CREATE SCHEMA promo; CREATE SCHEMA ads; CREATE SCHEMA payments;
CREATE SCHEMA admins; CREATE SCHEMA support;

CREATE TYPE seller_status   AS ENUM ('PENDING_REVIEW','ACTIVE','SUSPENDED','REJECTED');
CREATE TYPE kyc_doc_type    AS ENUM ('GSTIN','PAN','BANK_PROOF','SHOP_LICENSE');
CREATE TYPE product_status  AS ENUM ('DRAFT','PENDING_REVIEW','ACTIVE','REJECTED','DELISTED');
CREATE TYPE campaign_status AS ENUM ('DRAFT','SCHEDULED','LIVE','ENDED');
CREATE TYPE campaign_scope  AS ENUM ('GLOBAL','STATE');
CREATE TYPE optin_status    AS ENUM ('PENDING','APPROVED','REJECTED');
CREATE TYPE ad_placement    AS ENUM ('HOME_TOP','SPONSORED_SHOWCASE','SECTOR_RAIL');
CREATE TYPE ad_status       AS ENUM ('REQUESTED','APPROVED','REJECTED','LIVE');
CREATE TYPE payout_status   AS ENUM ('SCHEDULED','PAID','ON_HOLD');
CREATE TYPE ticket_status   AS ENUM ('OPEN','IN_PROGRESS','RESOLVED','CLOSED');
CREATE TYPE return_status   AS ENUM ('REQUESTED','APPROVED','REJECTED','COMPLETED');

-- Order lifecycle: one enum both apps read (Option A). Mobile 'Processing' maps to NEW/PACKED.
ALTER TYPE order_status ADD VALUE IF NOT EXISTS 'NEW';
ALTER TYPE order_status ADD VALUE IF NOT EXISTS 'PACKED';
ALTER TYPE order_status ADD VALUE IF NOT EXISTS 'RETURNED';

-- Seller scoping on the existing catalog/directory tables.
ALTER TABLE directory.stores  ADD COLUMN seller_id TEXT, ADD COLUMN state_code CHAR(2);
ALTER TABLE directory.stores  ALTER COLUMN rating TYPE REAL USING rating::real;  -- 0005 missed it
ALTER TABLE catalog.products  ADD COLUMN seller_id TEXT, ADD COLUMN status product_status NOT NULL DEFAULT 'DRAFT';

CREATE TABLE sellers.sellers (              -- seller_id TEXT PK, category app_brand, rating REAL,
  … gstin, pan, address, phone /*PII*/, state_code CHAR(2), status seller_status,
  created_at/updated_at TIMESTAMPTZ
);
CREATE TABLE sellers.kyc_documents (kyc_id PK, seller_id FK, doc_type kyc_doc_type,
  file_key TEXT /* Storage object key — never a URL */, verified BOOL, uploaded_at);
CREATE TABLE sellers.bank_accounts (bank_account_id PK, seller_id FK,
  account_number_masked TEXT /* masked tail only */, ifsc, beneficiary_name);

CREATE TABLE promo.sector_caps        (cap_id PK, sector app_brand, state_code CHAR(2),
  max_discount SMALLINT CHECK 0–90, updated_at);
CREATE TABLE promo.festival_campaigns (campaign_id PK, name, scope campaign_scope, state_code,
  sector app_brand /* 0123; NULL = every vertical */,
  starts_at/ends_at TIMESTAMPTZ CHECK ends_at>starts_at, status campaign_status, created_by);
CREATE TABLE promo.festival_optins    (optin_id PK, campaign_id FK, seller_id FK, product_id,
  discount SMALLINT 0–90, status optin_status, UNIQUE(campaign_id,product_id));
CREATE TABLE promo.coupons            (coupon_id PK, code UNIQUE, title, scope, state_code, sector,
  value_percent SMALLINT 0–90, max_discount_paisa INT8, min_order_paisa INT8, free_delivery BOOL,
  valid_till TIMESTAMPTZ, active BOOL);  -- title/min_order/free_delivery added in 0021

CREATE TABLE ads.sponsored_slots (slot_id PK, seller_id FK, product_id, placement ad_placement,
  state_code, status ad_status, impressions/clicks INT4, orders_attributed INT8, requested_at);
-- 0027 adds the hero creative surface (poster + deep-link target + schedule): see §12.17.

CREATE TABLE payments.settlement_ledger (entry_id PK, seller_id FK, cycle TEXT /* YYYY-MM */,
  order_value_paisa INT8, commission_paisa INT8, tcs_paisa INT8, net_paisa INT8);  -- service_role only
-- legacy read view: has no writer since the manual-payout switch (0077) — `payouts.Ledger` and the
-- admin board compute rows live from delivered `checkout.orders` (per-store fee + gross-share TCS/TDS).
CREATE TABLE payments.payouts (payout_id PK, seller_id FK, cycle, amount_paisa INT8,
  status payout_status, scheduled_for TIMESTAMPTZ);

CREATE TABLE admins.state_admins (admin_id PK, name, email/phone /*PII*/, state_code CHAR(2),
  active BOOL, created_at/last_active_at);
  -- 0036: UNIQUE on lower(email) only. Phone is a soft warning (shared/SME lines allowed):
  -- the draft unique phone index is explicitly dropped; a non-unique digits-only lookup remains.
CREATE TABLE admins.audit_logs (log_id PK, actor_id, actor_role TEXT CHECK seller/state/super,
  action, entity, entity_id, before/after JSONB CHECK ≤8192, created_at);
  -- 0037: rolling 7-day retention — admins.purge_audit_logs() + a gateway worker
  -- (00:00 IST nightly) remove rows older than 7 days for all roles (§12.20).

CREATE TABLE support.tickets (ticket_id PK, user_id FK NULL, seller_id FK NULL, subject, body ≤2000,
  status ticket_status, created_at/updated_at);
CREATE TABLE checkout.returns (return_id PK, order_id FK, user_id FK, seller_id,
  reason ≤2000, status return_status, created_at/updated_at);
```

The Portal previously wrote 45 routes to `localStorage` only. This migration is the additive origin
they converge on — **no rewrite of `0001`–`0014`**, so the mobile app keeps running. It inherits the
lean dtype policy (§2/§12): every new money column is INT8 paisa, ratings REAL, percents/qty SMALLINT,
ids TEXT slugs, timestamps TIMESTAMPTZ, statuses native ENUMs, free JSONB guarded ≤ 8 KB. Real money
(`payments.settlement_ledger`, `payments.payouts`) is **service_role-only** — there are no RLS
update/delete policies, so rows are append-by-convention (mirrors `rewards.ledger`) and commission/TCS
can never be client-computed. `util.touch_updated_at()` (0014) is attached to the new mutable tables.
Schema `USAGE` + RLS are granted under the Supabase-only guard; app roles travel in custom JWT claims
(`app_role`, `seller_id`, `state_code`) read via `auth.jwt()` — the gateway (service_role) remains the
real enforcer. Adds `order_status` values `NEW`/`PACKED`/`RETURNED` (Option A) so the Portal and mobile
share one lifecycle; `directory.stores.rating` is narrowed to REAL (0005 narrowed only products).
Idempotent and re-runnable.

`admins.district_admins.state_code` (and every other `state_code char(2)` column) has **no FK/CHECK yet** —
the gateway is authoritative: `internal/platform/geo` is the district master and `POST /district-admins`
validates the district against it (plus the FK to `admins.district_master`, `0046`/`0048`). The creator is
**district-mandatory** (`0065`): a missing/unknown district is rejected with 400 `unknown_district` and
`state_code` is derived from the district — state-only scope is retired. `internal/admins/states.go` keeps
the 36 ISO 3166-2:IN state allowlist (no aliases — CT/OR/TG/UT/DH, never CG/OD/TS/UK/DN) for state-scoped
reads. `0035` is intentionally unused; `0046` introduced `admins.district_master`
(42 TN/PY districts) and `0048` renamed `state_admins` → `district_admins` (district_code is the
authoritative scope).

### 12.10 Store live flag (migration `0016`)

`0015` added seller scoping to `directory.stores` and its comment assumed a live flag already existed on
the table — it did not, so the Portal `Store.isLive` field and the directory moderation flow had nothing
to read or flip. `0016` supplies it additively (never rewrites `0001`–`0015`):

```sql
ALTER TABLE directory.stores ADD COLUMN IF NOT EXISTS is_live BOOLEAN NOT NULL DEFAULT true;
DROP INDEX IF EXISTS directory.stores_state_live_idx;   -- 0015's (state_code) only
CREATE INDEX IF NOT EXISTS stores_state_live_idx ON directory.stores (state_code, is_live);
```

The composite index keeps the public list (`WHERE app = ? AND is_live`) state-aligned (it still serves
`state_code`-only lookups). Stores remain public anon-readable; writes are `service_role` (the gateway is
the only write path), so no new RLS policy is needed. Idempotent and re-runnable.

### 12.11 Partner completion — customers, menus, rewards rates, ticket scope (migration `0017`)

`0015`/`0016` gave the Portal a durable origin but left four control-plane surfaces with no row to
read: customer monitoring, food-menu editing, admin-tunable rewards rates, and a state-scoped support
queue. `0017` supplies them additively (never rewrites `0001`–`0016`), reusing the §0.1 lean dtypes.

```sql
-- W17: customer projection for the state/super customers page. The base checkout.users table keeps
-- its own-rows RLS untouched; at 0017 this exposed counts only (no phone/address/email).
CREATE VIEW checkout.users_admin AS
  SELECT u.user_id, u.name, u.state_code, u.created_at,
         count(o.order_id)::int4               AS orders_count,
         coalesce(sum(o.total_paisa),0)::int8  AS spend_paisa,
         max(o.placed_at)                      AS last_order_at
    FROM checkout.users u
    LEFT JOIN checkout.orders o ON o.user_id = u.user_id
   GROUP BY u.user_id, u.name, u.state_code, u.created_at;

-- `0110` later appends u.phone to this projection (see §12.40).

-- W18: seller-scoped menu editing (mirrors catalog.products.seller_id/status from 0015).
ALTER TABLE directory.menus ADD COLUMN IF NOT EXISTS seller_id TEXT;
ALTER TABLE directory.menus ADD COLUMN IF NOT EXISTS status    product_status NOT NULL DEFAULT 'DRAFT';

-- W19: admin-tunable rewards rates replace the static constants; server remains the sole ledger writer.
CREATE TABLE rewards.rates (
  rate_id              text PRIMARY KEY DEFAULT 'default',
  coin_earn_rate       smallint NOT NULL CHECK (coin_earn_rate       BETWEEN 1 AND 10000),  -- ₹ spent per coin
  coin_redeem_rate     smallint NOT NULL CHECK (coin_redeem_rate     BETWEEN 1 AND 10000),  -- coins per ₹1
  streak_target_days   smallint NOT NULL CHECK (streak_target_days   BETWEEN 1 AND 60),
  discount_card_percent smallint NOT NULL CHECK (discount_card_percent BETWEEN 0 AND 90),
  card_validity_days   smallint NOT NULL CHECK (card_validity_days   BETWEEN 1 AND 90),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- W20: state-scoped support queue (nullable = unassigned/global).
ALTER TABLE support.tickets ADD COLUMN IF NOT EXISTS state_code CHAR(2);
CREATE INDEX IF NOT EXISTS tickets_state_status_idx ON support.tickets (state_code, status);
```

The customers view is a projection, not a table: `checkout.users` own-rows RLS is unchanged and the
gateway reads the view as `service_role`. `directory.menus` gains the same seller/status model as
`catalog.products`, so menu writes are seller-scoped and state-moddable. `rewards.rates` is a single
admin-editable row (deleted-to-default is a no-op because the gateway falls back to the `config.ts`
constants when absent); `rewards.ledger` stays append-only — the rate row changes the *earn* factor,
never a past entry, and the server remains the only writer of balances/ledger. `support.tickets`
gains a nullable `state_code` so the state queue filters without breaking customer-created tickets.
`util.touch_updated_at()` is attached to `rewards.rates`. Idempotent and re-runnable.

### 12.12 Pharma quote → READY reveal → notify + notification outbox (migration `0018`)

The partner quote workflow (seller prices an Rx, flips it READY, the customer is told) and every other
"tell the customer" event had no home. `0018` supplies them additively (never rewrites `0001`–`0017`),
reusing the §0.1 lean dtypes.

```sql
-- W24: quote lifecycle. QUOTED / READY extend the frozen enum.
ALTER TYPE prescription_status ADD VALUE IF NOT EXISTS 'QUOTED';
ALTER TYPE prescription_status ADD VALUE IF NOT EXISTS 'READY';

CREATE TABLE pharma.quote_items (
  id              text PRIMARY KEY,                              -- 'qi-*'
  prescription_id text NOT NULL REFERENCES pharma.prescriptions (id) ON DELETE CASCADE,
  name            text NOT NULL,
  qty             smallint NOT NULL DEFAULT 1 CHECK (qty BETWEEN 1 AND 99),
  mrp_paisa       int8 NOT NULL DEFAULT 0 CHECK (mrp_paisa >= 0),
  price_paisa     int8 NOT NULL DEFAULT 0 CHECK (price_paisa >= 0),
  discount_paisa  int8 NOT NULL DEFAULT 0 CHECK (discount_paisa >= 0),
  created_at/updated_at timestamptz
);

-- Denormalized quote total + the audited PII reveal gate. address_id ties the reveal to the
-- delivery address the customer chose at request time.
ALTER TABLE pharma.prescriptions ADD COLUMN IF NOT EXISTS quoted_total_paisa INT8 NOT NULL DEFAULT 0;
ALTER TABLE pharma.prescriptions ADD COLUMN IF NOT EXISTS revealed_at  TIMESTAMPTZ;
ALTER TABLE pharma.prescriptions ADD COLUMN IF NOT EXISTS revealed_by  TEXT;
ALTER TABLE pharma.prescriptions ADD COLUMN IF NOT EXISTS address_id   TEXT;

-- 0086: accept a quoted Rx by materialising a real checkout order. `rx_id` marks the order and is
-- the idempotency key (partial unique index); `order_id` equals the Rx id (`RX-*`) so the existing
-- payment rail (COD/UPI) applies unchanged. `GET /orders` excludes rx_id rows so the Rx is listed
-- once, from `GET /prescriptions`.
ALTER TABLE checkout.orders ADD COLUMN IF NOT EXISTS rx_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS checkout_orders_rx_id_key ON checkout.orders (rx_id) WHERE rx_id IS NOT NULL;

CREATE TABLE pharma.status_history (                              -- append-only per Rx
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  prescription_id text NOT NULL REFERENCES pharma.prescriptions (id) ON DELETE CASCADE,
  from_status prescription_status, to_status prescription_status NOT NULL,
  actor_id TEXT NOT NULL, actor_role TEXT NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);

-- W24: durable, transactional "tell the customer" record + device push-token registry.
CREATE SCHEMA notifications;
CREATE TABLE notifications.outbox (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES checkout.users (user_id) ON DELETE CASCADE,
  kind text NOT NULL, title text NOT NULL, body text NOT NULL,
  data jsonb CHECK (data IS NULL OR pg_column_size(data) <= 2048),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT','FAILED')),
  created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz
);
-- 0058 adds the retry budget: attempts + next_attempt_at (capped exponential backoff, terminal after
-- 6 attempts) + updated_at. Drainable = PENDING or FAILED with next_attempt_at <= now().
ALTER TABLE notifications.outbox ADD COLUMN attempts INT NOT NULL DEFAULT 0;
ALTER TABLE notifications.outbox ADD COLUMN next_attempt_at timestamptz;
ALTER TABLE notifications.outbox ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX notifications_outbox_retry_idx ON notifications.outbox (status, next_attempt_at)
  WHERE status IN ('PENDING','FAILED');
-- 0085 adds the in-app read marker: read_at is stamped when the customer opens a notification
-- (POST /notifications/{id}/read) or clears the badge (POST /notifications/read-all). The unread
-- badge counts rows where read_at IS NULL.
ALTER TABLE notifications.outbox ADD COLUMN read_at timestamptz;
CREATE INDEX notifications_outbox_unread_idx ON notifications.outbox (user_id, created_at DESC)
  WHERE read_at IS NULL;
CREATE TABLE notifications.push_tokens (
  user_id text PRIMARY KEY, token text NOT NULL, platform text, updated_at timestamptz
);
-- 0105: a PushKit VoIP token is a second credential beside the FCM token (an iOS device needs both
-- at once — alerts over FCM, the CallKit ring over APNs `apns-push-type: voip`). `token_kind`
-- splits them and the primary key moves to (user_id, token_kind); the drain prefers the voip token
-- for an `incoming_call` row only when an APNs transport is configured, and only a token that can
-- carry the row's kind keeps it retryable (a dead push token with a surviving voip token makes an
-- alert row terminal, never a PENDING row no drain can select).
ALTER TABLE notifications.push_tokens ADD COLUMN token_kind text NOT NULL DEFAULT 'push';
ALTER TABLE notifications.push_tokens ADD CONSTRAINT push_tokens_token_kind_check
  CHECK (token_kind IN ('push','voip'));
ALTER TABLE notifications.push_tokens DROP CONSTRAINT push_tokens_pkey;
ALTER TABLE notifications.push_tokens ADD CONSTRAINT push_tokens_pkey PRIMARY KEY (user_id, token_kind);
CREATE INDEX push_tokens_token_idx ON notifications.push_tokens (token);

-- 0244: the seller Android/iOS WebView shell registers its native FCM token through the portal
-- proxy tagged `android_shell` (or `ios_shell`), so the platform check accepts both shell labels
-- alongside the browser/web token platforms.
ALTER TABLE notifications.push_tokens DROP CONSTRAINT IF EXISTS push_tokens_platform_check;
ALTER TABLE notifications.push_tokens ADD CONSTRAINT push_tokens_platform_check
  CHECK (platform IN ('ios','android','web','android_shell','ios_shell'));

-- W24b: admin moderation is a HIDDEN flag (never a hard DELETE; vendor_summary is trigger-owned).
ALTER TABLE reviews.vendor_reviews ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT false;
```

Money stays INT8 paisa (whole rupees on the wire, `/100` at the repo boundary). The seller projection
(`GET /seller/prescriptions`) is **name-only until READY/FULFILLED** — `checkout.users.phone` and the
address are surfaced by the query's `CASE` only in those states; the projection also returns
`revealed_at`/`revealed_by` + the append-only `status_history` so the portal audit trail is populated
(the `revealed_by` actor is never the customer phone/address). The reveal is recorded in
`revealed_at`/`revealed_by` + `status_history` + `admins.audit_logs` (RX_READY). `POST
/seller/prescriptions/{id}/quotes` replaces the quote lines, recomputes `quoted_total_paisa`, advances
`RECEIVED/QUOTED → QUOTED` and appends history. `PUT /prescriptions/{id}/status READY` requires ≥1
quote line, sets the reveal and enqueues `notifications.outbox` (`RX_READY`). The outbox carries no PII
beyond `user_id`; `push_tokens.token` is a device credential and is never logged. A user holds at
most one token per kind (`0105`): `push` (FCM) for alerts and background pushes, `voip` (PushKit) for
an `incoming_call` APNs push. The drain only selects the `voip` token when the gateway has APNs
credentials — otherwise it would hand a PushKit token to FCM, which can never accept it. A device
token belongs to one portal login at a time: registering it deletes any prior owner's row (shared
phones), and `DELETE /notifications/register` removes it on sign-out. FAILED delivery is **retryable** (the
drain worker's `MarkFailed` schedules `next_attempt_at` with capped exponential backoff 1s→2s→4s→…
≤1h; terminal after 6 attempts, `0058`) — a transient webhook 5xx no longer drops the row, and
legacy `FAILED` rows were backfilled one retry window. New tables are
deny-all to `anon`/`authenticated` (gateway-only); `pharma.prescriptions`' own-rows RLS is untouched.
`util.touch_updated_at()` is attached to `pharma.quote_items`. Idempotent and re-runnable.

### 12.13 Public promo/ads reads (migration `0021`)

The app-facing promotional surfaces had no anon-readable contract (`0015` exposed coupons/slots only
through role-gated control-plane routes). `0021` is additive and idempotent:

```sql
-- Display fields the public coupon projection needs (NOT NULL defaults keep it re-runnable).
ALTER TABLE promo.coupons ADD COLUMN IF NOT EXISTS title           TEXT    NOT NULL DEFAULT '';
ALTER TABLE promo.coupons ADD COLUMN IF NOT EXISTS min_order_paisa INT8    NOT NULL DEFAULT 0 CHECK (min_order_paisa >= 0);
ALTER TABLE promo.coupons ADD COLUMN IF NOT EXISTS free_delivery   BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS coupons_public_idx ON promo.coupons (active, valid_till) WHERE active;
```

Reads: `GET /coupons?app=&state=` (anon; `active AND valid_till > now()`, sector/state match or
global; money whole rupees; cached `promo:coupons:public:{app}:{state}` 600 s), `GET
/promo/active-discounts?ids=` (anon; best live `festival_optins` discount per product — campaign
`LIVE` and in `[starts_at, ends_at)`, opt-in `APPROVED`, clamped by the effective `sector_caps` row;
cached `promo:active:{productId}` 300 s, invalidated on opt-in/campaign status change) and `GET
/ads/live?slot=` (anon; `status = 'LIVE'`; cached `ads:live:{placement}` 600 s). No new table, no RLS
change — the public projections are non-PII business data, computed by the gateway from existing rows.

**Seed:** the coupon fixture (`data/cart/coupons.ts`) now seeds `promo.coupons`, not the legacy
`checkout.coupons` (0001) — no repo reads the latter, so the app's `GET /coupons` rail is populated on
a fresh deploy. Rows are `scope='GLOBAL'`, `sector`/`state_code` null (visible to every app),
`valid_till='2027-12-31'`, `active=true`. The seed generator is the single writer
(`server/supabase/seed/generate.mjs`) and `docker-compose.yml` mounts `0021` so local stacks match.

### 12.14 Pharma Rx privacy + seller queue index (migration `0023`)

Additive hardening for the seller Rx deep-link and quote integrity. No new table; the customer name is
never duplicated (the seller projection joins `checkout.users.name`), so no `customer_name` column is
added. Idempotent and re-runnable:

```sql
-- Seller queue / deep-link lookup: one seller's prescriptions by status, newest first.
CREATE INDEX IF NOT EXISTS prescriptions_vendor_status_idx
  ON pharma.prescriptions (vendor_id, status, created_at DESC);

-- Quote integrity mirrored at the DB edge (NOT VALID: pre-existing rows untouched, enforced on write).
ALTER TABLE pharma.quote_items
  ADD CONSTRAINT quote_items_price_le_mrp CHECK (mrp_paisa = 0 OR price_paisa <= mrp_paisa) NOT VALID;
ALTER TABLE pharma.quote_items
  ADD CONSTRAINT quote_items_discount_le_price CHECK (discount_paisa <= price_paisa) NOT VALID;
```

Reads/writes: `GET /seller/prescriptions/{id}` (single Rx, same name-only-until-READY projection as the
list; cross-seller id → 404), `GET /venues/{id}` (single venue, PII-redacted for anon, cached
`directory:venue:{id}` 24 h), `GET /orders/tracking/{id}` (owner-scoped lightweight order status), admin
`POST /notifications/drain` (one-shot outbox drain; 503 without a push provider). The gateway handler
also rejects `price > mrp` (when an MRP is authored) and makes a repeated `READY` a no-op (no duplicate
`status_history` row, no duplicate `RX_READY` notification). No RLS change — `pharma.prescriptions`
keeps its owner read-only policy, and every seller/admin write is gateway `service_role`.

### 12.15 Mart vendor-inventory read (migration `0024`)

The buyer vendor drill-in (`GET /stores/{id}/products`) filters `catalog.products` by
`store_id = $1 AND status = 'ACTIVE'`. The pre-existing `products_store_idx` (0001) and
`products_status_idx` (0015) do not cover the joint filter, so add a composite index. The seeded
catalog rows were inserted before `status` existed and defaulted to `DRAFT`; backfill them (scoped to
sellerless demo rows so a real seller's DRAFT/PENDING_REVIEW is never promoted) — otherwise the
ACTIVE-only endpoint returns empty on a fresh seed. `generate.mjs` now writes `status = 'ACTIVE'` for
every seed row. Additive and idempotent:

```sql
CREATE INDEX IF NOT EXISTS products_store_status_idx ON catalog.products (store_id, status);

UPDATE catalog.products SET status = 'ACTIVE'
 WHERE status = 'DRAFT' AND seller_id IS NULL;
```

Reads: `GET /stores/{id}/products` (anonymous, keyset-paginated by `(rating DESC, id ASC)`, only
`ACTIVE` rows, PII-free product projection). The first page is cached `catalog:store-products:{storeId}`
300 s (caching doc §5) and purged on `PRODUCT_EDIT` / status change. No new table — the Mart hero
banners and Daily Essentials rail are SDUI-owned (`admins.sdui_layout_versions` Home document,
sections `martHero`/`martEssentials`, §8.1 / `docs/architecture/data-layer-sdui.md`); `mf-*` ghost ids
were retired for real `gr-*` catalog ids.

### 12.16 Media registry — R2 bytes, SQL identity (migration `0025`)

Enterprise rule: **bytes in object storage, identity in SQL**. Every image write pipeline before `0025`
was broken or bypassed the gateway — the portal uploaded to Supabase Storage and the gateway never
linked the key (orphaned upload), store/menu images were free-text URLs, and seed rows hotlinked
unsplash. `0025` adds one identity row per image (`media` schema) whose bytes live in **Cloudflare R2**;
the gateway (`internal/media` + `internal/platform/r2`) is the only minter/signer, and binary never
proxies through it (clients PUT/GET directly with presigned URLs).

```sql
CREATE SCHEMA media;
CREATE TYPE asset_kind   AS ENUM ('PUBLIC', 'PRIVATE');
CREATE TYPE asset_status AS ENUM ('DRAFT', 'ACTIVE', 'REJECTED');

CREATE TABLE media.assets (
  id         text PRIMARY KEY,          -- 'img_*' minted by the gateway
  owner_type text NOT NULL DEFAULT '',   -- PRODUCT|STORE|MENU|BRAND|BANNER|AVATAR|PRESCRIPTION|KYC|''
  owner_id   text NOT NULL DEFAULT '',
  kind       asset_kind NOT NULL,        -- PUBLIC → faazio-public; PRIVATE → faazio-private
  bucket     text NOT NULL,
  r2_key     text NOT NULL,              -- immutable content-addressed key
  mime       text NOT NULL DEFAULT '',
  bytes      int8 NOT NULL DEFAULT 0,
  width      int4, height int4,
  hash       text,                       -- sha256 hex; NULL when the client cannot compute it
  status     asset_status NOT NULL DEFAULT 'DRAFT',
  created_by text NOT NULL DEFAULT '',   -- app user / seller slug
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
```

Indexes: `UNIQUE(r2_key)` + `UNIQUE(hash)` (sha256 de-dup), `(owner_type, owner_id)`,
`(status, created_at DESC)`. A `pg_notify('media_updated', {id,status,r2_key,kind})` trigger (plus the
`0014` `util.touch_updated_at`) drives cache/CDN purge on confirm/status/delete.

Owner link columns (nullable → backfill; `image_url`/`cover_image`/`image` stay as the offline/legacy
fallback): `catalog.products.image_key`+`image_asset_id`, `directory.stores.cover_image_key`+
`cover_image_asset_id`, `directory.menus.image_key`+`image_asset_id`.

RLS (Supabase only): anon/authenticated may `SELECT` **ACTIVE PUBLIC** rows and a creator may read
their own row (incl. PRIVATE); **writes are service_role only** (no insert/update policy).

Endpoints (`internal/media`): `POST /media/upload-url` (auth; validate `image/{jpeg,png,webp}` ≤ 8 MiB,
mint DRAFT + deterministic key, return 300 s presigned PUT), `POST /media/confirm` (auth; DRAFT→ACTIVE +
owner link + cache purge), `GET /media/resolve?ids=` (anon batch of ACTIVE PUBLIC → public URLs, Valkey
24 h), public `GET /assets/*` (stable no-CDN path → 302 presigned GET on the public bucket; unused when
`R2_CDN_BASE` is set), `GET /media/private/{id}` (creator/admin; 300 s presigned GET), `PUT /media/{id}/status` +
`DELETE /media/{id}` (admin moderation/GC), `POST /media/gc` (admin; one synchronous GC pass — 503 when
R2 unset). Key minting: with a hash → `media/{hash:2}/{hash}.{ext}` (content-addressed, cache-forever);
without → `media/{yyyy}/{mm}/{img_id}.{ext}`.

Config: `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_PUBLIC_BUCKET` /
`R2_PRIVATE_BUCKET` / `R2_CDN_BASE` (optional custom domain, `img.faazio.com`) / `PUBLIC_BASE_URL`
(the gateway's own origin, used for `/assets/{key}` when no CDN domain). Owning contexts link a confirmed
asset via `imageKey` or `imageAssetId` — `PUT /seller/products/{id}` (catalog), `POST`/`PUT /seller/menus/…`
(directory), `PUT /seller/stores/{id}/cover` (directory) — resolving ownership through the
`contracts.MediaReader` interface (never a sibling import). Read selects (`productSelect`/
`productListSelect`, `storeSelect`/`storeListSelect`, `SellerMenus`, `Menu`) coalesce
`nullif(image_key,'')` and decorate to the configured media base (`${R2_CDN_BASE}/{key}`, or
`${PUBLIC_BASE_URL}/assets/{key}` when no CDN), so `image`/`coverImage`/menu `image` are always
displayable (legacy text URL is the fallback; with neither base set the key is ignored and the legacy
URL is used). The seller console projection (`scanSellerProduct`/`scanSellerProducts`) does the same
for `imageUrl` when the stored `image_url` is empty, while `imageKey` stays the raw key so the edit
form can send it back on update. Rx images prefer the R2 private bucket,
falling back to Supabase Storage when R2 is unset (`internal/pharma/storage.go`). Cache:
`media:asset:{id}` 24 h (caching doc §5/§8).

**Seed / backfill (Phase 7).** `server/supabase/seed/lib/{databuild,r2,mediaplan,constants}.mjs` share
one @data compile (`databuild`), the Node SigV4 presigner (`r2`, mirrors `internal/platform/r2`), the
content-addressed key/id derivation + SQL emitters (`mediaplan`), and the key prefix/MIME allowlist
(`constants`). `backfill_r2.mjs` downloads the **288 distinct** product/store/menu image URLs (541
references), sha256s them → `media/{hash:2}/{hash}.jpg` + `img_<16hex>`, PUTs to `faazio-public` via a
presigned URL, and writes `media_manifest.json` + `backfill_media.sql` (idempotent `media.assets`
insert + owner links). `generate.mjs` then reads `media_manifest.json` (when present) to emit the
`media.assets` rows + `image_key`/`*_asset_id` columns in `0001_seed.sql` — absent manifest, every key
stays null and the legacy unsplash URL remains the fallback. Runbook:
`docs/RUNBOOKS/DATA_FIXTURES.md` → "R2 image backfill".

**GC + purge (Phase 8, migration `0026`).** Two workers (built in `cmd/server`, both disabled when
R2/Cloudflare are unset):

- **GC sweeper** (`internal/media/sweeper.go`) — reclaims orphaned uploads: every DRAFT older than the
  24 h draft TTL gets its R2 object deleted (`r2.DeleteObject`, presigned DELETE) then its row dropped.
  Runs every 6 h; the admin `POST /media/gc` runs one synchronous pass (`contracts.Sweeper`). Scans via
  the `0025` `media_assets_status_idx (status, created_at desc)`.
- **CDN purge worker** (`internal/media/purger.go`) — `LISTEN media_updated` on a dedicated connection
  and purges the affected CDN URL. `0025` emits on insert/update; `0026` adds a DELETE trigger
  (`media.notify_asset_delete`) carrying the OLD `r2_key` so a removed/reclaimed asset stops serving
  from the edge. The purge is a Cloudflare `purge_cache` call (`internal/platform/cloudflare`), enabled
  by `CF_ZONE_ID` + `CF_API_TOKEN` (≤30 files/request; best-effort — a disabled purger just lets the
  Cache Rule expire). This is why content-addressed keys can still be invalidated on moderation/delete.

### 12.17 Seller hero campaigns — self-serve poster creative + deep-link target (migrations `0027`–`0028`)

`ads.sponsored_slots` (`0015`) can only promote a product on a rail: no poster, no deep-link target, no
placement/schedule. `0027` adds the second creative surface — a seller-owned **hero campaign** — without
touching the rail table. One row = one (campaign, placement), so a single publish on several placements
is measured independently (`campaign_id` groups them).

`0028` moves this surface **self-serve**: a verified seller publishing their OWN item on a fitting
placement goes straight to `LIVE` (no admin approval queue — the gateway machine-checks ownership,
placement fit, creative bounds, per-seller cap and daily rate). `REJECTED` now means *taken down for
abuse* (admin only); `REQUESTED`/`APPROVED` are deprecated (kept for old rows, never minted again).

```sql
-- new ad_placement values (additive): HOME_HERO, MART_HERO, PHARMA_HERO, FOOD_HERO, CATEGORY_TOP, STORE_TOP
CREATE TYPE ad_creative_type AS ENUM ('RAIL', 'HERO');
CREATE TYPE ad_target_type   AS ENUM ('PRODUCT', 'DISH', 'STORE', 'VENUE');

CREATE TABLE ads.campaigns (
  placement_id      text PRIMARY KEY,              -- 'ad-cmp-*' minted by the gateway
  campaign_id       text NOT NULL,                 -- groups the placements of one seller publish
  seller_id         text NOT NULL REFERENCES sellers.sellers(seller_id) ON DELETE CASCADE,
  creative_type     ad_creative_type NOT NULL DEFAULT 'HERO',
  placement         ad_placement NOT NULL,         -- MART_HERO | CATEGORY_TOP | STORE_TOP | …
  target_type       ad_target_type NOT NULL,
  target_id         text NOT NULL CHECK (char_length(target_id) BETWEEN 1 AND 64),
  target_app        app_brand NOT NULL,
  category          text CHECK (category IS NULL OR char_length(category) <= 64), -- CATEGORY_TOP scope
  store_id          text CHECK (store_id IS NULL OR char_length(store_id) <= 64), -- STORE_TOP scope
  title             text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 40),
  subtitle          text NOT NULL DEFAULT '' CHECK (char_length(subtitle) <= 60),
  image_url         text NOT NULL DEFAULT '' CHECK (char_length(image_url) <= 512), -- resolved URL (SDUI-banner rule)
  cta               text NOT NULL DEFAULT '' CHECK (char_length(cta) <= 24),
  state_code        char(2),
  starts_at/ends_at timestamptz CHECK (ends_at > starts_at),
  status            ad_status NOT NULL DEFAULT 'LIVE',  -- 0028: instant publish
  reports           int4 NOT NULL DEFAULT 0,            -- 0028: user "Report ad" taps (no PII)
  takedown_reason   text CHECK (takedown_reason IS NULL OR char_length(takedown_reason) <= 280),
  impressions/clicks INT4, orders_attributed INT8,
  requested_at/updated_at timestamptz,
  CHECK (ends_at <= starts_at + interval '90 days')     -- 0028: campaign_window_max (NOT VALID)
);
```

Indexes: `(placement, status, ends_at)`, `(seller_id)`, `(campaign_id)` (all `0027`); `0028` adds the
cap lookup `(seller_id, placement) WHERE status='LIVE'` and the anon read
`(status, placement, target_app, category, store_id, ends_at, requested_at DESC)`. The creative is a
bounded, already-resolved public URL mirroring the SDUI banner leaf (`SduiBanner.image_url`) — the
portal uploads to R2 and stores the resolved CDN URL, so the app renders it as-is (no `image_key`
round-trip). The target must be an item the seller owns (handler-enforced against
`catalog.products`/`directory.menus`/`directory.stores`), so a hero can never
deep-link another seller's product. RLS: a seller reads their own rows; admins read by scope (mirrors
`0015`). Endpoints: caching doc §5, `mvp-backend.md` §3 and `monolith-breakdown.md` §1 (`ads` row).

**`0135` — per-shop storefront playlist (additive) — RETIRED by `0152`.** `ad_status` gains `DRAFT`
(saved in the seller console, never served by `GET /ads/hero`) and `ads.campaigns` gains
`sort_order INT NOT NULL DEFAULT 0` (lower plays first). A shop's `STORE_TOP` rows formed an explicit
ordered carousel: `GET /ads/hero` returned LIVE rows `ORDER BY sort_order ASC, requested_at DESC`,
capped at 8 LIVE rows per (seller, store) rather than the 3-per-placement global cap.
`POST /ads/campaigns` accepted `status` (`DRAFT`/`LIVE`) + `sortOrder`; `PUT /ads/campaigns/{id}` edited
a creative/target and paused/played it (placement + seller immutable, a seller cannot restore an admin
`REJECTED` row); `DELETE /ads/campaigns/{id}` removed an own row; `POST /ads/campaigns/reorder` wrote
the ordered `ids`. Every mutation purged the `faazio:v1:ads:hero:` namespace. Index:
`campaigns_storefront_playlist_idx (store_id, placement, status, sort_order, requested_at DESC)`.

`0152` retires the whole surface: `CATEGORY_TOP` and `STORE_TOP` are removed from the gateway
allow-list, the seller wizard, the customer app and `ads.placements` (`is_active = false`), and
`POST /ads/campaigns/reorder` (+ `Repo.ReorderStorefront`,
`Repo.CountLiveBySellerStorePlacement`, `maxStorefrontPlaylist`) is deleted. See §12.14a "Dead columns".

**`0153` — banners move to SDUI; the ad-server banner pipeline is out of service (data only).**
One authority for every customer banner: the SDUI control plane (`admins.sdui_layout_versions`,
schema 1.2, `HERO_PROMO_BANNER`). Four PAN_INDIA `home`-screen layouts are seeded (`home`, `mart`,
`food` v2 under the canonical `hero_food` widget id, `pharma`), carrying forward the copy, posters and
deep links that were live in `ads.campaigns`. Then:

```sql
update ads.campaigns set status = 'REJECTED'
 where status = 'LIVE' and placement in ('HOME_HERO','MART_HERO','FOOD_HERO','PHARMA_HERO');
update ads.placements set is_active = false
 where placement in ('HOME_HERO','MART_HERO','FOOD_HERO','PHARMA_HERO');
```

Gateway routes removed with the pipeline: `GET /ads/hero`, `POST /ads/campaigns`,
`PUT|DELETE /ads/campaigns/{id}`, `PUT /ads/campaigns/{id}/status`, `POST /ads/campaigns/{id}/report`.
Cache keys removed: `faazio:v1:ads:hero:*` (+ `AdsHero`, `AdsHeroPrefix`, `TTLAdsHero`), `AdsReport`,
`AdsPublishRate`. **Kept and still seller-bought:** `ads.sponsored_slots`, `GET /ads/live`,
`POST /ads/slots`, `POST /ads/events`, `faazio:v1:ads:live:*`, `AdsSeen`/`TTLAdSeen`.
Nothing is dropped — see §12.14a.

### 12.17a Self-serve ads engine — prepaid wallet + CPC-only billing (`0160`)

The three seller-buyable rails (`HOME_TOP`, `SPONSORED_SHOWCASE`, `SECTOR_RAIL`) are now a paid,
closable loop. Views/impressions are free (analytics + CTR); money moves only on a unique valid
click. The app's `slot_id` contract is preserved on the served item, so last-click attribution and
the shared `SponsoredRail` need no shape change.

```sql
CREATE TYPE ad_order_status      AS ENUM ('ACTIVE','PAUSED','EXHAUSTED','ENDED');
CREATE TYPE ad_wallet_entry_kind AS ENUM ('TOPUP','CLICK','REFUND','ADJUSTMENT');

CREATE TABLE ads.wallets (                -- one prepaid wallet per seller
  seller_id text PRIMARY KEY REFERENCES sellers.sellers ON DELETE CASCADE,
  balance_paisa int8 NOT NULL DEFAULT 0 CHECK (balance_paisa >= 0),
  lifetime_topup_paisa int8 NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE ads.wallet_ledger (          -- append-only money trail (+ top-up, - click)
  entry_id text PRIMARY KEY, seller_id text NOT NULL, kind ad_wallet_entry_kind NOT NULL,
  amount_paisa int8 NOT NULL, balance_after_paisa int8 NOT NULL,
  order_id text, click_id text, note text NOT NULL DEFAULT '', created_at timestamptz);

CREATE TABLE ads.rate_card (              -- Super-Admin editable; sector null = fallback
  rate_id text PRIMARY KEY, placement ad_placement NOT NULL, sector app_brand,
  cpc_paisa int4 NOT NULL CHECK (cpc_paisa > 0),
  min_topup_paisa int8 NOT NULL DEFAULT 20000, is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now());
-- unique (placement, sector) WHERE sector IS NOT NULL; unique (placement) WHERE sector IS NULL

CREATE TABLE ads.ad_orders (              -- one campaign = one budget cap
  order_id text PRIMARY KEY, seller_id text NOT NULL,
  budget_paisa int8 NOT NULL CHECK (budget_paisa > 0),
  spent_paisa int8 NOT NULL DEFAULT 0, status ad_order_status NOT NULL DEFAULT 'ACTIVE',
  district_codes text[] NOT NULL DEFAULT '{}',  -- 0165: shopper districts served; '{}' = all
  created_at/updated_at timestamptz);

CREATE TABLE ads.ad_order_items (         -- the served unit; slot_id is the app's contract
  slot_id text PRIMARY KEY, order_id text NOT NULL REFERENCES ads.ad_orders ON DELETE CASCADE,
  seller_id text NOT NULL, product_id text NOT NULL, placement ad_placement NOT NULL,
  state_code char(2), store_id text,
  cpc_paisa int4 NOT NULL,                -- rate locked at launch
  views int4 NOT NULL DEFAULT 0, clicks int4 NOT NULL DEFAULT 0,
  orders_attributed int8 NOT NULL DEFAULT 0, revenue_paisa int8 NOT NULL DEFAULT 0,
  created_at/updated_at timestamptz,
  UNIQUE (order_id, product_id, placement));

CREATE TABLE ads.ad_views (               -- free, 1 per subject/slot/IST-day
  view_id bigserial PRIMARY KEY,
  subject_key text NOT NULL,              -- 'u:<user>' or 'd:<device>'
  slot_id text NOT NULL REFERENCES ads.ad_order_items ON DELETE CASCADE,
  placement ad_placement NOT NULL, ist_date date NOT NULL, created_at timestamptz,
  UNIQUE (subject_key, slot_id, ist_date));

CREATE TABLE ads.ad_clicks (              -- billable, 1 per subject/order/product/IST-day
  click_id text PRIMARY KEY, subject_key text NOT NULL,
  slot_id text NOT NULL, order_id text NOT NULL, product_id text NOT NULL,
  ist_date date NOT NULL, cost_paisa int4 NOT NULL DEFAULT 0, billed boolean NOT NULL DEFAULT false,
  created_at timestamptz,
  UNIQUE (subject_key, order_id, product_id, ist_date));
```

Serving rule (`GET /ads/live?slot=…&district=…`, migration `0165`): an item is returned only when
its `ad_orders.status = 'ACTIVE'`, `wallets.balance_paisa >= ad_order_items.cpc_paisa`,
`spent_paisa + cpc_paisa <= budget_paisa`, `directory.stores.is_live`, and `inventory.stock` is
available / non-expired / `in_stock_qty > 0`. District targeting: a campaign with
`cardinality(district_codes) = 0` serves everywhere; a targeted campaign serves only when the
shopper's `district` equals one of its codes (so an unknown location sees untargeted ads only).
A seller may target only their own `sellers.sellers.district_code` (`403` otherwise).
A click transaction locks the wallet row, inserts the deduped `ad_clicks` row, debits the wallet,
writes the ledger entry and bumps item/order counters — or records the click unbilled when the
campaign/wallet is exhausted. Seeded rates: MART ₹2/click, FOOD & PHARMA ₹4/click, minimum top-up
₹200. The documented QA seller `sel-tiruchi-01` receives a ₹1,000 seed credit and the existing LIVE
demo rails are copied into a legacy campaign, so the three rails stay populated after migration.

### 12.14a Dead columns — retained after a retired feature (`0152`)

Deliberately **not dropped**, because Postgres cannot remove an enum value and a `DROP COLUMN` would
destroy historical rows with no audit trail. Nothing writes them any more, and since `0153` nothing
reads them either: the whole `ads.campaigns` banner pipeline is out of service.

| Column / type value | Table | Was | Status |
|---|---|---|---|
| `ad_placement` value `CATEGORY_TOP` | enum type | category drill-in banner scope | **DEAD** — no writer, no surface, `ads.placements.is_active = false` |
| `ad_placement` value `STORE_TOP` | enum type | shop / medical-shop / restaurant header banner scope | **DEAD** — same |
| `ad_placement` values `HOME_HERO` / `MART_HERO` / `FOOD_HERO` / `PHARMA_HERO` | enum type | the four seller-bought banner placements | **DEAD since `0153`** — the placements exist but `is_active = false`, so the seller wizard cannot offer them; banners are SDUI widgets |
| `ads.campaigns.category` | `ads.campaigns` | `CATEGORY_TOP` scope (taxonomy `tabId`) | **DEAD** — rows keep their value; nothing filters on it |
| `ads.campaigns.store_id` | `ads.campaigns` | `STORE_TOP` scope (owning shop) | **DEAD** as an ad scope; historical rows keep their value |
| `ads.campaigns.sort_order` | `ads.campaigns` | `STORE_TOP` play order (`0135`) | **DEAD** — `0152` deleted the only writer (`POST /ads/campaigns/reorder`) |
| `ads.campaigns.target_type = 'VENUE'` | enum value | a `STORE_TOP` header on a dining venue | **DEAD** — created only from the storefront playlist |
| `ads.campaigns` (whole table) | — | seller self-serve banner creatives | **OUT OF SERVICE since `0153`** — every LIVE row is `REJECTED`, no route inserts, `GET /ads/hero` is gone. Rows retained for audit |

Indexes left in place for readability of old rows: `campaigns_storefront_playlist_idx`. They cost
write time proportional to new inserts, and after `0153` there are none.

If this ever needs a real cleanup, the safe order is: (1) archive the retired rows to a cold table,
(2) `DROP` the index, (3) swap the enum type with a rebuilt `ad_placement` (new type → cast → rename),
(4) `DROP COLUMN category, store_id, sort_order`. Do not do step 3 while any client build still sends
those values.

### 12.18 Portal auth — gateway-native credentials + rotating refresh (migrations `0032` + `0033` + `0034` + `0038`; invite state `0131`)

The Partner Portal sign-in is gateway-native: `0032` adds the durable credential + session store,
`0033` widens the issued roles to `SELLER` and the scoped admin with a scope (the state-wide role went
in `0210`), and `0034` clears the
forced-rotation flag on seeded `SUPER_ADMIN` rows (superadmins are never confined). No GoTrue/Firebase-Web
dependency, because the gateway already owns the role gate and the audit trail.

```sql
CREATE TABLE admins.portal_users (
  user_id             text PRIMARY KEY,            -- stable slug, e.g. 'pu-super-1'
  email               text NOT NULL,               -- PII; unique on lower(email)
  display_name        text NOT NULL DEFAULT '',
  password_hash       text NOT NULL,               -- Argon2id PHC (pepper applied upstream)
  password_view       text,                        -- 0181: AES-256-GCM sealed copy of the current password (superadmin View; refreshed on every password set/change/reset)
  role                text NOT NULL DEFAULT 'SUPER_ADMIN'
                        CHECK (role IN ('SUPER_ADMIN','DISTRICT_ADMIN','SELLER')),   -- 0210
  seller_id           text REFERENCES sellers.sellers(seller_id) ON DELETE CASCADE, -- 0033, SELLER only
  state_code          text CHECK (state_code IS NULL OR state_code ~ '^[A-Z]{2}$'),  -- derived parent state
  active              boolean NOT NULL DEFAULT true,
  must_change         boolean NOT NULL DEFAULT true,   -- forced rotation; not applied to SUPER_ADMIN (0034)
  failed_attempts     int4 NOT NULL DEFAULT 0,
  locked_until        timestamptz,                 -- durable 5-failure → 15 min lockout
  last_login_at       timestamptz,
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  created_at/updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,                 -- 0128 soft delete: non-null = trashed
  delete_reason       text NOT NULL DEFAULT '',    -- 0128 why it was deleted (≤500 bytes)
  district_code       text,                        -- 0048 DISTRICT_ADMIN district claim
  invite_status       text NOT NULL DEFAULT 'active',  -- 0131: pending | active | expired
  invite_token_hash   text,                        -- 0131: sha256 of the one-time invite token
  invite_expires_at   timestamptz,                 -- 0131: 7-day invite TTL
  -- 0179 delegation: role baseline ∪ this grant; expiry, limits and parent linkage for sub-admins.
  capabilities        text[] NOT NULL DEFAULT '{}',  -- extra capabilities granted to a delegated role
  scope_districts     text[] NOT NULL DEFAULT '{}',  -- SUPER_ZONAL_ADMIN: at least one district (scope check)
  grant_version       int4 NOT NULL DEFAULT 1 CHECK (grant_version > 0),  -- bumped on every grant change
  grant_expires_at    timestamptz,                 -- expired grant denies at request time (row kept)
  grant_limits        jsonb NOT NULL DEFAULT '{}',  -- maxSubAdmins, maxPayoutAmount (paisa)
  parent_user_id      text REFERENCES admins.portal_users(user_id) ON DELETE SET NULL,  -- creator
  delegation_flags    jsonb NOT NULL DEFAULT '{}',
  granted_by          text,
  granted_at          timestamptz,
  CONSTRAINT portal_users_scope_check CHECK (
    (role = 'SUPER_ADMIN' AND seller_id IS NULL AND state_code IS NULL) OR
    (role = 'SELLER'      AND seller_id IS NOT NULL AND state_code IS NULL) OR
    (role = 'DISTRICT_ADMIN' AND seller_id IS NULL AND district_code IS NOT NULL)
  )
);
CREATE UNIQUE INDEX portal_users_email_lower_live_uniq ON admins.portal_users (lower(email))
  WHERE deleted_at IS NULL;                        -- 0128: live rows only
CREATE UNIQUE INDEX portal_users_invite_token_uniq  -- 0131: one live invite per hash
  ON admins.portal_users (invite_token_hash) WHERE invite_token_hash IS NOT NULL;

CREATE TABLE admins.portal_sessions (
  token_hash            text PRIMARY KEY,          -- sha256(raw refresh token), hex
  session_id            text NOT NULL,             -- refresh family id (many rows per family)
  user_id               text NOT NULL REFERENCES admins.portal_users(user_id) ON DELETE CASCADE,
  expires_at            timestamptz NOT NULL,      -- sliding idle expiry (last rotation + 30 d)
  used_at               timestamptz,               -- set once on rotation; a replay inside grace is idempotent
  revoked_at            timestamptz,
  ip_hash               text NOT NULL DEFAULT '',  -- sha256(client ip) prefix; no raw IP
  absolute_expires_at   timestamptz NOT NULL DEFAULT (now() + interval '180 days'), -- 0038 hard cap (never extended)
  last_seen_at          timestamptz,               -- 0038 latest rotation/activity
  reuse_grace_until     timestamptz,               -- 0038 replay window (30 s): inside = grace, after = theft
  ua_hash               text NOT NULL DEFAULT '',  -- 0038 sha256(User-Agent) prefix; no raw UA
  rotated_to_hash       text,                      -- 0038 child token this row rotated to (grace-chain)
  device_label          text NOT NULL DEFAULT '',  -- 0183 coarse "Chrome · Windows" / "Faazio app · Android"; no raw UA
  created_at            timestamptz NOT NULL DEFAULT now()
);
```

Indexes: `(lower(email))` unique **over live rows only** (`WHERE deleted_at IS NULL`, 0128 — a trashed
row's email is free to re-issue), `(active)`, `(seller_id) WHERE seller_id IS NOT NULL`,
`(state_code) WHERE state_code IS NOT NULL`, `(deleted_at) WHERE deleted_at IS NOT NULL` (0128 trash),
`portal_sessions(session_id)`, `portal_sessions(user_id)`,
`portal_sessions(expires_at)`, `portal_sessions(absolute_expires_at)` (0038), `portal_sessions(rotated_to_hash)
WHERE rotated_to_hash IS NOT NULL` (0038), `portal_sessions(user_id, last_seen_at DESC) WHERE revoked_at IS
NULL` (0183 — the superadmin signed-in-devices read).
RLS is enabled and `anon`/`authenticated` are revoked: the gateway (service_role) is the only writer and
direct Supabase clients never see credential/session rows. **No seed INSERT ships** — the two accounts
are provisioned manually with `tools/hash-password` (runbook `PORTAL_AUTH.md`); seller and district-admin
logins are issued at runtime by `POST /admin/portal-users` (superadmin only) and can be disabled,
password-reset or soft-deleted per `PUT /admin/portal-users/{id}`, `PUT /admin/portal-users/{id}/password`
and `DELETE /admin/portal-users/{id}` (+ `POST /admin/portal-users/{id}/restore`).
`must_change` confines only scoped roles: a new/reset `SELLER`/`DISTRICT_ADMIN` defaults to a forced first
rotation (the request may set `forceChange:false`), while `SUPER_ADMIN` is never forced — its password
is active immediately, and `0034_portal_superadmin_no_force.sql` repairs any seeded superadmin row.

**Soft delete (`0128`):** `deleted_at`/`delete_reason` put a credential in the trash. Every auth lookup,
admin list and identity gate filters `deleted_at IS NULL`, so a trashed login cannot authenticate or
block a re-issued email. It is restorable for 7 days (`CredentialTrashWindow`, matching the catalogue
product trash, 0089); after that `admins.purge_deleted_portal_users()` — run hourly by the gateway
`portal.Purger` and on every credential list — removes the row (sessions cascade, a seller sub-user's
`portal_user_id` is set null).

Session lifecycle (`0038` adds the GCP-style lifetimes): access = HS256 JWT (`iss=faazio-portal`, `aud=portal`,
`app_role`, optional `seller_id`/`state_code`, `must_change`, 15 min, `jti`); refresh = opaque `faazio_pr_*`
(32 random bytes, SHA-256 at rest, **30-day sliding idle**, **365-day absolute cap** set at login and never
extended, **30-second reuse grace**). The verifier requires `seller_id` for a seller token and a 2-letter
`district_code` (or legacy `state_code`) for a district-admin token, and rejects any other role. Each rotation consumes the presented row
atomically (`used_at`, `reuse_grace_until=now()+30s`, `rotated_to_hash=<child>` in one `UPDATE ... WHERE
used_at IS NULL AND revoked_at IS NULL AND expires_at > now() AND absolute_expires_at > now()`) and inserts a
child under the same family + absolute cap. A replay *inside* the grace window is an idempotent rotation
(`PORTAL_REFRESH_GRACE`, `X-Refresh-Reused`), a replay *after* it revokes the family (`invalid_refresh_reuse`),
an absolute-cap hit revokes the family (`session_expired_absolute`), and an idle lapse revokes **only that
row** (`session_expired_idle`) so one lapsed device never logs the others out. Logout denylists the access
`jti` in Valkey (≤15 min) and revokes the family; password change rotates
the hash, clears `must_change`, revokes every session and denylists the current token. An admin reset
sets `must_change` to the effective `forceChange` (default false for `SUPER_ADMIN`, true otherwise),
also clearing the lockout and revoking every session. Cache keys/TTLs:
caching doc §5, endpoints + ownership: `monolith-breakdown.md` §1 (`portal auth` row).

### 12.19 Admin roster identity guard — duplicates become impossible (migration `0036`)

**Authority:** `monolith-breakdown.md` §1 (`admins` row), `web-portal.md` (the `/admin/super/district-admins`
unified creation), `PORTAL_AUTH.md` §3.

Why: `0015` shipped the admin roster with **no** uniqueness constraint, so two roster rows could
share `Admin@x.com` / `ADMIN@x.com`, and portal login + roster were two disconnected inserts
(`POST /admin/portal-users` after `POST /district-admins`) that could diverge (orphan roster / orphan
login). This migration makes duplicate emails durable-impossible and backs the `POST /district-admins`
collision gate. **Identity policy (superadmin decision, 2026-10):** email is the ONE-PERSON-ONE-ROLE
key and is hard-blocked everywhere; **phone is a SOFT warning** — a shared line can legitimately cover
several people (team/SME phones), so a shared phone never blocks creation, only surfaces as a `201
warnings[]` notice.

```sql
-- Roster email uniqueness (case-insensitive) — the missing guard. A->B API checks race; this is
-- the for-sure rule: two rows can never share an email again.
CREATE UNIQUE INDEX IF NOT EXISTS district_admins_email_lower_uniq
  ON admins.district_admins (lower(email));

-- Roster phone lookup — NOT unique (shared phones are allowed by policy). Digits-only equality so
-- '+91 90000 00000' / '919000000000' / '09000000000' are the same person; the soft shared-phone
-- warning uses this index to find pre-existing rows fast (incl. legacy formatted ones). The older
-- draft's UNIQUE index is dropped (idempotent) so creation can never hard-block on phone.
DROP INDEX IF EXISTS admins.state_admins_phone_digits_uniq;
CREATE INDEX IF NOT EXISTS district_admins_phone_digits_idx
  ON admins.district_admins (regexp_replace(phone, '\D', '', 'g'));

-- Seller phone digit lookup (soft warning: a district-admin phone already owned by a seller).
CREATE INDEX IF NOT EXISTS sellers_phone_digits_idx
  ON sellers.sellers (regexp_replace(phone, '\D', '', 'g'))
  WHERE phone IS NOT NULL AND phone <> '';
```

New confirms:
- `admins.portal_users` has `portal_users_email_lower_live_uniq` (`lower(email)` over live rows,
  `0128`, replacing the `0032` full index) — the **cross-role gate**: a `DISTRICT_ADMIN`/`SELLER` email
  can never shadow a `SUPER_ADMIN` email. A trashed row does not block the address (it is re-issuable
  the moment the credential is deleted).
  `district_admins` roster rows do **not** FK to `portal_users` (a roster can be pre-provisioned
  without a login); the link is the shared `lower(email)`, joined at write time by
  `internal/admins` (Provisioner). An invite-created login is `invite_status='pending'` with a hashed
  one-time token and cannot sign in until `POST /district-admins/accept-invite` activates it (§12.46).
- `sellers.sellers` has **no email column** (`0015` table def), so the only SELLER collision axis is
  phone digits (`sellers_phone_digits_idx`) — and that is a warning, not a 409. A seller-belonging
  email is caught via `portal_users` (a SELLER credential row uses the same email table), hence
  `email_used_by_seller`.
- Phone storage: `admins.district_admins.phone` is normalized to the bare 10 digits going forward
  (backend `NormalisePhone`: strip non-digits, drop one leading `91`/`0`, require exactly 10); legacy
  rows keep their format and are matched by the digits expression. Duplicate phones across roster rows
  are expected and allowed.

### 12.20 Audit-log retention — rolling 7-day window (migration `0037`)

**Authority:** `monolith-breakdown.md` §1 (`admins` row), `caching-cloudflare-valkey.md` §8, `web-portal.md`
(audit-log copy note), `mvp-backend.md` §12 (entry 20), `RUNBOOKS/TROUBLESHOOTING.md`.

`0015` shipped `admins.audit_logs` as **append-only by convention** — no RLS UPDATE/DELETE policy, so
the portal promise "nothing here can be edited or deleted" held forever. This retention migration
converts the trail into a **rolling 7-day window** (`DELETE > 7d`, **all roles** — SELLER,
DISTRICT_ADMIN, SUPER_ADMIN; no archive): rows older than 7 days are deleted, so a mass un-OOP-able
forensics/log table is instead bounded. The portal stays read-only (no new RLS policy; no DELETE grant).

```sql
CREATE OR REPLACE FUNCTION admins.purge_audit_logs(max_age INTERVAL DEFAULT INTERVAL '7 days')
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
-- batched: delete in 2000-row ctid chunks so a first-run mass purge never takes one long lock
-- (media GC batch philosophy); returns the total deleted.
$$;
```

**Scheduler (superadmin decision, 2026-10): the gateway worker on Render, NOT pg_cron.** `main.go`
constructs `admins.NewPurger(...)` and runs `Purger.Run(ctx)`, which fires at **00:00 IST** every day
(IST = UTC+5:30, no DST — a fixed `time.FixedZone`; the `nextMidnightIST` math is unit-tested). The
migration deliberately does **not** `cron.schedule` so two schedulers can never double-fire; the
optional `18 30 * * *` (00:00 IST) pg_cron equivalent is documented in the migration header for a team
that wants an out-of-band scheduler. A missed midnight (Render free-tier sleep, deploys) just means the
next day's pass purges a slightly wider window in the same batched delete. Every pass records a
surviving `AUDIT_PURGE` row (`action='AUDIT_PURGE'`, `after={deleted, cutoff}`) so purges are visible
in-trail; the row is written after the cutoff and therefore survives the very purge it reports.

**Manual trigger:** SUPER_ADMIN-only `POST /audit-logs/purge` (gateway) runs one pass on demand with
the caller's JWT identity in the `AUDIT_PURGE` row — parity with `POST /media/gc` for staging/test.

**First-run mass delete warning:** if the table holds months of pre-0037 history, the first 00:00 IST
pass deletes it all (batched). Check before deploying:
`SELECT count(*) FROM admins.audit_logs WHERE created_at < now() - interval '7 days';`
Purged rows are unrecoverable — there is **no archive** (superadmin decision, 2026-10).

### 12.21 Seller onboarding + Razorpay Route split (migration `0039`) — **Route split REMOVED in `0077`**

**Authority:** `monolith-breakdown.md` §1 (`sellers` + `payouts` rows), `mobile-app.md`
("Sell with us"), `server-gateway-plan.md`, `web-portal.md` (seller review), `RUNBOOKS/RELEASE.md`,
`RUNBOOKS/TROUBLESHOOTING.md`. **`0077` REMOVED the Razorpay Route split** — no
`razorpay_linked_account_id`, no held `razorpay_transfer_id` transfers, no Route webhook or 15-min
`Releaser` worker; seller payouts are now the manual ledger in `internal/payouts` (see `12.31`), while
the seller-onboarding fields below remain.

`0039` is additive. Existing sellers keep working: `platform_fee_pct` defaults to `10` and
`otp_verified` defaults to `false` (legacy rows predate the OTP gate).

```sql
ALTER TABLE sellers.sellers
  ADD COLUMN platform_fee_pct SMALLINT NOT NULL DEFAULT 10 CHECK (platform_fee_pct BETWEEN 1 AND 100),
  ADD COLUMN razorpay_linked_account_id TEXT,
  ADD COLUMN contact_email TEXT NOT NULL DEFAULT '',
  ADD COLUMN fssai_number TEXT, ADD COLUMN fssai_cert_key TEXT, ADD COLUMN fssai_cert_asset_id TEXT,
  ADD COLUMN otp_verified BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN otp_verified_at TIMESTAMPTZ,
  ADD COLUMN rejection_reason TEXT,
  ADD COLUMN rejection_history JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE sellers.bank_accounts ADD COLUMN bank_name TEXT NOT NULL DEFAULT '';
ALTER TABLE sellers.kyc_documents ADD COLUMN asset_id TEXT;          -- media.assets id
ALTER TYPE kyc_doc_type ADD VALUE IF NOT EXISTS 'PASSBOOK';
ALTER TYPE kyc_doc_type ADD VALUE IF NOT EXISTS 'FSSAI';

CREATE TABLE sellers.kyc_verification_log (   -- append-only manual PAN/GSTIN/FSSAI/passbook checks
  log_id TEXT PRIMARY KEY, seller_id TEXT NOT NULL REFERENCES sellers.sellers ON DELETE CASCADE,
  doc_type kyc_doc_type NOT NULL, verified_by TEXT NOT NULL, verified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  notes TEXT NOT NULL DEFAULT '');

CREATE TABLE sellers.seller_request_history ( -- changed fields on a rejected resubmission
  history_id TEXT PRIMARY KEY, seller_id TEXT NOT NULL REFERENCES sellers.sellers ON DELETE CASCADE,
  field_name TEXT NOT NULL, old_value TEXT NOT NULL DEFAULT '', new_value TEXT NOT NULL DEFAULT '',
  changed_by TEXT NOT NULL, changed_at TIMESTAMPTZ NOT NULL DEFAULT now());

ALTER TABLE payments.payouts
  ADD COLUMN razorpay_transfer_id TEXT, ADD COLUMN release_after TIMESTAMPTZ, ADD COLUMN released_at TIMESTAMPTZ;

-- 0041: optional shop pin captured by the seller map picker (public business location).
ALTER TABLE sellers.sellers ADD COLUMN latitude FLOAT8, ADD COLUMN longitude FLOAT8;
```

**Rules**
- `platform_fee_pct` is server-validated (1–100; FOOD ≥ 5) on create, admin edit and resubmission.
  The platform fee is read from `directory.stores.platform_fee_pct` at payout time; the client never
  supplies it at payment time.
- `razorpay_linked_account_id` and the Route transfer columns (`razorpay_transfer_id`, `release_after`,
  `released_at`) added by `0039` were **dropped in `0077`** — no linked account is created at KYC, and
  `payments.payouts` records manual mark-paid amounts only.
- KYC bytes live in the private R2 bucket; `kyc_documents` stores the object key + `asset_id`, never a
  URL/bytes. `/media/private/{id}` mints a 300 s GET for the creator or an admin.
- `otp_verified` is **tri-state since `0158`** (nullable, no default): `true`/`false` record an actual
  verification outcome, `null` = not recorded. An app submission no longer stamps it — the gate is the
  OTP-signed token itself (`auth.OTPSigned`, `401 otp_unverified` when the bearer token's
  `phone_number` claim does not match `contact_phone`); the flag is never trusted on its own. The OTP
  runs on a disposable Firebase app so the shopper session is untouched.
- Rejection appends to `rejection_history`; `seller_request_history` records each changed field on
  resubmission. Both are deleted when an admin sets `ACTIVE` (clean state after approval).
- RLS: seller reads their own rows; district admin their district (legacy rows without a district
  and legacy state-scoped admins fall back to the parent state); super admin all. Writes stay
  `service_role` only (the gateway).
- No full bank account number is stored — Postgres keeps only `account_number_masked` (last four) +
  IFSC + beneficiary + bank name.

### 12.22 Razorpay Route reconciliation + reversal (migration `0040`) — **REMOVED in `0077`**

**Authority:** `server-gateway-plan.md`, `monolith-breakdown.md` §1 (payouts row),
`RUNBOOKS/RELEASE.md`, `RUNBOOKS/TROUBLESHOOTING.md`.

`0040` is additive and introduced only new terminal payout states; **`0077` REMOVED the Route
reconciliation**: the `POST /webhooks/razorpay/route` endpoint, `POST /payouts/holds` /
`/release` / `/reverse`, the `Releaser` worker, `RAZORPAY_ROUTE_*` env vars, and the Route transfer
columns all shipped out (the customer `POST /webhooks/razorpay/payments` rail, `0066`, is
**unchanged**). Payouts are manual-ledger mark-paid rows in `internal/payouts` (see `12.31`). The DDL
below is retained for history.

```sql
ALTER TYPE payout_status ADD VALUE IF NOT EXISTS 'FAILED';
ALTER TYPE payout_status ADD VALUE IF NOT EXISTS 'REVERSED';
ALTER TABLE payments.payouts ADD COLUMN reversed_at TIMESTAMPTZ;
CREATE UNIQUE INDEX payouts_transfer_uniq
  ON payments.payouts (razorpay_transfer_id) WHERE razorpay_transfer_id IS NOT NULL;
```

**Rules**
- `payments.payouts.status` lifecycle: `SCHEDULED`/`ON_HOLD` → `PAID` (release) · `FAILED`
  (`transfer.failed`) · `REVERSED` (refund/return). `released_at` / `reversed_at` stamp the terminal
  transition; `ON_HOLD` rows are the only ones the releaser sweeps.
- `POST /webhooks/razorpay/route` is public but every body must carry a valid
  `X-Razorpay-Signature` over the raw bytes using `RAZORPAY_ROUTE_WEBHOOK_SECRET` (fallback
  `RAZORPAY_WEBHOOK_SECRET`). It maps `transfer.released` → `PAID`, `transfer.failed` → `FAILED`,
  `transfer.reversed` → `REVERSED`; unknown events are acknowledged without touching money state.
  Replays are idempotent (no row moves when the status already matches).
- `POST /payouts/{id}/reverse` (SUPER_ADMIN) calls Razorpay `POST /transfers/{id}/reverse` first and
  only then marks the local row `REVERSED`; a Razorpay rejection leaves the row untouched (502).
- The webhook path keys on `razorpay_transfer_id`, now unique per payout. No payload, bank detail or
  secret is stored or logged.

### 12.23 `delivery.*` — Delivery Partner onboarding, dispatch + multi-stop execution (migrations `0042`, `0043`, `0045`, `0102`, `0104`)

**Authority:** `server-gateway-plan.md` (Delivery partner), `monolith-breakdown.md` §1 (delivery
row), `caching-cloudflare-valkey.md` (§4–§5 rider keys). Additive only; the customer/marketplace
tables are untouched.

| Table | Purpose |
|---|---|
| `delivery.delivery_boys` | Rider profile + KYC review state. `rider_id` PK; `user_id` links the checkout identity that receives the order-ping notification; `phone` is E.164; `email` is the rider contact address (registration + `PUT /delivery/me`, `0103`); `state_code` + `hub_zone` scope dispatch; `vehicle_type`; `max_capacity` is hard-capped by vehicle at intake (`BICYCLE=2`, `TWO_WHEELER=3`, `FOUR_WHEELER=4`); `status` (`APPLIED → PENDING_REVIEW → VERIFIED → ACTIVE`, plus `SUSPENDED`/`BLACKLISTED`/`REJECTED`); `is_available`, `current_load`, `rating`, `completed_orders`, `last_heartbeat_at`. `0102` adds today's shift aggregates: `shift_earnings_paisa` (credited on DROP → DELIVERED) and `shift_reset_at` (last IST day reset) |
| `delivery.delivery_documents` | One row per captured document (`AADHAAR`, `PAN`, `SELFIE`, `DL_FRONT/BACK`, `RC_FRONT/BACK`, `INSURANCE_FRONT/BACK`). Holds the private R2 `file_key` + optional `media.assets` id only — never a URL or bytes. `status` (`PENDING`/`VERIFIED`/`REJECTED`/`REUPLOAD_REQUESTED`), reviewer + reason |
| `delivery.delivery_bank_accounts` | Pending-review payout account. Stores the masked tail only (same rule as `sellers.bank_accounts`); the full number is never persisted |
| `delivery.delivery_orders` | Dispatch job (`ASSIGNED → ACCEPTED → ROUTE_COMPLETE`, or `REJECTED`/`CANCELLED`), store/customer-order ids, `route_sequence` JSONB, distance/ETA, `require_otp`, `expires_at` (45 s accept window). `0043` adds `dispatch_attempts` (max 5 offers) and `excluded_rider_ids` JSONB (riders who declined this job) for the fallback chain. Account deletion resets `route_sequence` to `[]` for a deleted user's rider orders (`0061`) so no retained route points at PII coords. `0194` adds the `RTO` status with `rto_at` / `rto_reason`: a cancellation after pickup cannot be `CANCELLED` because the rider still holds the goods, so the job moves to Return-to-Origin and closes at `POST /delivery/{orderId}/rto/returned` |
| `delivery.delivery_stops` | Ordered `PICKUP`/`DROP` stops with `PENDING/AT_PICKUP/PICKED_UP/AT_CUSTOMER/DELIVERED/FAILED`. `sequence` is unique per order; dispatch globally re-optimizes the rider's open stops across all accepted jobs (full VRP) and renumbers them, so the lowest sequence is the next actionable stop and each order's `route_sequence` lists its stop ids in that global order. The handover OTP is stored **hashed** (`customer_otp_hash`, SHA-256 of code + stop id) with `otp_expires_at`; plaintext never reaches Postgres. `0045` adds `otp_attempts` (locked after 5 guesses; reset when delivered). `0088` adds `pickup_verified_at`, stamped when the pickup is verified; the PICKUP stop cannot transition to `PICKED_UP` until it is non-null. `0194` replaces the stateless HMAC pickup QR with a 4-digit code the seller reads out: `pickup_otp_code` (seller-visible plaintext, so reopening the console shows the same digits), `pickup_otp_hash` (SHA-256 of code + stop id, compared by `POST /delivery/pickup/verify`), `pickup_otp_expires_at` (2 h TTL) and `pickup_otp_attempts` (locked after 5 wrong guesses, reset when a code is issued). The seller mints or re-reads the code at `GET /seller/orders/{orderID}/pickup-otp` (`/pickup-qr` is a deprecated alias) |
| `delivery.rider_heartbeats` | Optional low-frequency Postgres mirror. The authoritative live coordinate is Valkey `delivery:rider:{id}:location` (TTL 300 s) |
| `delivery.rider_shift_days` | `0102`. One completed worked-day roll-up per rider (`rider_id`, `shift_date` PK; `online_seconds`, `earnings_paisa`). Written lazily at the IST day rollover from the Valkey in-progress day (`GET /delivery/shift-summary`); aggregates only, no PII |
| `delivery.delivery_ratings` | Post-delivery 1–5 rating + comment, unique per order; the rider aggregate is recomputed in the same tx |
| `delivery.calls` | `0104`. Server-authoritative masked call sessions: `call_id` PK, `order_id`, `rider_id`, `initiated_by` (`RIDER`/`CUSTOMER`), `peer_role` (`CUSTOMER`/`DELIVERY_PARTNER`), `mode` (`VOIP`/`PSTN_BRIDGING`), `status` (`RINGING`/`ACTIVE`/`ENDED`/`REJECTED`/`FAILED`/`MISSED`/`BUSY`), 100ms `provider_room_id`, `provider_call_ref` (the PSTN provider's call id, written by `SetProviderCallRef` on a bridged call and read by `CallByProviderRef` from the status webhook — see §12.39), `virtual_number`, `ringing_ack_at`, `accepted_at`, `ended_at`, `end_reason`, timestamps. A partial unique index allows **one open call per rider**. Stores no phone number or provider secret |

**Security / RLS**
- Writes are `service_role` only (the gateway). Authenticated riders may read their own rows; a
  `DISTRICT_ADMIN` may read rows in its `district_code` (legacy rows: parent `state_code`); `SUPER_ADMIN` reads all. Nothing is anon-readable.
- PII (phone, address, emergency contact, customer phone) is auth-scoped and never cached in Valkey
  or exposed to anon feeds. KYC images stay in the private R2 bucket and render through
  `GET /media/private/{id}` presigned GETs. `delivery.calls` stores only masked roles, a 100ms room id
  or the platform virtual number — never either peer's phone number, and never a provider secret.
- Every rider mutation writes an audit row (`DELIVERY_BOY_APPLY`, `…_DOC_VERIFIED`, `…_VERIFY`,
  `…_REJECT`, `…_DOC_REUPLOAD_ADMIN`, `…_ACTIVATE`, `…_SUSPEND`, `…_BLACKLIST`, `…_ASSIGN`, `…_ACCEPT`,
  `…_REJECT_ORDER`, `…_REASSIGN`, `…_PICKUP`, `…_DELIVERED`).

**Payout engine:** the rider payout ledger was added in `0052` and extended in `0055` (see `12.25`
and `12.27`). `delivery_orders.payout_amount_paisa` stays a display projection; platform/seller
splitting, COD reconciliation, TDS and payout frequency remain out of scope.

### 12.24 District rollout + platform-fee change requests (migrations `0046`–`0050`)

**Authority:** `monolith-breakdown.md` §1 (`admins`, `sellers`, `portal auth`), `mobile-app.md`
("Sell with us", account console), `web-portal.md` (district console + fee review), `caching-cloudflare-valkey.md`
(no new cache keys). Production coverage is **Tamil Nadu (38) + Puducherry (4)** districts.

```sql
-- 0046: district master (the FK target; seeded, read-only to app roles)
CREATE TABLE admins.district_master (
  district_code TEXT PRIMARY KEY, name TEXT NOT NULL, state_code CHAR(2) NOT NULL);

-- 0047: seller district (required on new onboarding; nullable for legacy/backfilled rows)
ALTER TABLE sellers.sellers ADD COLUMN district_code TEXT REFERENCES admins.district_master(district_code);
CREATE INDEX sellers_district_idx ON sellers.sellers (district_code);

-- 0048: state admins -> district admins (rename + nullable backfill)
ALTER TABLE admins.state_admins RENAME TO district_admins;
ALTER TABLE admins.district_admins ADD COLUMN district_code TEXT REFERENCES admins.district_master(district_code);
-- scope CHECK: district_code IS NOT NULL OR state_code IS NOT NULL (tightened by 0210)
-- portal_users: add district_code, scope CHECK mirrors above
-- audit_logs actor_role CHECK widened to include DISTRICT_ADMIN

-- 0210: no state admin — role/actor_role vocabularies lose STATE_ADMIN, a DISTRICT_ADMIN row
-- requires district_code, and the `is_state_admin_for` predicates + their policies are dropped.

-- 0049: seller-initiated platform-fee change requests
CREATE TABLE sellers.seller_fee_change_requests (
  request_id TEXT PRIMARY KEY, seller_id TEXT NOT NULL REFERENCES sellers.sellers ON DELETE CASCADE,
  district_code TEXT, current_fee_pct SMALLINT NOT NULL, requested_fee_pct SMALLINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  admin_note TEXT NOT NULL DEFAULT '',
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by TEXT, reviewed_at TIMESTAMPTZ, review_reason TEXT NOT NULL DEFAULT '');
CREATE UNIQUE INDEX seller_fee_change_requests_one_pending
  ON sellers.seller_fee_change_requests (seller_id) WHERE status = 'PENDING';

-- 0212: seller-filed bank / COD / shop-detail change requests (Super Admin applies them), plus the
-- per-shop cash-on-delivery switch the COD_SETTINGS request writes.
ALTER TABLE directory.stores
  ADD COLUMN IF NOT EXISTS accepts_cod boolean NOT NULL DEFAULT true;
CREATE TABLE sellers.seller_detail_change_requests (
  request_id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL REFERENCES sellers.sellers (seller_id) ON DELETE CASCADE,
  store_id TEXT REFERENCES directory.stores (id) ON DELETE SET NULL,
  request_type TEXT NOT NULL CHECK (request_type IN ('BANK_ACCOUNT','COD_SETTINGS','SHOP_DETAILS')),
  current_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  requested_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  seller_note TEXT NOT NULL DEFAULT '' CHECK (char_length(seller_note) <= 500),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  reviewed_by TEXT, reviewed_at TIMESTAMPTZ, review_reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX seller_detail_change_requests_status_idx
  ON sellers.seller_detail_change_requests (status, created_at DESC);
CREATE INDEX seller_detail_change_requests_seller_idx
  ON sellers.seller_detail_change_requests (seller_id, created_at DESC);
-- One open request per field group: a repeated tap cannot queue two decisions for one account.
CREATE UNIQUE INDEX seller_detail_change_requests_one_pending_idx
  ON sellers.seller_detail_change_requests (seller_id, request_type) WHERE status = 'PENDING';
-- current_snapshot is captured by the gateway from the live row (bank account / store columns), never
-- sent by the seller; approving writes the payload and marks the row APPROVED in one transaction.

-- 0050: district-precise RLS for seller data (the 0048 helper compared state only)
CREATE FUNCTION sellers.is_admin_for(p_state char(2), p_district text) RETURNS boolean;
-- SUPER_ADMIN all; DISTRICT_ADMIN district claim match (a row/claim without a district is not
-- claimable — the state fallback was removed by 0210). seller/kyc/bank/opt-in/fee-request policies
-- repointed (the 0210 predicate closures are dropped).
```

**Read path:** `GET /geo/districts?state=` (`internal/districts`, any signed-in account) serves the
active `admins.district_master` rows (camelCase `{districtCode,name,stateCode,latitude,longitude}`) to
the seller-onboarding picker and the customer service-area gate. The DB is the read authority —
seeding a new state/district is data-only — while `internal/platform/geo` stays the in-process
validation mirror. `0133` adds the nullable district **centroid** (`latitude`/`longitude`, backfilled
from `scripts/district-seed.json` keyed on `google_place_id`): the customer gate uses the nearest
active district in the matched state as a fallback when a platform geocoder omits the revenue
district name. Uncached (`caching-cloudflare-valkey.md` §8).

`0065` seeds one active Tiruchirappalli (`TTC`) roster row (`adm-tiruchi-01`) so the district-admins
directory is non-empty on a fresh DB. It inserts the roster row only — no portal login or
password hash (`PORTAL_AUTH.md` §2) — and is idempotent (`on conflict do nothing`). The roster page is
no longer district-locked: it lists every district and creation requires a district (state-only scope
is retired; `state_code` is derived from the district). Per-vertical scope and the invite lifecycle are
`0130`/`0131` — see §12.46.

**Rules**

- **Wire role is `DISTRICT_ADMIN`.** `0210` removed the retired `STATE_ADMIN` spelling, its role and
  audit CHECK values, and the state-wide admin login: a district admin always names a district, its
  parent `state_code` is derived, and a row/claim without a district is not an admin of anything — the
  state fallbacks are gone from `auth.CanActForDistrict` / `auth.CanActForSellerDistrict`.
- `district_code` on sellers is **required on create** — `POST /sellers` returns `400 bad_request`
  (`district is required`) when it is missing, `400 unknown_district` when the code is not in
  `admins.district_master`, and `400 bad_request` when the district's parent state does not match
  `stateCode` (migration `0047`: new onboarding requires a district, and a district-less seller breaks
  district-scoped admin routing). It stays nullable **only** for legacy/backfilled rows;
  `POST /sellers/{id}/edit` keeps validate-when-present so a pre-rollout seller can still resubmit.
- The live per-vendor `platform_fee_pct` (`directory.stores`, `0069`) is immutable for sellers. A
  seller files a **request** against a specific vendor store (`store_id`, `0072`); a district admin
  (own district) or super admin approves it. Only `APPROVED` mutates
  `directory.stores.platform_fee_pct` for that store; one `PENDING` request per **store** is
  enforced by `seller_fee_requests_one_pending_per_store_idx`, and the seller can read only their
  own history. The seller's optional "why" is `seller_note` (`0106`, `text not null default ''`,
  ≤ 500 chars) — the seller's words, distinct from the reviewer's `review_reason`. Portal surface:
  `/seller/fee-history` (read-only; sellers no longer file requests).
- Cache keys/TTLs are unchanged (no district cache). RLS: district master is read-only to
  authenticated roles; seller rows, KYC/bank documents, verification history, festival opt-ins and
  fee requests are readable by the owning seller or an admin whose district matches (legacy rows with
  no district fall back to the parent state). Campaigns/coupons/ads remain state-level reads. All
  writes go through the gateway (`service_role`).

### 12.25 GST invoicing + seller tax + dynamic delivery fee + rider payouts (migrations `0051`–`0053`)

**Authority:** `monolith-breakdown.md` §1 (`checkout`, `tax` + `taxmath`, `settlement`, `delivery`),
`mobile-app.md` (tax-invoice card, partner Earnings), `web-portal.md` (GST master).
No new cache keys; invoices are immutable origin rows and are never edge-cached.

```sql
-- 0051: tax rate card + platform invoice settings
-- (tax.tax_rates was REPLACED in 0117/0118/0119 by the per-category GST link — see §12.43)
CREATE TABLE tax.platform_settings (    -- singleton row id = 1
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  platform_gst_pct SMALLINT NOT NULL DEFAULT 18,
  tcs_pct NUMERIC(5,2) NOT NULL DEFAULT 1.00,
  tds_pct NUMERIC(5,2) NOT NULL DEFAULT 0.10,
  delivery_fee_paisa BIGINT NOT NULL DEFAULT 5000);
CREATE TABLE tax.tax_invoices (
  invoice_id TEXT PRIMARY KEY, invoice_number TEXT NOT NULL UNIQUE, order_id TEXT NOT NULL UNIQUE,
  order_number TEXT NOT NULL DEFAULT '', customer_id TEXT NOT NULL,
  seller_id TEXT, seller_name TEXT, seller_gstin TEXT, tax_rate_pct SMALLINT NOT NULL,
  taxable_value_paisa BIGINT NOT NULL, product_tax_paisa BIGINT NOT NULL,
  platform_fee_paisa BIGINT NOT NULL, platform_gst_paisa BIGINT NOT NULL,
  delivery_fee_paisa BIGINT NOT NULL, tcs_paisa BIGINT NOT NULL, tds_paisa BIGINT NOT NULL,
  coupon_discount_paisa BIGINT NOT NULL DEFAULT 0, total_paisa BIGINT NOT NULL,
  seller_net_paisa BIGINT NOT NULL, pdf_key TEXT, generated_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- checkout.orders: invoice_id/taxable_value_paisa/product_tax_paisa/platform_fee_paisa/
-- platform_gst_paisa/delivery_fee_paisa/tcs_paisa/tds_paisa/total_charged_paisa
-- payments.settlement_ledger: tds_paisa, product_tax_paisa, platform_gst_paisa

-- 0053: dynamic (distance-based) customer delivery-fee rate card
CREATE TABLE tax.delivery_fee_settings (-- singleton row id = 1; gateway reads, SUPER_ADMIN edits
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  base_distance_km NUMERIC(6,2) NOT NULL DEFAULT 3.00,
  base_fee_paisa BIGINT NOT NULL DEFAULT 3500,
  per_extra_km_paisa BIGINT NOT NULL DEFAULT 700,
  updated_by TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT now());

-- 0154: superadmin customer bill card (menu markup %, per-mode "GST & other charges", rain surge,
-- festival offer). One page saves this row and the 0053 delivery distance card together.
CREATE TABLE tax.order_pricing_settings (-- singleton row id = 1; SUPER_ADMIN edits, gateway reads
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  menu_markup_pct NUMERIC(5,2) NOT NULL DEFAULT 3.00 CHECK (menu_markup_pct BETWEEN 0 AND 100),
  delivery_charge_pct NUMERIC(5,2) NOT NULL DEFAULT 7.00 CHECK (delivery_charge_pct BETWEEN 0 AND 100),
  pickup_charge_pct NUMERIC(5,2) NOT NULL DEFAULT 3.00 CHECK (pickup_charge_pct BETWEEN 0 AND 100),
  rain_surge_paisa BIGINT NOT NULL DEFAULT 0 CHECK (rain_surge_paisa >= 0),
  festival_discount_pct NUMERIC(5,2) NOT NULL DEFAULT 0.00 CHECK (festival_discount_pct BETWEEN 0 AND 100),
  updated_by TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- 0154 also rewrites tax.delivery_fee_settings to the owner's card (2 km / ₹25 / ₹8.50 per extra km),
-- but only while the row still carries the 0053 factory defaults (3 km / ₹35 / ₹7).
-- Access class: no client grants (service_role only). The app reads it via GET /tax/order-pricing;
-- the arithmetic that turns it into a bill is pricing.ComputeBill (internal/pricing/bill.go).

### 12.25b Central remote config — the "Central Digital Menu" (migration `0059`)

-- 0059: central remote config ("Central Digital Menu") — SUPER_ADMIN-edited key/value set the
-- mobile apps fetch on cold boot (GET /app-config) to override bake-time defaults, no store release
CREATE TABLE admins.app_config (
  key TEXT PRIMARY KEY CHECK (key ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  category TEXT NOT NULL CHECK (category IN ('brand','maps','region','feature','maintenance','limits')),
  value JSONB NOT NULL DEFAULT 'null'::jsonb CHECK (octet_length(value::text) <= 4096),
  is_public BOOLEAN NOT NULL DEFAULT false,
  app_variant TEXT NOT NULL DEFAULT 'all' CHECK (app_variant IN ('customer','delivery','seller','all')),
  value_secret BOOLEAN NOT NULL DEFAULT false, description TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (NOT is_public OR NOT value_secret));
CREATE INDEX app_config_public_idx ON admins.app_config (is_public) WHERE is_public;
CREATE INDEX app_config_variant_idx ON admins.app_config (app_variant);
CREATE INDEX app_config_category_idx ON admins.app_config (category);
-- access classes: mobile apps read public rows through the gateway (service_role, bypasses RLS);
-- direct anon/authenticated Supabase clients may SELECT only is_public rows (RLS). The gateway is
-- the only writer. value_secret rows are masked in the portal (value = null, "leave blank to keep")
-- and never served to the app; writes are audit-logged (admins.audit_logs, secret omitted).

-- 0052: rider payout engine (supersedes the "Phase 5 out of scope" note in 0042)
CREATE TABLE delivery.payout_settings ( -- singleton row id = 1
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  base_rate_paisa BIGINT NOT NULL DEFAULT 3000, base_distance_km NUMERIC(5,2) NOT NULL DEFAULT 3.00,
  per_extra_km_paisa BIGINT NOT NULL DEFAULT 700,
  night_surge_paisa BIGINT NOT NULL DEFAULT 2000,
  weather_surge_paisa BIGINT NOT NULL DEFAULT 2500,
  festival_surge_paisa BIGINT NOT NULL DEFAULT 1500);
CREATE TYPE delivery_payout_status AS ENUM ('PENDING','PAID');
CREATE TABLE delivery.delivery_payouts (
  payout_id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE,
  rider_id TEXT NOT NULL REFERENCES delivery.delivery_boys(rider_id),
  distance_km NUMERIC(7,2) NOT NULL, base_rate_paisa BIGINT NOT NULL,
  extra_km_charge_paisa BIGINT NOT NULL, surge_paisa BIGINT NOT NULL,
  surge_reason TEXT NOT NULL DEFAULT '', total_paisa BIGINT NOT NULL,
  status delivery_payout_status NOT NULL DEFAULT 'PENDING',
  paid_at TIMESTAMPTZ, paid_by TEXT, razorpay_transfer_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- delivery.delivery_orders.payout_basis (distance/surge breakdown JSONB, ≤2048 bytes)
```

**Rules**

- Catalog prices are **GST-inclusive**. `taxable = gross*100/(100+rate)`, product GST =
  `gross − taxable`. The customer pays product gross + delivery fee − platform-funded coupon;
  coins are a payment tender, not a discount.
- **Platform commission is charged** per line at each store's `directory.stores.platform_fee_pct`
  (`taxmath.Compute` sums per-line `percentOf(gross, fee)`); its GST (`platform_gst_paisa`, 18%) is the
  platform's own liability — recorded on the invoice but never withheld from the seller. TCS/TDS stay
  statutory on gross, so `seller_net_paisa = gross − commission − TCS − TDS` (clamped at 0).
  Commission-free sellers (`platform_fee_pct = 0`) keep `seller_net_paisa = gross − TCS − TDS`.
- TCS (1%) and TDS (0.1%) are withheld from seller gross and recorded on the invoice and the
  settlement ledger. The previous hardcoded `TCS: 0` in `settlement` is gone.
- **Customer delivery fee is dynamic** (replaces the flat ₹50/`delivery_fee_paisa` for new orders):
  PICKUP waives it; DELIVERY charges `base_fee_paisa` up to `base_distance_km`, then
  `base_fee_paisa + (distance_km − base_distance_km) × per_extra_km_paisa` with fractional km rounded
  to paisa (default 3 km / ₹35 / ₹7-per-km as of `0054`). Distance is Haversine between
  `directory.stores` pins and the live drop fix — the same estimate the client mirrors via
  `GET /checkout/delivery-fee`. With no live fix or no pinned store the card's `base_fee_paisa` is
  charged — the client shows the same default — so settlement never diverges from the displayed
  total (`tax.platform_settings.delivery_fee_paisa` is legacy). Rain/night/festival surge is added
  per `12.26`.
- Invoice rows are immutable; `GET /orders/{id}/invoice` is owner-scoped and returns a presigned
  R2 URL only when `pdf_key` is populated (PDF rendering is deferred; the app renders the JSON).
- Rider payout = base (₹30 / 3 km) + ₹7/km beyond + night (23:00–03:00 IST), weather/festival surge.
  Completing a route (`UpdateStop` → `ROUTE_COMPLETE`, no failed drop) inserts the PENDING row in the
  same transaction via the shared calculation, and `GET /delivery/payouts` lazily backfills historical
  completed jobs with no row; `GET /delivery/payouts/{orderId}` still upserts/recomputes the PENDING
  calculation for the owning rider. Its breakdown is mirrored onto
  `delivery.delivery_orders.payout_basis` (audit JSONB) alongside the display
  `payout_amount_paisa`; `GET /delivery/payouts/summary` returns the lifetime pending/paid totals for
  the KPI strip and `GET /delivery/rate-card` exposes the live `payout_settings` card to riders.
  `POST /delivery/payouts/{orderId}/settle` is district-scoped for district
  admins and global for super admins (recorded Mark Paid; no Razorpay transfer). `0055` adds the
  manual allocation + dual payout columns described in `12.27`; **`0077`** makes the mark amount-based:
  `POST /admin/delivery/payouts/{orderId}/mark-paid` (`{amountPaisa}`) accumulates
  `delivery.delivery_payouts.paid_amount_paisa` (status `PARTIAL` until fully paid, balance carries
  forward), `settle` now accepts an optional amount, and the server method is renamed
  `SettleOrderPayout` → `MarkDeliveryPayoutPaid`. `0077` also adds the COD payment gate on
  `delivery.delivery_orders` (see `12.31`).
- RLS/grants follow the existing guarded Supabase pattern; all writes go through the gateway
  (`tax.delivery_fee_settings` is service_role-only — no client grants).

### 12.26 Server-authoritative delivery pricing: zones, weather + festival surge, payout parity (migration `0054`)

**Authority:** `monolith-breakdown.md` §1 (`checkout`, `delivery`, `weather`, `festival`, `geo`,
`pricing`), `caching-cloudflare-valkey.md` (weather keys/TTLs), `server-gateway-plan.md`
(super-admin endpoints; the portal surge UI is a follow-up).

```sql
-- 0054: ops weather budget trail + super-admin festival windows
CREATE SCHEMA ops;
CREATE TABLE ops.weather_api_usage (   -- one durable row per day (≤365/year); Valkey is the live counter
  d DATE PRIMARY KEY, calls BIGINT NOT NULL DEFAULT 0 CHECK (calls >= 0),
  fy TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE ops.festival_calendar (   -- active row's surge_paisa is the customer + rider surcharge
  id           TEXT PRIMARY KEY, name TEXT NOT NULL, start_date DATE NOT NULL,
  end_date     DATE NOT NULL CHECK (end_date >= start_date),
  surge_paisa  BIGINT NOT NULL DEFAULT 0 CHECK (surge_paisa >= 0),
  active       BOOLEAN NOT NULL DEFAULT true, created_by TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX festival_calendar_active_window_idx
  ON ops.festival_calendar (active, start_date, end_date);

-- 0062: non-PII client crash/error sink (POST /errors → ops.error_events). Written by the gateway
-- service role only (RLS on, no client grants); the structured error_event slog line is always-on.
CREATE TABLE ops.error_events (
  id              bigint generated always as identity primary key,
  user_id         text not null default '',
  app_variant     text not null default '',
  release         text not null default '',
  message         text not null,
  stack           text,
  component_stack text,
  created_at      timestamptz not null default now()
);
CREATE INDEX error_events_created_at_idx
  ON ops.error_events (created_at desc);

-- checkout.orders: the customer-price basis, persisted once at placement
ALTER TABLE checkout.orders
  ADD COLUMN delivery_zone_id TEXT,
  ADD COLUMN delivery_distance_km NUMERIC(7,2) CHECK (delivery_distance_km >= 0),
  ADD COLUMN delivery_surge_paisa BIGINT NOT NULL DEFAULT 0 CHECK (delivery_surge_paisa >= 0),
  ADD COLUMN delivery_surge_reason TEXT NOT NULL DEFAULT '',
  ADD COLUMN delivery_billing_basis JSONB;   -- price breakdown snapshot, ≤4096 bytes

-- align pre-0054 installs: customer extra km is ₹7 (same as the rider card)
UPDATE tax.delivery_fee_settings SET per_extra_km_paisa = 700
 WHERE id = 1 AND per_extra_km_paisa = 900;   -- never overwrite a super-admin edit
```

**Rules**

- **One distance, one rate.** The customer fee and rider payout both use the server distance
  (store pin → drop fix, Haversine) with fractional km rounded to paisa. Customer base is ₹35 / 3 km,
  rider base ₹30 / 3 km; extra km is ₹7/km to both, so Faazio keeps exactly the ₹5 base and ₹0 on
  every extra km and surge rupee.
- **Surge reasons.** Night is derived from the clock (23:00–03:00 IST) using the rider card's
  `night_surge_paisa`. Rain applies only when the drop cell is actually raining per Weather Union
  (manual override honoured). Festival applies only inside an active `ops.festival_calendar` row;
  that row's `surge_paisa` is authoritative (not the old card default). Night + rain + festival stack.
- **Zone.** The drop cell is a deterministic ~2.5 km pointy-top hex (`geo.GeoCell`) used as the
  weather cache/override key; it is not a geofence (every coordinate resolves).
- **Payout parity.** `checkout.orders` stores the charged `delivery_distance_km`,
  `delivery_surge_paisa`, `delivery_surge_reason` and the full `delivery_billing_basis`. Rider payout
  reuses that stored distance + surge when present — including a stored 0 distance — (legacy orders
  with no basis fall back to the delivery route distance + clock-derived surge). Admin
  `?weather=1&festival=1` on the payout endpoint forces a fresh derivation for testing.
- **Free-delivery coupons.** A `promo.coupons.free_delivery` coupon zeroes the customer's
  `delivery_fee_paisa` at settlement (platform-funded). The rider payout still reuses the stored
  distance/surge basis, so the pass-through is unaffected.
- **Weather budget.** Hard cap 60,000 calls per Indian financial year (Apr 1 → Mar 31), enforced by
  the gateway before every provider call; one Supabase row per day preserves the audit trail. A
  transient provider outage marks the zone degraded for 5 min (`faazio:v1:weather:degraded:{cell}`)
  so checkouts fast-fail without burning budget; checkout then waives the weather surge and persists
  `delivery_billing_basis.degraded = true` + a `weather_degraded` surge reason on
  `checkout.orders` — no new columns/tables required.
- **RLS/grants.** `ops.*` is service_role-only (no client grants); RLS enabled where Supabase roles
  exist. New order columns follow the existing `checkout.orders` owner-scoped reads.

### 12.27 Manual district allocation + dual rider payout mode (migration `0055`)

**Authority:** `server-gateway-plan.md` (Delivery partner), `monolith-breakdown.md` §1 (`delivery`),
`web-portal.md` (manual allocation + payout boards). Additive; no cache keys change.

```sql
CREATE TYPE delivery_payout_mode AS ENUM ('AUTOMATED', 'MANUAL');

ALTER TABLE delivery.delivery_orders
  ADD COLUMN district_code TEXT REFERENCES admins.district_master(district_code),
  ADD COLUMN payout_mode delivery_payout_mode NOT NULL DEFAULT 'AUTOMATED',
  ADD COLUMN manual_distance_km NUMERIC(7,2) CHECK (manual_distance_km >= 0),
  ADD COLUMN manual_fare_paisa BIGINT CHECK (manual_fare_paisa >= 0),
  ADD COLUMN calculated_fare_paisa BIGINT CHECK (calculated_fare_paisa >= 0),
  ADD COLUMN fare_override_reason TEXT;
-- Same five columns mirrored on delivery.delivery_payouts as the settlement audit trail.
-- district_code is backfilled from directory.stores.seller_id -> sellers.sellers.district_code;
-- legacy stores without a district stay NULL and are visible to SUPER_ADMIN only.
CREATE INDEX delivery_orders_district_status_idx
  ON delivery.delivery_orders (district_code, status, created_at DESC);
CREATE INDEX delivery_payouts_mode_status_idx
  ON delivery.delivery_payouts (payout_mode, status, created_at DESC);
```

**Rules**

- `payout_mode` is mandatory at allocation (the admin API rejects a missing/invalid value).
  Auto-dispatched legacy rows default to `AUTOMATED`.
- `AUTOMATED` settles the rate-card calculation (stored checkout distance + surge basis, legacy
  fallback route/clock). `MANUAL` requires `manual_distance_km` + `manual_fare_paisa`; settlement
  returns `409 manual_fare_required` until both are recorded. `calculated_fare_paisa` keeps the
  rate-card preview for audit even when the manual fare overrides it.
- The mode and manual fare may change while the payout is `PENDING`; once `PAID` both the payout row
  and the order fields are immutable.
- `Mark Paid` writes `paid_at`, `paid_by` and an audit row; since `0077` it is **amount-based**
  (`POST /admin/delivery/payouts/{orderId}/mark-paid`, `{amountPaisa}`) and accumulates
  `paid_amount_paisa`, so the status is `PARTIAL` until fully paid and the balance carries forward.
  It is a recorded settlement only — no Razorpay transfer or platform/seller split is created.
- `district_code` is derived server-side from the store's seller; clients never supply it for scope.

### 12.28 Seller order decisions + rejection refund (migration `0056`)

```sql
ALTER TYPE order_status ADD VALUE IF NOT EXISTS 'REJECTED';

ALTER TABLE checkout.orders ADD COLUMN IF NOT EXISTS rejection_reason TEXT
  CHECK (rejection_reason IS NULL OR octet_length(rejection_reason) <= 500);

CREATE INDEX IF NOT EXISTS orders_seller_status_date_idx
  ON checkout.orders (status, status_date DESC);
```

`REJECTED` is the seller's NEW→terminal decision. The accept path reuses the existing lifecycle
(NEW→PACKED) and triggers the normal auto-dispatch. Rejection records an optional reason (≤500
chars) and marks every captured `checkout.payments` row `REFUNDED` in the same transaction as the
order status, so order state + payment ledger can never diverge; `refundedPaisa` is a
response/detail projection (money state stays in `checkout.payments`) and `ORDER_REJECTED` is
enqueued to the customer after the commit. The production checkout does not persist a Razorpay payment id,
so this is a ledger refund; calling the Razorpay refund API is a future payment-capture task.
The generic `PUT /orders/{id}/status` deliberately does **not** accept `REJECTED` so a refund cannot
be skipped. It accepts the portal's upper-case lifecycle; the gateway maps `SHIPPED`/`DELIVERED`/
`CANCELLED` onto the legacy TitleCase enum labels created in `0001` before writing, and projects
them back to upper-case on seller reads.

### 12.29 Strict district scope for seller-owned catalog/directory/pharma (migration `0057`)

**Authority:** `monolith-breakdown.md` §1 (`catalog/directory`, `pharma`), `mvp-backend.md`
(management endpoint scope). No cache keys/TTLs change.

`0057` only backfills ownership already implied by the schema, so strict service-layer scope has a
deterministic owner before handlers start denying legacy rows:

```sql
-- store state from its seller
UPDATE directory.stores s SET state_code = sel.state_code
  FROM sellers.sellers sel WHERE s.seller_id = sel.seller_id AND s.state_code IS NULL;
-- product/menu owner from its store
UPDATE catalog.products p SET seller_id = s.seller_id
  FROM directory.stores s WHERE p.store_id = s.id AND p.seller_id IS NULL;
UPDATE directory.menus m SET seller_id = s.seller_id
  FROM directory.stores s WHERE m.venue_id = s.id AND m.seller_id IS NULL;
```

- `auth.AdminScope` is strict for these routes: `SUPER_ADMIN` is unscoped; `DISTRICT_ADMIN` needs a
  non-empty `district_code` and **does not** fall back to the parent state. A `SELLER` or a legacy
  state-only admin is denied by the management handlers.
- District-admin reads/writes for products, stores, menus and vendor prescriptions require the row's
  `seller_id` to resolve to a seller in that district. Rows with no seller ownership remain
  `SUPER_ADMIN`-only until an owner is assigned.
- Menus resolve the seller as dish owner → store owner → any menu owner on the venue. Seeded
  dining-venue menus (`tr-*`/`dn-*`, `seller_id='sel-food'`, no `directory.stores` row) are
  therefore editable by that seller and its district admin; a venue with no ownership at all stays
  super-admin-only. `UpsertMenu` re-checks the same owner at the repo layer (W71).
- Seller/app and admin RLS (`0050`) keeps its legacy state fallback; strict scoping is enforced in the
  gateway service layer. Media moderation and `admins` audit/customer reads are unchanged.

### 12.30 Central category taxonomy — superadmin-owned tree (migrations `0067` + `0091` + `0096` + `0115` + `0136` + `0139` + `0140`)

The single source of truth for every sub-app category (Mart, Food, Pharma): one parent/child tree
owned by the superadmin (portal-only writes; the Go gateway, `service_role`, is the only writer).
The app Home rail, the Mart/Pharma category drill-in, the seller product category picker and seller
onboarding all read it — there is no category fixture.

```sql
CREATE SCHEMA taxonomy;

CREATE TABLE taxonomy.categories (
  id           TEXT PRIMARY KEY,          -- 'cat_smart_gadgets' / 'sg_audio' / 'sub_bt_head'
  app          app_brand NOT NULL,        -- MART | FOOD | PHARMA
  name         TEXT NOT NULL,
  name_ta      TEXT NOT NULL DEFAULT '',  -- Tamil display name (0107); '' = untranslated
  slug         TEXT NOT NULL,
  icon_url     TEXT,
  parent_id    TEXT REFERENCES taxonomy.categories(id),  -- NULL = top-level
  search_query TEXT,                      -- leaf only: the drill-in vendor query
  is_active    BOOLEAN NOT NULL DEFAULT true,
  show_on_home_rail BOOLEAN NOT NULL DEFAULT false,      -- curated Home chip (0096; unbounded per 0109)
  sort_order   INT8 NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by   TEXT NOT NULL DEFAULT 'system',
  updated_by   TEXT,
  deleted_at   TIMESTAMPTZ,               -- soft delete (0136); non-null = in the trash
  delete_reason TEXT NOT NULL DEFAULT ''  -- why it was deleted (<= 500 chars), kept until purge
);
```

- **Trash / soft delete (`0136`, 7-day undo):** deleting a category sets `deleted_at = now()` +
  `is_active = false` + `delete_reason` for the node **and its whole subtree** in one transaction.
  A trashed row is excluded from every read — `GET /categories` (app rail/tree), the drill-in, the
  seller pickers and `GET /admin/categories` — but a live child is never left behind (the whole
  subtree goes together). It stays a valid FK target for listings, stores and menus that already point
  at it. `GET /admin/categories/trash` lists the trashed rows; `POST /categories/{id}/restore` clears
  `deleted_at` down the subtree (which comes back **deactivated**); `DELETE /categories/{id}/permanent`
  (or the bulk endpoint, one call per id) hard-deletes a trashed, unreferenced subtree. The gateway
  `categories.Purger` sweeps hourly and removes rows older than `CategoryTrashWindow` (7 days) that no
  listing/store/menu references — same window and worker shape as credentials (`0128`), districts
  (`0134`) and catalogue products (`0089`). `is_active` keeps its own meaning: a plain hide, set by the
  `PATCH /categories/{id}/toggle` switch, with no `deleted_at`.
- **Seeded rows** (`0067` + `0091`, generated from `server/supabase/seed/lib/taxonomy.mjs`): the
  former `@data/categories/masterCategories.ts` tree (**Mart + Pharma only**). Ids are the
  legacy `cat_*` / `sg_*` / `sub_*` ids so drill-in deep links stay stable (`CATEGORY_TOP` ad
  targeting was removed in `0152`). FOOD is **not** seeded from `taxonomy.mjs` — it is migration-owned from `0139` on (see
  below), so the seed never resurrects the legacy FOOD shelves `0140` deletes.
- **Seed migration `0139` (FOOD carousel + facet master):** five top-level FOOD roots
  (`cat-burger`, `cat-dosa`, `cat-fried-rice`, `cat-chicken`, `cat-thali`) each with one listable leaf
  (`sub-<slug>`), `show_on_home_rail = false`, sequential `sort_order` 9700-9714, and
  `created_by`/`updated_by = 'superadmin-seed'`. Every row gets a mandatory `gst-food-standard` (5%)
  `tax.category_gst_rates` link and a `FOOD` `taxonomy.category_headers` label (never
  `MAIN_APP_HEADER`). The same migration seeds the facet master on those leaves (Dietary Preference
  everywhere; Patty, Patty Type, Cheese Type, Dressing / Sauce, Toppings, Bun Type and Region / Cuisine
  Origin on the Burger leaf) with deterministic `ag-`/`ao-` ids. Idempotent `ON CONFLICT DO UPDATE`;
  re-running preserves ids, so seller dish tags are never orphaned. Tamil copy is `''`; option icons
  are null pending R2 upload. See §12.4 and `super-admin-categories.md`.
- **FOOD v2 (`0140`, supersedes the legacy FOOD shelves):** the five 0139 roots/leaves become the
  **only** FOOD tree. `0140` (1) drops the unused category `description` / `description_ta` columns
  (dish descriptions on `directory.menus` are untouched), (2) fills `name_ta` for all 10 rows
  (பர்கர் / தோசை / ஃப்ரைடு ரைஸ் / சிக்கன் / தாலி), (3) re-points every FOOD seller item —
  `catalog.products.taxonomy_category_id` + display `category`, `directory.menus.section_id` /
  `sub_category_id`, `directory.stores.seller_category_id` — onto the new leaves, then (4) deletes
  every other `app = FOOD` row. The remap prefers Thali → Dosa → Fried Rice (rice/biryani/noodles/
  Chinese) → Burger and defaults unmatched dishes/stores to Chicken, so nothing is orphaned. Icons
  stay null and are edited on the superadmin page. Idempotent; re-running leaves 10 FOOD rows.
- **FOOD expansion v3 (`0143`, additive):** adds 20 top-level categories + 20 leaves (Rolls,
  Milkshake, Chicken Fried Rice, Paratha, Rice, Fries, Shake, South Indian, Desserts, Ice Cream,
  Noodles, Tandoori Chicken, Parotta, Sweets, Cheesecake, Tiramisu, Chilli Chicken, Chicken Curries,
  Juice, Chicken 65) at `sort_order` 9720-9759, each with `gst-food-standard`, a `FOOD` header and a
  Tamil `name_ta`. It also adds `price_tier_set` (`standard` / `premium` / `snack`) on every FOOD row
  for the customer price filter, plus the global Dietary Preference group on every new leaf and the
  Ice Cream / Shake / Rolls facet masters (28 groups, 190 options, Tamil labels). Idempotent; the
  superadmin facet sheet edits names/icons later. See §12.4 and `menu-creation.md`.
- **FOOD master data import (`0145`, additive):** stores the rest of the approved catalogue workbook
  as reference tables so the portal reads one authority instead of a spreadsheet:
  `taxonomy.food_atomic_taxonomy` (147 Atomic Food Taxonomy v2 rows: app, record type, cuisine
  category/sub-category, `gst-food-standard` @ 5%), `taxonomy.store_config_options` (11 store
  onboarding rules — Schedule, Dietary Policy, Trust & Rating, Delivery & Offers), and
  `taxonomy.food_sample_menu_items` (15 generated sample dishes; templates, **not** live
  `directory.menus`). It adds `taxonomy.categories.atomic_category` / `atomic_subcategory` and maps
  the 24 carousel roots + their leaves (e.g. Dosa → South Indian › Tamil Tiffin). It also splits the
  Rolls **Sauce** group (Mayonnaise / Makhani) out of Ingredient, and re-maps live FOOD menus away
  from the over-loaded `sub-chicken` default. Idempotent (`ON CONFLICT DO UPDATE`); no live menu row
  is inserted. Exposed read-only at `GET /admin/food-master` (see §12.30 / `server-gateway-plan.md`).
- **FOOD demo venue (`0146`, additive):** publishes the 15 `0145` sample templates on one
  customer-visible venue, `directory.dining_venues.id = 'venue-food-lab'` (name "Faazio Food Lab",
  Karaikal, rating 4.7, instant + scheduled) — dropped with that table by `0206`, so the row and its
  15 menu dishes no longer exist. Its 15 `directory.menus` rows were `ACTIVE`, carry the
  correct leaf `section_id`/`sub_category_id` + `dietary_type`, and 62
  `directory.menu_item_attributes` facet tags (flavour/type/ingredient/sauce/base/region/patty).
  `seller_id` stays null and there is **no** `directory.stores` row, so the venue is customer-facing
  only and never appears in a seller console/payout. Idempotent; delete the venue to remove it.
- **Expansion (`0091`, additive):** 89 rows appended at `sort_order` 153-241 (existing ids/sorts
  never shift) — the base tree is **153 rows** (MART 110, PHARMA 36, FOOD 7) and the expanded tree is
  **242 rows**:
  - **MART** — five roots the store/product fixtures already referenced: `cat_beauty`,
    `cat_home_appliances`, `cat_toys_gifts`, `cat_books_stationery`, `cat_sports`, each with
    level-2/3 children (60 rows).
  - **FOOD** — level-2 subdivisions under the original 7 roots (Biryani, Tandoori, Dosa, Meals,
    Noodles, Momos, Cakes, Breads, Coffee, Tea, Burgers, Pizza, Ice Cream, Indian Sweets) plus seven
    cuisine roots (Mughlai, Chaat, Healthy, Italian, Korean, Seafood, Tiffin) (21 rows).
  - **PHARMA** — `sg_chronic` (BP, Diabetes, Asthma, Digestive) + `sg_vaccines` (Vaccines, Immunity)
    under `cat_medicines` (8 rows).
  - New rows set `icon_url = NULL` (the superadmin fills icons in the portal); leaf rows carry the
    drill-in/vendor `search_query`. Seed vendor mapping in `generate.mjs` is extended for the new
    MART/FOOD roots (`seller_category_id` backfill).
- **Breadth (`0092`, additive, requires `0091`):** 123 more rows at `sort_order` 242-364 → **365
  rows** (MART 257, FOOD 44, PHARMA 64), mirroring the department breadth of Amazon.in/Flipkart at
  superapp scope:
  - **MART** — new departments `cat_pet_supplies`, `cat_baby_kids`, `cat_automotive`,
    `cat_kitchen_dining`, `cat_home_decor`, `cat_gaming`, `cat_garden_outdoor`, plus `sg_footwear`
    and `sg_bags_luggage` under `cat_fashion`.
  - **FOOD** — dish shelves under the 0091 cuisine roots (Kebabs, Curries, Fish, Prawns, Pasta,
    Pizza, Korean BBQ, Ramen, Salads, Protein Bowls, Tiffin Meals, Chaat Counter) + roots
    Continental, Thai, Mexican, Beverages & Shakes.
  - **PHARMA** — roots `cat_ayurveda`, `cat_baby_care`, `cat_nutrition_drinks`,
    `cat_sexual_wellness`, `cat_elderly_care`.
- **Catalog breadth load (`0093`, `@server`, applied to the live DB):** 134 `ACTIVE`
  `catalog.products` rows (MART 80, FOOD 30, PHARMA 24) under the 0092 categories, each mapped to an
  existing live store and paired with an `inventory.stock` row; ids are prefixed `martx-`/`foodx-`/
  `pharmx-`. Search works automatically (`search_vec` is a generated column); `image_url`s reuse
  asset URLs already live in the catalog. Idempotent (`on conflict do nothing`). Live totals after
  the load: **555 products** (MART 320, FOOD 126, PHARMA 109), 555 stock rows.
- **Per-shop demo coverage (`0094`, `@server`, applied to the live DB):** a set-based data load (no
  schema change) that (1) realigns coarse `catalog.products.category` labels to their superadmin
  TOP-LEVEL name (Mobiles → Mobiles & Tablets, Snacks → Snacks & Beverages, Sports → Sports &
  Fitness, PHARMA shelves → Medicines & Rx / Personal Care, FOOD Beverage(s) → Beverages & Shakes;
  labels already equal to a taxonomy node and editorial emoji/deal buckets are untouched), (2) gives
  every `store-demo-*` shop one `ACTIVE` product under each top-level category of its app (mapped to
  the representative leaf; ids `demop-<store>-<cat_*>` + an `inventory.stock` row), and (3) publishes
  2 LIVE, store-scoped `STORE_TOP` hero campaigns per shop (`ad-cmp-shop-<store>-{1,2}`) targeting
  that shop's own top-2 products. **`0152` takes those rows out of service** (`status = 'REJECTED'`)
  because the placement no longer exists. Idempotent (`on conflict do nothing`); the `store-demo-*` portion
  self-guards on `seed/demo_sellers_ttc_karaikal.sql`.
- **Home rail curation (`0096`, unbounded per `0109`):** `show_on_home_rail` marks the categories the
  mobile Home header renders as chips. `GET /categories/rail` returns only `is_active AND
  show_on_home_rail` rows. The rail is **unbounded** (`0109`): MART + PHARMA share one horizontally
  scrolling strip, so any number of active rows may be curated; FOOD is rejected because it has no
  consumer vendor pool (`400`). Any tree level is eligible — the customer drill-in resolves the tapped
  id and walks its subtree, so a child chip is a valid entry point. `0096` seeds the previous first
  three MART roots (`cat_smart_gadgets`, `cat_mobiles`, `cat_electronics`), and `0109` only rewrites
  the column comment (no new column, no data migration, index `categories_home_rail_idx` reused).
- **Product ↔ taxonomy link (`0096`, backfilled `0126`):** `catalog.products.taxonomy_category_id`
  (nullable FK) points at an **active leaf** of the store's app brand. Seller product creation sends
  the id; the gateway validates the leaf and folds its `search_query` + name into
  `catalog.products.search_tokens`, so a seller listing is discoverable through the same leaf query
  the category drill-in runs. The human/GST-facing `catalog.products.category` column stays a display
  label only — since `0119` the charged rate is resolved from the product's `taxonomy_category_id` →
  `tax.category_gst_rates`. `0096` added the column without a backfill, so all pre-existing rows were
  unlinked; **`0126`** links every row whose `category` label is an active leaf name (and the six
  coarse `Groceries` seed rows, mapped one-by-one), then adds one representative listing
  (`taxseed-<leaf id>`) under the lowest-id live MART store for each active MART leaf that still had
  no ACTIVE product matching its `search_query` — previously 36 of 179 MART leaves rendered an empty
  drill-in. Editorial rail buckets (`🌧️ Monsoon Home Essentials`, `mart-foot`, …) are heterogeneous
  groups, so they deliberately stay unlinked with a null FK; checkout falls back to
  `taxmath.DefaultProductGSTRate` for an unlinked row.
- **Tamil names (`0107`, `0140`):** `taxonomy.categories.name_ta` and
  `catalog.products.name_ta` / `desc_text_ta` are display-only translations, `text not null default ''`.
  `0140` dropped the unused `taxonomy.categories.description` / `description_ta` pair; category copy
  is now name-only. An empty string means "not translated" and the app falls back to the English
  canonical column — no read ever renders a blank label. The gateway validates Tamil fields on write
  (`internal/platform/locale.IsTamilText`: Tamil script, whitespace, digits and light punctuation
  only — Latin or any other script is rejected with `400`), so a direct API call cannot store English
  copy in a Tamil column. Authors: sellers (product name/description, seller portal) and super
  admins (category name, admin portal).
- **Tamil search (`0108`):** `catalog.products.search_vec` is rebuilt to include `name_ta` at weight
  `A` and `desc_text_ta` at weight `B`, so a Tamil query matches with the same
  `websearch_to_tsquery('simple', …)` path as English. Postgres ships no `tamil` text-search
  configuration, so the `simple` config tokenises Tamil on whitespace — good enough for product
  search, and `unaccent` is a no-op on the Tamil block. `search_tokens` (Tantivy source) stays
  English; the `catalog.products_search` view exposes `name_ta`/`desc_text_ta` for reads.
- **Directory Tamil (`0108`, additive):** the same display-only contract extends to the directory
  context — `directory.menus.name_ta` / `description_ta`, `directory.addons.name_ta` /
  `group_name_ta` and `directory.stores.name_ta` / `desc_text_ta`,
  all `text not null default ''` and all validated by `locale.IsTamilText` on write. Menu, add-on and
  store reads project the columns (`directory.stores` feeds the store card and restaurant row,
  menus feed the Food menu and specials, add-ons feed the picker sheet).
- **`DELETE /categories/{id}?moveTo=` is a subtree soft delete with a mandatory listing move.** One
  transaction: (1) resolve the node and its whole descendant subtree, (2) count the live
  `catalog.products` rows linked to any node in it, (3) when that count is non-zero, require
  `moveTo` — a live category of the **same app and same tree level** (top-level→top-level,
  child→child), never the node itself or a descendant — reduce it to its active leaf (itself when
  childless, else its first active descendant leaf by `(sort_order, id)`) and re-link every affected
  row's `taxonomy_category_id` **and** display `category`, then (4) set `is_active = false` on the
  node and all descendants. A listing-owning delete with no target fails `409 move_required`; an
  absent/inactive/other-app/cross-level/descendant target fails `400 invalid_move_target`. The
  response reports `{hidden, movedProducts, targetId, targetName}`. `GET /admin/categories` rows
  carry `productCount` (live listings linked directly to the node) so the portal can tell when the
  prompt is required. The sheet's **Active** toggle remains a plain single-row hide that does not
  cascade and does not touch listings.
- **Header labels (`0115`, additive):** `taxonomy.category_headers` is a many-to-many table so a
  category keeps one primary classification (`taxonomy.categories.app`) but can be shared into more
  than one curated header list:

  ```sql
  CREATE TABLE taxonomy.category_headers (
    category_id TEXT NOT NULL REFERENCES taxonomy.categories(id) ON DELETE CASCADE,
    header      TEXT NOT NULL,              -- MAIN_APP_HEADER | MART | FOOD | PHARMA
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (category_id, header)
  );
  CREATE INDEX category_headers_header_idx ON taxonomy.category_headers (header, category_id);
  ```

  `MAIN_APP_HEADER` is the shared main app header: Mart and Pharma categories can additionally be
  listed there while keeping their own app label (a normalized join table instead of per-header
  boolean columns, so a new header never needs a migration). The primary `app` label is always
  present; the migration backfills it for every row plus `MAIN_APP_HEADER` for every existing
  `show_on_home_rail` row, so the mobile rail is unchanged on deploy. A guard trigger
  (`taxonomy.reject_food_main_header`) refuses `MAIN_APP_HEADER` on a FOOD row. The gateway keeps
  `show_on_home_rail` equal to "has the MAIN_APP_HEADER label" on write, and
  `GET /categories?header=` / the portal's Main App Header table read the join table. `GET
  /categories/rail` serves the same shared list (with `show_on_home_rail` retained as a fallback for
  any pre-backfill row).
- **RLS (Supabase only):** `anon`/`authenticated` SELECT active rows; `service_role` writes.
- **`sellers.sellers.seller_category_id`** (nullable FK) records the seller's chosen taxonomy
  category within its app brand (a Food restaurant's type). Onboarding / `edit` validate it against
  the active app-scoped tree; legacy sellers keep only their `category` app_brand.
- **`sellers.sellers.seller_subcategory_id`** (`0182`, nullable FK → `taxonomy.categories`,
  indexed) records the leaf the seller picks under that category. `POST /sellers` and
  `POST /sellers/{id}/edit` accept `subCategoryId` and refuse it unless it is an **active child** of
  the submitted `categoryId` (`400`); the under-review summary and the admin review page read the
  stored category/sub-category names.
- **MART taxonomy v3 (`0166`, `mart_image_taxonomy_v3.xlsx`):** the MART tree is now the sheet's
  12 roots / 50 leaves (`cat_v3_*` / `sub_v3_*`), one GST row per leaf (`tax.category_gst_rates`,
  slugs `gst-mart-fresh|packaged|household`) and a rebuilt `MART` header list. The 274 legacy MART
  nodes are soft-deleted (`delete_reason = 'replaced by mart taxonomy v3 (0166)'`), so the app and
  portal read only the v3 tree. `catalog.products` rows that fit a leaf are re-labelled to the leaf
  name and linked; rows whose vertical the sheet does not cover (electronics, fashion, appliances,
  furniture, gaming, sports, books, gardening, automotive) stay ACTIVE with a null link. Stores are
  repointed by name (10 of 21); the rest have no v3 root. Report:
  `server/supabase/diagnostics/mart-v3-out-of-scope.sql`.
- **Category rail art + shape (`0167`):** `taxonomy.categories.rail_image_url` holds the cropped 1:1
  (512×512 WebP) tile art the sub-app home rail draws; empty means the app falls back to `icon_url`.
  `taxonomy.rail_layouts (app PK, rows 1–6, tile_size sm|md|lg, max_items 1–60, show_labels,
  updated_by, updated_at)` is the superadmin-owned grid shape per app (`MART` seeded 3 / md / 24 /
  true). Read publicly at `GET /categories/rail-layout?app=`, written at
  `PUT /admin/categories/rail-layout` (values clamped); the category create/update body carries
  `railImageUrl` (`""` clears it).
- **PHARMA taxonomy v2 (`0168`, `pharma_atomic_taxonomy_v2.xlsx`):** the PHARMA tree is now the
  sheet's 22 roots / 143 leaves (`cat_ph2_*` / `sub_ph2_*`, 20 roots curated `show_on_home_rail`),
  one GST row per leaf from the sheet's GST category (`tax.category_gst_rates`) and a rebuilt
  `PHARMA` header list. The 64 legacy PHARMA nodes are soft-deleted
  (`delete_reason = 'replaced by pharma taxonomy v2 (0168)'`), so only the v2 tree is read.
  `catalog.products` PHARMA rows that fit a leaf are re-labelled and linked (137 of 145); the 8
  sexual-wellness listings (condoms, lubricants) have no v2 vertical and stay ACTIVE with a null
  link. All 10 PHARMA stores are repointed to a v2 leaf. Report:
  `server/supabase/diagnostics/pharma-v2-out-of-scope.sql`. Migration generator:
  `scripts/gen-pharma-taxonomy-migration.mjs`.

### 12.31 Manual payouts + delivery COD payment gate (migration `0077`)

**Authority:** `monolith-breakdown.md` §1 (`payouts` + `delivery` rows), `server-gateway-plan.md`,
`web-portal.md` (Manual payouts + app-config QR). Razorpay Route is **removed**: `internal/platform/razorpayroute`
and `internal/settlement` are deleted; `GET /settlements`, `GET /payouts`, `GET /seller/payments` and
`GET /seller/payments/{cycleId}` now live in the new **`internal/payouts`** package. The customer
Razorpay UPI rail (`0066`) is unchanged. Additions:

1. `checkout.orders.payment_status` (`PENDING_PAYMENT`/`PAID`/`FAILED`, default `PAID`) — UPI orders
   are `PENDING_PAYMENT` at placement until the Razorpay webhook flips them; COD/coins orders are
   `PAID`. Informational — the `checkout.payments` ledger is authoritative.
2. `delivery.delivery_orders.payment_method` / `payment_status` / `payment_required` /
    `payment_received` / `payment_received_at` — a mirror of the checkout payment method at creation;
    `payment_required` is true for COD orders (cash or delivery-QR UPI). Rider endpoint
    `POST /delivery/{orderId}/stop/{stopId}/payment-received` confirms "Payment received"; the DROP
    stop may **not** transition to `DELIVERED` (`409 payment_not_received`) until `payment_received`
    is set. `delivery_payout_status` gains `PARTIAL`. **Correction:** `0077` actually added the
    other four columns on `delivery.delivery_orders` but **not** `payment_status` — the gateway's
    delivery read selected it and would error (`column does not exist`); the column shipped later in
    migration `0080` (permissive `text`, default `PAID`, mirroring `checkout.payments.status`, not
    the checkout order-gate vocabulary).
3. `delivery.delivery_payouts.paid_amount_paisa` + `paid_by`/`paid_at` — superadmin/district-admin
   "Mark as Paid" (`POST /admin/delivery/payouts/{orderId}/mark-paid`, body `{amountPaisa}`)
   accumulates `paid_amount_paisa`; status is `PARTIAL` until fully paid and the balance carries
   forward. `POST /delivery/payouts/{orderId}/settle` still works and now accepts an optional amount.
   Server repo method renamed `SettleOrderPayout` → `MarkDeliveryPayoutPaid`.
4. `payments.payouts.paid_amount_paisa` / `paid_by` / `paid_at` + unique index
   `payouts_seller_cycle_idx (seller_id, cycle)` — `internal/payouts` serves `GET
   /admin/seller/payouts` (super/state: owed = gross − commission − TCS − TDS per seller per cycle
   from delivered `checkout.orders` + `directory.stores.platform_fee_pct`, merged with paid amounts,
   status PENDING/PARTIAL/PAID) and `POST /admin/seller/payouts/{sellerId}/mark-paid` (super admin,
   body `{cycle, amountPaisa}`, balance carries forward).
5. `media.assets.owner_type` CHECK now allows `QR`; the single delivery UPI QR image is managed via
    public `GET /app-config/delivery-upi-qr` + super-admin `PUT /app-config/delivery-upi-qr`
    (`delivery_upi_qr_url`/`delivery_upi_qr_asset_id`, category `payments`, variant `delivery`). Riders
    fetch it and show it at COD DROP stops.

### 12.32 Per-store payout attribution + separate payout invoice (migration `0078`)

**Authority:** `monolith-breakdown.md` §1 (`payouts` row), `server-gateway-plan.md` (Manual payouts).
Tightens the `0077` manual payout ledger for multi-store accuracy and adds the B2B settlement
document. Additions:

1. `checkout.order_items.store_id` (FK → `directory.stores.id`) — denormalized so the payout board can
   charge **each store's own `platform_fee_pct` on its own lines** instead of the loose
   `vendor_store_ids[1]` single-store heuristic. Backfilled online from `catalog.products.store_id`
   for pre-0078 lines; checkout persists it per line at placement. Index
   `order_items_store_idx ON (store_id)`.
2. `payments.payout_invoices` — one **separate Payout Invoice** per manual "Mark as Paid" event:
   `payout_id` → `payments.payouts`, `seller_id`, `cycle`, `invoice_number`, and
   `gross_paisa`/`commission_paisa`/`tcs_paisa`/`tds_paisa`/`net_paisa`/`paid_amount_paisa` plus
   `pdf_key` (R2 object key, empty until a rendered PDF exists) + `generated_at`. Distinct from the
   per-order tax invoice (`tax.tax_invoices`); the seller downloads it from
   `GET /seller/payout-invoices/{payoutId}` / `GET /admin/seller/payout-invoices/{payoutId}`.
3. `internal/payouts` `Summaries()` + `MarkSellerPayoutPaid` now attribute earnings **per store**:
    gross/commission come from `order_items.store_id` with the store's own fee
    (`coalesce(platform_fee_pct,0)`); order-level TCS/TDS are allocated to each seller proportionally to
    their gross share of the order. Marking a payout is **capped at the outstanding net balance**
    (server rejects `amount_exceeds_balance`), and each Mark-as-Paid creates a `payout_invoices` row.

### 12.33 Delivery payment snapshot + payout uniqueness + order-line store backfill (migrations `0080`–`0082`)

**Authority:** `monolith-breakdown.md` §1 (`delivery`, `payouts` rows). Closes the gaps left open by
`0077`/`0078` and seals the seed. Changes:

1. **`0080` — `delivery.delivery_orders.payment_status`** (`text NOT NULL DEFAULT 'PAID'`). Completes
   the rider-facing payment mirror that `0077` documented but never shipped: `internal/delivery`
   `CreateOrder` snapshots `checkout.payments.status` at dispatch (`coalesce` to `PAID` when the order
   has no payment row). Vocabulary is the **ledger's** free text (`PENDING`/`PAID`/`FAILED`/`REFUNDED`),
   not the checkout order-gate set — the authoritative money state stays on `checkout.payments`.
2. **`0081` — `payments.payouts` `payouts_seller_cycle_idx` is now unique.** `0077` issued
   `create unique index if not exists` against the name that `0015` had already used for a
   **non-unique** index, so `IF NOT EXISTS` silently skipped the unique index and duplicate
   `(seller_id, cycle)` payouts were possible. `0081` drops the non-unique index and recreates it
   unique; a preflight query in the file surfaces pre-existing duplicates before it will apply.
3. **`0082` — re-runs the `0078` online backfill** (`order_items.store_id` ← `catalog.products.store_id`)
   for lines created outside checkout (seed fixtures, pre-0078 replays) so no payout-bearing line is
   left un-attributed. The seed generator (`generate.mjs`) now writes `store_id` per line — the
   line's product home store, falling back to the order's `vendorStoreIds[0]` for product-less
   `past-*` fixtures; lines whose order resolves only to a *dining venue* (`dn-*`, no seller/payout)
   stay NULL by design.

### 12.34 Per-shop payout override (migration `0083`)

**Authority:** `monolith-breakdown.md` §1 (`sellers` row). One seller ACCOUNT can own shops with
different payout accounts. The account-level default stays in `sellers.bank_accounts`; a shop may
carry its own override on `directory.stores`:

1. `directory.stores` gains `bank_name`, `bank_account_number`, `bank_ifsc` and
   `bank_beneficiary_name` (`text NOT NULL DEFAULT ''`, 0083). Empty means "use the account bank".
2. `POST /sellers` accepts per-vendor `bankName`/`bankAccountNumber`/`bankIfsc`/`bankBeneficiary`
   (all-or-none when any is supplied). The gateway masks the account number before storage, exactly
   like the account-level bank row — the full number never reaches Postgres.
3. `directory.stores.drug_license_*` (0076) is now populated by mobile onboarding too (PHARMA shops),
   alongside the existing FOOD FSSAI trio.

### 12.35 Seller application ↔ shopper link (migration `0084`)

**Authority:** `monolith-breakdown.md` §1 (`sellers` row), `server-gateway-plan.md`,
`mobile-app.md` ("Sell with us"). A "Sell with us" applicant is an authenticated shopper with no
`SELLER` role until an admin activates the account, so the role-gated `GET /sellers/{id}` cannot
serve their own-status read.

1. `sellers.sellers` gains a nullable `user_id text` column, linked to `checkout.users.user_id` via
   `auth.UserID()` at `POST /sellers` (0084).
2. `sellers_user_id_idx` (partial, `where user_id is not null`) backs the "my application" lookup.
3. `GET /sellers/me` (`auth.Require`) returns the newest application for the caller: by `seller_id`
   (`Repo.GetBySellerID`) when the token is a portal `SELLER` credential, which carries
   `admins.portal_users.seller_id` and never the `user_id` below, else by `user_id` — or
   `404 not_found` when neither names a row. The customer app calls `GatewayClient.getMySellerApplication`
   on mount, so status survives an app restart.

### 12.36 Seller self-service settings + sub-user invites (migrations `0097`, `0098`)

**Authority:** `monolith-breakdown.md` §1 (`sellers` row), `server-gateway-plan.md`,
`user-interaction-workflow/seller/web-portal/settings.md`. The seller console settings page wrote
profile, notification-preference and sub-user changes to endpoints with no server counterpart, so
each toggle/invite optimistically updated then rolled back. `0097` gives the last two a durable home
(the profile write reuses `sellers.sellers` via `PATCH /sellers/{id}`).

1. `sellers.notification_preferences` — one row per seller (`seller_id` PK → `sellers.sellers`), four
   booleans (`new_order`, `low_stock`, `sla_breach`, `campaigns`, all default `true`) + `updated_at`.
   An absent row reads as all-on, so a seller who never toggles needs no row.
2. `sellers.sub_users` — a seller's limited staff roster: `sub_user_id` PK, `seller_id` FK, `name`,
   `email`, `role` (`STAFF`/`VIEWER`), `status` (`PENDING_INVITE`/`ACTIVE`/`REVOKED`), `created_at`,
   `last_login_at`. A partial unique index `(seller_id, lower(email)) where status <> 'REVOKED'`
   stops duplicate live invites while allowing a re-invite after a revoke. These rows are the
   seller-owned roster; `admins.portal_users` remains the authentication authority.
3. `0098` completes the lifecycle. `sellers.sub_users` adds `invite_token_hash` (SHA-256 of the
   one-time accept token; unique partial index), `invite_expires_at` (7-day window), `accepted_at`,
   `portal_user_id` (FK → `admins.portal_users`), `invited_by`, `last_sent_at`.
   `admins.portal_users` adds `sub_role` (`STAFF`/`VIEWER`, null for owners/admins) and `sub_user_id`
   (FK → `sellers.sub_users`), both constrained so only a `SELLER` row with a `seller_id` may carry
   them. A DB trigger mirrors `portal_users.last_login_at` onto the roster row on login.
4. `notifications.outbox.user_id` no longer FKs `checkout.users` — seller portal identities are
   `pu-*` and not customer rows. Account deletion still deletes outbox rows explicitly by `user_id`.
   `notifications.EnqueueSeller` joins `sellers.notification_preferences` and gates delivery by kind
   (`SELLER_ORDER_NEW`→`new_order`, `SELLER_LOW_STOCK`→`low_stock`, `SELLER_SLA_BREACH`→`sla_breach`,
   `SELLER_CAMPAIGN`→`campaigns`); only the seller owner login is targeted.
5. RLS mirrors `0049`/`0050`: the owning seller reads their own rows; super/district admins read in
   district scope; writes stay service_role only.

### 12.37 Dish add-ons (migration `0099`)

**Authority:** `monolith-breakdown.md` §1 (`catalog/directory` + `checkout` rows),
`server-gateway-plan.md`, `user-interaction-workflow/seller/web-portal/addons.md`. Menu dishes had
no way to order paid extras. Add-ons are venue-scoped catalogue rows with the same
DRAFT → PENDING_REVIEW → ACTIVE moderation lifecycle as menu products.

1. `directory.addons` — `addon_id` PK, `venue_id` (menu venue; deliberately no FK, matching
   `directory.menus.venue_id` which resolves a vendor store or a dining venue), `name`,
   `group_name`, `price_paisa` (`>= 0`), `is_veg`, `status product_status default 'DRAFT'`,
   `review_reason` (`<= 500` bytes), `created_at`, `updated_at`. Indexes: `venue_id`, `status`,
   `(venue_id, status)`. A rejected add-on returns to `DRAFT` with the admin note, so the seller can
   fix and resubmit.
2. `directory.menu_addon_links` — many-to-many dish links: `(venue_id, dish_id, addon_id)` PK,
   `is_enabled` (seller on/off for that dish), `created_at`, FK `addon_id → directory.addons`
   (`on delete cascade`). Indexes: `addon_id`, `(venue_id, dish_id)`.
3. `checkout.order_item_addons` — immutable placement snapshot: `order_item_addon_id` PK,
   `order_id` FK → `checkout.orders` (`on delete cascade`), `line_id` FK → `checkout.order_items`
   (`on delete cascade`), `addon_id` (no FK — history survives catalogue deletion), `addon_name`,
   `addon_price_paisa` (per unit, `>= 0`), `qty` (`> 0`). Indexes: `order_id`, `line_id`. Checkout
   re-validates that each selected add-on is ACTIVE and linked to the ordered dish, then re-prices
   from `directory.addons`; `checkout.order_items.unit_price_paisa` stays the base dish price and the
   invoice/order totals include the add-on snapshot.
4. RLS (Supabase only): anon/authenticated read `directory.addons` + `directory.menu_addon_links`
   (public catalogue, DRAFT rows are filtered by the gateway); `checkout.order_item_addons` is
   owner-read via the parent order (`checkout.current_app_user_id()`). Writes stay service_role only.

### 12.38 Seller contract, rate card & compliance (migration `0100`)

**Authority:** `monolith-breakdown.md` §1 (`sellers` row),
`user-interaction-workflow/seller/onboarding/seller-registration.md`. Onboarding captured KYC and a
phone-OTP signature but had no clickwrap acceptance, IP-licence grant, contract tier or
government-validation status, so a merchant could be activated without an auditable agreement.

1. `sellers.contract_tiers` — the server-owned rate card: `tier_code` PK (`STARTER`, `STANDARD`,
   `ENTERPRISE` seeded `v1`), `name`, `description`, `commission_pct` (1–100), `settlement_days`
   (0–30), `settlement_terms`, `rate_card_version`, `is_active`, timestamps. The client reads
   `GET /sellers/contract-tiers`; it never hardcodes commission or settlement terms. No portal admin
   editor yet (see `docs/MASTER_AUDIT.md` known gaps).
2. `sellers.sellers` gains the acceptance audit and resolved contract:
   `terms_accepted_at/ip/account_id`, `partner_agreement_accepted_at/ip/account_id`,
   `ip_license_granted_at/ip/account_id`, `contract_tier` (FK → `sellers.contract_tiers`),
   `rate_card_version`, `commission_pct`, `settlement_terms`, `compliance_status`
   (`PENDING`/`VALIDATED`/`FAILED`, default `PENDING`), `compliance_note`, `validated_at`,
   `validated_by`. The `*_ip` values are a short SHA-256 hash of the request IP, never plaintext,
   matching the portal session/audit posture. Index: `(contract_tier)`.
3. `sellers.compliance_validations` — append-only attempt log: `log_id` PK, `seller_id` FK
   (`on delete cascade`), `check_type` (`GSTIN`/`PAN`/`FSSAI`/`BANK`), `subject_masked` (tail only),
   `status` (`PENDING`/`VALIDATED`/`FAILED`), `source` (`format` today), `reason`, `created_at`.
   Index: `(seller_id, created_at desc)`.
4. `POST /sellers` rejects a submission unless all three clickwrap acceptances are present and the
   tier is active (`400 agreements_required` / `400 invalid_contract_tier`). The server resolves the
   rate card, records the acceptance audit from server-observed values and runs the compliance
   adapter. `PATCH /sellers/{id}/status` → `ACTIVE` and `POST /sellers/{id}/verify-kyc` return
   `409 compliance_failed` when `compliance_status = FAILED`; `PENDING` remains activatable because
   the current verification authority is the district admin's manual KYC review.
5. The default `FormatComplianceValidator` checks PAN/GSTIN/FSSAI/IFSC shape and the GSTIN mod-36
   checksum locally and leaves the account `PENDING`; it never claims a government validation. A
   provider integrates through `Handler.WithCompliance`. RLS: authenticated users read active tiers;
   a seller reads only its own compliance rows (admins in district scope); writes stay service_role.

### 12.39 Delivery calling sessions (migration `0104`)

**Authority:** `monolith-breakdown.md` §1 (delivery row), `mobile-app.md` ("Masked calling"),
`user-interaction-workflow/delivery/calling/index.md`.

`delivery.calls` is the single source of truth for a masked delivery call. The gateway (not the app)
chooses the transport: `VOIP` when the 100ms app key/secret plus a room source (management token +
template, or a pre-provisioned room) are configured; otherwise `PSTN_BRIDGING` with the platform
virtual number. The row stores:

- `initiated_by` (`RIDER`/`CUSTOMER`) and `peer_role` (`CUSTOMER`/`DELIVERY_PARTNER`) — masked
  identities only. Both directions are live: a rider calls from `/delivery/{orderId}/call` and a
  customer from `/orders/{orderId}/delivery-call` (the customer path resolves the checkout order id
  to the `delivery_orders` job and requires `customer_id` ownership).
- `mode` + `status` enums; `provider_room_id` for VOIP and `virtual_number` for PSTN.
- `provider_call_ref` — the PSTN provider's call id, written by `SetProviderCallRef` when a bridge
  call is placed and read by `CallByProviderRef` when the status callback arrives (the callback may
  also carry the call id in the provider's `CustomField`, which is the primary lookup).
- `ringing_ack_at` (the <3 s delivery receipt), `accepted_at`, `ended_at`, `end_reason`.

A partial unique index (`states RINGING/ACTIVE`) enforces one open call per rider, so a double tap or
two devices cannot create parallel rooms. The handler checks that index **before** provisioning a
100ms room, so a rejected second call cannot leak a provider room. The server-driven fallback window
is `HMS_RINGING_ACK_SECONDS` (default 3); `GET /calls/{callId}` reports `fallbackAvailable` once a
VOIP call is still ringing past it and a PSTN number exists. `POST /calls/{callId}/fallback` moves the
session to PSTN (and places the provider bridge when one is configured, so the fallback is a real
connection; `Call.bridged` then tells the client not to dial). `POST /calls/{callId}/accept`
transitions `RINGING → ACTIVE` without a token; `POST /calls/{callId}/join` does the same and returns a
fresh token. The customer's `POST /delivery-calls/{callId}/join` also moves `RINGING → ACTIVE` — it is
the callee accepting a rider-initiated call, and leaving it RINGING would let the sweep mark a live
call MISSED after 45 s. VOIP tokens are minted per
initiate/join (HS256, 2-hour TTL) and never stored in Postgres or a push payload. `FAILED` is in the
enum and documented but no current transition writes it (a failed start is ended with `end_reason`). `GET /delivery/calls/active` returns the rider's open row (204 when none)
so a restarted app can resume or end it; the customer mirror is `GET /orders/{orderId}/delivery-call`
(order-scoped rather than rider-scoped, because a shopper has no rider identity to key on). The
delivery expiry worker also sweeps calls every 15 s:
`RINGING` older than 45 s becomes `MISSED`, `ACTIVE` older than 2 h becomes `ENDED`, which releases
the unique index after a crash or lost push. RLS mirrors `delivery_boys`: riders read their own rows,
state/super admins read rows in scope; customer reads go through the gateway's ownership check
(`customer_id` on `delivery_orders`) and writes stay `service_role`.

When a provider is configured (`PSTN_PROVIDER=exotel` + `EXOTEL_*`), `POST /delivery/calls/pstn-webhook`
reconciles the provider's answered/terminal events onto the row. The route is mounted — and a bridge
placed — only when the provider credentials, `PSTN_WEBHOOK_URL` and `PSTN_WEBHOOK_TOKEN` are all set
(`CanReconcilePSTN`); the token check fails closed (no token ⇒ no route, never an unauthenticated
state write) and a bridge whose events never arrive would be swept to `MISSED` mid-call. An unmappable event is acknowledged with `204` rather than
retried. A bridged call rings both phones from the provider, so `notifyCallee` is skipped for it (no
duplicate CallKit ring).

**Configuration (env-only, never committed):** `HMS_APP_ACCESS_KEY`, `HMS_APP_SECRET`,
`HMS_TEMPLATE_ID` (per-call rooms; an optional `HMS_MANAGEMENT_TOKEN` override, otherwise a
short-lived management token is minted from the app secret) or `HMS_ROOM_ID` (dev), `HMS_ROLE`,
`HMS_RINGING_ACK_SECONDS`, `DELIVERY_CALL_VIRTUAL_NUMBER`. PSTN bridging adds `PSTN_PROVIDER`,
`EXOTEL_ACCOUNT_SID`, `EXOTEL_API_KEY`, `EXOTEL_API_TOKEN`, `EXOTEL_SUBDOMAIN`, `PSTN_WEBHOOK_URL`,
`PSTN_WEBHOOK_TOKEN`, `PSTN_TIME_LIMIT_SECONDS` (default 900), `PSTN_TIMEOUT_SECONDS` (default 30).
The iOS CallKit ring adds `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY_PEM` (the `.p8`),
`APNS_TOPIC` (default `com.faazio.customer`) and `APNS_ENVIRONMENT`; the tokens live in
`notifications.push_tokens` (`0105`).

### 12.40 Customer phone in the admin directory (migration `0110`)

**Authority:** `monolith-breakdown.md` §1 (admins row), `user-interaction-workflow/seller/web-portal/super-admin-users.md`.

`checkout.users_admin` (`0017`) was a counts-only projection, so `/admin/super/users` could neither
display nor search the phone a Firebase phone-OTP customer signed in with (`checkout.users.phone` is
provisioned on first authenticated gateway call by `ProvisionUserID`). `0110` appends `u.phone` to the
view (last column, so `create or replace view` stays valid) and adds trigram indexes for the directory
search:

```sql
CREATE OR REPLACE VIEW checkout.users_admin WITH (security_invoker = on) AS
  SELECT u.user_id, u.name, u.state_code, u.created_at,
         count(o.order_id)::int4               AS orders_count,
         coalesce(sum(o.total_paisa),0)::int8  AS spend_paisa,
         max(o.placed_at)                      AS last_order_at,
         u.phone
    FROM checkout.users u
    LEFT JOIN checkout.orders o ON o.user_id = u.user_id
   GROUP BY u.user_id, u.name, u.state_code, u.created_at, u.phone;

CREATE INDEX users_name_trgm_idx  ON checkout.users USING gin (name  gin_trgm_ops);
CREATE INDEX users_phone_trgm_idx ON checkout.users USING gin (phone gin_trgm_ops);
```

Access control is unchanged: the view keeps `security_invoker = on`, is never granted to
`anon`/`authenticated`, and is read only by the gateway (`service_role`). Exposing phone here is
consistent with the super-admin orders board, which already returns real customer name + phone.
`GET /customers` gains an optional `q` filter matched server-side against name, phone and user id
(ILIKE on the trigram indexes), so a zero-spend customer that sorts past the 200-row page is still
findable. Addresses and email remain out of the projection. Idempotent and re-runnable.

### 12.41 Web enquiries are INQUIRY seller rows (migration `0129`, supersedes `0111`–`0113`)

**Authority:** `monolith-breakdown.md` §1 (sellers row), `user-interaction-workflow/seller/onboarding/seller-web-intake.md`.

A landing-page enquiry and an app application are the same merchant at two depths of one funnel. `0111`
put enquiries in a parallel `sellers.seller_leads` table with its own lifecycle, admin queue and portal
pages, which meant the same merchant could exist twice and the "did they apply?" join was a
phone/email back-fill. `0129` merges the two: **an enquiry IS a `sellers.sellers` row**, distinguished
by `status = 'INQUIRY'` and `source = 'web'`.

```sql
-- 1. one new lifecycle state; INQUIRY → PENDING_REVIEW (app completion) or → REJECTED only
alter type seller_status add value if not exists 'INQUIRY';

-- 2. provenance + the shop facts a web form collects before any vendor row exists
alter table sellers.sellers
  add column source text not null default 'app',
  add column inquiry_category app_brand,                    -- becomes each vendor's app on completion
  add column inquiry_platform_fee_pct smallint,             -- the number the call-back opens with
  add column inquiry_notes text,                            -- what the merchant wrote (≤500 bytes)
  add column shop_photos jsonb not null default '[]',       -- [{"assetId","key"}], AVIF only
  add column inquiry_stage text not null default 'NEW',     -- NEW/CONTACTED/APPROVED/REJECTED
  add column inquiry_assigned_to text not null default '',  -- admins.portal_users id; '' = unclaimed
  add column inquiry_assigned_at timestamptz;
alter table sellers.sellers add constraint sellers_inquiry_stage_chk
  check (inquiry_stage in ('NEW','CONTACTED','APPROVED','REJECTED'));
alter table sellers.sellers add constraint sellers_source_chk check (source in ('web','app'));

create index sellers_district_status_created_idx
  on sellers.sellers (district_code, status, created_at desc);
create index sellers_inquiry_queue_idx
  on sellers.sellers (district_code, inquiry_stage, created_at desc) where status = 'INQUIRY';

-- 3. shop-front gallery on the vendor row (parallel arrays: AVIF keys + media ids)
alter table directory.stores
  add column photo_keys text[] not null default '{}',
  add column photo_asset_ids text[] not null default '{}';

-- 4. shop-front galleries have their own media owner type (not STORE logo/banner, not private KYC)
alter table media.assets add constraint media_assets_owner_type_chk check (
  owner_type in ('','PRODUCT','STORE','MENU','BRAND','BANNER','AVATAR','PRESCRIPTION','KYC','QR','SHOP')
);

-- 5. surviving leads become INQUIRY rows, then the table goes
insert into sellers.sellers (…, status, source, inquiry_category, inquiry_platform_fee_pct, …)
select …, case when l.status = 'REJECTED' then 'REJECTED' else 'INQUIRY' end, 'web', … from seller_leads l;
drop table sellers.seller_leads;
```

- **`inquiry_stage` is not `status`.** `status` is the merchant lifecycle (`INQUIRY` → `PENDING_REVIEW`
  → `ACTIVE`/`REJECTED`); `inquiry_stage` is the operator's call-back progress and can be `CONTACTED`
  while the row is still `INQUIRY`. A decision moves `status`, never the other way round.
- **Transition rules (enforced in `internal/sellers`):** `INQUIRY → PENDING_REVIEW` and
  `INQUIRY → REJECTED` are the only moves out of `INQUIRY`. `INQUIRY → ACTIVE` / `SUSPENDED` is a
  `409 not_an_application` — an enquiry has no KYC documents, so it cannot be activated. Likewise
  `POST /sellers/{id}/verify-kyc` and `POST /sellers/{id}/kyc` refuse an `INQUIRY` row.
- **Promotion, not duplication:** `POST /sellers` matches an open enquiry on contact phone or email
  (`Repo.matchOpenInquiry`) and **updates that row** to `PENDING_REVIEW` / `source = 'app'`, keeping
  `inquiry_*` as the historical record and seeding the vendor's gallery from `shop_photos` when the
  application brings no new photos. One merchant, one row, one id from first enquiry to live seller.
- **No `user_id` still has a portal surface:** `GET /sellers/me` reads by `user_id` for a customer-app
  caller, so a web enquiry (which has none) can never surface as *that* caller's application. A portal
  `SELLER` credential reads by its token's `seller_id` instead (`Repo.GetBySellerID`), so the seller app
  and the web console always answer their own row — whichever route created it — instead of `404`.
- **Shop photos are AVIF only.** They are `media.assets` rows with `owner_type = 'SHOP'`, `kind =
  'PUBLIC'`, claimed inside the same transaction that writes the seller row — so a row can never point
  at an asset the submitter did not upload. Bytes are produced solely by `POST /media/avif`
  (`internal/platform/imgconv`, gen2brain/avif over wazero); non-AVIF drafts are rejected by
  `media.Repo.Claim`.
- **At least one picture, at most five**, on both surfaces (landing page and app). The gateway enforces
  it for a web enquiry and per vendor for an application.
- **Abuse:** `ip_hash` is a 64-bit hex prefix of the submitter IP (never plaintext), and the per-IP
  daily counter for `POST /public/sellers` lives in Valkey
  (`faazio:v1:sellers:apply:{ipHash}:{yyyymmdd}`, 5/day, fail-open). The anonymous write has no
  `admins.audit_logs` row because that table's `actor_role` check only accepts seller/admin roles.
- **District resolution:** the landing page resolves codes client-side via the public
  `GET /public/geo/states` and `GET /public/geo/districts` masters; the gateway still rejects an
  unknown or state-mismatched code (`400 unknown_district` / `400 bad_request`).
- **Reproducible:** additive and re-runnable except the final `drop table`, which is `if exists` and
  guarded by the carry-over insert above it.

### 12.42 District master is the single writable source of truth (migration `0114`)

**Authority:** `monolith-breakdown.md` §1 (districts row), `user-interaction-workflow/seller/web-portal/super-admin-district-coverage.md`.

`0046` seeded `admins.district_master` read-only, so adding a district needed a migration + a gateway
deploy while `internal/platform/geo` carried a hardcoded copy. `0114` closes that loop: the table is
now the one writable master, and the Go mirror is a read-through cache of it.

```sql
alter table admins.district_master
  add column if not exists updated_at timestamptz;   -- backfilled to created_at, then not null
create trigger touch_updated_at before update on admins.district_master
  for each row execute function util.touch_updated_at();   -- the generic 0014 helper
create index district_master_state_all_idx
  on admins.district_master (state_code, district_name);   -- includes inactive rows

-- RLS: SELECT stays open to authenticated (seller-onboarding picker reads it directly);
-- INSERT/UPDATE/DELETE are SUPER_ADMIN only (district creation is platform governance,
-- never district-scoped). The gateway service_role remains the production writer.
create policy district_master_insert on admins.district_master for insert to authenticated
  with check (coalesce(auth.jwt() ->> 'app_role', '') = 'SUPER_ADMIN');
create policy district_master_update on admins.district_master for update to authenticated
  using (coalesce(auth.jwt() ->> 'app_role', '') = 'SUPER_ADMIN')
  with check (coalesce(auth.jwt() ->> 'app_role', '') = 'SUPER_ADMIN');
create policy district_master_delete on admins.district_master for delete to authenticated
  using (coalesce(auth.jwt() ->> 'app_role', '') = 'SUPER_ADMIN');
```

- **Write path (SUPER_ADMIN only):** `POST /admin/districts`, `PUT /admin/districts/{code}`,
  `PATCH /admin/districts/{code}/toggle`, `DELETE /admin/districts/{code}` in `internal/districts`.
  Shape checks mirror the table's `CHECK` constraints (`^[A-Z]{2}[A-Z0-9]{1,3}$` code — widened by
  `0127`, see §12.45 — name ≤80 chars,
  `char(2)` state) and the state must exist in `admins.states` (or be a coverage state), so adding a
  state stays data-only. A duplicate code is `409`; an invalid payload is `400`.
- **Read path (unchanged):** `GET /geo/districts?state=` returns active rows for any signed-in
  account (the seller picker). The new `GET /admin/districts` returns every row — including
  deactivated — with `isActive`/`createdAt`/`updatedAt` for the SUPER_ADMIN coverage page.
- **Delete is hard-blocked by reference:** `0047` (`sellers.sellers`), `0048`
  (`admins.district_admins`, `admins.portal_users`) and `0055`
  (`payments.delivery_manual_payouts`) FK the master `ON DELETE RESTRICT`, so a district with live
  sellers/admins/payouts returns `409 district_in_use`. `0049`/`0111` use `ON DELETE SET NULL` and are
  harmless. The correct retirement for a referenced district is `is_active = false`.
- **In-process mirror:** `internal/platform/geo` boots from `Init(pool)` (the embedded seed is only the
  no-database fallback) and every write calls `Reload`, so a new district validates for onboarding and
  district scoping without a restart. A deactivated district stays a valid code (existing references
  resolve) but is hidden from the picker read.
- **Audit:** each write records `DISTRICT_CREATE|UPDATE|DELETE|TOGGLE` on `admins.district_master`
  through `contracts.AuditWriter` (best-effort, same pattern as the category taxonomy).

### 12.43 GST rate master + mandatory per-category GST (migrations `0116`–`0120`)

### 12.44 Inventory lot metadata (0123)

**Authority:** `monolith-breakdown.md` §1 (`inventory` row), `web-portal.md` (stock UI), `user-interaction-workflow/seller/catalog/inventory.md`.

The `inventory.stock` table now carries two optional columns for regulated products:

```sql
ALTER TABLE inventory.stock
  ADD COLUMN batch_no TEXT,
  ADD COLUMN expiry_date DATE;
```

* `batch_no` – free‑form identifier for the lot (e.g. `B‑001`).
* `expiry_date` – ISO‑8601 date; rows with a past date are considered **unavailable** on every read (public product view, seller console, checkout decrement). The gateway treats an empty string as `NULL`, preserving existing rows.

All reads (`GET /seller/inventory`, `GET /seller/pricing`, public product read) compute `available && (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)`. The seller UI shows the batch and expiry in the inventory sheet; clearing `expiry_date` restores availability without touching `available`.

*Server‑side enforcement:* `inventory.stock` RLS policy (`stock_rls`) already restricts reads to the owning seller; the new columns are part of the same policy.

*Client‑side:* the retail view (`src/components/sellers/inventory/retail-view.tsx`) renders a **Lot** button for each row, opening a sheet to edit `batch_no` and `expiry_date`. The write API (`PUT /seller/inventory/{productId}`) accepts these fields as optional strings.

*Cache:* stock rows are cached under `faazio:v1:catalog:product:{id}`; changes to `batch_no` or `expiry_date` purge the same cache keys as quantity updates.

**Authority:** `monolith-breakdown.md` §1 (`tax` row), `web-portal.md` (GST rates + Categories pages),
`user-interaction-workflow/seller/web-portal/super-admin-gst-rates.md`,
`user-interaction-workflow/seller/web-portal/super-admin-categories.md`.

`0051`'s `tax.tax_rates` was a free-form `(sector, category)` name match: a listing's charged rate
depended on a string agreeing between the product row and the master, and the master allowed only
`0/5/12/18/28`. It is **dropped** (`0117`) and replaced by two tables: a named GST slab pick-list per
sector, and one mandatory link row per taxonomy category.

```sql
-- 0116: standalone (no transaction — `alter type ... add value` cannot run inside one)
alter type app_brand add value if not exists 'MAIN_APP_HEADER';

-- 0117
drop table if exists tax.tax_rates;

-- 0118: the GST slab pick-list. `name` is the human slab label; `gst_rate_pct` is the number.
CREATE TABLE tax.gst_rate_categories (
  id          TEXT PRIMARY KEY,              -- 'gst-pharma-general' / 'gst-mart-fresh'
  name        TEXT NOT NULL,                 -- e.g. 'Pharma — General Medicines'
  sector      app_brand NOT NULL,            -- FOOD | MART | PHARMA | MAIN_APP_HEADER
  gst_rate_pct SMALLINT NOT NULL CHECK (gst_rate_pct IN (0,5,12,18,28,40)),
  is_active   BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by  TEXT NOT NULL DEFAULT '',
  UNIQUE (sector, name));
CREATE INDEX gst_rate_categories_sector_idx ON tax.gst_rate_categories (sector, is_active);

-- 0119: exactly one GST link per taxonomy category (PK = category_id).
CREATE TABLE tax.category_gst_rates (
  category_id         TEXT PRIMARY KEY
                      REFERENCES taxonomy.categories(id) ON DELETE CASCADE,
  gst_rate_pct        SMALLINT NOT NULL CHECK (gst_rate_pct IN (0,5,12,18,28,40)),
  gst_rate_category_id TEXT NOT NULL
                      REFERENCES tax.gst_rate_categories(id) ON DELETE RESTRICT,
  is_active           BOOLEAN NOT NULL DEFAULT true,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by          TEXT NOT NULL DEFAULT '');
CREATE INDEX category_gst_rates_rate_idx ON tax.category_gst_rates (gst_rate_category_id);
```

- **Why the rate is copied onto the link:** `gst_rate_pct` is denormalised from the slab so a later
  slab re-rate never silently re-prices historical categories; the superadmin re-rates a category
  explicitly. `ON DELETE RESTRICT` on `gst_rate_category_id` makes "delete a slab still in use" a
  `409`, never an orphan.
- **`MAIN_APP_HEADER` (`0116`):** the new `app_brand` value is the standalone main-app header pool —
  a header-only category (e.g. "Electronics") belongs to no vendor sub-app and drills into its own
  sub-categories. It is never written on a product or a seller; `primaryHeader` maps it to its own
  curated header label and the rail query excludes header-only children (`parent_id is not null`) so
  they are reached only through the parent's drill-in.
- **FOOD is pinned:** every FOOD category resolves to `gst-food-standard` (5%) and the write path
  rejects any other slab for a FOOD row, so a food listing can never be charged a non-5% slab.
- **Backfill (`0120`):** one link row per existing category, keyword→slab lateral mapping
  (priority-ordered), defaults MART / `MAIN_APP_HEADER` → `gst-mart-packaged`, PHARMA →
  `gst-pharma-general`, FOOD → `gst-food-standard`; `on conflict do nothing`, and a `raise notice`
  lists the rows that fell through to a default so they can be re-rated deliberately. Seeded slabs:
  `gst-food-standard`, `gst-pharma-{general,devices,lifesaving,otc,cosmetics}`,
  `gst-mart-{fresh,packaged,household,aerated}`.
- **Seed (`0001_seed.sql`):** migrations run before the seed on a fresh deploy, so the seed appends
  the same default link rows (`on conflict do nothing`) after inserting the taxonomy.
- **Checkout resolution:** `internal/checkout` selects the active `tax.category_gst_rates` map and
  resolves a line by `catalog.products.taxonomy_category_id` — FOOD → `taxmath.FoodGSTRate` (5%),
  a mapped category → its copied rate, an unmapped product → `taxmath.DefaultProductGSTRate`. No name
  matching, no `tax.tax_rates` read.
- **Read/write API:** public `GET /tax/categories` now returns one row per taxonomy category with its
  GST (`taxRateId` = the category id, `sector`, `category`, `gstRatePct`, `isActive`) so the seller
  product picker reads the same value checkout charges. SUPER_ADMIN: `GET|POST
  /admin/tax/gst-rate-categories`, `PUT|DELETE /admin/tax/gst-rate-categories/{id}`, `GET
  /admin/tax/category-gst-rates`, `PUT /admin/tax/category-gst-rates/{id}` (delete is a soft
  deactivate, refused with `409` while any category still links the slab). The   `0115`
  `GET|PUT /admin/tax/settings` route is gone; `tax.platform_settings` is read directly by checkout.

### 12.45 All-India district master keyed on Google `place_id` (migration `0127`)

**Authority:** `monolith-breakdown.md` §1 (districts), `user-interaction-workflow/seller/onboarding/seller-web-intake.md`,
`user-interaction-workflow/seller/web-portal/super-admin-district-coverage.md`.

`0046` seeded 42 districts (TN 38 + PY 4) resolved by matching a **free-text name**. Names drift
("Bengaluru"↔"Bangalore", "Trichy"↔"Tiruchirappalli"), so a reverse-geocoded label could not reliably
identify a row — and the landing page read Google's `administrative_area_level_2`, which in India is
the **division** ("Bangalore Division", "Mandi Division"), not the district. `0127` fixes both: the
table is seeded with all 36 states/UTs and keyed on the district's durable Google `place_id`.

```sql
-- 1. width: 36 districts/state was impossible (UP 75, MP 55, BR 38); widen the code CHECK
alter table admins.district_master drop constraint if exists district_master_district_code_check;
alter table admins.district_master add constraint district_master_district_code_check
  check (district_code ~ '^[A-Z]{2}[A-Z0-9]{1,3}$');
alter table admins.portal_users drop constraint if exists portal_users_district_code_check;
alter table admins.portal_users add constraint portal_users_district_code_check
  check (district_code is null or district_code ~ '^[A-Z]{2}[A-Z0-9]{1,3}$');

-- 2. the durable identity: unique when present, NULL when Google cannot resolve the district
alter table admins.district_master add column if not exists google_place_id text;
create unique index district_master_google_place_id_key
  on admins.district_master (google_place_id) where google_place_id is not null;

-- 3. seed 777 districts across all 36 states/UTs; the 42 legacy codes are preserved (upsert on PK)
--    and only Tamil Nadu + Puducherry are is_active = true — live coverage is unchanged.
```

- **Level discipline (the trap):** `administrative_area_level_1` = state/UT,
  `level_2` = **division**, `level_3` = **district**. `place_id` is never on `address_components`, so
  the client reverse-geocodes a second time with `result_type=administrative_area_level_3` and takes
  that result's own `place_id`. The **reverse** id is authoritative (a real visitor's pin is
  reverse-geocoded); forward ids differ for the same district (e.g. Kolkata), so the seed stores the
  reverse id where one exists.
- **Codes:** legacy 3-char codes (`TNA`, `PY0`) are frozen forever — they are FK targets for
  `sellers.sellers`, `admins.district_admins`, `admins.portal_users`, `payments.*` and leads. New
  districts get `STATE+NN` (`UP01`…`UP75`), valid only because the CHECK was widened here.
- **Write path:** unchanged (`0127` seeds data only). `internal/districts` `codePattern` and the
  portal's `CODE_PATTERN` both widened to `^[A-Z]{2}[A-Z0-9]{1,3}$` to match.
- **Read/resolve path:** `internal/platform/geo` carries `GooglePlaceID` plus a `byPlaceID` index;
  `internal/sellers` resolves a public lead by `districtPlaceId` **first**, then `districtCode`, then
  `districtName`, so a lead lands on the exact district even when the label is misspelled.
- **Reproducible:** `scripts/gen-district-seed.mjs` (geocode + reverse round-trip verification;
  777/777 districts verified) and `scripts/gen-district-migration.mjs` (SQL generator) regenerate the
  migration; an `ALIASES` map absorbs official renames. Unresolvable districts (J&K/Ladakh return no
  administrative components) keep a NULL `google_place_id` rather than a wrong one.

### 12.46 District-admin vertical scope + invite lifecycle (migrations `0130` + `0131`)

**Authority:** `monolith-breakdown.md` §1 (`admins` row), `web-portal.md` (unified district-admin
creation), `user-interaction-workflow/seller/web-portal/district-admin-roster.md`,
`server-gateway-plan.md` (portal identity writes).

`0130` gives each `admins.district_admins` row a per-vertical scope so an admin can be granted exactly
the verticals they run in their district; `0131` turns the login hand-over invite-driven — the creator
mints the login in a pending state with a single-use, time-bound token and the invitee sets their own
password. Cardinality is unchanged: `district_admins.district_code` is still a plain FK (not unique),
so a district can have several admins.

```sql
-- 0130: per-vertical access, defaults TRUE so pre-0130 rows keep their current access
alter table admins.district_admins
  add column if not exists mart_access   boolean not null default true,
  add column if not exists food_access   boolean not null default true,
  add column if not exists pharma_access boolean not null default true;
create index district_admins_vertical_idx
  on admins.district_admins (district_code, mart_access, food_access, pharma_access)
  where district_code is not null;

-- 0131: invite lifecycle for a DISTRICT_ADMIN portal login (token stored hashed, mirroring 0098)
alter table admins.portal_users
  add column if not exists invite_status text not null default 'active'
    check (invite_status in ('pending', 'active', 'expired')),
  add column if not exists invite_token_hash text,
  add column if not exists invite_expires_at timestamptz;
create unique index portal_users_invite_token_uniq
  on admins.portal_users (invite_token_hash) where invite_token_hash is not null;
update admins.portal_users set invite_status = 'active'
 where invite_status <> 'active' and deleted_at is null;   -- existing logins keep working
```

- **Vertical scope** is written by `POST /district-admins` and `PUT /district-admins/{id}` (nil/false
  defaults grant every vertical for older portal builds) and read back on `GET /district-admins`
  (`martAccess`/`foodAccess`/`pharmaAccess`). At portal sign-in the flags are minted into the access
  token as `vertical_scoped` + `mart_access`/`food_access`/`pharma_access`, so the gateway enforces
  them without a DB round-trip (`auth.CanAccessVertical` / `auth.AllowedVerticals`). A login with no
  roster row (or a pre-0130 token) carries no scope claim and keeps full access.
- **Invite state** lives on the login row, never on the roster row: `invite_status = 'pending'` with a
  **SHA-256 `invite_token_hash`** (the raw capability token is returned once to the creator and never
  stored or logged) and a 7-day `invite_expires_at`. A pending row carries a throwaway password hash so
  it cannot authenticate; `portal.login` refuses a pending row with the same generic
  `invalid_credentials` as a wrong password (no enumeration). Acceptance (`POST
  /district-admins/accept-invite`) hashes the token, requires `pending` + unexpired + live, sets the
  invitee's password, clears the token, and flips the row to `active` in one guarded update (a
  concurrent second accept loses the race). A superadmin password reset supersedes an outstanding
  invite (same columns cleared).
- **Resend** (`POST /district-admins/{id}/resend-invite`) rotates hash + expiry for a still-pending
  invite; the previous link stops working immediately.

### 12.47 Customer location + pincode-based customer code (migration `0132`)

**Authority:** `monolith-breakdown.md` §1 (checkout/admins rows),
`user-interaction-workflow/seller/web-portal/super-admin-users.md`,
`user-interaction-workflow/customer/onboarding/location-picker.md`.

`checkout.users.state_code` was only ever written by tests/seed — the mobile app never sent the state
it reverse-geocodes at onboarding, and there was no district or pincode column at all. `0132` adds the
real location facts and a stable visible customer id while keeping the immutable `user_id` as the FK
key (orders/payments/rewards/blood/tax all reference it):

```sql
alter table checkout.users
  add column if not exists pincode       text,
  add column if not exists district_code text,
  add column if not exists customer_code text;

alter table checkout.users add constraint users_pincode_format
  check (pincode is null or pincode ~ '^[0-9]{6}$');
create unique index users_customer_code_uniq
  on checkout.users (customer_code) where customer_code is not null;
create index users_district_idx on checkout.users (district_code);

create or replace view checkout.users_admin with (security_invoker = on) as
  select u.user_id, u.name, u.state_code, u.created_at,
         count(o.order_id)::int4               as orders_count,
         coalesce(sum(o.total_paisa),0)::int8  as spend_paisa,
         max(o.placed_at)                      as last_order_at,
         u.phone, u.district_code, u.pincode, u.customer_code
    from checkout.users u
    left join checkout.orders o on o.user_id = u.user_id
   group by u.user_id, u.name, u.state_code, u.created_at, u.phone,
            u.district_code, u.pincode, u.customer_code;
```

`PUT /profile/location` (`internal/checkout`) writes the state/district/pincode the app reports for a
serviceable origin. The district is validated against `admins.district_master` and the state is
derived from the master — a client can never store a mismatched pair. When a 6-digit pincode and the
account phone are both known, the gateway mints `customer_code = 'fa' + pincode + last10(phone)` once
(stable across later moves; the separate location columns keep tracking the latest origin). Account
deletion clears `customer_code`/`district_code`/`pincode` with the other PII so a re-registered phone
can reuse the code. `GET /customers` gains `district`, `offset` and a paged envelope
(`items/total/totalOrders/totalSpendPaisa/limit/offset`), and its search also matches `customer_code`
and `pincode`. Idempotent and re-runnable.


### 12.48 District master soft delete + 7-day trash (migration `0134`)

**Authority:** `monolith-breakdown.md` §1 (districts row),
`user-interaction-workflow/seller/web-portal/super-admin-district-coverage.md`,
`server-gateway-plan.md` (district write API).

The coverage board's delete was an immediate hard delete: no undo, no audit-visible trash. `0134`
gives a district the same 7-day undo window as credentials (`0128`) and catalogue products (`0089`).
A trashed district is hidden from the picker, the admin live list and the `internal/platform/geo`
mirror, but it remains a valid FK target for rows already pointing at it.

```sql
alter table admins.district_master
  add column if not exists deleted_at timestamptz,
  add column if not exists delete_reason text not null default ''
    check (octet_length(delete_reason) <= 500);
create index district_master_deleted_idx
  on admins.district_master (deleted_at) where deleted_at is not null;

-- Purge skips rows still referenced by the RESTRICT FKs (0047/0048/0055).
create or replace function admins.purge_deleted_districts(max_age interval default '7 days')
returns integer language plpgsql as $$ ... delete ... where deleted_at < now() - max_age
  and not exists (sellers.sellers / admins.district_admins / admins.portal_users /
  delivery.delivery_orders) ... $$;
```

- **Delete is soft:** `DELETE /admin/districts/{code}?reason=` sets `deleted_at = now()`,
  `delete_reason`, `is_active = false`. A district still referenced by sellers, district admins,
  portal logins or delivery orders is refused (`409 district_in_use`) — deactivate it instead.
- **Trash + restore:** `GET /admin/districts/trash` lists trashed rows newest-first with `deletedAt`,
  `deleteReason`, `purgeAt`; `POST /admin/districts/{code}/restore` clears the flag and leaves the
  row deactivated. A restore after the window is `410 trash_expired`.
- **Permanent delete:** `DELETE /admin/districts/{code}/permanent` removes one trashed, unreferenced
  row now (the console's "Delete forever"). It is refused with `409 district_in_use` otherwise.
- **Purge:** the hourly `districts.Purger` (gateway worker) runs `PurgeDeleted` with the 7-day
  window; the optional `admins.purge_deleted_districts` pg_cron function is the out-of-band
  alternative. Referenced trashed rows are skipped until their references go away.
- **Reads:** `GET /geo/districts` and `GET /admin/districts` both filter `deleted_at is null`; the
  geo mirror's `Reload` does too, so a new seller cannot select a trashed district.
- **Audit:** `DISTRICT_DELETE`, `DISTRICT_RESTORE` and `DISTRICT_PURGE` on `admins.district_master`.

### 12.49 Seller document requests (migration `0147`)

**Authority:** `monolith-breakdown.md` §1 (sellers row),
`user-interaction-workflow/seller/onboarding/kyc-documents.md`,
`FAAZIO_USER_FLOW_GUIDE.md` §2.16.

The admin seller-review page used to let a district/super admin replace a KYC document themselves
(re-uploading from the admin browser). `0147` replaces that with a request: the admin asks the
applicant to re-upload, and the applicant fulfils it from the customer-app **Sell with us** screen.

```sql
create table sellers.document_requests (
  request_id       text primary key,
  seller_id        text not null references sellers.sellers (seller_id) on delete cascade,
  doc_type         kyc_doc_type not null,
  status           text not null default 'PENDING'
                     check (status in ('PENDING', 'FULFILLED', 'CANCELLED')),
  note             text not null default '',
  requested_by     text not null default '',
  requested_at     timestamptz not null default now(),
  fulfilled_at     timestamptz,
  fulfilled_kyc_id text
);
create unique index seller_document_requests_one_pending_idx
  on sellers.document_requests (seller_id, doc_type) where status = 'PENDING';
```

- **Admin ask:** `POST /sellers/{id}/document-requests` creates (or refreshes) one `PENDING` row per
  `seller_id + doc_type`; the partial unique index makes repeated taps idempotent. The applicant is
  notified via `contracts.Notifier.Enqueue` (`SELLER_DOC_REQUEST`).
- **Applicant fulfilment:** `GET /sellers/me/document-requests` lists the caller's `PENDING` rows;
  `POST /sellers/me/document-requests/{id}/fulfill` (body `{fileKey, assetId}`) writes a new
  `sellers.kyc_documents` row of that type (delete-then-insert, unverified so it re-enters review) and
  flips the request to `FULFILLED` in one transaction. For a licence type (`FSSAI`, `SHOP_LICENSE`,
  `DRUG_LICENSE`) the same transaction also writes the shop row the review card renders —
  `directory.stores.fssai_cert_key` / `fssai_cert_asset_id` (FOOD and MART; the Mart registration
  certificate shares the fssai pair) or `drug_license_cert_key` / `drug_license_cert_asset_id` (PHARMA).
  Without that second write a fulfilled re-upload stayed invisible on the card.
- **Shop photos (`0158`):** `SHOP_PHOTO` joins `kyc_doc_type` and `store_id` (nullable,
  `directory.stores.id`) says which shop the ask targets. The buyer-side screen is the same Sell with
  us capture; fulfilment **appends** `{fileKey, assetId}` to that shop's
  `directory.stores.photo_keys` / `photo_asset_ids` instead of touching `kyc_documents`, then marks the
  request `FULFILLED` with `fulfilled_kyc_id` null.
- **Licence requests (`0198`):** `DRUG_LICENSE` joins `kyc_doc_type` (PHARMA). A licence request may
  carry `store_id`; when it does, the gateway checks the shop belongs to the seller and that its brand
  matches the class (FOOD → `FSSAI`, MART → `SHOP_LICENSE`, PHARMA → `DRUG_LICENSE`). A fulfilment with
  no shop falls back to the seller's first shop of that brand. On submit, `fssaiNumber` /
  `fssaiFileKey` / `fssaiAssetId` (and the drug-licence trio) are all-or-none, so a licence can never be
  saved without a previewable asset id. `0198` also backfills the newest fulfilled licence of each class
  onto shops whose `*_cert_asset_id` was still empty.
- **Admin read:** `GET /sellers/{id}` now carries `documentRequests` so the review page shows which
  asks are open and hides the **Request** action once one is pending.

### 12.50 SDUI layout control plane (migration `0148`)

**Authority:** `monolith-breakdown.md` §1 (SDUI control plane paragraph),
`docs/architecture/caching-cloudflare-valkey.md` §5 (`sdui:screen:*`),
portal page `/admin/super/layouts`.

Supabase Postgres tables in `admins` — the **only** SDUI layout authority (the Mongo `sdui_layouts`
collection described in §8.1 is retired; nothing writes or reads it):

- `admins.sdui_layout_versions` — append-only, one row per published version: `id`, `vertical`,
  `screen`, `district_id` (NULL = PAN_INDIA), `version_num`, `layout_json` (JSONB, schema 1.2,
  validated server-side before insert), `published_by`, `published_at`. Unique
  `(vertical, screen, coalesce(district_id,'PAN_INDIA'), version_num)`.
- `admins.sdui_layout_pointers` — the live pointer per `(vertical, screen, coalesce(district_id,'PAN_INDIA'))`:
  `version_id` FK, `epoch` (bumped on every publish/rollback so clients can poll cheaply),
  `updated_at`. Seeded with the FOOD PAN_INDIA layout.

Writes go through `POST /admin/sdui/layouts/publish` / `rollback` (`internal/sdui/control_repo.go`,
transactional); reads through `GET /sdui/layout` / `GET /sdui/epoch`.

**One hero per surface (migrations `0159`, `0231`).** A layout may hold only one
`HERO_PROMO_BANNER` for its screen; the app renders the first live hero by `priority`, so a second
hero at a lower priority (e.g. the `0148` bootstrap `hero_rush_091`) would outrank the published
poster. `0159` therefore: (1) applies the `0152`/`0153` ad-server retirement that never reached
production (all banner/contextual `ads.placements.is_active = false`, their LIVE `ads.campaigns` rows
`REJECTED`), (2) keeps only the canonical `hero_<vertical>` widget at priority 1 in every live layout
and appends a new immutable version (history preserved), and (3) drops a district override that has
no canonical hero so the district falls back to PAN_INDIA. The portal's `withHero`
(`client/web/platform/src/lib/sdui/hero.ts`) evicts any other hero on publish, so the invariant holds
for new publishes too. Migration `0231` finishes the consolidation: it removes the retired
`heroCarousel` section and the legacy hero ids (`adBanner`/`martHero`/`foodHero`/`pharmaHero`) from
`payload.sections`, strips the retired `banners` key from remaining sections, and converts the first
real poster of a stored hero section into the canonical hero widget when the widget plane had none
(existing widget posters win). `0231` appends a new immutable version per touched scope and bumps the
pointer epoch; idempotent on re-run. `0153` is a fresh-DB bootstrap only — its fixed `version_num`
seeds collide with `sdui_layout_versions_scope_version_idx` once a layout exists.

### 12.51 One shop per seller, no business name (migrations `0149`, `0150`)

- `0149` (`stores_one_per_seller_uniq`) — a seller account owns exactly one
  `directory.stores` row; the account is brand-agnostic and the shop carries the identity.
- `0150` — drops `sellers.sellers.business_name`. The account's display name is now derived:
  the first shop's name with the owner name as fallback (`sellers.repo` selects it as
  `shop_name` and the JSON field is `shopName`). `PATCH /sellers/{id}` no longer accepts or
  writes a business name; the merchant-owned shop name is not admin-editable.

### 12.52 Seller insights — product views + payout cycle (migration `0151`)

**Authority:** `monolith-breakdown.md` §1 (`analytics`, `catalog`, `sellers` rows); portal pages
`/admin/super/sellers/[id]`, `/admin/super/product-views`, `/seller/settings` (Bank tab).

- `catalog.product_views` — one row per product visit from the customer app (`POST
  /product/{id}/view`): `product_id`, `store_id`, `seller_id` (resolved from the product, never from
  the request), `customer_id`, `viewed_on` (IST date), `viewed_at`. The partial unique index
  `(product_id, customer_id, viewed_on) where customer_id is not null` collapses a signed-in
  customer's repeat views on the same IST day; guest rows are never deduped. No FK to
  `catalog.products` — deleting a product must not erase historical traffic. Indexes on
  `(store_id, viewed_on)`, `(product_id, viewed_on)`, `(seller_id, viewed_on)`, `(viewed_on)`.
- `sellers.sellers.payout_cycle` — `text not null default 'WEEKLY'`, checked to
  `WEEKLY | MONTHLY`. The seller sets it in the portal (`GET`/`PUT /seller/payout-cycle`);
  superadmins read it on the seller ledger (`GET /admin/sellers/{id}/ledger`).
- Reads: `GET /admin/sellers/{id}/ledger?days=` (per-store fee, per-product views/orders/GMV/fee,
  IST-daily series, totals, payout cycle) and `GET /admin/product-views?days=` (daily visits,
  per-store views vs orders). Both SUPER_ADMIN only.

### 12.53 Voice search aliases — food phonetics (migration `0161`)

**Authority:** `monolith-breakdown.md` §1 (`search` + `catalog` rows);
`caching-cloudflare-valkey.md` §5 (voice key/TTL); `cmd/voicegen` + `internal/voice`.

- `catalog.products` and `directory.menus` gain `name_ml`, `name_te`, `name_hi` (all
  `text not null default ''`) and `phonetic_aliases` (`text not null default ''`).
- Two GIN trigram indexes — `products_voice_search_trgm_idx` and `menus_voice_search_trgm_idx` — cover
  `lower(name || ' ' || name_ta || ' ' || name_ml || ' ' || name_te || ' ' || name_hi || ' ' ||
  phonetic_aliases)`. The query uses the pg_trgm `word_similarity` operator (`<%`) with a
  transaction-local threshold of 0.3, so a short spoken word matches inside the long alias blob.
- `phonetic_aliases` is generated by `cmd/voicegen` (streams the Aksharantar `tam`/`mal`/`tel`/`hin`
  archives + `archive/indian_food.csv`, keeps only food rows, prefers the curated Dakshina source per
  dish) into `internal/voice/food_phonetics.json` (~100 KB), embedded in the Go binary. No raw corpus
  is imported.
- Writes: seller product create/edit (`catalog.CreateProduct`/`UpdateProduct`) and menu upsert
  (`directory.UpsertMenu`) call `voice.Enrich(name)` and store the joined aliases. Reads:
  `GET /search/voice?q1=&q2=&q3=&app=` in `internal/search`.
### 12.54 Rewards — server-driven milestones + per-vertical earn rates (`0162`, `0163`)

**Authority:** `monolith-breakdown.md` §1 (rewards row);
`caching-cloudflare-valkey.md` §5 (rewards view TTL); portal page `/admin/super/rewards`.

- `0162` — `rewards.rates.milestone_6_percent` (`int4 not null default 5`, 0–90) replaces the frozen
  5% day-6 milestone constant; the day-7 percent stays `discount_card_percent`. `rewards.ledger`
  gains `streak_day` (`int4 null`) so a STREAK entry records which streak day it reached — the
  superadmin "streak achievers" view (`GET /rewards/achievers?milestone=`) reads it.
- `0163` — `rewards.rates` gains `earn_mart_rate` / `earn_food_rate` / `earn_pharma_rate`
  (`smallint not null default 1000`, 1–10000 = rupees spent per coin) and `redeem_app`
  (`app_brand not null default 'FOOD'`). `coin_earn_rate` stays as the fallback for an order with
  no app snapshot. The seeded `default` row is backfilled once to Mart ₹100 / Food ₹50 / Pharma ₹50
  (only while all three still sit at the 1000 fallback, so an admin edit survives a re-run).
- Earn: `checkout` passes the order's app_brand to `contracts.RewardsWriter.Earn`, which snapshots
  the resolved rate on the ledger entry; the rate row never rewrites past entries.
- Spend: `POST /orders` rejects `coinsRedeemed > 0` when the order's app is not `redeem_app`
  (`400 coins_not_redeemable`), in addition to the existing balance check.
- Reads/writes: `GET /rewards` returns `earnRates` + `milestones`; `GET`/`PUT /rewards/rates` in
  `internal/rewards` read/write all of the above; the portal page edits them. Idempotent and
  re-runnable.

### 12.55 District vertical availability + unavailable-page counters (migration `0178`)

**Authority:** `monolith-breakdown.md` §1 (districts row); customer
[sub-app-vertical-unavailable flow](../flows/INDEX.md);
portal [district-admin-roster flow](../flows/INDEX.md).

- The district's live verticals are **derived, not stored**: `mart_access`/`food_access`/`pharma_access`
  on `admins.district_admins` (`0130`) are the switch. A vertical is live in a district while at least
  one **active** district-admin row for the district holds it; a district with no active admin keeps
  all three live (so adding an admin never silently switches a district off). `GET /geo/districts`
  carries the result as `verticals: {mart, food, pharma}`.
- New table `admins.district_vertical_views` — `(district_code → admins.district_master ON DELETE
  CASCADE, vertical ∈ mart|food|pharma, viewer_hash = sha256(account id), views > 0,
  first_viewed_at, last_viewed_at)`, primary key `(district_code, vertical, viewer_hash)`, index
  `district_vertical_views_district_idx (district_code, vertical)`. No raw user id is stored; RLS is
  enabled with no policy so only the gateway's service role reads it.
- `POST /geo/district-verticals/view` (any signed-in account) re-derives availability server-side and
  either upserts one visit (`views + 1`) or, when the vertical is live again, deletes that district's
  counter and answers `{recorded:false}` — a stale client read can never inflate a cleared count.
- Reset: roster create/update/delete (`internal/admins`) and every view report delete the rows of
  every district+vertical that is currently live, so each switch-off starts from zero.
- Read: `GET /admin/district-verticals/views` (SUPER_ADMIN) returns
  `[{districtCode, vertical, viewers, views, lastViewedAt}]` grouped per district+vertical; the
  district-admins page polls it via the portal's `useLiveJson`.

### 12.56 Admin customer directory — newest-joined-first index (migration `0180`)

**Authority:** `monolith-breakdown.md` §1 (admins row), `caching-cloudflare-valkey.md` §5,
`user-interaction-workflow/seller/web-portal/super-admin-users.md`.

- `create index if not exists users_created_idx on checkout.users (created_at desc, user_id);`
  backs the portal's directory order (`order by created_at desc, user_id asc` in
  `internal/admins/repo.go Customers`), so page 1 is the latest sign-ups and pagination has a stable
  boundary. Same access model as `users_state_idx`/`users_district_idx`: service_role only, no grant
  changes; the view `checkout.users_admin` is unchanged.
- Applied from a developer terminal (`server/supabase/apply-migration.sh`), not run by Render.

### 12.57 Seller "Drain & Purge" — two-phase seller deletion (migration `0193`)

**Authority:** `monolith-breakdown.md` §1 (sellers row),
`user-interaction-workflow/seller/web-portal/super-admin-seller-deletion.md`.

Deleting a seller must hide them instantly but must never break a paid, still-moving order or a
receipt/tax audit. `0193_seller_drain_and_purge.sql` does that in two phases:

- **Status + audit columns.** `seller_status` gains `PENDING_DELETION`;
  `sellers.sellers.deletion_requested_at timestamptz` + `deletion_requested_by text` record who
  parked the account and when, and `sellers_pending_deletion_idx` (partial, on
  `deletion_requested_at where status = 'PENDING_DELETION'`) keeps the queue lookup cheap.
  `POST /sellers/{id}/cancel-deletion` restores the account to `ACTIVE` (or `SUSPENDED`) and sets its
  stores live again.
- **Queues.** `sellers.purge_queue (seller_id pk → sellers.sellers on delete cascade, queued_at)`
  holds drained sellers waiting for the transactional purge, and
  `media.purge_queue (id, bucket, object_key, reason, queued_at, unique(bucket, object_key))` holds
  R2 objects to delete once their `media.assets` rows are gone. `media.PurgeQueueDrainer` deletes a
  batch every minute through the configured R2 signer and removes a queue row only after a successful
  object delete; R2 failures leave the row for retry.
- **Trigger.** `orders_queue_seller_purge` / `checkout.queue_drained_seller_purges()` (after update of
  status on `checkout.orders`) inserts a `PENDING_DELETION` seller into `sellers.purge_queue` the
  moment their last live order leaves the live set (`Processing`, `Shipped`, `PACKED`, `ACCEPTED`,
  `OUT_FOR_DELIVERY`, `NEW`) — whichever surface ended it. `sellers.Drainer` scans parked
  `PENDING_DELETION` sellers every 5 minutes as the safety net.
- **Historical orders stay intact.** `checkout.order_items` gains
  `image_url text not null default ''` (one-time backfill from `catalog.products`) and
  `item_removed boolean not null default false`; `store_id` is `ON DELETE SET NULL` and the legacy
  `product_id`/`store_id` constraints are dropped, so a purge never raises `23503` and never edits a
  receipt. The frozen `name`, `variant`, `unit_price_paisa`, `qty`, `image_url` are the receipt.
  `product_id` stays **unfk'd** on purpose: it holds Food dish ids as well as Mart/Pharmacy product
  ids.
- **Money rows detach.** `payments.payouts.seller_id`, `payments.settlement_ledger.seller_id` and
  `ads.wallet_ledger.seller_id` become nullable with `ON DELETE SET NULL`, so GST/TCS/TDS totals,
  payouts and the ad wallet ledger stay auditable after the seller row is gone.
- Everything else the purge touches is hard-deleted inside one transaction in
  `sellers.PurgeCompletely` (`internal/sellers/purge.go`): catalogue rows, inventory, stores, menus,
  ads, media rows, KYC document requests, portal users/sessions, the seller row itself, then the
  owner's `checkout.users` row is reset to a plain customer.
- Applied from a developer terminal (`server/supabase/apply-migration.sh`), not run by Render.

### 12.58 Seller phone identity — one merchant, one live application (migration `0197`)

**Authority:** `monolith-breakdown.md` §1 (sellers row), `server-gateway-plan.md` §sellers,
`user-interaction-workflow/seller/onboarding/seller-web-intake.md`.

A landing-page application is written with `sellers.sellers.user_id = NULL`, so before `0197` the owner
phone was stored as typed (`9876543210`, `+91 98765 43210`, `098765-43210`) and the same merchant could
file the same application twice, or file it once and never find it again after installing the app.
`0197_seller_phone_identity.sql` makes the number the merchant identity:

- **Canonical value.** Every row's `sellers.sellers.phone` is rewritten to `+91XXXXXXXXXX` for a valid
  10-digit Indian national number; anything else keeps only its digits. The gateway now writes the
  same shape — `normalizeIndianPhone` (`server/gateway/internal/sellers/shared.go`) is applied on every
  seller write path (app, landing page, admin edit, shop add), so a value outside that rule cannot be
  stored by the server.
- **One shop phone per account, many accounts per owner phone (0233).** `0197`/`0232` keyed the
  owner phone to one active application (`sellers_phone_active_uniq`). `0233_multi_account_owner_phone.sql`
  drops that index and replaces it with the plain index `sellers_phone_digits_idx` on the same
  trailing-ten-digits expression: an owner number may now own many seller accounts, and what
  identifies one account is its **shop phone** (`directory.stores.phone`,
  `stores_phone_active_uniq`, 0232 — kept). Each account keeps its own contact email (its portal
  login) and its own payouts.
- **Dedupe before the index.** The migration first collapses existing collisions among non-`REJECTED`,
  non-`PENDING_DELETION` rows, keeping the row furthest through review (`ACTIVE` > `SUSPENDED` >
  `PENDING_REVIEW`, then most recently updated) and clearing `phone` on the losers, so the index
  applies on an existing database instead of aborting. The loser row, its shops, KYC rows and audit
  trail stay; the merchant is reached through the survivor.
- **Claim by phone.** `GET /sellers/me` (and the document-request routes) first try
  `user_id`; with no row, `Repo.ClaimByPhone` binds an application whose normalised phone equals the
  **verified** phone on the caller's Firebase token, and only when its `user_id IS NULL` (guarded in the
  `UPDATE`, so a second account can never take over a bound application). The claim sets
  `user_id`, `otp_verified = true` and `otp_verified_at`, and is audited as `SELLER_CLAIM`. A
  `PENDING_DELETION` row is never claimed.
- **Duplicate guard.** `POST /sellers` and `POST /public/sellers` both call
  `Repo.FindActiveConflict(shopPhone, contactEmail)`; a matching `PENDING_REVIEW` / `ACTIVE` /
  `SUSPENDED` row answers `409 application_already_exists` with
  `{status, businessName, maskedPhone, matchedField}` (`shop_phone` / `email` / `both`) and writes
  nothing. The owner phone is not a conflict — a second account under the same owner number with a
  fresh shop phone and a fresh contact email is created. A `REJECTED` row is not blocked — the
  resubmission promotes it back to `PENDING_REVIEW` in place. The email uniqueness check
  (`contact_email`) runs independently of the shop-phone index. A duplicate the guard does not read
  (`INQUIRY`, `PENDING_DELETION`) or one created by a concurrent submit reaches the write and
  collides on `sellers_contact_email_lower_uniq` or `stores_phone_active_uniq`; the `23505` is
  classified by `ConstraintName`, looked up across every status and answered with the same 409, so
  neither index failure becomes a 500 or an email-vs-shop-phone mix-up.
- **Shop photo claim.** `media.Claim` accepts a PUBLIC `image/avif` asset that is still a `DRAFT`,
  or one that is `ACTIVE` and already held by the same owner (or by none) — a resubmitted
  application, or a second shop of one account. `POST /media/avif` reuses a stored row only for the
  same non-anonymous uploader's own unclaimed `DRAFT` (`Repo.reusableUpload`); every other collision —
  a `REJECTED` row, an `ACTIVE` row, another uploader's row, an anonymous upload — gets its own
  `DRAFT` row over a key the registry mints for it (`media_assets_r2_key_uniq` makes the key part of
  the identity and the caller's key is content-addressed, so the copy drops the hash that names the
  stored row and derives `media/<hash[:2]>/<hash>-<assetId>.<ext>`, the stored object's extension).
  The id the upload answers with is therefore always one the seller application can claim: a shared
  blob never hands one merchant another's asset, a `REJECTED` row is never handed back, and a
  retried upload never fails the insert with a `23505`. The response carries that `status`, so a
  client refuses a photo it could not claim in Step 1 instead of at the submit.
- **Document requests survive an unclaimed row.** `POST /sellers/{id}/document-requests` always
  persists to `sellers.document_requests`; the response's `documentRequestDelivery` is `pushed` when
  the seller has a `user_id` (in-app `SELLER_DOC_REQUEST` notification) or `queued_unclaimed` when the
  row has no account yet (audited `SELLER_DOC_REQUEST_UNCLAIMED`, with the masked phone and `source`).
  A queued request is shown the moment the merchant signs in with that phone and the row is claimed.
- Note: `otp_verified` is NULL for a web submission and `true` after a claim; there is no separate
  phone-verification table.
- Applied from a developer terminal (`server/supabase/apply-migration.sh`), not run by Render.

### 12.59 Rider face gate + hourly shift slots (migrations `0203`, `0204`)

**Authority:** `monolith-breakdown.md` §1 (delivery row), `mobile-app.md` (rider nav graph),
`user-interaction-workflow/delivery/verification/index.md`, `delivery/shifts/hourly-slots.md`.

**`0203_delivery_face_gate.sql`** — additive columns on `delivery.delivery_boys`:
`face_embedding real[]` (null until enrolment; constraint `delivery_boys_face_embedding_192` enforces
`array_length(face_embedding, 1) = 192` or null), `face_registered_at`, `face_verified_at`
(`timestamptz`). Only a Super Admin reset clears a registration, and it clears the timestamp with it.
The embedding is computed on the device by MobileFaceNet; no image bytes are stored or uploaded.

**`0204_delivery_slots_and_tips.sql`** —
- `delivery.rider_slot_bookings` (`booking_id` PK, `rider_id` → `delivery_boys` on delete cascade,
  `slot_date date`, `slot_hour smallint` 0–23, `status` `BOOKED`/`CANCELLED`, `created_at`,
  `updated_at`). Partial unique index `rider_slot_bookings_active_uniq`
  (`rider_id, slot_date, slot_hour`) `where status = 'BOOKED'`: one live booking per hour, cancelled
  rows never block a re-book; `rider_slot_bookings_slot_idx` serves per-slot capacity counts.
- `delivery.delivery_orders.tip_paisa int8 not null default 0 check (>= 0)` — the customer tip is
  100 % rider money, never a platform fee.

The slot grid itself is generated (three IST days, `slotDaysAhead = 2`); no slot table exists.
Applied from a developer terminal (`server/supabase/apply-migration.sh`), never by Render.


### 12.60 Seller portal-login provisioning state (migration `0209`)

**Authority:** `monolith-breakdown.md` §1 (sellers + portal rows),
`user-interaction-workflow/seller/web-portal/credential-handover.md`.

**`0209_seller_login_provision_state.sql`** — additive columns on `sellers.sellers`:

- `login_state text not null default 'PENDING_APPROVAL'` `check (login_state in
  ('PENDING_APPROVAL','PROVISIONED','SKIPPED','FAILED'))` — the verdict of the approval's login
  provisioning. `PENDING_APPROVAL` is the default (no approval has run it yet); `PROVISIONED` means a
  live `admins.portal_users` row exists for the seller; `SKIPPED` is the provisioner's refusal (a
  missing/invalid contact email, or an address that already belongs to another portal login) and
  `FAILED` a storage/hash error — both retryable.
- `login_block_reason text not null default ''` — the exact refusal, e.g. `contact email already has
  a portal login`, shown verbatim next to the one-click **Provision Login** on `/admin/super/credentials`.

The approval itself is unchanged: provisioning stays best-effort and never rolls the activation back.
Recording the verdict is what stops an approved landing-page (`source = 'web'`) or app seller sitting
`ACTIVE` with no login and no trace, because `admins.portal_users` only ever lists logins that exist.

Backfill: an account with a live login becomes `PROVISIONED`; an `ACTIVE` account with no login
becomes `SKIPPED` with `No login provisioned on activation` (it can no longer be provisioned by an
approval, so it is exactly the stranded case). Partial index `sellers_login_state_idx` on
`(status, login_state)` covers the three waiting states.


### 12.61 Seller approval record (migration `0228`)

**Authority:** `SELLER_WORKFLOWS.md` (onboarding → approval),
`docs/architecture/sell-with-us-web-vs-app.md`, `internal/sellers/repo.go` (`SetStatus`).

**`0228_seller_approved_at.sql`** — additive columns on `sellers.sellers`:

- `approved_at timestamptz NULL` — when the application first reached `ACTIVE`
  (`POST /sellers/{id}/verify-kyc`, or `PATCH /sellers/{id}/status` → `ACTIVE`). `NULL` means never
  approved, or approved before this migration; no backfill runs, because a stamped `now()` on every
  already-`ACTIVE` row would invent a moment the audit never witnessed.
- `approved_by text NULL` — `admins.portal_users.user_id` of the admin whose action approved it. Kept
  through a later suspension: the approval happened, even if the account then stopped selling.

Both are written by the same `UPDATE … RETURNING` in `Repo.SetStatus` that cascades the verdict to
`directory.stores`, and read back on `GET /sellers/{id}` as `approvedAt`/`approvedBy`. The status
itself is unchanged — this only records the transition an approval already made.


### 12.62 Surface header theme defaults (migration `0230`)

**Authority:** `server/supabase/migrations/0230_surface_header_theme_defaults.sql`,
`client/web/platform/src/lib/sdui/layoutSchema.ts` (`SURFACE_DEFAULT_HEADER_THEMES`),
`docs/user-interaction-workflow/customer/discovery/food-sdui-hero.md`.

The app now paints the published `header_theme` on the Mart and Pharma sub-app headers too, and the
Studio keeps one pre-publish default per surface (Home hub blue; Mart `#FFC107`, Pharma `#14B8A6`,
both with a white search pill and dark status-bar icons). `0230` moves any live `mart` / `pharma`
layout whose `header_theme` is STILL the untouched Studio default (`#1627E9` / `#2F80ED` / `light`,
no hints, no tiles) onto its own brand header: it appends a new immutable
`admins.sdui_layout_versions` row and repoints `admins.sdui_layout_pointers` (epoch + 1). No table or
column is added; customised themes are never matched, and a re-run appends nothing.



### 0213 — hours override, pause expiry, Food-only kitchen rush

`0199` overloaded `directory.stores.rush_until` with two unrelated meanings (an hours override for every
sector, and a Food kitchen prep buffer), which is why a Mart shop's "rush" read as a Food rush window.
`0213_hours_override_and_food_rush.sql` separates them:

| Table.column | Type | Notes |
|---|---|---|
| `directory.stores.open_override_until` | `timestamptz NULL` | Temporary hours override for MART · FOOD · PHARMA: orderable until this instant, even outside `open_time`–`close_time`. |
| `directory.stores.paused_until` | `timestamptz NULL` | When a manual pause lifts itself. `NULL` on a running pause = until the seller reopens. |
| `directory.stores.rush_prep_buffer_mins` | `smallint NOT NULL DEFAULT 0` | Kitchen Rush Mode extra prep minutes, `CHECK (0..60)`. |
| `checkout.orders.estimated_prep_mins` | `smallint NOT NULL DEFAULT 0` | Prep promise locked at placement, `CHECK (0..180)`. |

Constraints and backfill:

- `stores_rush_food_only` — `CHECK (app = 'FOOD' OR (rush_until IS NULL AND rush_prep_buffer_mins = 0))`,
  so a non-Food row can never enter Kitchen Rush Mode in Postgres, not only in the gateway.
- A pre-0213 `rush_until` on a non-Food row was an hours override: backfilled into
  `open_override_until` and cleared from `rush_until` in the same migration.

`public.is_item_available_ist(store_open, store_close, slots, ts, manual_closed, paused_until,
open_override_until)` is **replaced in place** (one `pg_proc` row, the three new arguments defaulting),
so every 3- and 4-argument caller keeps working and `cmd/dbcheck` still asserts exactly one function.
The order of the rule is pause → hours override → store window → item slots, matching
`internal/platform/storehours.IsOpen` / `IsItemAvailable` argument for argument.

### 12.63 Enterprise Food menu — store sections, dish variants & modifiers (migration `0234`)

**Authority:** `server/supabase/migrations/0234_enterprise_food_menu_system.sql`,
`server/gateway/cmd/dbcheck/main.go`, `server/gateway/internal/directory/repo.go`.

- `directory.store_menu_sections` (`section_id` PK, `store_id` → `directory.stores` cascade, `name`,
  `name_ta`, `sort_order`, `is_active`) — seller-owned storefront sections ("Starters", "Biryani &
  Combos") independent of the superadmin taxonomy.
- `directory.menus.store_section_id` → `store_menu_sections.section_id` (`ON DELETE SET NULL`): a dish
  links to its shop's section; the public menu returns `storeSectionId`/`storeSectionName`.
- `directory.dish_variant_groups` + `directory.dish_variants` (portion choices such as Half / Full,
  `min_select`, `max_select`, `sort_order`, `price_delta_paisa`, `is_default`, `is_veg`).
- `directory.dish_modifier_groups` + `directory.dish_modifiers` (paid add-ons, same bounds and delta).
- RLS: sellers manage only sections/groups for their own store; public reads are through the gateway.
- `dbcheck` probes assert the new tables, `menus.store_section_id` and indexes exist.

## Delivery enterprise overhaul (`0239_delivery_enterprise_overhaul.sql`)

- `delivery.delivery_boys` adds `upi_qr_url` / `upi_qr_asset_id` (rider's own collection QR), `health_score` (0–100, default 100), `order_blocked_until`, `incentive_restricted_until`, `daily_reject_count` + `daily_reject_date` (Asia/Kolkata), `referral_code` (unique), `referred_by`, `zone_head_id` (references another rider).
- `delivery.rider_blackmarks`: one row per behaviour penalty (`blackmark_id`, `rider_id`, optional `order_id`, `reason`, `note`, `health_delta`, `created_by`, `created_at`, `revoked_at`, `revoked_by`, `revoke_note`). Reasons: `DELAY` (−5), `FACE_MISMATCH` (−40), `OVERRIDE_ABUSE` (−25), `ADMIN` (−10). `FACE_MISMATCH` or a severe penalty (health ≤ 40 or delta ≥ 25) sets `order_blocked_until = now() + 24h`; severe penalties also set `incentive_restricted_until = now() + 7d`.
- `delivery.incentive_rules`: admin-configured slabs (`rule_id`, `title`, `metric` in `DAILY_ORDERS`/`WEEKLY_ORDERS`/`REFERRALS`, `threshold`, `bonus_paisa`, `active`, `valid_from`, `valid_to`, `created_by`, timestamps). No slab is hardcoded in the apps.
- `delivery.rider_incentives`: accrued incentive ledger, one row per rider/rule/period (unique key keeps accrual idempotent).
- `delivery.rider_referrals`: one row per referred rider (`referral_id`, `referrer_rider_id`, `referred_rider_id`, `code`, `status`, `qualified_at`, `reward_paisa`).
- `delivery.rider_health_events`: audit log for every health delta (blackmark, revocation, admin adjustment, completion bonus).
- `cmd/dbcheck` probes assert all of the above columns, tables and indexes exist.

## Delivery lunch break + override penalty (`0242_delivery_lunch_break_override_penalty.sql`)

- `delivery.payout_settings` adds `lunch_break_hour` (smallint, default 13, 0–23; that IST hour is omitted from the slot grid and rejected on booking) and `override_penalty_paisa` (int, default 10000 = −₹100).
- `delivery.rider_penalties`: `penalty_id`, `rider_id`, `blackmark_id`, `order_id`, `reason`, `paisa` (> 0), `status` (`OPEN`/`WAIVED`), `created_by`, `created_at`. An admin `OVERRIDE_ABUSE` blackmark records a penalty row for `override_penalty_paisa`.

## Delivery zones (`0245_delivery_zones.sql`)

**Authority:** `server/supabase/migrations/0245_delivery_zones.sql`,
`server/gateway/internal/delivery/zone_resolver.go`,
`docs/user-interaction-workflow/delivery/onboarding/rider-registration.md`.

`admins.district_master` is **one row per district** (`0046`, India-wide `0127`, centroids `0133`,
H3 cells + GIN `0238`) and stays the district authority. A delivery zone is its child, so a district
can carry many zones without re-parenting a district row. Riders register from a live GPS fix, not
from typed `State code` / `Hub zone` text.

| Column | Type | Notes |
|---|---|---|
| `zone_code` | `text` PK | Stable code stored on `delivery.delivery_boys.hub_zone`. |
| `zone_name` | `text` NOT NULL | 1–80 chars. |
| `district_code` | `text` NOT NULL | FK → `admins.district_master(district_code)` `ON DELETE CASCADE` (a zone is owned by its district, so a hard district delete takes its zones with it). |
| `state_code` | `char(2)` NOT NULL | Parent state/UT of the zone's district. |
| `h3_cells` | `text[]` NOT NULL DEFAULT `'{}'` | H3 resolution-7 cell ids covering the zone. |
| `is_active` | `bool` NOT NULL DEFAULT true | Only active zones resolve. |
| `created_at` | `timestamptz` DEFAULT now() | |

Indexes: `zones_h3_cells_idx` (**GIN** on `h3_cells` — `zone_code` resolves from a GPS cell by
`$1 = any(h3_cells)` at ₹0), `zones_district_idx (district_code, is_active)` for the
District → many Zones read, `zones_state_active_idx (state_code, is_active)`.

Seed: one zone per active district (`zone_code = district_code`, `zone_name = district_name`,
`h3_cells` copied from `district_master`) with `on conflict (zone_code) do update`, which only fills
`h3_cells` while the zone has none — a re-run never clears cells or re-activates a zone an operator
changed. Existing riders keep resolving because `ZoneCells` still falls back to the district name.

RLS is enabled with no client grants: the gateway (`service_role`) is the only reader/writer. The
gateway resolves a fix with `GET /delivery/geo/resolve-zone?lat=&lng=` (exact H3 cell match, or
`matched: false` plus the nearest real zones), and `POST /delivery/register` / `PUT /delivery/me`
reject a `(stateCode, zoneCode)` that is not an active `delivery.zones` row with `400`.
`delivery_boys.max_capacity` stays `between 1 and 5` (`0042`), which already admits the exact
`2 / 3 / 4` vehicle caps (`BICYCLE` 2, `TWO_WHEELER` 3, `FOUR_WHEELER` 4).

## Delivery zones H3 partitioning (`0246_zones_h3_partitioning.sql`)

**Authority:** `server/supabase/migrations/0246_zones_h3_partitioning.sql`,
`server/gateway/internal/delivery/zones_admin.go`,
`client/web/platform/app/admin/super/zones/page.client.tsx`.

Legal `admins.district_master` rows stay the district authority; an operational Zone now owns its
H3 cells explicitly so one cell resolves to exactly one Zone.

- `delivery.zones` adds `zone_id` (unique, backfilled from `zone_code`), `status`
  (`DRAFT`/`SOFT_LAUNCH`/`LIVE`/`PAUSED`/`ARCHIVED`), `resolution` (7 or 8), `boundary_version`,
  per-vertical switches (`vertical_food_live`, `vertical_mart_live`, `vertical_pharma_live`),
  cash-head contact fields, `pricing_override_json`, `manual_surge_amount_paisa`/`manual_surge_expires_at`,
  `spillover_enabled`/`spillover_wait_seconds`, `neighbor_zone_ids`, `soft_launch_phones`,
  `centroid_lat`/`centroid_lng`, `area_sq_km`, `updated_at`.
- `delivery.zone_h3_cells` — PK `h3_cell` (one cell = one Zone; a conflicting paint fails the PK),
  `zone_id` FK → `delivery.zones` `ON DELETE CASCADE`, `resolution`, `assigned_by`, `assigned_at`.
  Indexes on `zone_id` and `resolution`. Backfilled from the `0245` `zones.h3_cells` array.
- `delivery.zone_boundary_history` — `history_id` PK, `(zone_id, boundary_version)` unique,
  `h3_cells`, `changed_by`, `reason`, `created_at`; baseline row per existing zone.
- `delivery.unserved_h3_demand` — `h3_cell` PK, `hit_count`, `last_seen_at` (+ index on
  `last_seen_at desc`) for missed-demand hotspots outside every Zone.
- `delivery.delivery_orders`, `delivery.delivery_boys` and `delivery.rider_slot_bookings` gain
  `zone_id` + `zone_boundary_version` (partial indexes on non-null `zone_id`) so in-flight work keeps
  the Zone it was dispatched under across later boundary edits.

RLS/gateway-only: no client grants. Admin CRUD and paint/split/merge/rollback run through
`/admin/zones*` (super admin); the rider app resolves its live GPS with
`GET /delivery/geo/resolve-zone?lat=&lng=` at ₹0. The Super Admin console map loads the India
vector basemap from `NEXT_PUBLIC_INDIA_PMTILES_URL` (Cloudflare R2 `.pmtiles`, MapLibre GL) and falls
back to the built-in grid when unset; `NEXT_PUBLIC_INDIA_BOUNDARY_GEOJSON_URL` optionally overlays
the official India boundary. No Google Maps or Google Geocoding calls are made.

## Delivery dispatch hardening + taluk zones (`0255_delivery_dispatch_hardening.sql`, `0256_zone_taluk_columns.sql`)

**Authority:** `server/supabase/migrations/0255_delivery_dispatch_hardening.sql`,
`server/supabase/migrations/0256_zone_taluk_columns.sql`,
`server/gateway/internal/delivery/handler.go`,
`server/gateway/internal/checkout/handler.go`,
`server/gateway/cmd/seed-zones/main.go`.

- `0255` creates `delivery_orders_active_customer_order_idx` — a unique partial index on
  `delivery.delivery_orders (customer_order_id, store_id)` `where status not in ('REJECTED',
  'CANCELLED', 'RTO')` — so a multi-seller customer order has at most one live job per store.
  It also rebuilds `admins.order_alerts_kind_check` to add `STALE_AUTO_DISPATCH`, the alert
  checkout raises when background auto-dispatch errors and resolves on the next successful
  dispatch.
- `0256` adds two `delivery.zones` columns: `is_legacy_placeholder boolean not null default false`
  (true for a 0245 district-code placeholder kept only because live work still references it;
  it stays `PAUSED`, `is_active = false`, with no H3 cells) and `pincodes text[] not null default
  '{}'` (operator pincode tags, display/ops only — `delivery.zone_h3_cells` remains the boundary).
- `cmd/seed-zones` is the one-time/idempotent taluk seeder (dry-run by default, `-apply` writes).
  It tiles the staged LGD 2023 taluk polygons under `scripts/geo-seed/raw/` at **H3 resolution 8**
  into one `PAUSED` zone per taluk with `zone_code = {STATE}-{DISTRICT_SLUG}-{TALUK_SLUG}`
  (e.g. `TN-TRY-LALGUDI`), writing `delivery.zone_h3_cells` and `zones.h3_cells` with the same
  centroid/area mirror as `cmd/seed-india-h3-zones`. It retires the 38 `zone_code = district_code`
  placeholders: unreferenced rows are deleted; referenced rows are marked `is_legacy_placeholder`
  and stripped of cells. Run `0256` before `-apply`; `cmd/dbcheck` asserts both columns and the
  placeholder invariant.

## Accounting basis (`0259_accounting_basis.sql`)

**Authority:** `server/supabase/migrations/0259_accounting_basis.sql`,
`server/gateway/internal/analytics/accounting.go`, `finance.go`.

- `order_status` gains `NO_SHOW`.
- `checkout.orders` gains `published_scope boolean not null default true`, `adjustment_kind`
  (`reversal`/`downgrade`/`status_override`/`writeoff`), `adjustment_amount_paisa`, `reason_code`
  (`CUSTOMER_RETURN`/`DUPLICATE_ORDER`/`FRAUD`/`GOODWILL`/`DATA_CORRECTION`), `adjusted_at`,
  `adjusted_by` (→ `admins.portal_users.user_id`), `original_total_paisa`, `adjusted_total_paisa`
  (FILING-only effective total; `total_charged_paisa` stays immutable), `filing_invoice_no`.
- `checkout.order_items` gains `adjusted_unit_price_paisa` and nullable `hsn` (blank until populated).
- New `accounting.adjustment_log` (one row per adjustment, unique partial index on
  `idempotency_key`), `accounting.bulk_windows` (`start_date <= end_date`, unique partial index on
  `idempotency_key`) and `admins.portal_session_basis` (`session_id` PK, `active_basis` default
  `FILING`, `user_id` → `admins.portal_users`).
- Indexes: `orders_published_scope_idx` (`placed_at` where `published_scope`),
  `orders_adjustment_idx` (`adjustment_kind, adjusted_at`), `orders_filing_invoice_idx`
  (`filing_invoice_no` where not null), `adjustment_log_order_idx`, `bulk_windows_created_idx`.

## Analytics revenue indexes (`0253_analytics_revenue_indexes.sql`)

**Authority:** `server/supabase/migrations/0253_analytics_revenue_indexes.sql`,
`server/gateway/internal/analytics/finance.go`, `docs/architecture/revenue-forensics.md` §3.

No table or column is added — three indexes only, so the windowed money board stays a range scan
instead of a table scan (`create index if not exists`, additive and re-runnable). `0251`/`0252` are
taken by the payments one-paid-per-order fix, so this lands as `0253`.

| Index | Table (columns) | Covers |
|---|---|---|
| `orders_status_placed_idx` | `checkout.orders (status, placed_at desc)` | the status-filtered GMV / revenue windows (`PaidOrderFilter` + `placed_at >= …`) |
| `stores_district_idx` | `directory.stores (district_code) where district_code is not null` | the geo slice predicate (`GeoFilter.where`, `finance.go`) — the same partial index `0188` already created, re-declared under the same name so a database that skipped `0188` still gets it |
| `sales_deductions_created_idx` | `ads.sales_deductions (created_at desc)` | the date-windowed platform ads revenue (`Σ amount_paisa` for the window, `0208`) |

The windows floor on **IST midnight** (`analytics.istDay`, `time.FixedZone("Asia/Kolkata")`), the same
day the daily series buckets on — the earlier UTC floor put day 0 on the wrong side of an IST bucket.
