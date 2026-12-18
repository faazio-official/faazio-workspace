# Known gaps and incomplete workflows

**Status:** living audit of the flows documented in this folder.
**Rule:** an entry stays here until the gap is fixed in code. When you fix one, delete the entry in
the same change (see [README.md](./README.md) → sync rule). Never hide a partial flow behind a
"shipped" page; state it here and mark the page **Status: Partial**.

Scope: customer (`index.js`), seller (`index.seller.js` + `client/web/platform`), delivery
(`index.delivery.js`), and the shared auth surfaces. All paths are relative to the repo root.

A point-in-time forensic sweep of 6 end-to-end pipelines (split orders/financials, admin hierarchy,
User 360/referrals, onboarding parity/devices/coupons, product analytics, transliteration/timing
availability) produced a cross-cutting gap register with file:line evidence — see
[architecture/pipeline-forensic-inspection.md](../architecture/pipeline-forensic-inspection.md) →
"Cross-cutting gap register". Entries there follow the same rule: keep until fixed, then delete.

## Documented determinations (verified — not gaps)

Recorded here so a future contributor does not "fix" something that is not broken.

| Determination | Evidence | Effect |
|---|---|---|
| A rejected application resubmits through `POST /sellers` | `Repo.matchRejectedApplication` (`internal/sellers/repo.go`) matches the caller's `REJECTED` row by `user_id`, phone or contact email inside `CreateExtended`, then rewrites it in place — status back to `PENDING_REVIEW`, `rejection_reason` cleared, `rejection_history` kept, pending shops (`is_live = false`) and all `sellers.kyc_documents` rows replaced, and the shop gallery inherited when none is re-sent. A shop that already went live keeps its row and listings | The customer app's "submit again" works for a rejected applicant; do **not** route them to `POST /sellers/{id}/edit` (it needs the `SELLER` role they only get on approval) or to a second insert (contact-email unique index → 409) |
| ATT not required | `ios/Faazio/PrivacyInfo.xcprivacy` `NSPrivacyTracking = false`; no `ATTrackingManager` / `requestTrackingAuthorization` / `NSUserTrackingUsageDescription` anywhere in `client/mobile/src/` or `ios/Faazio/Info.plist`; no ad SDK / IDFA / `AD_ID` in `package.json` or `android/app/src/main/AndroidManifest.xml` | No ATT prompt or tracking usage description is needed for the iOS release. First-party closed-loop ads (`/ads/*`) are slot-based only, not tracking — do **not** add `NSUserTrackingUsageDescription`. See `docs/architecture/mobile-app.md` → "App Tracking Transparency (ATT)". |

## Customer

