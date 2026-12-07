# Add product

**App / route:** portal `/seller/products/new` (`app/seller/products/new/page.client.tsx`)
**Status:** Shipped
**Trigger:** Seller taps "Add product".

## Steps

1. Section 1 opens straight on the **Sub-category** card — the only control there. The page no longer
   shows the **Sector**, **Registered Category** or (with a single live shop) **Store** cards: those are
   values the seller already fixed at registration, so the page states none of them. The store is
   resolved silently from the seller's **live stores** (`GET /seller/stores`; a stale persisted pick is
   replaced by the selected live store or the first live store), and an offline store can never accept a
   product submission. The **Store** card appears only when the seller has two or more live stores
   (a real choice) or none live (so the missing requirement stays visible and links to **Stores**).
   The seller then picks the taxonomy **leaf** for that store's app (`GET /categories?app=`,
   `taxonomy.categories`). The card always opens the sheet, including for a shop pinned to one root
   category — that root filters the leaf list and its name plus `GST` rate sit under the card. The
   category sheet has a **search box** that
   filters leaves by name or parent name as the seller types. The charged GST is not picked separately: the
   leaf's own mandatory rate (`tax.category_gst_rates`, `0119`) applies, and the product picker shows
   that same rate from `GET /tax/categories`. Checkout resolves the rate from
   `catalog.products.taxonomy_category_id`, never from the free-text `catalog.products.category` label.
