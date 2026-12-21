# Server & Gateway Plan Deep-Dive

> **Status:** Production (live, built) / Scaling stage (documented) · **Scope:** `server/`.
> Production authority: `docs/architecture/mvp-backend.md`; refactor mapping:
> `docs/architecture/monolith-breakdown.md`. Production runs one Go Chi modular monolith
> (`server/gateway`) hosting all 6 contexts. Extract services only when a scale trigger hits
> (packaging change, not rewrite). This doc condenses `server/README.md` and keeps the
> **scaling-stage** target.

## Why this exists

The app is served by the production backend instead of local `@data/*` mocks. This doc
captures the **scaling-stage target** microservices layout so extraction follows one plan and no concern
is silently re-invented. `server/` today holds the **production monolith** (`server/gateway`) +
Supabase migrations/seed; the full microservices below remain the scaling-stage target.

## Runtime surfaces

```
[ mobile app (client/mobile) ]
            │  HTTPS / JSON (SDUI)
            ▼
   [ gateway — Go Chi SDUI ]      ◀── serves the render tree (data/schema.ts)
            │
            ├── gRPC ────────────▶ [ search — Rust : Axum + Tantivy ]
            ├── gRPC ────────────▶ [ cart / stock — Go : chi + DynamoDB/Firestore ]
            ├── gRPC ────────────▶ [ checkout — Go : chi + CockroachDB ]
            ├── gRPC ────────────▶ [ reviews & ratings — Go : chi + PostgreSQL ]
            └── gRPC ────────────▶ [ recommendations — Python : FastAPI + MongoDB ]
```

- The **gateway** is the only public surface. It serves the structured SDUI tree and module data; the
  `@mock` → `@server` migration is complete, with `@data/*` retained for types, seed and editorial input.
- Internal service-to-service calls use **gRPC** (HTTP/2 + binary) for sub-2ms latency.
- Every live `data/DATA_CONTROL.md` entry maps to a gateway handler; remaining fixtures are seed/editorial.

## Production modular monolith (live, built)

The production backend is a **single Go Chi modular monolith** (`server/gateway`) hosting all 6 bounded
contexts as packages — no gRPC, no separate services. `contracts/` holds Go interfaces (the future `.proto`
shape); contexts talk through them, never through sibling imports. It serves read + write endpoints
against **Supabase (Postgres) + MongoDB Atlas M0 + Aiven Valkey**, with Cloudflare in front; cache
keys/TTLs unchanged. `GET /stores/nearby` + `GET /products/nearby` read through `cache.ReadStale`
(120 s fresh + 300 s stale-while-revalidate, canonical-max `limit` per key so one tile serves every
caller) and are event-purged on store live toggle and product edit/status change (see
`caching-cloudflare-valkey.md` §5–§7a).