| Gap | Evidence | Impact |
|---|---|---|
| ~~SDUI control-plane layout is mounted only on Food home~~ | **CLOSED 2026-11-29.** `components/sdui/SduiHeroBand` is mounted on Home (`HomeHero`), Mart (`SubAppWrapper`), Food (`FoodHomeScreen`) and Pharma (`SubAppWrapper`); `0153` retired the ad-server hero fill and `0231` retired the section-plane hero, so the widget plane is the only banner pipeline | — |
| SDUI hero deep links resolve a fixed route table only | `client/mobile/src/components/sdui/heroResolver.ts` `resolveHeroTarget` understands `faazio://food/offers/<CODE>`, `faazio://product/<id>` and `faazio://store|venue/<id>`; every other route returns null and the banner renders no CTA | Any other deep link an admin publishes shows a non-tappable banner (never a dead button). Extend the table before admins rely on new targets |
| SDUI banners are not gated by store active hours | `client/mobile/src/components/sdui/*` carry no `storeId` (`SduiHeroCard` renders campaign image + CTA only), so `useStoreClosed` cannot apply; product ads (`home/cards/AdProductCard.tsx:45`) and store-scoped deal screens (`DealsLandingScreen`) are gated | A promotional banner for a shop that is closed right now still renders in full colour and stays tappable. Banners are campaign-level; gating them needs a vendor field on the SDUI payload |
| ~~Lottie / micro-MP4 hero media are schema-valid but not rendered~~ | **CLOSED 2026-11-29.** The schema and the Go validator accept `image` only (`SDUI_MEDIA_KINDS`, `mediaKinds`); `SduiHeroCard` renders the image | — | `client/mobile/src/state/cartStore.ts` `canSyncCart()` skips the auth-scoped `/cart` writes while signed out; `hydrateUserStores()` merges the local cart on sign-in | A guest cart survives navigation and the sign-in merge, but an app kill before sign-in loses it. The signed-in cart is server-backed and unaffected. See `customer/onboarding/guest-browsing.md` |
| Account-bound pushed routes have no in-screen guest guard | `MyOrders`, `Notifications`, `FaazioRewards`, `OrderDetails` still rely on the guest account page hiding their entry points; only Favourites and checkout have direct guards | A deep link opened while signed out could reach an auth-scoped screen and show its empty/error state instead of the sign-in gate. Add the same `GuestGate` wrapper before exposing deep links |
| `POST /orders/{id}/payments` (COD pay / switch-to-COD) is **not idempotent** | `server/gateway/internal/checkout/handler.go:590-647` inserts a new `checkout.payments` row on every call with no dedup key; captured by `server/gateway/internal/checkout/place_order_integration_test.go` `TestPayOrderRepeatedRecordsSecondPayment_KNOWN_GAP` | A retried or duplicated pay call (switch-to-COD after a partial UPI attempt, network re-send, double-tap) records a **second** PAID ledger row, so the payment ledger over-counts. Needs an idempotency key/guard like `POST /orders` |
| Invoice PDF is never generated | Gateway `invoiceURL` returns `""` when `tax.tax_invoices.pdf_key` is empty (`server/gateway/internal/checkout/handler.go:220-228`); nothing writes `pdf_key` | Mobile shows the on-screen invoice but "Download PDF invoice" is never offered (`OrderDetailsScreen.tsx:179,403`) |
| Order cancellation is a support hand-off, not an API | `client/mobile/src/features/profile/OrderDetailsScreen.tsx` opens a `mailto:` | No in-app cancel state or cancellation endpoint |
| PSTN bridging is wired but unprovisioned | `server/gateway/internal/delivery/call_provider.go` (Exotel Connect, `provider_call_ref`), `PSTN_*` / `EXOTEL_*` env, `render.yaml` | The bridge, webhook and reconciliation exist, but no provider credentials are set, so a deployment without them keeps the dial-only masked handoff. Needs a real account + a publicly reachable `PSTN_WEBHOOK_URL` to verify answer/terminal events |
| Dev-only placeholder login | `client/mobile/src/features/auth/LoginScreen.tsx` `submitOtp` path under `__DEV__` when Firebase is unconfigured | Not a release path, but it is a mock session seam |
| Food PDP has no restaurant affordance | `client/mobile/src/features/food/utils/restaurantForProduct.ts:46-57` is an intentional server-only stub returning `undefined` | Deliberate no-fabrication choice; do not "fix" with a fixture |
| Food search card / shared PDP add skips the add-on picker | `client/mobile/src/features/food/components/SearchDishCard.tsx:39-41` and `CommonProductDetailView.tsx:142-148` call `addToCart` directly; the picker is wired on `RestaurantMenuScreen` / `RestaurantProfileScreen` where dish → venue is known | A dish with extras can still be added from search, just without extras. The picker needs the venue id to fetch `GET /venues/{venueId}/menu/{dishId}/addons` |
| Category Tamil copy is not searched | `taxonomy.categories.name_ta`/`description_ta` (`0107`) are display-only; only `catalog.products` has Tamil FTS | Typing a Tamil category name does not match the category rail/drill-in (the products under it still match by their own Tamil titles). Category search runs on `search_query`/`name`, so matching Tamil would need a Tamil folder term in `taxonomy.categories` — unstarted. Scope: `client/mobile/PENDING_WORK.md` → W99 |
| Discover chips with no taxonomy leaf | `server/gateway/internal/sdui/service.go` `discoverChipLeaves`: `trendy`, `fashion`, `homeAppliances`, `fastFood`, `hotMeals` map to `nil`, so those chips fill from district-wide newest instead of a subcategory. `taxonomy.categories` (0166) has no fashion/home-appliance leaves, and Fast Food / Hot Meals are `directory.menus` dishes the mart product grid cannot render | The chip rows are real district products but not subcategory-scoped, so two of these chips can show overlapping items. Correct scoping needs new taxonomy leaves (and, for the two FOOD chips, a dish-rail renderer). Subcategory-scoped today: `snacks`, `skincare`, `freshVeggies`, `coughSyrup` |
| Pull-to-refresh can return the same cached rows for non-SDUI reads | **Narrowed 2026-12-08.** SDUI is live on pull: `HomeTabScreen` calls the layout's `reload()` (ETag bypassed), and every save/publish/rollback flushes the compiled-layout namespace (`sdui:screen:`) plus the feed subtree. Other gateway reads stay Valkey-cached (300 s; see `docs/architecture/caching-cloudflare-valkey.md`): `useRestaurantFeed`/`usePharmaFeed`/`useCategoryVendors`/`useCategoryTree`/`usePagedRail` re-read the cache, not a bypass | A pull on those screens may show identical rows until the key lapses. A true "live" pull needs a gateway cache bypass (`Cache-Control: no-cache` or `?fresh=1`) — a server-side decision, out of client scope; the client still refreshes correctly and never fabricates |