2. Seller fills name, description and one cover photo. Picking or dropping the cover photo (JPG, PNG,
   WebP, AVIF, HEIC or HEIF — raw pick up to 25 MB, and an empty MIME from an Android SAF provider is
   read from the filename and leading bytes; the 8 MB cap `MAX_UPLOAD_BYTES` applies to the compressed
   output) opens the locked **1:1 `SquareImageCropModal`**
   (`src/components/media/SquareImageCropModal.tsx`): fixed square frame, no aspect handles, drag to
   pan plus a 1.0×–3.0× zoom slider clamped so the photo always covers the frame. **Crop & Save**
   renders exactly that frame at ≤1024×1024 (source size when smaller, never upscaled) and encodes
   **WebP at 0.82** (JPEG-on-white fallback only when the browser cannot encode WebP); the cropped
   square is what uploads, so the card, search row and detail hero all show the seller's framing.
   Inside the Android Seller Partner app (`com.faazio.sellerpartner`, a `react-native-webview`
   shell) the same control opens the system chooser with both **Camera** and gallery, because the
   shell grants `CAMERA` through the bridge and enables `allowFileAccess`/`allowContentAccess` on
   the `WebView`; the picker is opened synchronously inside the tap so Chromium keeps the user
   activation, and photos over 2 MB are decoded through `createImageBitmap` at a 1600 px bound so a
   48–108 MP capture cannot exhaust the WebView renderer.
   Two optional Tamil fields — **Name (Tamil)** and
   **Description (Tamil)** — accept the Tamil display copy and validate with `tamilFieldError`
   (`src/lib/tamil.ts`): Tamil letters, digits and light punctuation only; blank means "not translated".
   A non-Tamil character blocks Save; the gateway re-validates with `locale.IsTamilText`.
   **Name (Tamil)** sits directly under the English name and fills itself live: typing the English
   name debounces 250 ms into `GET /transliterate?lang=ta&q=` (`useLiveTamil`,
   `src/lib/transliterateLive.ts`) and writes the best Tamil spelling into the editable box; up to four
   alternative readings (whole name, or per word, labelled with the English source) appear as chips
   above it and replace the text when tapped. Any keystroke or chip tap in the Tamil box sets
   `nameTaEdited`, which stops the live fill from overwriting the seller's own wording. If the gateway
   is unreachable the local `transliterateTa` rule table fills the box instead, so typing never blocks.
   **Description (Tamil)** fills the same way: a second `useLiveTamil(description)` writes the
   transliterated sentence into the box until the seller types in it (`descriptionTaEdited`). Text
   longer than the gateway's 200-rune query cap is sent in word-sized chunks and joined. On the edit
   page a saved Tamil description counts as already written, so the live fill leaves it alone.
   The form is **one page of three stacked sections** — 1 Category, 2 Basics, 3 Pack & price — with no
   wizard step gate: every field is visible and scrollable, a chip row at the top jumps to each
   section, and each section header shows a tick (or "n left" once submit has been attempted). The
   same page serves MART, FOOD and PHARMA; only the sector-dependent controls differ (Prescription
   required and Salt composition for PHARMA — the portal's new-listing form has no Vegetarian toggle;
   every listing it creates is saved veg except PHARMA, which is never veg, and the toggle on the edit
   page changes it afterwards).
   Pack & price is a set of **stacked pack cards**. Every field carries its own small uppercase label;
   there is no separate header strip. A card opens with a header bar showing `Pack 1 · 1 L` (the
   shopper label updates live as the size is entered), an **In stock** pill on the right and, for
   extra packs, a `×` remove button — so stock and remove never wrap under the fields. The body is
   full-width on mobile: `MRP ₹` and `Selling price ₹` side by side, then `Pack size` with
   `[ Qty ]` + `[ Unit ]` across the whole card, and becomes three columns (`MRP | price | pack size`)
   from `md:` up. On this create form MRP is **required** for every pack: the input is always shown at
   the same height as the price input and submit blocks with "Enter an MRP above ₹0" (and
   "MRP must be at least the selling price") until it is filled — there is no `+ Add MRP` collapse or
   `✕` reset here; the edit page keeps them. The pack size `[ Unit ]` select holds only the leaf's `allowed_units`,
   and the header label is the formatted pack size (`1 L`, `500 ml`, `1 kg`, `500 g`, `6 pc` — never a
   lowercase `1 l`). `packType` is derived from the chosen unit, so
   the gateway still receives a structured pack and computes the display `unit`. The leaf's
   **pack vocabulary** (`taxonomy.category_pack_specs`, `0186`, seeded from
   `mart_image_taxonomy_v3.xlsx`) renders its `pack_size_specs` as **quick-pick chips** above the
   qty/unit pair ("500ml", "1L", "2L") that fill both in one tap, wrapping across the full card width,
   and names its `allowed_units` under the cards ("Milk is sold in ml, L"). A **`+ Add pack`**
   button under the cards appends another card, so `₹70 | 1 L` and `₹35 | 500 ml` are entered in
   seconds; extra cards carry their own In stock pill and `×` remove. Every row's `variantLabel` is
   the same `formatPackSize` string the card header shows (`1 L`, `500 ml`, `6 pc`), so the create
   payload, the form and the stored label agree. Two rows that resolve to the same pack size are
   flagged on the card (red ring + "Duplicate pack size") and block submit —
   `products_variant_group_label_uidx` is case- and whitespace-insensitive, so `1 L` and `1 l` are
   one pack. Two or more valid rows are sent as `options[]` on the create call, and
   the gateway writes them as **one variant group** (shared `variant_group_id`, one `variant_order` per
   row), so the customer app's "Choose an option" sheet has its sizes immediately — no second edit
   round trip. Pricing is
   **selling price + MRP**, both required on this create form (the gateway tolerates an omitted MRP
   from legacy clients by defaulting MRP = price and enforces `mrp >= price`),
   with a read-only GST rate card (from the leaf) and the deductions breakdown. The edit page
   (`/seller/products/[id]/edit`) uses the same pack cards with the collapsible `+ Add MRP` and
   without the In stock pill.
   There is no compliance section: country of origin, manufacturer/packer, shelf life, storage,
   highlights, ingredients and PHARMA salt composition are optional columns the form no longer
   collects, so a listing can never be blocked on them. Stock is a per-row **In stock** checkbox
   (default on) sent as `inStock` per option; there is no opening quantity. Return/refund policy is
   not collected: refunds belong to the order flow, and the form posts no return-policy key.
3. The cropped square is POSTed to the gateway (`POST /media/upload`, which writes it to R2
   server-side and answers the `r2:<key>` reference; a presigned browser PUT would need a bucket CORS
   rule the deployment cannot create). The request declares the crop's real `width`/`height`; a
   non-square pair is refused `400 not_square` for `PRODUCT` owners (2px rounding tolerance) and
   `/media/confirm` re-checks the stored dimensions, so a photo cannot bypass the cropper. That one
   image is the product's cover in the customer app.
4. Save calls `createProduct(input)` (`POST /seller/products`) with `taxonomyCategoryId`, `mrp`,
   `packType`/`netQty`/`netUnit`, the cover `imageUrl` and `attributes` (legal-metrology JSONB); a
   filled Tamil field is sent as `nameTa`/`descriptionTa`, an empty one is omitted — and the gateway
   then words an omitted/blank `name_ta` itself with `translit.Tamil(name)`, merging it plus its
   phonetic aliases into `phonetic_aliases` so Tamil voice search still matches the listing. "Add another
   size/shade" opens `/seller/products/new?variantOf=<id>`, which prefills the sibling and writes the
   shared `variantGroupId`. The bottom action bar carries the only save control — "Submit for
   review" — with a live "n required fields left" counter; pressing it with gaps fills the section
   errors, jumps to the first incomplete section and does not call the API.