- **Endpoints:** reads `GET /health`, `/search?q=`, `/search/voice?q1=&q2=&q3=&app=` (up to three
  speech-recognition alternatives; pg_trgm word-similarity over `catalog.products` phonetic aliases,
  1 h Valkey cache), `/sdui/home`, `/sdui/mart` (Mart-only sections),
  `/sdui/food` (Food-only sections), `/sdui/pharma` (Pharma-only sections),
  `/home/campaigns` + `/home/campaigns/:id` (anon compiled editorial campaigns, store + products linked),
  `/product/:id`, `/product/:id/reviews`,
  `/vendors/:id/reviews` (+ `/summary`), `/stores` (public rows carry `fssaiNumber`; PHARMA rows also
  carry `drugLicenseNumber` for the store-profile footer, certificate keys/assets stay private),
  `/stores/nearby?lat=&lng=&radius=&app=`,
  `/store/:id`, `/products/nearby?lat=&lng=&radius=&app=`, `/venues`, `/venues/:id/menu`
  (all customer projections honour `0169`: `show_seller_name=false` renders **"Faazio store"** and
  `show_address=false` omits the registered address; the SUPER_ADMIN-only
  `PUT /admin/seller-stores/{id}/customer-visibility` flips both and purges the affected
  store/venue/SDUI/search/nearby/product caches),
  `/stock/:id`, `/orders`, `/profile` (GET; PUT `{name}` = sign-in name write-through), `/profile/details`, `/profile/addresses` (GET/PUT/DELETE),
  `DELETE /users/me` (account deletion: anonymises the user row, erases PII tables — incl. the
  author's `blood.requests` via `created_by` and a `delivery_orders.route_sequence` reset, 0061 —
  keeps financial records; idempotent), `POST /users/me/data-deletion` (partial erasure of addresses/favourites/
  prescriptions), `/membership`, `/order-status`, `/account-nav` (`{key, title, rows}` groups:
  universal titles **and default rows** server-side from `accounts.nav_defaults` (0101), per-user
  overrides from `accounts.nav` filtered to known app destinations; only groups with real rows are
  served — no empty/placeholder sections), `/seller/orders`, `/seller/orders/:id` (SELLER-only),
  `/coupons?app=` (anon), `/promo/active-discounts?ids=` (anon), `/ads/live?slot=` (anon),
  `/admin/user-trail?userId=` (admin, ID-only), `/admin/sdui/layouts/publish` + `/admin/sdui/layout` (super-admin, the whole screen document),
  `/admin/orders` + `/admin/orders/{id}` (super-admin order board across every district/state — real
  customer name/phone; filters status/seller/store/state/district/q/from/to; detail adds line items +
  the latest delivery job) and `/admin/district/orders` (district-admin board, SQL-scoped to the
  caller's district);
  writes `POST/PUT/DELETE /cart…`, `POST /orders` (festival-discount + coupon settlement +
  streak discount-card settlement — `useDiscountCard` reads the caller's server-held card, applies
  its percent once and clears it after the order commits — + ad attribution + optional live drop fix
  for auto-dispatch + dynamic delivery fee); `GET /rewards` serves the DB-backed live streak using
  IST calendar days, heals expired streaks in `rewards.balances`, and invalidates its cached view,
  `POST /checkout/validate-coupon`, `GET /checkout/delivery-fee?storeId=&lat=&lng=` (auth-scoped,
  server-authoritative road-distance delivery-fee quote), `POST /ads/events` (signed-in `u:<id>` or
  anonymous `d:<device>`, deduped daily), `POST /ads/events/claim` (merge a device's IST-day keys onto
  the user on sign-in), seller ad engine writes `POST /ads/wallet/topup`, `POST /ads/orders`,
  `PUT /ads/orders/{id}`, Super-Admin `PUT /ads/rate-card` (read side: `GET /ads/wallet`,
  `GET /ads/orders`, `GET /ads/rate-card`, `GET /ads/admin/overview`; migration `0160`),
  `PUT /vendors/:id/rating`, `POST /events`,
  `POST /errors` (client crash/error sink, optional-auth, non-PII, capped + throttle-limited, best-effort
  `ops.error_events` insert — migration 0062 — and always a structured `error_event` log line),
  `POST /admin/sdui/layouts/publish` (super-admin, one atomic write of the whole screen document — sections + header theme + hero widgets — into `admins.sdui_layout_versions`, with a version bump and an idempotency key; purges SDUI Valkey keys and Cloudflare feed/layout URLs),
  `POST /admin/sdui/layouts/reset` (super-admin, republishes the shipped `default_layout.json` scope),
  `POST /admin/sdui/preview` (super-admin, read-only compile of an unsaved section draft through the
  live catalog/store join — no layout write, no cache write, so the Studio canvas shows real rows),
  seller order decisions `PUT /seller/orders/:id/accept` (NEW→PACKED) and
  `PUT /seller/orders/:id/reject` (NEW→REJECTED, payment ledger marked REFUNDED, customer notified) —
  all `/seller/orders*` and `PUT /orders/:id/status` are **SELLER-only** now,
  super-admin order status override `PUT /admin/orders/:id/status` (audited; the `PACKED` write still
  honours the UPI `payment_status` gate),
  and seller listing creation `POST /seller/products` (owned live store, `PENDING_REVIEW`, catalog +
  inventory.stock in one transaction; created rows surface in the public nearby reads once ACTIVE).
  The seller console reads stock/pricing via `GET /seller/inventory` + `GET /seller/pricing` and writes
  them via `PUT /seller/inventory/{productId}` (qty + ETA) and `PUT /seller/pricing/{productId}`
  (selling price + optional MRP; `0137` restored `catalog.products.mrp_paisa` after `0079`).
  The `GET /seller/pricing` projection also emits the exact stored `pricePaisa`/`mrpPaisa`, the
  `storeName`/`sellerName` labels and each item's `availabilitySlots`, so a moderation board never
  rebuilds paisa from rounded rupees or needs a second seller lookup. `PUT /seller/products/{id}/status`
  accepts `DELISTED` and keeps a supplied delist note in `review_reason`. The console also edits
  descriptive fields via `PUT /seller/products/{id}` (name/description/category/isVeg/isPrescription,
  plus `mrp`, `packType`/`netQty`/`netUnit`, `galleryKeys`, variant group/label and
  `attributes`; re-tokenizes search), all seller-scoped and audit-logged. Create/edit validate every
  gallery key against the media registry (PUBLIC + ACTIVE + owned), lock the net unit for KG/G/L/ML/
  PIECE, derive the legacy `unit` display string server-side, and `mrp >= price`. Both create and edit also accept the optional display-only Tamil
  translations `nameTa`/`descriptionTa` (`0107`), validated Tamil-only by
  `internal/platform/locale.IsTamilText` (Latin/other scripts → `400`); the same rule guards
  `POST/PUT /categories` (`nameTa`/`descriptionTa`), `POST /seller/stores` + `PUT /seller/stores/{id}`
  (`nameTa`/`descTa`), `PUT /seller/menus/{venueId}/{dishId}` (`nameTa`/`descTa`) and
  `POST/PUT /seller/addons` (`nameTa`/`groupNameTa`) — all `0108` directory columns. Postgres FTS now
  matches Tamil too: `catalog.products.search_vec` indexes `name_ta` (weight A) and `desc_text_ta`
  (weight B), so `GET /products/search` answers a Tamil query through the same
  `websearch_to_tsquery('simple', …)` path. `search_tokens` (the Tantivy source) stays English. `DELETE /seller/products/{id}` soft-deletes to a 7-day trash
  (`catalog.products.deleted_at`, `0089`), `GET /seller/products/trash` lists it and `POST
  /seller/products/{id}/restore` restores it and `DELETE /seller/products/{id}/permanent` hard-deletes
  one trashed row now (console "delete forever", trash-only); `catalog.purge_deleted_products` (and the
  hourly `catalog.Purger`) removes the product + stock after the window. Dish add-ons share the same moderation lifecycle: `GET/POST /seller/addons`,
  `GET/PUT/DELETE /seller/addons/{addonId}`, `POST /seller/addons/{addonId}/submit-for-review`
  (DRAFT→PENDING_REVIEW), admin `POST /seller/addons/{addonId}/approve` (→ACTIVE) and
  `POST /seller/addons/{addonId}/reject` (→DRAFT + `review_reason`), plus dish links
  `GET/POST /seller/menu-addons` and `DELETE /seller/menu-addons/{venueId}/{dishId}/{addonId}`.
  The public customer read is `GET /venues/{venueId}/menu/{dishId}/addons` (ACTIVE + enabled only).
  `POST /orders` line items may carry `addonIds`; the server re-validates each id against
  `directory.menu_addon_links` + `directory.addons` (ACTIVE), re-prices it, and snapshots the
  selection into `checkout.order_item_addons` in the same transaction. Promotions read
  `GET /seller/promotions` (campaigns + own opt-ins) with opt-in `POST /seller/promotions/optin`;
  sellers also read the non-PII `GET /promo/sector-caps` to validate the discount cap before opting
  in (the gateway re-applies it at price time); the
  money ledger reads `GET /seller/payments` and `GET /seller/payments/{cycleId}` (seller id from the token).
  `POST /orders` also enqueues a PII-free seller new-order notification per active seller portal user
  owning a store in the order (`contracts.Notifier.EnqueueSeller`). Notification devices register
  with `POST /notifications/register` and unregister with `DELETE /notifications/register` (portal
  sign-out); re-registering a token drops any previous owner so a shared phone cannot inherit the
  old seller's order pushes. The inbox carries in-app read state: `GET /notifications` returns
  `readAt`, stamped by `POST /notifications/{id}/read` (open a row) and `POST /notifications/read-all`
  (clear the badge); the unread badge counts rows with a null `readAt`.
- **Customer payments — UPI + COD (`internal/checkout` + `internal/platform/razorpaypay`, migration `0066`):**
  `POST /razorpay/customer/orders` creates a Razorpay order for an owned checkout order (server-derived
  amount = stored order total − coins redeemed; **idempotent** — reuses an in-flight Razorpay order and
  never re-creates once PAID). `GET /orders/{orderId}/payment-status` returns
  `{ status: PENDING | PAID | FAILED, amountPaisa, razorpayOrderId?, razorpayPaymentId? }` for the client's
  foreground poll. The public `POST /webhooks/razorpay/payments` is the source of truth: it HMAC-verifies
  `X-Razorpay-Signature` and maps `payment.captured`/`payment.authorized` → `PAID` and `payment.failed`
  → `FAILED` on the `checkout.payments` row matched by `razorpay_order_id`; a captured payment also
  flips the order gate to `PAID` and, if the seller already packed while the payment was still pending,
  auto-dispatches the order to a rider (`0078`). The **PACKED gate** (`0078`): an order with
  `payment_status ≠ PAID` rejects the seller-accept and admin status-change transitions
  (`409 payment_pending`), and auto-dispatch re-checks the gate last thing before pushing to a rider —
  an unpaid UPI order can never reach a rider. `checkout.payments` gained
  `razorpay_order_id`/`razorpay_payment_id` (`0066`). Real credentials are required: with the key pair
  unset the customer rail is disabled (`POST /razorpay/customer/orders` and the webhook return 503
  `payments_disabled`) and no synthetic/paid order is ever fabricated. The UPI intent itself is
  client-built (`upi://pay?...` rewritten per app on iOS); the Razorpay order id is the intent `tr`,
  and the intent's `url=faazio://payment/callback` deep-links back into the app's `PaymentCallback`
  screen (which re-verifies via `GET /orders/{orderId}/payment-status`).
- **Prescription quote → payable order (`internal/checkout` + `internal/pharma`, `0086`):**
  `POST /prescriptions/{id}/checkout` accepts an owner-scoped, seller-quoted Rx by materialising a
  real `checkout.orders` row with `order_id = rx.id` and `rx_id` set, line items built from the quote.
  The customer then pays it through the SAME rail above (COD `POST /orders/{id}/payments`, UPI
  `POST /razorpay/customer/orders` + webhook + `GET /orders/{id}/payment-status`). The accept is
  idempotent via the partial unique index on `rx_id`, and the amount is always the server-stored quote
  total (never client-supplied). Checkout reads the quote through `contracts.PrescriptionQuoteReader`,
  implemented by `pharma.Repo` (no cross-context repo import). Materialised Rx orders are excluded from
  `GET /orders` so the Rx is listed once, from `GET /prescriptions`. A `409 not_payable` is returned
  when the Rx is not yet quoted or is terminal.
- **Seller onboarding + manual payouts (`internal/sellers` + `internal/payouts`, `0077`):**
  `POST /sellers` now carries the platform fee, payout bank details (masked tail stored; the full
  account number is never persisted), private R2 passbook/FSSAI keys and `otpVerified`. The OTP is the
  digital signature: the handler rejects `otpVerified` unless the bearer Firebase ID token's
  `phone_number` claim matches `contactPhone` (`auth.OTPSigned`, `401 otp_unverified`; dev-mode
  `X-Dev-*` identities are the only exception). Admin review:
  `PATCH /sellers/:id/platform-fee`, `POST /sellers/:id/verify-doc/:docType`,
  `POST /sellers/:id/verify-kyc` (verifies KYC + activates — **no Razorpay Route linked account**;
  also auto-provisions the seller's `SELLER` portal login from `contact_email` via
  `contracts.SellerLoginProvisioner`, returning a one-time temporary password to the admin — never
  logged — and reusing an existing login idempotently; `PATCH /sellers/:id/status` → `ACTIVE` does
  the same). Provisioning is best-effort: a missing/invalid contact email, or one that already belongs
  to another portal login, only skips it, and since `0209` the verdict is persisted on the account
  (`sellers.sellers.login_state` = `PROVISIONED` | `SKIPPED` | `FAILED` + `login_block_reason`), the
  approval response carries it, and `SELLER_LOGIN_SKIPPED` is audited. `POST
  /sellers/:id/provision-login` re-runs the provisioner for an `ACTIVE` seller (super/district admin;
  optional `{email}` overrides the contact email that collided) and returns the fresh one-time
  credential, so a skipped login is recoverable without re-running the status change (a refusal answers
  `409 login_skipped` with the exact reason, plus `conflictingRole`/`conflictingId` when the address
  belongs to another seller's login). `forceOverride: true` reassigns that seller login to this account
  and resets it (`portal.Repo.ReassignSellerLogin`: new Argon2id hash + sealed view, `must_change`,
  lockout cleared), records `SKIPPED` on the seller that lost it and audits
  `SELLER_LOGIN_REASSIGNED`; an admin or seller staff login is refused even with the flag.
  `POST /sellers/:id/reject`, seller `POST /sellers/:id/edit` (rejected rows only; field history),
  and seller self-service `PATCH /sellers/:id` (editable business profile; a KYC-bearing
  GSTIN/PAN/address change re-queues the account to `PENDING_REVIEW`).
  Seller settings: `GET|PUT /seller/notifications/preferences`, `GET|POST /seller/sub-users`,
  `POST /seller/sub-users/{id}/resend`, `DELETE /seller/sub-users/{id}` and public
  `POST /seller/sub-users/accept` (tables from `0097`/`0098`; scope from the JWT `seller_id`).
  Public intake: **`POST /public/sellers`** (no auth, no OTP; per-IP daily cap) accepts the exact
  `createSellerRequest`, runs the same field/PAN/GSTIN/compliance/tier/clickwrap gates, forces
  `source = 'web'` and writes `sellers.sellers.user_id = NULL` through `CreateExtended`. The legacy
  `POST /seller-inquiries` intake and its admin queue are removed. Public read aliases
  `GET /public/sellers/contract-tiers`, `/public/geo/states`, `/public/geo/districts` and
  `/public/categories` serve the form.
  Media: `POST /media/avif` remains the public shop-photo byte-ingest (per-IP daily cap, 12 MiB body,
  JPEG/PNG → AVIF server-side, EXIF/GPS stripped). Anonymous landing-page KYC uses
  **`POST /public/media/kyc`**: per-IP daily cap, JPEG/PNG/WebP only, writes a PRIVATE `KYC` asset to
  the private R2 bucket under a generated applicant owner id and returns only `{assetId,key,ownerId}`
  — no public read URL.
  Admin KYC maintenance: `POST /sellers/{id}/kyc` (add) and `PUT /sellers/{id}/kyc/{docType}`
  (replace) let an operator attach or swap a document from the seller detail page; both refuse an
  `INQUIRY` row.
  The invite returns a one-time hashed accept token (7-day, single-use); accept mints a scoped
  `SELLER` credential with `sub_role` STAFF/VIEWER; revoke deactivates it. Owner-only routes use
  `auth.RequireSellerOwner`; a VIEWER is read-only via `auth.EnforceSubUserReadOnly`.
  `notifications.EnqueueSeller` gates `SELLER_ORDER_NEW`/`SELLER_SLA_BREACH` (and future
  `SELLER_LOW_STOCK`/`SELLER_CAMPAIGN`) by the owner's `sellers.notification_preferences`.
  `GET /sellers/:id` returns the seller + masked bank account + KYC docs + verification log; admin KYC
  images render via the existing `GET /media/private/{id}` presigned-GET (creator or admin only).
  `districtCode` is **required on create** (`POST /sellers` → `400 bad_request` `district is required`
  when missing, `400 unknown_district` when not in the master, `400 bad_request` when the district's
  parent state mismatches `stateCode`); `POST /sellers/{id}/edit` keeps validate-when-present so a
  legacy NULL-district row can still resubmit.
  **Contract + compliance (`0100`):** `GET /sellers/contract-tiers` (mounted under `auth.Require`)
  returns the active server-owned rate cards. `POST /sellers` now requires `contractTier` and the
  three clickwrap booleans (`termsAccepted`, `partnerAgreementAccepted`, `ipLicenseGranted`) —
  `400 agreements_required` / `400 invalid_contract_tier` — resolves commission/settlement from
  `sellers.contract_tiers` (the client never supplies them), and records the acceptance timestamp,
  hashed client IP and `auth.UserID()` server-side. A `ComplianceValidator` adapter runs on the same
  call and writes append-only `sellers.compliance_validations`; the default `FormatComplianceValidator`
  checks PAN/GSTIN/FSSAI/IFSC shape + the GSTIN checksum and leaves the account `PENDING`
  (`Handler.WithCompliance` is the government-provider seam). Compliance is **revalidated**, not
  frozen at creation: `PUT /sellers/{id}/bank-account`, `PATCH /sellers/{id}`,
  `POST /sellers/{id}/edit`, and activation (`PATCH /sellers/:id/status` → `ACTIVE` /
  `POST /sellers/:id/verify-kyc`) re-run the adapter against the stored profile + payout account +
  vendors and persist the fresh verdict (`Repo.SaveCompliance`), so a corrected IFSC clears a stale
  `FAILED`. Activation returns `409 compliance_failed` only when the recomputed status is still
  `FAILED` (PENDING still allows the district admin's manual review).
  **Caller self-read (`0084` + portal `seller_id`):** `POST /sellers` stores `auth.UserID()` as
  `sellers.sellers.user_id`, and `GET /sellers/me` (mounted under `auth.Require`, **not**
  `RequireRole`) returns the caller's newest application or `404 not_found`. A portal `SELLER`
  credential (the seller app and the web console) is resolved by `auth.SellerID()` instead
  (`Repo.GetBySellerID`, `where s.seller_id = $1`): its token id is the portal credential row
  (`pu-…`) while `sellers.user_id` holds the customer-app identity — or NULL for a landing-page
  submission — so the `user_id` read alone answered `404` for every seller, whichever route had
  approved it. A customer-app applicant still reads by `user_id`, so a still-shopper applicant keeps
  their status across app sessions (`GatewayClient.getMySellerApplication`); the role-gated
  `GET /sellers/{id}` is unchanged. **Vendor rollup:** `GET /sellers/me`, the `POST /sellers` create response, the admin
  `GET /sellers` list and `GET /sellers/{id}` all carry `vendorCount` + `vendorApps` aggregated from
  `directory.stores`, so the applicant's "Shops" row survives a cross-session reload instead of
  falling back to an empty local draft.
  **Phone identity (`0197`):** a landing-page application has `user_id` NULL, so the owner mobile is
  the merchant handle. Every seller write path stores the canonical `+91XXXXXXXXXX` form
  (`normalizeIndianPhone`, `internal/sellers/shared.go`), and a partial unique index
  `sellers_phone_active_uniq` (on the trailing 10 digits, excluding `REJECTED`/`PENDING_DELETION`)
  enforces one live application per number. `POST /sellers` and `POST /public/sellers` additionally
  check `Repo.FindActiveByPhoneOrEmail` before inserting and answer
  `409 application_already_exists` (`{status, businessName, maskedPhone, matchedField}`) for a
  `PENDING_REVIEW`, `ACTIVE` or `SUSPENDED` duplicate; `matchedField` is `phone`, `email` or `both`,
  and `message`/`error.message` names the same field. A `REJECTED` row is still resubmitted in place.
  A duplicate the guard cannot see — a concurrent submit, or a status it does not read
  (`INQUIRY`, `PENDING_DELETION`) — is caught by the two unique indexes instead; their `23505` is
  classified by `ConstraintName` (`ErrPhoneTaken` / `ErrEmailTaken`, `repo.conflictErr`), looked up
  across every status (`Repo.FindConflictByPhone` / `FindConflictByEmail`) and answered with the
  same `409 application_already_exists` body, so the public form always renders its duplicate card
  and names the field that actually collided (`POST /sellers` keeps its `email_taken` /
  `phone_taken` codes for the app's own copy). A shop photo that is no longer claimable answers
  `409 shop_photo_unavailable` instead of a 500, and both clients empty the photo field on that code
  so the retry re-captures the photo. `POST /media/avif` reuses a stored row only for the same
  non-anonymous uploader's own unclaimed `DRAFT`; every other collision — a `REJECTED` row, an `ACTIVE`
  row, another uploader's row, an anonymous upload — gets its own `DRAFT` over a key the registry mints
  for it (asset-scoped, since `media_assets_r2_key_uniq` makes the key part of the identity and the
  caller's key is content-addressed), so the id it answers with is always one the claim accepts and the
  retry the merchant is making never collides on the unique index. The response carries that `status`,
  so a client refuses a photo it could not claim in Step 1. `GET /sellers/me`
  (and the `me` document-request routes) claim an unclaimed row whose normalised phone equals the
  token's verified phone — `Repo.ClaimByPhone`, guarded by `user_id IS NULL`, setting
  `otp_verified = true` and auditing `SELLER_CLAIM` — so the app shows the live status and any queued
  document request on first sign-in. `POST /sellers/{id}/document-requests` reports
  `documentRequestDelivery` as `pushed` (seller has an account) or `queued_unclaimed` (waits in
  `sellers.document_requests` for the sign-in; audited `SELLER_DOC_REQUEST_UNCLAIMED`).
  **Razorpay Route is removed (`0077`)** — `internal/platform/razorpayroute` + `internal/settlement`
  are deleted, so there are no linked accounts, no `on_hold` transfers, no `POST /payouts/holds` /
  `{id}/release` / `{id}/reverse`, no `POST /webhooks/razorpay/route` and no hold releaser.
  Payouts are manual ledgers in `internal/payouts`: seller console `GET /seller/payments` +
  `GET /seller/payments/{cycleId}`, admin `GET /admin/seller/payouts` (super/state — owed = gross −
  commission − TCS − TDS per seller per cycle **attributed per store** via `checkout.order_items.store_id`
  (`0078`): each store's own `directory.stores.platform_fee_pct` applies to its own lines and order-level
  TCS/TDS are split by gross share, merged with paid amounts, status PENDING/PARTIAL/PAID) and
  `POST /admin/seller/payouts/{sellerId}/mark-paid` (super admin, `{cycle, amountPaisa}` — **capped at
  the outstanding net balance**, `400 amount_exceeds_balance`; balance carries forward; each
  Mark-as-Paid writes a separate `payments.payout_invoices` settlement document). Payout invoices are
  downloadable by the seller (`GET /seller/payout-invoices/{payoutId}`, scope = the caller's seller)
  and by a super admin (`GET /admin/seller/payout-invoices/{payoutId}`). The customer UPI/COD rail
  (`internal/platform/razorpaypay`, `0066`) is unchanged.
- **Portal identity writes (`internal/admins` + `internal/portal`):** `POST /district-admins` is the
  unified district-admin creator — a district is **mandatory** (`0065`; state-only scope is retired and
  `state_code` is derived from the district), and `issueLogin` optionally mints the `DISTRICT_ADMIN` portal
  credential in the same tx. Duplicate **email** across
  `portal_users`, the roster and `sellers.sellers` is hard-blocked (`409 email_has_district_login`
  / `email_has_district_roster`); duplicate **phone** is a soft `201 warnings[]` notice (shared
  lines are allowed by policy). See `0036`, `0048` + `db-schema.md` §12.19/§12.24.
  `PUT /district-admins/{id}` updates `active` and/or the roster identity (name/email/phone/district);
  an email change re-checks the one-person-one-role gate and mirrors the new email + display name onto
  the linked `DISTRICT_ADMIN` login, so the roster↔login link (deactivation keys on `lower(email)`)
  never breaks.
  **Invite-driven onboarding (`0131`):** `POST /district-admins` accepts `inviteMode` — instead of a
  temporary password the server mints the login in `invite_status='pending'` state with a single-use,
  7-day SHA-256-hashed token and returns the raw `inviteToken` + `inviteExpiresAt` **once** (never
  logged). `POST /district-admins/{id}/resend-invite` rotates that token for a still-pending invite
  (409 `invite_not_pending` otherwise). `POST /district-admins/accept-invite` is **public** (the
  invitee has no session yet; the token is the capability): it verifies the token is pending +
  unexpired + live, sets the invitee's own password, clears the token and activates the login. A
  superadmin password reset supersedes any outstanding invite.
  **Vertical scope (`0130`):** the creator and the `PUT` accept `martAccess`/`foodAccess`/
  `pharmaAccess` (nil defaults to granted), written to `admins.district_admins` and returned on
  `GET /district-admins`; see `db-schema.md` §12.46. At sign-in the flags are minted into the
  access token (`vertical_scoped`, `mart_access`, `food_access`, `pharma_access`) and enforced by
  `internal/platform/auth` helpers on every district-admin moderation/list surface; a token without
  the claim (pre-0130) keeps full access.
  **Credentials board (`0209`):** `GET /admin/seller-credentials` answers both halves of
  `/admin/super/credentials` in one read — every issued `admins.portal_users` row (with `source`,
  `status`, `loginState`, `loginBlockReason` joined from `sellers.sellers`) **and** every
  `sellers.sellers` row with `status IN ('PENDING_REVIEW','ACTIVE')` that has no live login
  (`credentialState` = `AWAITING_APPROVAL` | `PROVISION_SKIPPED`). Both halves answer the same
  four-field `q` search (shop name, owner name, phone digits, email), so the seller an operator has
  to fix is found exactly like one that already has a login. See `db-schema.md` §12.60.
- **Customer directory (`GET /customers`, `internal/admins`):** `DISTRICT_ADMIN`/`SUPER_ADMIN` read
  `checkout.users_admin` (a district admin is pinned to its claim `state_code` and, when present, its
  `district_code` server-side). Optional `state`/`district` narrow the set, `q` matches name, phone,
  user id, customer code and pincode (ILIKE on the `0110`/`0132` trigram indexes), and `limit`+`offset`
  page the result (default 50, max 200). The response is a totals envelope
  (`items`/`total`/`totalOrders`/`totalSpendPaisa`/`limit`/`offset`) so the page shows accurate KPIs
  without hydrating every row. `0110` appends the sign-in phone and `0132` appends
  district_code/pincode/customer_code to the projection — same projection the district customers page
  and the super-admin users page both read.
- **Customer profile (`GET|PUT /profile`, `internal/checkout`):** `GET /profile` returns the
  caller's `accounts.profile` row (`id`, `accountId`, `name`, `email`, `phone`) plus `hasName`,
  which is `false` while the name is still the `"Faazio User"` provisioning placeholder. Phone-OTP
  sign-in reads it with the fresh token to ask for a name only on first login. `PUT /profile`
  (`{name}`, trimmed, 1–80 runes → 400 `invalid_name`; 404 missing user) writes
  `checkout.users.name` + `accounts.profile.name` in one transaction.
- **Customer location (`PUT /profile/location`, `internal/checkout`):** the app reports the
  serviceable origin's state/district/pincode. The district is validated against
  `admins.district_master` and the state derived from it (never a client pair); the gateway stores
  `checkout.users.state_code`/`district_code`/`pincode` and mints the stable public id
  `customer_code = fa<pincode><last10(phone)>` once when both are known (`0132`), returning
  `{stateCode, districtCode, pincode, customerCode}`. `400 invalid_pincode`/`unknown_district`,
  `404` when the user row is missing.
- **District scope (`internal/platform/geo`, migrations `0046`–`0049` + `0057` + `0127`):** the wire
  role is `DISTRICT_ADMIN`; district codes are validated against `admins.district_master` and the Go
  master. Live coverage is 42 TN/PY districts, but the master holds all 777 districts of 36 states/UTs
  (`0127`), only TN+PY active. Sellers carry a `district_code` — **required on new onboarding** (`0047`;
  `POST /sellers` rejects a missing/unknown/state-mismatched code), nullable only for legacy rows;
  seller/KYC/admin reads/writes use
  `auth.CanActForSellerDistrict` (district claim first, legacy parent `state_code` fallback). The
  seller-owned catalog/directory/pharma management routes are stricter: `auth.AdminScope` requires a
  district claim with **no** state fallback, and rows without a seller resolve to super-admin only
  (`0057` backfills store/product/menu ownership). Dining menus resolve dish → store → venue-menu
  owner (W71), so seeded `tr-*`/`dn-*` rows are not orphaned; `UpsertMenu`, promo opt-ins and blood
  moderation re-check scope at the write (`DELETE /blood-requests/{id}` is state-scoped for district
  admins). Product projections now include `storeId` for the PDP store link, and
  `openTime`/`closeTime` from the joined `directory.stores` row so every card surface knows its
  shop's IST window without a second store read (the app registers them in `storeHoursStore`).
- **District master (`internal/districts`, `0046` + `0114` + `0127`):** `GET /geo/districts?state=TN`
  serves the active `admins.district_master` rows as camelCase `{districtCode,name,stateCode}` to any
  signed-in account (the seller-onboarding picker); `?state=` is an optional 2-letter filter (400 on a
  longer value). The DB is the   single source of truth, and since `0114` it is writable through the
  SUPER_ADMIN API: `GET /admin/districts` (live rows incl. deactivated + timestamps + `inUse`),
  `GET /admin/districts/trash` (7-day trash), `POST /admin/districts`, `PUT
  /admin/districts/{code}`, `PATCH /admin/districts/{code}/toggle`, `DELETE
  /admin/districts/{code}` (soft delete → trash, `?reason=`), `POST /admin/districts/{code}/restore`,
  `DELETE /admin/districts/{code}/permanent` (audited `DISTRICT_CREATE|UPDATE|DELETE|RESTORE|PURGE|TOGGLE`;
  `409 conflict` on a duplicate code, `409 district_in_use` when sellers/admins/payouts still reference
  it — deactivate instead; `410 trash_expired` on a late restore). `0134` adds the trash columns and
  `admins.purge_deleted_districts`; the hourly `districts.Purger` is the primary scheduler. Every write
  calls `geo.Reload`, so the in-process `internal/platform/geo` mirror (loaded at boot by `geo.Init`)
  accepts the new code immediately without a restart; the picker read stays uncached. `0127` seeded all
  777 districts of 36 states/UTs (TN+PY the only active rows) and added `google_place_id` (unique when
  present) — the public lead intake resolves a district by `districtPlaceId` first via `geo.ByPlaceID`,
  so a misspelled or renamed label still lands on the right row. The code CHECK was widened to
  `^[A-Z]{2}[A-Z0-9]{1,3}$` (UP has 75 districts); the 42 legacy 3-char codes stay frozen as FK targets.
- **Seller insights (`0151`, `internal/analytics` + `internal/catalog` + `internal/sellers`):**
  the customer app reports each product page open with `POST /product/{id}/view` (`GatewayClient.
  recordProductView`, best-effort — a failed report never blocks the PDP; only the customer app
  sends it). The gateway resolves store/seller from the product (never from the request) and writes
  `catalog.product_views`; the partial unique index dedupes one signed-in customer's repeat views per
  product per IST day, so the count is distinct daily visitors. Superadmins read
  `GET /admin/sellers/{id}/ledger?days=` (per-store fee, per-product views/orders/GMV/fee, IST daily
  series, totals, the seller's payout cycle; `days` 1–90, default 30) and
  `GET /admin/product-views?days=` (daily visits, per-store views vs orders); both are SUPER_ADMIN
  only and read live aggregates (no cache — they would go stale within minutes). The seller's
  `GET|PUT /seller/payout-cycle` (`WEEKLY|MONTHLY`, default `WEEKLY`) feeds `sellers.sellers.
  payout_cycle`; superadmins only read it. Portal pages: `/admin/super/sellers/[id]` (reached by the
  "View" button on `/admin/super/sellers`, embeds the manual payout board scoped to that seller),
  `/admin/super/product-views`, and the seller settings Bank tab.
- **Platform-fee change requests:** sellers no longer file a request — `POST /sellers/{id}/platform-fee-request`
  and the seller `SellerPlatformFeeRequestScreen` were removed. A seller reads their own history with
  `GET /sellers/{id}/platform-fee-requests` (portal `/seller/fee-history`); the review queue is
  `GET /seller/fee-change-requests` (district-scoped) with
  `PATCH /seller/fee-change-requests/{id}/approve|reject`. Only approval mutates the named vendor
  store's `directory.stores.platform_fee_pct`; existing `PENDING` rows (one per **store**, enforced by
  the partial unique index) stay reviewable (`0049` + `0072`).
- **Tax + invoicing (`internal/tax` + `internal/platform/taxmath`, `0051` + `0053` + `0117`–`0120`):** every order is priced server-side from
  `tax.category_gst_rates` + `tax.platform_settings` (GST-inclusive split, TCS 1% / TDS 0.1% withheld).
  A line's rate is resolved by `catalog.products.taxonomy_category_id` (FOOD is pinned to 5%, an
  unmapped product falls back to the default slab) — the old `tax.tax_rates` name match is gone.
  **Platform commission is charged** per line at each store's `directory.stores.platform_fee_pct`
  (`taxmath.Compute` sums per-line `percentOf(gross, fee)`; GST on the commission is recorded as the
  platform's liability, not withheld from the seller), so `SellerNet = gross − commission − TCS − TDS`
  — the same arithmetic as the payouts ledger and the portal "What you keep" preview. The **delivery fee is dynamic**:
  PICKUP waives it; DELIVERY distances `directory.stores` pins to the customer's live drop fix
  (Haversine, fractional km rounded to paisa) and applies the `tax.delivery_fee_settings` rate card
  (default 3 km / ₹35 / ₹7 per extra km) plus night/rain/festival surge (`internal/weather` +
  `internal/festival`, drop hex cell). `POST /orders` settles the same math (`CreateOrder`) and stores
  the distance/surge/basis on the order; `GET /checkout/delivery-fee` is the client-facing quote. A
  `free_delivery` coupon zeroes the customer's delivery line (platform-funded) while the rider payout
  still reuses the stored distance/surge. The immutable invoice is readable at
  `GET /orders/{orderId}/invoice` (owner-scoped; presigned R2 URL only when a PDF exists). Portal:
  public `GET /tax/categories` (one row per taxonomy category + its mandatory GST, read by the seller
  product picker) and SUPER_ADMIN `GET|POST /admin/tax/gst-rate-categories`,
  `PUT|DELETE /admin/tax/gst-rate-categories/{id}`, `GET /admin/tax/category-gst-rates`,
  `PUT /admin/tax/category-gst-rates/{id}` (slab delete is a soft deactivate, `409` while linked).
  Settlement ledger carries the same
  TDS/product-GST/platform-GST figures plus the per-store commission.
- **Central remote config (`internal/appconfig`, `0059`):** public `GET /app-config?variant=customer|delivery|seller`
  serves the `admins.app_config` **public** rows (no auth — the app fetches it on cold boot, before
  login) so a SUPER_ADMIN portal edit reaches every app on the next boot with no app-store release.
  Portal: `GET /admin/app-config` (all rows; `value_secret` rows masked as `null`),
  `PUT|DELETE /admin/app-config/{key}` (SUPER_ADMIN, audit-logged). A masked `null` on PUT keeps the
  stored secret; `is_public` + `value_secret` combined is rejected; key/category/variant are
  validated and values capped at 4 KiB. Only non-chicken-and-egg settings live here —
  `GATEWAY_URL`/`APP_VARIANT`/`TRANSPORT` stay build-time baked.
- **Central category taxonomy (`internal/categories`, `0067` + `0096` + `0109` + `0115`):**
  `GET /categories?app=&parent_id=&top_level=&header=` (any signed-in account) and
  `GET /categories/rail` (the shared main app header list — active rows tagged `MAIN_APP_HEADER`
  that themselves and their parent are active, unbounded, Mart + Pharma combined, any tree level)
  serve the superadmin-owned
  `taxonomy.categories` tree — the Home header rail and the Mart/Pharma drill-in read it (no category
  fixture). `?header=` filters one curated header list (`MAIN_APP_HEADER | MART | FOOD | PHARMA`) from
  `taxonomy.category_headers` (`0115`), so the portal can render separate tables per label while there
  is still one canonical category row. Portal:
  `GET /admin/categories` (includes deactivated rows + `showOnHomeRail` + `headerLabels`),
  `POST /categories`, `PUT /categories/{id}`, `DELETE /categories/{id}?moveTo=` (subtree soft delete —
  `is_active=false` for the node and every descendant; when live listings link to any node in the
  subtree the delete requires `moveTo`, a live category at the same tree level in the same app, and
  every affected listing is re-linked to that destination's active leaf in one transaction; a delete
  that would orphan listings with no target is `409 move_required`, a bad target `400
  invalid_move_target`; SUPER_ADMIN). `GET /admin/categories` rows carry `productCount`.
  Every `ActiveOnly` read (public list, rail, seller pickers) requires the row *and its parent* to be
  active, so deactivating a parent hides its whole branch while each child keeps its own flag;
  `PUT /categories/{id}` treats an omitted child `isActive` as unchanged rather than re-activating it.
  `headerLabels` and the legacy
  `showOnHomeRail` alias are accepted on create/update for any tree level; the primary app label is
  always kept, a row may only carry its own app's label, and FOOD can never be tagged
  `MAIN_APP_HEADER` (`400`, mirrored in the `0115` guard trigger). There is no slot cap (`0109`
  removed the former `409 rail_full`). Inline `subCategories` rows require a name, a Tamil name, a
  Tamil description (Tamil-only, 120/2000 rune budgets) and, outside FOOD, a GST pick. A nil
  `parentId` on update means "unchanged" — a name/GST edit never re-parents or detaches a row.
  Seller onboarding selects a `categoryId` (validated app-scoped
  against the tree, optional) carried on `POST /sellers` and `POST /sellers/{id}/edit`. Seller product
  creation accepts an optional `taxonomyCategoryId`
  (active leaf for the store's app); the gateway validates it and folds the leaf `search_query` into
  `catalog.products.search_tokens` (`0096`).
- **Food attribute facets (`internal/categories` + `internal/directory`, `0138`):** the Category Tree
  stays navigation + GST; dish metadata (Patty, Cheese Type, Bun, Dosa Style) is a separate facet
  layer. Superadmin `GET|PUT /admin/categories/{id}/attribute-groups` reads/replaces a sub-category's
  groups + options (replace-all; ids preserved so dish tags survive, a removed option cascades its dish
  links). The write accepts **only a sub-category** (`parent_id is not null`), answering `400
  not_a_subcategory` for a top-level row. Any signed-in account reads `GET
  /categories/{id}/attribute-groups` (the seller dish form and the Super Admin sheet share one
  definition); its options are ordered `coalesce(parent_filter_tab,''), display_order, label` so a tab
  never interleaves, and every group/option carries `usedDishCount` (a `count(*)` over
  `directory.menu_item_attributes`, groups counting distinct dishes) so a delete is never blind.
  Every group and option is stored in all four translated languages (`name_ta`/`name_kn`/`name_hi`/
  `name_ml`, `0214`): the write takes each one as `nameTa`/`nameKn`/`nameHi`/`nameMl`, validates it
  in its own script with `locale.IsValidLocalizedText` (a Tamil spelling posted as `nameKn` is
  `400 invalid attribute`), and spells a blank one from the English name with
  `translit.TransliterateLang`, so a facet authored in English alone still ships five languages and
  `catalog.sync_entity_translations` fills the matching `translations` keys. A dish
  write (`POST`/`PUT /seller/menus`) accepts optional `attributeOptionIds`, persisted to
  `directory.menu_item_attributes` in the menu transaction; every option must belong to a group whose
  `subcategory_id` is the dish's own sub-category (`400 invalid_attribute`). Both the seller and public
  menu reads project `attributeOptionIds` **and** `attributes` — the same selection resolved to
  `{optionId, groupName, label, nameTa}` by one join per menu, ordered by group then option display
  order — so the customer card and dish detail badge the dish without a taxonomy read. A category
  delete counts `directory.menus` beside `catalog.products` (`dishCount`, `400/409` details) and
  re-files both when `moveTo` is given.
- **Category names in five languages (`0214`):** `POST /categories` and `PUT /categories/{id}` accept
  `nameKn`/`nameHi`/`nameMl` beside the mandatory `nameTa` and store the four `name_<lang>` columns.
  Each is validated in its own script (`400` on a wrong script), a blank one is spelled from `name`
  with `translit.TransliterateLang`, and an omitted one keeps the spelling the row already carries
  (`keepTranslation`) — so a live row is never left with a blank language (`0217`'s
  `categories_active_translated`) and a hand-corrected spelling is never erased. The list and by-id
  reads return all four, so the portal sheet prefills every language it edits.
- **Food master data (`internal/categories`, `0145`):** `GET /admin/food-master` (SUPER_ADMIN,
  read-only) returns `{ atomicTaxonomy, storeConfig, sampleMenu }` from
  `taxonomy.food_atomic_taxonomy` (147 cuisine sub-categories), `taxonomy.store_config_options`
  (11 store onboarding rules) and `taxonomy.food_sample_menu_items` (15 templates — not live
  `directory.menus`). `GET /categories` rows now carry `atomicCategory`/`atomicSubcategory`, the
  workbook's carousel → Atomic Food Taxonomy v2 mapping, so the seller form can show the cuisine under
  the picked sub-category. No write endpoint: the workbook tables are origin reference data updated by
  migration.
- **Rider payouts (`internal/delivery`, `0052` + `0054`):** `GET /delivery/payouts` (rider history)
  and `GET /delivery/payouts/{orderId}` (upsert a PENDING calculation). Completing a route
  (`UpdateStop` → `ROUTE_COMPLETE`, no failed drop) materialises the PENDING payout in the same
  transaction via the shared `CalculatePayoutDetails`, so a finished job never goes missing from the
  ledger. `GET /delivery/payouts` also lazily heals historical completed jobs with no payout row, and
  `GET /delivery/payouts/summary` returns the rider's lifetime pending/paid totals (the KPI strip is
  not windowed to the list page). The payout reuses the customer-billed distance + surge stored on
  `checkout.orders` (`delivery_distance_km`, `delivery_surge_paisa`, `delivery_surge_reason`), so base
  minus ₹5 and every extra/surge rupee are a 1:1 pass-through; legacy orders fall back to the delivery
  route distance + clock-derived night. `?weather=1&festival=1` forces an admin test derivation.
  Riders read the live card from `GET /delivery/rate-card`; admin `GET|PUT /delivery/payout-settings`
  and super-admin `POST /delivery/payouts/{orderId}/settle` mark PAID.
- **Masked delivery calling (`internal/delivery`, `0104`):** `POST /delivery/{orderId}/call` starts a
  call on an accepted job and returns the server-chosen transport — `VOIP` (100ms room + 2-hour HS256
  auth token) when `HMS_APP_ACCESS_KEY`/`HMS_APP_SECRET` plus a room source are configured, otherwise
  `PSTN_BRIDGING` with `DELIVERY_CALL_VIRTUAL_NUMBER`. An open-call check runs before room
  provisioning, so a rejected retry does not create a room (the unique index guards a true race). `GET /calls/{callId}` is the authoritative
  state (including the server-driven `fallbackAvailable` after `HMS_RINGING_ACK_SECONDS`),
  `GET /delivery/calls/active` resumes/closes a row after a client restart, and
  `POST /calls/{callId}/{ringing-ack,join,reject,end,fallback}` drive the session. One open call per
  rider is enforced by a partial unique index; the expiry worker sweeps `RINGING` > 45 s and
  `ACTIVE` > 2 h so a killed app cannot lock the rider out. The raw customer phone is neither
  projected by the rider order/route endpoints nor dialled; no provider secret ever reaches the app.
  The rider half is live;
  the customer-app entry point and the Exotel/Edesy bridging webhook remain partial (see
  `docs/user-interaction-workflow/delivery/calling/index.md`).
- **Weather + festival surge (`internal/weather` + `internal/festival`, `0054`):** `GET
  /checkout/delivery-fee` and `POST /orders` call `contracts.WeatherChecker` (Weather Union,
  30-min per-hex cache + **5-min degraded marker**, 60,000 calls/Indian FY) and
  `contracts.FestivalLookup` (active `ops.festival_calendar` window). A transient provider outage
  DEGRADES the bill (`degraded:true`, weather surge waived, `weather_degraded` reason) so the order
  proceeds; a disabled provider or exhausted budget stays FAIL-CLOSED (operator action). Super-admin
  `GET /admin/weather/usage`, `PUT /admin/weather/override`, `GET|POST /admin/festival/calendar`,
  `DELETE /admin/festival/calendar/{id}`. Provider key unset = fail-closed (never a silently-waived
  rain surge from misconfiguration).
- **Packages:** `internal/{search,catalog,directory,categories,cartstock,checkout,reviews,reco,sdui,delivery,weather,festival,geo,pricing,districts}`
  + `internal/{contracts,platform/*,server}`. Ownership table: `monolith-breakdown.md` §1.
- **Boundaries:** `go run ./tools/importlint` fails on sibling-context imports.
- **Mapping** (`@data/*` twin + `GatewayClient` method) and RLS classes: `docs/architecture/mvp-backend.md` §1–§3.
- **Build order / status:** `docs/architecture/mvp-backend.md` §7.


### Delivery partner (`internal/delivery`, migrations `0042`, `0043`, `0045`, `0052`, `0055`, `0088`, `0102`, `0103`)

The partner domain is a first-class context in the same gateway (future service: Go + Postgres).
Rider endpoints authenticate with the Firebase phone ID token and resolve the rider by E.164 phone:
`POST /delivery/register` (KYC application incl. contact email), `GET /delivery/me`, `PUT /delivery/me`
(rider-editable profile — contact email, vehicle, capacity, hub zone), `GET /delivery/shift-summary`,
`PUT /delivery/availability`, `POST /delivery/heartbeat`, `GET /delivery/active`,
`GET /delivery/route/{id}`, `POST /delivery/{id}/accept|reject`, `PUT /delivery/stop/{id}/status`,
`POST /delivery/pickup/verify` (seller→rider 4-digit pickup OTP), `POST /delivery/otp/verify`
(customer handover OTP), `POST /delivery/{orderId}/otp/resend` (re-mints and re-sends the handover
code once the DROP is `AT_CUSTOMER`), `POST /delivery/{orderId}/rto/returned` (closes an `RTO` job),
`POST /delivery/{orderId}/rto/initiate` (rider's "Customer unreachable?" at the drop: job → `RTO`,
open drops → `FAILED`, `checkout.orders` → `Cancelled` in one transaction, idempotent, no COD
credited),
`POST /delivery/{orderId}/rate`
and the masked-call group (`POST /delivery/{orderId}/call`, `GET /delivery/calls/active`, …).
`GET /delivery/shift-summary` returns today's IST shift
totals — `shiftEarningsPaisa` (durable, credited on DROP → DELIVERED) and `onlineSecondsToday`
(live from Valkey, rolled up into `delivery.rider_shift_days` at the day boundary);
`GET /delivery/payouts/summary` returns lifetime `pendingPaisa`/`paidPaisa` plus `codCollectedPaisa`
(cash in hand: summed `total_paisa` of the rider's `payment_required` + `payment_received` orders).
The seller console mints the 2-hour pickup code with
`GET /seller/orders/{orderId}/pickup-otp` (`contracts.PickupHandoverIssuer`; stored hashed on the
stop, never returned to the rider). Admin endpoints are
`DISTRICT_ADMIN`/`SUPER_ADMIN` gated and
district-scoped: `GET /delivery/register/pending`, `GET /delivery/register/{id}`,
`PUT /delivery/register/{id}/verify|reject`, `PUT /delivery/register/{id}/documents/{docType}/reupload`
(admin uploads a replacement document), `GET /delivery/online-riders`,
`GET /admin/delivery-boys`, `GET /admin/delivery-boys/{id}/location`, `POST /dispatch/assign`
(plus super-only `PUT /delivery/register/{id}/activate` and `PUT /delivery/boys/{id}/blacklist`).

**Manual district allocation + dual payout mode (`0055`).** The portal allocation board reads
`GET /admin/delivery/orders` (PACKED orders with no delivery job, plus `ASSIGNED`/`REJECTED` offers;
district admins are forced to their claim, super admins may filter any district). Opening an order
loads `GET /admin/delivery/orders/{orderId}` and nearest-first `GET
/admin/delivery/orders/{orderId}/riders` (road distance from the store; riders are deliberately not
district-restricted, and a rider already holding another unaccepted `ASSIGNED` offer is excluded so
offers cannot stack above capacity). Date filters are IST calendar days. `POST
/admin/delivery/orders/{orderId}/allocate` requires a rider **and** `payoutMode`
(`AUTOMATED`|`MANUAL`), creates the job for an un-dispatched PACKED order or re-offers an existing
job with a fresh 45 s window. Body flag `immediate: true` is the **Super Admin manual-immediate
path**: the job lands already `ACCEPTED` with `expires_at = null` (no offer window — a rider with a
stacked route takes it without ringing), the rider's `current_load` is locked and incremented in the
same transaction, and afterwards the whole open route is re-optimised
(`Handler.resequenceRiderRoute` → `ResequenceActiveStops`, best-effort). Auto-dispatch never sets it.
Before payment, `PUT …/payout-mode` can switch mode and
`POST …/manual-fare` records the admin-travelled distance + optional fare override for MANUAL orders.
`GET /admin/delivery/payouts` is the settlement board (completed jobs with no payout row projected
as PENDING). `POST /delivery/payouts/{orderId}/settle` marks PAID for the caller's district or, for
super admins, anywhere; MANUAL orders return `409 manual_fare_required` until the fare is recorded.
Since `0077` the mark is **amount-based**: admin `POST /admin/delivery/payouts/{orderId}/mark-paid`
(`{amountPaisa}`) accumulates `paid_amount_paisa` (status `PARTIAL` until fully paid, balance carries
forward), `settle` accepts an optional amount, and the server method is `MarkDeliveryPayoutPaid`.
This is a recorded settlement only — no Razorpay transfer. COD drops gate `DELIVERED` behind a
rider-confirmed `POST /delivery/{orderId}/stop/{stopId}/payment-received` (`409 payment_not_received`);
the rider shows the delivery UPI QR fetched from the public `GET /app-config/delivery-upi-qr`.

`POST /dispatch/assign` is mounted under the admin roles for manual/operator dispatch, but checkout
also invokes the same dispatch path in-process through `contracts.DeliveryDispatcher` on `PACKED`.
The HTTP route is not used service-to-service — the dual mount is intentional.

**Rules**
- Capacity is hard-capped at intake by vehicle: `BICYCLE=1`, `TWO_WHEELER=2`, `FOUR_WHEELER=5`.
  Motorised vehicles require DL/RC/insurance capture; all riders require Aadhaar/PAN/live selfie.
- KYC images are private R2 keys only; the portal renders them through
  `GET /media/private/{id}` presigned GETs. Documents are verified individually; profile approval
  requires every document verified and the bank account not rejected; `ACTIVE` is super-admin only.
  Re-upload is admin-side: when a document is `REJECTED`/`REUPLOAD_REQUESTED`, the admin collects a
  clear photo offline, uploads it to the private bucket, and calls the replacement endpoint with
  `{fileKey, assetId?, notes?}`. The row returns to `PENDING` with its rejection reason cleared (a
  `VERIFIED` document cannot be replaced); the rider app has no re-upload screen. The legacy
  `/reupload-request` endpoint returns `410`.
- `POST /delivery/heartbeat` writes the live coordinate to Valkey
  `delivery:rider:{id}:location` with a 300 s TTL (the dispatch authority) and stamps the optional
  Postgres mirror. A stopped heartbeat removes the rider from candidates; the explicit availability
  toggle owns `is_available`.
- Shift worked time is counted in Valkey (`delivery:rider:{id}:shift:since` 26 h;
  `delivery:rider:{id}:shift:online:{YYYYMMDD}` 48 h), never a Postgres write per heartbeat. A new
  IST day lazily rolls the previous day into `delivery.rider_shift_days`; earnings are durable on
  `delivery_boys.shift_earnings_paisa`, credited on DROP → DELIVERED. `GET /delivery/shift-summary`
  reads both. A disabled Valkey degrades worked time to `0` (honest), never a fabricated value.
- Dispatch scores `ACTIVE`, available, under-capacity riders by **road duration actually added to
  their route** (Google Routes API `distanceMatrix/v2:computeRouteMatrix`, `TRAFFIC_AWARE`, cached
  per leg for 300 s under `delivery:route:{lat,lng}:{lat,lng}`). For a rider with open accepted
  stops it computes `legA = last drop → new store`, `legB = new store → new customer` and
  `detour = legA + legB − last drop → new customer`, scoring `legA + detour`; a rider with no open
  stops is scored by rider → store. Capacity headroom and rating break ties. Riders already holding
  an unaccepted `ASSIGNED` offer are skipped (`PendingOfferRiderIDs`): `current_load` only rises on
  accept, so without it one rider could accumulate offers while peers stay idle. With
  `GOOGLE_ROUTES_API_KEY` unset the matrix call fails closed — dispatch never estimates as the crow
  flies (dev/test may opt into `StraightLineMatrix` explicitly).
- Assignment then runs a **full VRP** (`OptimizeGlobalRoute`) over every open stop of all the
  rider's accepted jobs plus the new pickup/drop. A Held-Karp bitmask DP (`O(2ⁿ·n²)`; ten open stops
  at the five-order four-wheeler cap, with a >15-stop guard that falls back to the insertion
  heuristic) minimizes
  total road time. Unstarted stops may be interleaved and reordered across orders; the prefix up to
  and including the last started stop (`AT_PICKUP`, `PICKED_UP`, `AT_CUSTOMER`) is pinned, and each
  order's pickup must precede its drop. The chosen sequence is written to `delivery_stops.sequence`
  (renumbered globally across the rider's accepted jobs) and each order's `route_sequence` JSON.
  Every assignment creates an accept lock (`DELIVERY_OFFER_TTL_SECONDS`, default 30 s, clamped
  15–120 s; shared with the reject fallback and admin manual assign) and a durable order-ping in
  the shared notifications outbox (FCM/webhook drained by `internal/notifications`).
  `GET /delivery/route/{id}` returns the
  ordered stops plus a Google-encoded `polyline`; the partner app merges `GET /delivery/active` into
  one route ordered by the global sequence.
- When a seller marks a delivery order `PACKED`, checkout calls the internal
  `contracts.DeliveryDispatcher` (never HTTP) with the stored drop coordinates and the single
  store's pickup. The call is idempotent per customer order and runs in the background, so a slow
  Routes lookup or a rider shortage never blocks the status transition; no eligible rider leaves
  the order for manual admin assignment. A dispatch error logs and raises a durable
  `STALE_AUTO_DISPATCH` alert (resolved on the next successful dispatch); the expiry worker also
  re-offers `PACKED` orders older than 60 s that have no live job every 30 s, up to
  `DELIVERY_MAX_DISPATCH_ATTEMPTS`.
- `POST /delivery/{id}/reject` appends the declining rider to
  `delivery_orders.excluded_rider_ids`, then re-scores the remaining candidates and re-offers the
  same job (`dispatch_attempts` increments). The chain stops after
  `DELIVERY_MAX_DISPATCH_ATTEMPTS` (default 5) or when no eligible rider remains; a job is never
  re-offered to a rider who already declined it. Re-offers run the same global VRP and
  `ResequenceAssignedRoute` when the next rider already carries stops, so the fallback path cannot
  append the job out of order. The gateway expiry worker releases an `ASSIGNED` offer whose
  `DELIVERY_OFFER_TTL_SECONDS` window elapsed and runs the same fallback chain, excluding the
  unresponsive rider.
- Stop transitions are enforced server-side and forward-only: pickup `PENDING → AT_PICKUP →
  PICKED_UP`, drop `PENDING → AT_CUSTOMER → DELIVERED`, with `FAILED` allowed before a terminal
  state. A drop cannot advance until its pickup is `PICKED_UP`; a failed pickup cancels the job and
  releases capacity. `FAILED` requires a non-empty failure reason. Completing a route never overrides
  the rider's explicit availability toggle; a route containing a failed drop releases capacity but
  does not increment `completed_orders`.
- Arrival and completion are geofenced: `AT_PICKUP`, the pickup-QR verification and the OTP-verified
  `DELIVERED` compare the rider's live heartbeat (`delivery:rider:{riderId}:location`) with the
  stop's stored coordinates and refuse with `422 geofence_too_far` beyond
  `DELIVERY_GEOFENCE_MAX_METERS` (default 250 m). The check runs only when both a heartbeat and the
  stop coordinates exist, so a rider with no GPS fix is never refused on a guess, and it runs before
  the OTP attempt is consumed. Set `DELIVERY_GEOFENCE_MAX_METERS` to `0` (or a negative value) to
  disable the gate; an unparseable or empty value keeps the 250 m default. The rider app beats its
  live position immediately before each gated action, so a fix from the 2-minute cadence cannot
  refuse a rider standing at the door.
- Admin transitions are state-guarded: profile approval only applies to `PENDING_REVIEW`; rejecting
  is limited to pre-activation states (`ACTIVE` riders are suspended/blacklisted instead);
  suspend/blacklist requires a reason. Riders must be online to accept an offer.
- A high-risk/prepaid order may set `require_otp`; the 4-digit code is generated server-side, stored
  as SHA-256(code + stop id) with a 30-minute expiry, and never returned in the rider projection. Only
  `/delivery/otp/verify` can mark that stop delivered. Attempts are bounded at 5 (`429 otp_locked`,
  migration `0045`); the expiry is re-armed to `now + 30m` when the rider marks the DROP `AT_CUSTOMER`
  and on `/delivery/{orderId}/otp/resend`, so the code cannot go stale mid-handover, and the
  hash/expiry are cleared on delivery so a code cannot be replayed. A repeat submission of the code
  that already verified the stop is an idempotent success (no extra attempt consumed).
- Pickup is seller-OTP verified: the seller console mints a 2-hour 4-digit code (`0194`) for the
  active PICKUP stop and reads it at `GET /seller/orders/{orderId}/pickup-otp`; the rider enters it
  and `POST /delivery/pickup/verify` checks the hash/expiry and rider ownership before
  `AT_PICKUP → PICKED_UP`. The plain status endpoint rejects `PICKED_UP` without
  `pickup_verified_at` (`409 pickup_otp_required`); 5 wrong guesses lock the stop
  (`429 pickup_otp_locked`).
- Every mutation writes an `admins.audit_logs` row through `contracts.AuditWriter`.
- **Money-adjacent authority:** coin redemption is validated against the server-held balance
  (`contracts.RewardsReader`; `400 insufficient_coins`) on both order placement and payment recording,
  so a client cannot mint a free order by asserting more coins than it owns. Customer payment
  **capture** is now server-authoritative (`internal/platform/razorpaypay` + the
  `/webhooks/razorpay/payments` HMAC webhook; W75) — the client only transitions UI from the polled
  status. **No merchant VPA is used:** reconciliation matches on `razorpay_order_id`
  (`SetPaymentStatusByRazorpayOrder`), and settlement, refunds, COD and manual payouts never read a VPA.
  A raw UPI intent to a static VPA cannot be reconciled — Razorpay's own UPI flow pays a
  Razorpay-managed dynamic VPA — so the server-side VPA surface (`RAZORPAY_UPI_VPA`) was removed; the
  intent `pa` is the client-side default.
- **Admin scope is re-checked before every scoped mutation:** support tickets/returns
  (`auth.CanActForState`, server-derived `state_code`, caller-owned order), ads slot requests
  (product ownership + seller district), promo opt-in decisions (seller district), and pharma
  prescription image paths (caller's `<userId>/` prefix).
- `GET /admin/delivery-boys` projects `currentCategory` (`AVAILABLE`, `AT_PICKUP`, `AT_DELIVERY`,
  `BUSY`, `OFFLINE`) from the rider's next open stop and load/capacity. `GET
  /admin/delivery-boys/{id}/location` is a one-time Valkey read with the Postgres mirror fallback.
- **Stale-order alerting (`internal/alerts`, `0177`):** a 30 s worker (`alerts.Worker`, started from
  the router's `WorkersCtx`) scans `checkout.orders` + `delivery` state and keeps one open row per
  `(customer_order_id, kind)` in `admins.order_alerts` — `STALE_SELLER_ACCEPT` (NEW ≥ 3 min),
  `STALE_NO_RIDER` (ACCEPTED/PACKED ≥ 5 min with no live delivery job), `STALE_PICKUP` (age from `coalesce(arrived_at, accepted_at, assigned_at)`; stops have no `created_at`),
  `RIDER_UNREACHABLE` — and auto-resolves rows whose condition cleared. Portal surface:
  `GET /admin/alerts` (district-scoped for `DISTRICT_ADMIN`) and
  `POST /admin/alerts/{alertId}/ack` — the bell feed reads `Repo.Active`.
- **Payout splitting is not implemented.** `payout_amount_paisa` remains a display projection; the
  manual/automated payout ledger records the rider settlement, but no Razorpay transfer or
  platform/seller split is created.

**Known production limits:** multi-vendor orders (more than one store) are not auto-dispatched; iOS
terminates a swiped-away app (background location survives backgrounding, not force-quit) and OEM
battery whitelisting remains an ops step. These are tracked in `client/mobile/PENDING_WORK.md`.

The sections below are the **scaling-stage** target.

### Accountings (`internal/analytics`, migration `0259`)

`GET /admin/analytics/financials` resolves the active basis from
`admins.portal_session_basis` (session family; default `FILING`) and returns `basis` plus
INTERNAL-only `consistency` and `adjustmentLog`. Writes are owner-only via capability
`accountings.basis.manage`: `POST /admin/accountings/basis`,
`POST /admin/accountings/orders/{orderId}/reverse|downgrade|writeoff`,
`PATCH /admin/accountings/orders/{orderId}/status`, `POST /admin/accountings/bulk-windows`,
`POST /admin/accountings/invoice-sequence/resequence`. Reads (`analytics.read`):
`GET /admin/accountings/basis`, `GET /admin/accountings/consistency?month=YYYY-MM`,
`GET /admin/accountings/export?format=csv|gstr`. Mutations lock the order row, write order + one
`accounting.adjustment_log` row in one transaction and replay on `Idempotency-Key` /
`X-Idempotency-Key`.

## Service matrix

| Service | Language | DB | Deploy spec | Why |
|---|---|---|---|---|
| Search & Catalog | Rust | Tantivy/Meilisearch | 0.5 vCPU / 512 MB | sub-ms, no GC pauses |
| Cart & Stock | Go | DynamoDB/Firestore | 0.5 vCPU / 256 MB | high concurrency, flat perf |
| Checkout & Orders | Go | CockroachDB | 0.25 vCPU / 256 MB | financial consistency |
| Reviews & Ratings | Go | PostgreSQL | 0.25 vCPU / 256 MB | vendor-rating gate + reviews |
| Recommendations | Python | MongoDB | 1 vCPU / 1 GB | ML/analytics |

## Vendor reviews & ratings (planned)

Vendor rating is the first **write** surface the mobile app mocks end-to-end; the
gate must be identical on client and server so it can ship ahead of the backend.

- **Vendor identity** — resolved once via `resolveVendorForProduct`
  (`data/directory/vendors.ts`) and snapshotted onto the order at placement
  (`PlacedOrder.storeIds`, `OrderRow.vendorStoreIds`), so an old order keeps
  resolving to the same vendor.
- **Eligibility (derived, never a stored flag):** `hasPurchasedFromVendor(userId, vendorId)`
  is true iff a non-cancelled order resolves to that vendor. Phase 1 keeps any
  non-cancelled order; the server later tightens to `DELIVERED`. Once true it stays
  true for the `(user, vendor)` pair ("old customer keeps the ability").
- **One live rating per `(user, vendor)`**, latest wins; `orderIds[]` is kept as
  verified-purchase provenance (never shown). Public display is **full name only** —
  no user id, phone, order id, or avatar; nothing rating-related is logged.
- **Endpoints (gateway-facing, planned):** `GET /vendors/{id}/reviews`,
  `GET /vendors/{id}/reviews/summary`, `GET /vendors/{id}/rating`,
  `PUT /vendors/{id}/rating` (server re-checks eligibility).
- **Mobile owner:** `src/services/vendorRatings.ts` (single owner, reused by all five
  entry points) + `src/state/vendorRatingStore.ts` (persisted `faazio/vendor-ratings/v1`).
- **Cache:** `faazio:v1:reviews:vendor:{id}` (TTL 24 h); the user's own rating is
  auth-scoped and never edge-cached. See `docs/architecture/db-schema.md` §7.7.

## Post-delivery feedback (shipped)

Two additional write surfaces share the derived-gate pattern but tighten the purchase gate to a
**delivered** order:

- **Product review** — `PUT /products/{id}/review` (auth) upserts one live review per
  `(user, product)` in `reviews.reviews` (`0090` adds `user_id`/`order_ids`/`updated_at` + a
  partial unique index). Eligibility: a `checkout.orders` row with `status = 'Delivered'` joined to
  `checkout.order_items.product_id` (`ProductPurchaseProof`). Read: `GET /product/{id}/reviews` +
  `GET /product/{id}/reviews/summary` (average/count/5-star distribution for the PDP histogram, cached
  under `faazio:v1:reviews:product-summary:{id}`); write purges both keys.
- **Order feedback** — `GET` / `PUT /orders/{id}/feedback` (auth) reads/upserts one row per order in
  `reviews.order_feedback`. Eligibility: the caller's order must be `Delivered`
  (`OrderDeliveredProof`).
- **Mobile:** root `RateProduct` (`features/product/RateProductScreen.tsx`) off the PDP, and root
  `OrderFeedback` (`features/profile/OrderFeedbackScreen.tsx`) off a delivered `OrderDetails`.

## Planned module tree

```
server/
├── gateway/                 # Go Chi SDUI entrypoint (only public surface)
│   └── internal/{sdui,handlers,clients}
├── services/                # one folder per microservice
│   ├── search/              # Rust — Axum + Tantivy, gRPC via Tonic
│   ├── cart/                # Go — chi, DynamoDB/Firestore
│   ├── checkout/            # Go — chi, CockroachDB
│   ├── reviews/             # Go — chi, PostgreSQL (vendor ratings + eligibility)
│   └── recommendations/     # Python — FastAPI, MongoDB
├── contracts/               # shared proto / OpenAPI contracts
└── (deploy)                 # repo-root render.yaml Blueprints + per-service Dockerfiles
```

## Supporting infrastructure (future)

- **LB + API gateway:** Render managed load balancing + automatic TLS on custom domains.
- **CDN & WAF:** Cloudflare in front (DDoS protection + image caching); backend firewall
  accepts traffic only from Cloudflare's IP ranges (AGENTS.md security posture).
- **Events:** Render Background Workers + Cron Jobs (or an external queue such as Upstash Kafka)
  for order → stock/email/recommend.
- **Cache:** Aiven Valkey (read-through for search/banners). *Decision note: replaces the earlier
  "Upstash Redis" plan — see `docs/architecture/caching-cloudflare-valkey.md`. DB schemas: see
  `docs/architecture/db-schema.md`.*
- **Observability:** OpenTelemetry + Grafana Cloud.

## Delivery strategy (Flipkart-style alignment)

Flipkart itself is one of the largest React Native shops (RN client + in-house SDUI/plugin
system), so this plan's RN choice is consistent with that model. The plan matches the
lightweight-superapp playbook on two of three axes:

- **Server-driven widget layouts — aligned, data-driven first.** The gateway serves the render
  tree contract in `data/schema.ts` (`SDUINode`); the client composes typed entity arrays from a
  fixed component bank (`src/components/shared/`, 14 primitives) through the `useHomeFeed` →
  `GatewayClient.getHomeFeed` seam (`categoryVendors.ts` remains a client helper). That is the
  "backend sends a payload, app
  pulls pre-existing components" model. **Nuance:** the widget-tree half of `SDUINode` is tagged
  `@aspirational` — layout composition (section order/registry) is still client-side (`@static`),
  so today this is **server-driven data, not full server-driven layout**. The chosen trajectory is
  data-driven → widget-tree, moving composition server-side once the gateway exists; the interim
  keeps payloads small and typed.
- **Aggressive code shrinking — handled client-side.** R8 minify + resource shrinking, arm64-only
  trimming and Hermes keep the shipped JS/native payload small; see `docs/RUNBOOKS/RELEASE.md`
  and `docs/architecture/mobile-app.md` ("Size & delivery strategy").
- **Differential / per-feature OTA — not covered (out of scope for now).** There is no OTA
  provider (CodePush/self-hosted) wiring; `React.lazy` routes defer module *evaluation* on a
  single Metro bundle, not per-feature download. A JS-bundle OTA channel is the pragmatic option;
  Flipkart-style per-feature delivery is custom infrastructure. Tracked in
  `client/mobile/PENDING_WORK.md`.

## Fail-safe contract

1. Each service is independently deployable and owns its schema; communicates only via gRPC
   through `contracts/`.
2. **Never commit secrets** — config via env/secret manager; `.env` templates only.
3. DB ports closed to the public; only necessary ports open; SSH keys not passwords.
4. Every `@mock` data file in `DATA_CONTROL.md` maps to a handler.

## Honest limitations

- **The production monolith is built; the scaling-stage microservices are documented only.**
  `server/services/*` and `contracts/` as `.proto` remain plan-only — see
  `docs/architecture/monolith-breakdown.md` for the extraction playbook.
- Cost estimates assume free tiers scale-to-zero; real cost depends on traffic.
- `GatewayClient` is wired and server-only; the screen migration is complete (see `data-layer-sdui.md`).