| Item selling windows are only gated on the PDP | `client/mobile/src/features/product/CommonProductDetailView.tsx` reads `product.isAvailableNow`/`nextAvailableAt` (0195); the shared `ProductCardBase` pill still keys on the shop window via `state/storeHoursStore` | A dish outside its own window looks addable on the grid until the PDP, which then shows **Available Today, 4:00 PM** with Add disabled. The server still refuses it (`409 item_unavailable`). Wiring the card pill is pending |

## Seller (portal + partner app)

| Gap | Evidence | Impact |
|---|---|---|
| Retired banner surfaces have no replacement | `CATEGORY_TOP` and `STORE_TOP` were removed 2026-11-29 (`0152`) from the customer app, the seller wizard, the super-admin forms and the gateway allow-list | Category pages and shop / medical-shop / restaurant pages now carry **no** banner. If a per-category or per-store banner is wanted later it must be designed as a new SDUI surface (store/category picker included), not resurrected from `ads.campaigns`. Dead columns are recorded in `db-schema.md` §12.14a |
| Store fee/cover have no seller UI | `PUT /seller/stores/{id}/fee` is admin-only (`server/gateway/internal/directory/handler.go:500-503`); no client calls `PUT /seller/stores/{id}/cover` | Sellers can only read their fee-request history (`/seller/fee-history`); they can no longer file a request, and cover image cannot be set from the console |
| Fee-change request has no cancel | No endpoint sets `CANCELLED` although the schema allows it | A pending request can only be resolved by an admin |
| Support tickets stay app-local | `app/seller/support` + the guideless `hub` checklist are client-local | Neither is persisted on the gateway; the shop status, rush window and store hours are gateway-backed (`PUT /seller/stores/{id}/availability`) and are not part of this gap |
| Toast-only admin actions | District `content` publish, `orders` escalate, `pricing-audit` contact, super `settings` save | UI reports success without a gateway write |
| District fixtures are a manual mirror of the DB master | `data/districts.ts` (+ `client/web/platform/src/data/districts.ts`) vs `admins.district_master` (authoritative since `0114`) | A district created through **District coverage** is valid everywhere server-side immediately, but the offline fixtures do not know it until edited. Mobile pickers read the live `GET /geo/districts`; the fixture is only the offline shell — keep it in step until a generated snapshot lands |
| Native seller auth is unused | `GatewayClient.portalLogin/portalRefresh/portalLogout` exist (`src/services/api/GatewayClient.ts:826-866`) but the seller app is a WebView shell (`SellerPartnerNavigator.tsx`); the portal owns the session | Intentional today; prune or wire if native seller auth is ever built |
| Admin dispatch boards have no dedicated flow page | Manual allocation (district: `app/admin/district/delivery/manual-allocation/page.client.tsx`; super: the Dispatch tab of `app/admin/super/zones/page.client.tsx`, `?tab=dispatch`) and delivery-boy boards (`app/admin/*/delivery-boys/page.client.tsx`) write through `server/gateway/internal/delivery/handler.go:90-99` but are only mentioned in passing | Flow under-documented; add a delivery-admin page before changing it |
| Hardcoded tax constants on new-product display | New-product page shows GST/TCS/TDS constants | Display-only; the server remains the money authority |
| Invite delivery is a manual link | No transactional-email provider exists in the repo; `POST /seller/sub-users` returns a one-time `/accept-invite?token=…` link and district-admin invite mode (`POST /district-admins`, `0131`) returns a one-time `/accept-invite/admin?token=…` link, both copied and shared by the owner | The lifecycle is complete (credential + accept + login), but delivery is out of band until a mail provider is configured |
| `lowStock` / `campaigns` toggles have no producer | `notifications.EnqueueSeller` gates on all four preference columns, but only `SELLER_ORDER_NEW` and `SELLER_SLA_BREACH` are emitted today | Those two toggles persist and will take effect as soon as a producer emits `SELLER_LOW_STOCK`/`SELLER_CAMPAIGN` |
| Government KYC validation is not linked | `internal/sellers/compliance.go` `FormatComplianceValidator` checks shape/checksum only and leaves `compliance_status = PENDING`; `Handler.WithCompliance` is the provider seam | GSTIN/PAN/FSSAI/bank are not verified against government databases; accounts stay PENDING after format checks |
| Compliance `PENDING` still allows activation | `setStatus` / `verifyKYC` only block `FAILED` | A district admin's manual review remains the verification authority until a provider is wired |
| Rejected applicant's portal link needs a credential they may not have | `SellerRegistrationScreen.tsx` opens `https://app.faazio.com/login?next=<stores|settings>`, but portal logins are minted by `Handler.provisionLogin` only on activate/reset (`internal/sellers/handler.go:731,869`) | The **Fix in the seller portal** button lands on the portal sign-in for an app applicant; they must correct the fields in the app instead, which now resubmits the same application (see the determination below). Giving rejected applicants a direct portal edit path needs a signed one-time link from the gateway |
| Contract tiers are seed-only | `sellers.contract_tiers` is populated by migration 0100; no portal admin surface edits commission/settlement | A rate-card change needs a migration/DB change until an admin screen exists |
| Pharmacy batch/expiry is single-lot | `inventory.stock.batch_no` / `expiry_date` (0123) hold one lot per product row, so a pharmacy selling two batches of the same SKU simultaneously cannot represent both | Expiry is enforced (an expired row is unavailable on every read and on the checkout decrement), but multi-batch stock needs a lot table |
| An abandoned shop-photo draft survives up to the GC TTL | `media.Sweeper` (`internal/media/sweeper.go`) reclaims every `DRAFT` older than `DefaultDraftTTL` (24 h) by owner-type-agnostic `StaleDrafts`, so `SHOP` drafts are included — but only after the TTL | A visitor who uploads photos and abandons the form leaves an R2 object + `media.assets` row for up to 24 h. Acceptable: it is bounded, never publicly served (DRAFT), and reclaimed automatically |
| Low-stock threshold is still a client constant | `StockRecord.lowStockThreshold` is hardcoded to `12` in `src/lib/api/sync.ts`; there is no `inventory.stock.low_stock_threshold` column | The In/Low/Out pill and the low-stock filter use 12 for every shop; restock qty/ETA **are** per-shop now (0123) |