5. The gateway verifies the taxonomy id is an **active leaf of the store's app brand**, folds its
   `search_query` + name into `catalog.products.search_tokens` (so the listing is discoverable in the
   category drill-in), then writes `catalog.products` + `inventory.stock` in one transaction and
   defaults the product to `PENDING_REVIEW`.
6. `updateStock` (`PUT /seller/inventory/{productId}`) sets `inStock`/ETA.
7. The product appears in `GET /seller/products` and the admin review queue
   (`/admin/*/products/queue`).
8. Admin activation: the listing appears in the district/super admin product queue
   (`/admin/*/products/queue`). **Approve** calls `setProductStatus(id, "ACTIVE")`; **Reject** opens a
   dialog that collects a required reason and calls `setProductStatus(id, "REJECTED", reason)` →
   `PUT /seller/products/{id}/status`. **Request changes** uses the same dialog but sends
   `CHANGES_REQUESTED`. The reason is persisted and shown to the seller.

## Admin moderation

- **Trigger:** a listing reaches `PENDING_REVIEW`.
- **Steps:** district admin opens `Listing queue` → Approve (one tap), Request changes, or Reject
  (dialog + required reason, ≤ 500 chars). Reject is terminal for that draft; Request changes keeps
  the listing the seller's to edit.
- **State:** the review dialog applies the decision through the awaited `setProductStatusNow`, so the
  success toast (`Changes requested` / `Rejected`) only appears once the gateway persisted the status
  change and enqueued the seller notification; a failed write rolls the row back and surfaces the
  error instead of a false success.
- **Data path:** `PUT /seller/products/{id}/status` with `{ status, reason }` → `catalog.products`
  (`status`, `review_reason`; `review_reason` is set for `REJECTED` and `CHANGES_REQUESTED` and
  cleared on `ACTIVE`/`DELISTED`). Admin scope is seller/district-strict (`0057`, no state fallback).
- **Seller feedback:** a `REJECTED` or `CHANGES_REQUESTED` product shows the admin's note on the
  seller product list and the edit screen — the edit header carries a status chip
  (Under review / Changes requested / Live / Rejected) and the note renders as a warning callout
  whenever `review_reason` is present. Saving a `CHANGES_REQUESTED` listing resubmits it to
  `PENDING_REVIEW` in the same save, so the corrected draft never sits invisible. Approve/reject/
  request-changes also enqueues a `PRODUCT_APPROVED` / `PRODUCT_CHANGES_REQUESTED` /
  `PRODUCT_REJECTED` notification for the owning seller portal via `contracts.Notifier.EnqueueSeller`,
  surfaced at `/seller/notifications` and deep-linked to the edit screen
  (see [`../web-portal/notifications.md`](../web-portal/notifications.md)); an enqueue failure is
  logged with the product and store ids so a lost seller notification is visible to ops.
- **Success / error:** status + reason persist and the cache keys are purged; a missing reason on
  `REJECTED` or `CHANGES_REQUESTED`, or one over 500 bytes, is rejected with `400`. **Empty:** the
  queue shows the "Queue is clear" state.

## State

- Portal store + local form state; the reject dialog holds the reason locally until confirm.

## Data path

- `POST /seller/products` → `catalog.products` (`category` = GST label, `taxonomy_category_id` =
  validated active leaf, `search_tokens` enriched with the leaf's `search_query`,
  `name_ta`/`desc_text_ta` = display-only Tamil copy, `mrp_paisa`, `pack_type`/`net_qty`/
  `net_unit`, derived `unit`, `gallery_keys`, variant columns, `attributes`), `inventory.stock`.
  Gallery keys are media-registry validated (PUBLIC/ACTIVE/owned). Translations are never folded into
  `search_tokens`; search stays English.
- `PUT /seller/products/{id}/status` → `catalog.products.status`, `catalog.products.review_reason`;
  ACTIVE/REJECTED enqueues `notifications.outbox` (seller fan-out).
- `PUT /seller/inventory/{productId}` → `inventory.stock`.
- `POST /media/upload` (browser image bytes, gateway-side PutObject) → `media.assets` ACTIVE.
- Cache purges: `faazio:v1:catalog:product:{id}`, `faazio:v1:stock:{id}`,
  `faazio:v1:catalog:store-products:{storeId}`, and the store's geo product tiles.