**By design — not gaps:** seller registration is intentionally mobile-only (`POST /sellers` from
the customer app's `SellWithUs`). On approval (`POST /sellers/{id}/verify-kyc`, or
`PATCH /sellers/{id}/status` → `ACTIVE`) the seller's portal login is auto-provisioned from
`contact_email` as a `SELLER` row scoped to `seller_id` (`must_change=true`); the one-time temporary
password is returned to the approving admin and never logged, and an existing login is reused
idempotently. Every approving surface renders that one-time credential with copy + WhatsApp
hand-over, and a login whose password was missed can be reset and re-shared from
`/admin/super/credentials` (role-tabbed board); a superadmin can also issue, reset, deactivate or
soft-delete credentials there at any time (HS256 JWT in HttpOnly cookies) — used when `contact_email`
is already owned by another account. A delete is restorable for 7 days before the purge removes it.
The seller app is a WebView shell over the same portal. This is the completed design, not a partial
flow — see [`seller/onboarding/index.md`](./seller/onboarding/index.md),
[`seller/web-portal/credential-handover.md`](./seller/web-portal/credential-handover.md) and
[`shared/auth-otp.md`](./shared/auth-otp.md). Native seller auth is likewise intentionally unused
while the WebView owns the session.

## Delivery

| Gap | Evidence | Impact |
|---|---|---|
| Background-location limits | Documented in `client/mobile/PENDING_WORK.md` | Force-quit/background location is best-effort on Android (the app is Android/Play only; see `delivery/availability/index.md`) |
| Multi-vendor orders are not auto-dispatched | `docs/architecture/server-gateway-plan.md:340-342` | Orders spanning >1 store need manual allocation |
| No dedicated rider order-history endpoint | `server/gateway/internal/delivery/handler.go` (no history route); see `delivery/more/index.md` | `OrderHistory` is derived from the earnings ledger (`GET /delivery/payouts`), so it shows completed (paid-ledger) orders, not a full failed/ongoing log |
| Delivery calling is end-to-end on Android; iOS ring is device-unverified | `delivery/calling/index.md`; `customer/calling/index.md`; both clients share `features/call/`. Server: rider `POST /delivery/{orderId}/call`, customer `POST /orders/{orderId}/delivery-call`, one shared `startCall`, plus a data-only high-priority `incoming_call` push to the callee (APNs `apns-push-type: voip` for the iOS customer when `APNS_*` is set) | Both directions create a `delivery.calls` row, mint a VOIP token / open the PSTN leg, and push the callee, so an Android app rings with the screen off or the app swiped away. `0105` stores the PushKit `voip` token beside the FCM token; `MultiSender` routes it to APNs and the drain never selects it when APNs is unconfigured. The PSTN bridge is wired (Exotel config + fail-closed `/delivery/calls/pstn-webhook` reconcile + `provider_call_ref`, bridged on fallback too) but dormant until credentials are provisioned. Remaining gap: the iOS PushKit/CallKit code exists but was never compiled/installed on a device — a macOS `pod install` (the 100ms pod must link) and a build with the PushKit entitlement are required |
| GSM-busy / proximity not handled | `delivery/calling/edge-cases.md` | Incoming ring is not pre-checked against an existing GSM call; no proximity wake-lock during an earpiece call |
| Rider cannot read own application detail | `GET /delivery/register/{id}` is admin/superadmin-gated (`handler.go:83`) | `RiderProfile` shows the rider's own `GET /delivery/me` record only; documents are admin-reviewed |
| Face gate is device-verified, not server-verified | `delivery/verification/index.md`; the gate runs MobileFaceNet on device (`src/delivery/face/embedding.ts`) and posts the 192-d embedding; the preview flavor verifies a simulated vector | A rooted/modified client could post a chosen vector; the server enforces the cosine threshold (`internal/delivery/face.go`) but cannot prove a real face was captured. Preview builds are therefore **Status: Partial** on that page |
| Rider row is never linked to the shared user identity | `checkout.ProvisionUserID` (`server/gateway/internal/checkout/repo.go:227`) writes `checkout.users` + `accounts.profile` only; nothing updates `delivery.delivery_boys.user_id` / `auth_uid` | Login still works (rider identity resolves by phone via `RiderByPhone`), but `notifyRider` (`handler.go:1477`) returns early when `rider.UserID == ""`, so order-ping push notifications never fire for a phone-OTP rider. A seeded test rider is unlinked by design. Second consequence: the account-deletion scrub (`checkout/repo.go:1887`) clears `delivery_orders.route_sequence` only for riders reached through `delivery_boys.user_id`, so an unlinked rider's retained route id lists are not reset (the stop rows themselves are scrubbed separately by the customer-order statement above it, so this is a dangling-id list, not a PII leak) |

Payout disbursement is **intentionally manual**: the server-derived amounts are accurate, but a
state/super admin records the transfer via `mark-paid` (no Razorpay Route). See
[`delivery/earnings/index.md`](./delivery/earnings/index.md).

## Code hygiene (non-flow, no partial user workflow)

These are code-misleading items, not partial user flows; they do not downgrade a page's status.

| Item | Evidence | Action |
|---|---|---|
| Blood-donor `StepPlaceholder` dead code | `client/mobile/src/features/pharma/blood-donor/BloodDonorScreen.tsx:95` | Defensive dead path; add the step or remove it |
| Open blood board relies on push to learn of another device's post | `server/gateway/internal/blood/handler.go` `notifyNewRequest`; `client/mobile/src/services/pushRefresh.ts`; `client/mobile/src/features/pharma/blood-donor/hooks/useBloodRequests.ts` | Correct when FCM/APNs is configured (the normal production state). With push unconfigured the board still refreshes on refocus, on app foreground (`AppState` → `active`), and on your own post — no polling by design, so it never guesses freshness. Same honest degradation as every other push-driven surface (`KNOWN_GAPS` §Server/data, FCM unset → push disabled) |
| Targeted donor request (`POST /donor-match-requests`) never notifies the donor | `server/gateway/internal/blood/handler.go` `createMatch` | The public board is push-driven but a targeted "Requests for You" ask is silent: the recipient only sees it when their dashboard mounts and calls `refreshIncoming`. Not a regression from the board change, but now the most inconsistent staleness path in the module — needs a `DONOR_MATCH_NEW` push to `body.DonorUserID` |
| Blood post rate limit fails open without Valkey | `server/gateway/internal/blood/handler.go` `createRequest`; `Cache.Incr` | `Incr` returns 0 (unlimited) when the cache is disabled, so the per-user daily cap does not apply on a cache-less single node. Same documented degradation as `SellerInquiryRate`/`AVIFUploadRate`/`AdsPublishRate`; acceptable because the cache is part of the production runtime |
| Re-upload request endpoint is retired | `PUT /delivery/register/{id}/reupload-request` always returns `410 Gone` (`server/gateway/internal/delivery/handler.go:428-434`); admins use `.../documents/{docType}/reupload` | Old clients get a hard failure; current clients use the admin path |
| `src/services/homeFeed.ts` fixture seam | Removed — it had zero live importers | Done |