## Success / error / empty

- **Success:** product created (PENDING_REVIEW) and visible to the seller.
- **Error:** inline error; no fake product row. A gateway `409 duplicate_variant_label` (code
  `duplicate_variant_label`) means two packs in the group share a label — the gateway also returns
  it when a new option duplicates an existing sibling's label, and when a race reaches Postgres and
  raises `23505` on `products_variant_group_label_uidx`. The page surfaces the gateway message under
  the pack cards instead of a generic failure. A gateway `404 not_found` during create means the
  target store is missing, offline or outside the seller's ownership; the form filters out offline
  stores and reconciles stale selections before submission. A plain-text upstream `404` is a routing
  or gateway-origin problem; use the failed request's `X-Request-Id` and compare the configured
  gateway origin with the API base URL.
- **Empty:** no products → create-product empty state.

## Testing

Four layers cover this workflow (all skip cleanly when their backing service is unset, so the
plain unit suite stays green without Docker):

1. **Go handler integration** — `server/gateway/internal/catalog/handler_test.go` drives
   `POST /seller/products` through a real `httptest` router over Postgres + Valkey:
   `TestCreateProductHandlerHappyPath` (201 + `PENDING_REVIEW`, product/stock rows, rupees→paisa),
   `...Validation` (400s), `...AuthZ` (cross-seller/cross-district 404, super-admin 201),
   `...ImageR2Resolution` (`r2:<key>` → `image_key`, unknown asset 400), and `...CachePurge`
   (store-products key purged; requires Valkey). `variant_label_test.go` covers the pack-label
   rules without a database — `TestResolvePackFieldsMatchesDerivedUnit` (the label the create path
   stores is the derived unit), `TestDuplicateOptionLabel` (case/whitespace-insensitive, in-payload),
   `TestVariantLabelTakenBySibling`, `TestFailDuplicateVariantLabelMaps409` (typed error and a raw
   `23505` on `products_variant_group_label_uidx` both answer `409 duplicate_variant_label`) — plus
   `TestCreateProductDuplicateVariantLabel` (skips without `TEST_DATABASE_URL`), which asserts the
   repo rejects a duplicate and accepts a distinct label.
2. **Go media happy path** — `server/gateway/internal/media/handler_test.go` adds
   `TestUploadURLHappyPath` (minted `img_` asset + presigned PUT, DRAFT row), `TestConfirmHappyPath`
   (DRAFT → ACTIVE + owner link), `TestConfirmRejectsUnknownAsset` (404), and the browser path
   `TestUploadBytesStoresServerSide` / `...RollsBackRowWhenStoreFails` / `...RefusesForeignDuplicate` /
   `...RejectsOversize` / `...RejectsUnknownMime` / `...RequiresObjectStore` (no presigned URL, no bucket
   CORS rule — bytes are written by the gateway).
3. **Portal unit tests** — `client/web/platform/src/lib/api/__tests__/createProduct.test.ts`
   (vitest) covers live-mode id/status adoption, whole-rupee conversion, `data:` rejection,
   `r2:`→`imageKey`, https passthrough, offline seed mode, and pricing parsing.
   `src/lib/productStoreScope.test.ts` covers stale/offline store selection and the no-live-store
   case; `src/lib/portal/__tests__/gatewayProxy.test.ts` asserts the portal maps create to the exact
   gateway path while preserving handler 404 responses.

4. **Gateway simulation** — `server/gateway/scripts/test-seller-product-create.sh` runs the whole
   HTTP flow (upload-url → confirm → create → list → inventory → admin approve → negatives) against
   a running gateway and prints a PASS/FAIL summary.

```bash
# Go (from server/gateway/; export TEST_DATABASE_URL + TEST_VALKEY_URL to run, else they skip)
go test ./internal/catalog/... ./internal/media/...

# Portal
cd client/web/platform && npm test

# Simulation (gateway must be running; see the script header for SELLER_ID lookup)
SUPABASE_JWT_SECRET=... SELLER_ID=sel-tiruchi-01 \
  server/gateway/scripts/test-seller-product-create.sh http://localhost:8080
```

## Known gaps

- The new-product page hardcodes GST/TCS/TDS display constants (`page.client.tsx`); the server is
  the authority. See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Linked docs

- `docs/architecture/monolith-breakdown.md` (catalog row)
- `docs/architecture/web-portal.md`
- `docs/architecture/caching-cloudflare-valkey.md`