## Server / data

| Gap | Evidence | Impact |
|---|---|---|
| Migration `0195` must be applied by hand | `server/supabase/migrations/0195_item_availability_slots.sql`; apply from a dev terminal with `bash server/supabase/apply-migration.sh` (see `docs/RUNBOOKS/DATABASE_MIGRATIONS.md`) | Until it runs, the slot reads/writes and `is_item_available_ist` are missing on the database and product/menu writes fail on the unknown column |
| `inventory.stock_reservations` has no Go reader/writer | Created in `server/supabase/migrations/0001:119`; only the SQL expiry sweep in `0003:24-40`; no non-test Go reference | Reservation rows are swept, not used by checkout |
| PDF invoice generation is absent | See customer invoice row above | No downloadable GST invoice |
| Legacy tables kept read-only | `checkout.coupons` (superseded by `promo.coupons`), `payments.settlement_ledger` (live payouts compute from orders), `sellers.seller_vendor_counts` (no Go reference) | Not user-flow breakage; do not add new writes |
| Media/Razorpay/FCM degrade honestly when unconfigured | R2 unset → media disabled; Razorpay unset → `503 payments_disabled`; FCM unset → push disabled | Honest failure, not mocked success — keep it that way |
| Inline fixture copies still exist in screens | `data/DATA_CONTROL.md:481-486` (`PharmaScreen`, `FaMartScreen`, `CommonProductDetailView`) | Must be labelled offline/error shells or removed |
| `SDUINode` is aspirational | `data/schema.ts` (`@aspirational`) | Type contract only; no data file produces SDUI trees |

## Shared auth

The two authorities are documented in [shared/auth-otp.md](./shared/auth-otp.md). No known gap in
the gateway verifier order (Firebase RS256 → portal HS256 → legacy Supabase HS256), but the
`__DEV__` placeholder login above remains a client-side mock seam.

## Documentation coverage gaps (routes without a flow page yet)

These routes exist in code but do not have a dedicated page in this folder yet. They are tracked
here so the folder never claims full coverage it does not have. Add a page before changing the flow.

### Customer

| Route / surface | Screen | Notes |
|---|---|---|
| `Favourites` tab | `features/favourites/FavouritesScreen.tsx`, `FavouritesTabScreen.tsx` | `GET/PUT/DELETE /favourites*` → `favourites.items` |
| `Search` | `features/search/SearchRouteScreen.tsx` | No dedicated page |
| `DeleteAccount`, `RequestDataDeletion` | `features/profile/DeleteAccountScreen.tsx`, `RequestDataDeletionScreen.tsx` | `DELETE /users/me`, `POST /users/me/data-deletion` |
| `Notifications` | `features/notifications/NotificationsScreen.tsx` | **Now documented** in [customer/profile/notifications.md](./customer/profile/notifications.md) — remove from this list |
| `SellerRequests`, `SellerRequestDetail`, `FeeChangeRequests` | `features/seller-onboarding/` | These are **customer-SuperApp** screens (Account tab), not the Seller Partner app — the seller app is a WebView over the portal. The seller fee-request screen was removed; only the read-only `/seller/fee-history` and the admin boards `/admin/{district,super}/fee-change-requests` remain — see `seller/web-portal/fee-change-requests.md` |
| `DealsLanding` | `features/ecommerce/DealsLandingScreen.tsx` | Mart deals |
| `RestaurantProfile`, `RestaurantOffers`, `RestaurantMenu` | `FoodStack.tsx:25-27` | Food venue screens (only the Food feed is covered) |
| `MedicalShopDetails` | `features/pharma/MedicalShopDetailsScreen.tsx` | Described only in `customer/pharma/index.md`; needs a page |
| `SellWithUs` | `features/seller-onboarding/SellerRegistrationScreen.tsx` | Seller application entry; covered by `seller/onboarding/seller-registration.md` |
| `FoodHome` | `features/food/screens/FoodHomeScreen.tsx` | Covered by `customer/discovery/store-drillin.md` (step 2), no standalone page |

### Seller web portal

| Domain | Routes | Notes |
|---|---|---|
| Ads | `/seller/ads` | `GET/POST /ads/*`, campaigns/slots |
| Promotions | `/seller/promotions` | `GET /seller/promotions`, opt-in |
| Offers | `/seller/offers` | product-first festival opt-in for Mart/Pharmacy; `GET /promo/sector-caps`, `POST /seller/promotions/optin`; seller write does not yet state-scope the campaign |
| Analytics | `/seller/analytics` | `GET /analytics/series|ranks` |
| Reviews | `/seller/reviews` | `GET /vendors/{id}/reviews*` |
| Prescriptions | `/seller/prescriptions` | `GET /seller/prescriptions*`, quotes |
| Settings / outlet info | `/seller/settings`, `/seller/outlet-info` | Settings = profile/bank/notifications/appearance/security + full sub-user invite lifecycle (link → accept → login → revoke) — see `seller/web-portal/settings.md` and `accept-invite.md`; outlet-info = read-only store summary |
| Platform fee | `/seller/fee-history` | Read-only seller history of fee-change requests; filing a request was removed — see `seller/web-portal/fee-change-requests.md` |
| Explore | `/seller/explore` | Discovery surfaces (partly local-only); `/seller/hub` is gone and redirects to `/seller/analytics` |
| Order history | `/seller/order-history` | Referenced from `seller/orders/index.md`; no dedicated page |
| Product list / edit | `/seller/products`, `/seller/products/[id]/edit` | Product list and edit surface; no dedicated page |
| Local-only seller surfaces | `/seller/support` (tickets), the `hub` checklist | Client-local; `/seller/restaurant-status` and `/seller/rush-hour` are gateway-backed, see the seller gaps table above |
| District admin | `/admin/district/*` | Documented only where a seller flow references it (KYC review, payouts) |
| Super admin | `/admin/super/*` (categories + users + products documented) | Category taxonomy + header labels / main app header ([web-portal/super-admin-categories.md](./seller/web-portal/super-admin-categories.md)), global catalog + seller product requests ([web-portal/super-admin-products.md](./seller/web-portal/super-admin-products.md)), all orders ([web-portal/super-admin-orders.md](./seller/web-portal/super-admin-orders.md)) and the customer directory ([web-portal/super-admin-users.md](./seller/web-portal/super-admin-users.md)) have dedicated pages; the rest are documented only where a seller flow references them |

## How to close a gap

1. Fix the code (or explicitly retire the surface).
2. Update the flow page (Status → Shipped/Gap as appropriate) and this file in the same change.
3. Run the verification contract from `client/mobile/`:
   ```bash
   npm run ts:check
   npm run check:boundaries
   ```
4. Never run Gradle locally — Android builds are CI-only.

## Linked docs

- `docs/user-interaction-workflow/README.md`
- `data/DATA_CONTROL.md`
- `docs/architecture/mobile-app.md`
- `docs/architecture/web-portal.md`
- `docs/architecture/monolith-breakdown.md`
- `docs/architecture/server-gateway-plan.md`
| "View all >" distance-bounded category listing is API-only | `GET /categories/{id}/products?lat&lng&radiusKm` (`internal/catalog/handler.go` `categoryProducts` → `Repo.BrowseByCategoryNear`) serves ACTIVE, in-stock rows from stores inside the radius, but no customer screen consumes it yet: `src/features/home/sections/seeAll.ts` still resolves only the deals landing and sub-app launches | A rail authored with `seeAllCategoryId` renders its CTA but the phone has no category-listing route, so tapping it opens the old target. **Status: Partial** — the `CategoryListingScreen` + `navigation/types.ts` route are the remaining work |
| SDUI sections carry distance / multi-window / sponsored fields the phone ignores | `contracts.SduiSection` now has `activeWindows`, `maxDistanceKm`, `allowSponsored`, `maxAds`, `seeAllCategoryId` and `contracts.Product.IsSponsored`; the gateway applies all of them server-side (`internal/sdui/service.go` `applyDistance`, `applySponsored`, `sectionWindowLive`) | Filtering and paid placement are correct on the wire, but no mobile card renders the "Ad" badge yet and no mobile screen sends `lat`/`lng` to `/sdui/*`, so distance thresholds only take effect for callers that send a coordinate |
