# QA DISCOVERY — Faazio SuperApp forensic audit (discovery only)

**Date:** audit of the working tree as-is. **Mode:** discovery-only — no source, schema or migration was modified; the single artifact is this document.
**Method:** sequential inspection (no sub-agents). Evidence is cited `file:line` from this repository. Where a finding comes from the repository's own forensic documents rather than a direct code read by this audit, it is labelled **[via repo audit doc]** and the source doc is named. A finding whose truth requires runtime access is labelled **[runtime verification required]**.

---

## 1. Repository architecture

The repository is a **multi-runtime monorepo** ("Faazio SuperApp") for a hyperlocal commerce platform (Mart / Food / Pharma + delivery + seller + multi-tier admin) operating in a single Indian district cluster (Tiruchirappalli is the live seed).

```
faazio-workspace/
├── client/mobile/     Bare React Native 0.86.3 superapp — ONE codebase, FOUR entry points
│                      (customer index.js, delivery index.delivery.js, seller index.seller.js,
│                      delivery-preview index.delivery.preview.js), 3 Android Gradle flavors
│                      (customer/delivery/seller), iOS customer-only, committed android/ + ios/
├── client/web/platform/   Next.js App Router "Partner Portal" (seller + district admin + super admin)
├── client/web/landingpage/ TanStack Start (Vite + Nitro) public site + web seller application, Bun, Vercel
├── client/web/Delivery app vite Reference./  Vite/TanStack delivery-web READ-ONLY mock reference
├── server/gateway/    Go Chi modular monolith — production backend, one binary, 44 bounded contexts
├── server/supabase/   PostgreSQL migrations (0001–0250, ~276 files) + seed + diagnostics SQL
├── data/              SDUI/seed fixture layer for the mobile app (@data/*), owned by DATA_CONTROL.md
├── e2e/               Playwright workspace (2 specs)
├── docs/              Extensive engineering docs incl. per-flow user-interaction-workflow/ + KNOWN_GAPS.md
├── .github/workflows/ 7 workflows (verify, server-gateway, android-debug, release-apk,
│                      delivery-preview-apk, ios-release, deploy-migrations)
├── archive/           indian_food.csv (bulk import source)
└── scripts, Makefile, AGENTS.md, ARCHITECTURE.md, PAGE_CATALOG.md, SELLER_WORKFLOWS.md …
```

**Run-time data plane:** Supabase (Postgres + RLS) as origin, MongoDB Atlas M0 (auxiliary), Aiven Valkey (cache), Cloudflare (edge CDN + purge), Cloudflare R2 (media bytes, identity in `media.assets` SQL). External integrations: Firebase Auth (phone OTP, RS256), Razorpay (payments), Google Routes API (road distance), Google Maps (web/mobile maps), Exotel PSTN (call bridging), 100ms VOIP, FCM + APNs (push).

**Generative/contract gates (two generated seams):**
- `server/gateway/internal/platform/auth/capabilities.json` → `client/web/platform/src/lib/auth/capabilities.generated.ts` (`make gen-types` drift gate).
- Go wire structs → `shared/generated/gateway-contracts.ts` via `server/gateway/cmd/contractgen` (`make contracts` drift gate).

### 1.1 Application inventory

| # | Component | Directory | Stack | Responsibility | Evidence |
|---|---|---|---|---|---|
| 1 | Customer app (Android/iOS) | `client/mobile/` (entry `index.js`) | Bare RN 0.86.3, TS, Zustand | Shopper superapp: Mart/Food/Pharma, cart, checkout, orders, rewards, blood donor, seller application | `AGENTS.md` Native+config contract |
| 2 | Delivery-partner app (Android/Play only) | `client/mobile/` (entry `index.delivery.js`, flavor `com.faazio.deliverypartner`) | same + native Kotlin (tracking service, geocoder, incoming call) + on-device MobileFaceNet face gate | Rider availability, dispatch offers, pickup/handover, earnings, calls | `android/app/build.gradle`, `src/delivery/` |
| 3 | Seller-partner app (Android/Play only) | `client/mobile/` (entry `index.seller.js`, flavor `com.faazio.sellerpartner`) | WebView shell over the portal | Same seller console as web, different entry | `features/seller-partner/SellerPartnerNavigator.tsx`; `SELLER_WORKFLOWS.md` |
| 4 | Partner Portal (seller console + admin) | `client/web/platform/` | Next.js App Router, TS, ~103 page routes, HS256 JWT in HttpOnly cookies | Seller console + District admin + Super admin + accept-invite | `app/**/page.tsx` listing (103 routes) |
| 5 | Public landing page | `client/web/landingpage/` | TanStack Start, Vite, Bun, Vercel | Marketing site, legal pages, tutorial, **web seller application** (`/sell-with-us`) | `routes/*.tsx`, `Makefile` test-landing |
| 6 | Delivery web reference | `client/web/Delivery app vite Reference./` | Vite + TanStack + mocks/ | Read-only design reference for the delivery web app; **mock-driven, not production** | `src/mocks/*.ts`, `AGENTS.md` repo map |
| 7 | Go gateway | `server/gateway/` | Go 1.22, Chi, one binary | All 6 bounded contexts' reads/writes; sole minter/signer of media, payments, push, calls | `internal/server/router.go` |
| 8 | Database | `server/supabase/` | PostgreSQL (Supabase, RLS) + Mongo M0 + Valkey | All business tables; 250 numbered migration prefixes (~276 files) | `server/supabase/migrations/` |
| 9 | Mobile fixture layer | `data/` | TS entity arrays | Shared types + offline shells + seed input; **never the online origin** | `data/DATA_CONTROL.md` |
| 10 | E2E workspace | `e2e/` | Playwright | Landing-page seller application + gateway envelope probe | `e2e/playwright.config.ts` |
| 11 | CI/CD | `.github/workflows/` | GitHub Actions | Verify gate (5 jobs), server-only gate, Android/IoS builds, migration deploys | `verify.yml`, `server-gateway.yml` |

**Deliberately absent:** the "customer web app", seller React app, rider web product and admin app all live inside the two web projects above; the delivery *web* app is only the mock reference (#6). `PAGE_CATALOG.md` is the screen-level catalog; `docs/architecture/mvp-backend.md` and `monolith-breakdown.md` are the backend authorities (both named by AGENTS.md; their internals were **not** fully re-read in this audit).

---

## 2. Inspection coverage (explicit)

### Directly inspected this audit
`README.md`, `AGENTS.md` (483 ln), `ARCHITECTURE.md`, `PENDING_WORK.md` (root), `client/mobile/PENDING_WORK.md`, `SELLER_WORKFLOWS.md`, `docs/user-interaction-workflow/KNOWN_GAPS.md` (194 ln, full), `docs/architecture/pipeline-forensic-inspection.md` (182 ln, full), `data/DATA_CONTROL.md` (first 120 ln), `client/mobile/docs/TEST_ACCOUNTS.md`, `Makefile`, `.github/workflows/verify.yml`, `.github/workflows/server-gateway.yml`, `e2e/playwright.config.ts`, `server/gateway/internal/server/router.go` (composition section), `server/gateway/internal/checkout/handler.go` (route block + placeOrder/payOrder region), directory listings of `server/`, `server/gateway/internal/`, `server/supabase/migrations/`, `data/`, `client/web/platform/app/**/page.tsx`, `client/mobile/src/**/__tests__/**`, `client/web/platform/src/**/*.test.*`, `e2e/`, repo-wide `TODO|FIXME|HACK|XXX` search (**zero matches** in `*.{ts,tsx,go,swift}`), test-file counts.

### Partially inspected (structure seen, bodies not read)
`client/mobile/src/**` screens/stores/services (~200 screens; `GatewayClient.ts` is 4,302 ln — header/route block only); `server/gateway/internal/*` (44 contexts; only router + checkout excerpts read); `client/web/platform/app/**` page clients; Go test bodies; migration SQL bodies.

### Not inspected (named, per the honesty rule)
Migration SQL 0195–0199 bodies (the unshown 76), `docs/architecture/mvp-backend.md`, `db-schema.md`, `monolith-breakdown.md`, `delivery-forensics.md` (beyond the headline summary in root `PENDING_WORK.md`), `delivery-face-gate-forensics.md`, `ads-system-audit.md`, `admin-hierarchy-forensics.md` (beyond the summary in root `PENDING_WORK.md`), `server/supabase/seed/**`, `.github/workflows/{android-debug,release-apk,delivery-preview-apk,ios-release,deploy-migrations}.yml` bodies, Maestro YAML bodies (`.maestro/rider/*.yaml`), `client/mobile/android|ios` native modules, `client/web/platform/src/lib/api/index.ts` (~5k+ lines), `mocked-videos/`, `FAAZIO_USER_FLOW_GUIDE.pdf`, `MART_FOOD_SELLER_TO_CUSTOMER_TRACE.md`, `PAGE_CATALOG.md` (889 ln).

**Conclusion:** architecture, gates, flows and gap registers are mapped end-to-end from primary docs plus code spot-checks; line-level verification of every screen/endpoint is **not** complete. Classifications below reflect that.

---

## 3. Business modules and feature inventory

Mobile modules (`client/mobile/src/features/`): `onboarding, auth, home, ecommerce (mart), food, cart, pharma, catalog, search, product, profile, favourites, rewards, notifications, seller-onboarding, seller-partner, delivery-partner, call, quickadd, sub-app`. Portal route families: `seller/*` (~30 pages), `admin/district/*` (~24), `admin/super/*` (~46), `accept-invite`, `login`, `security`. Gateway contexts (44): see §7.

| Feature (grouped) | Surfaces | Status | Basis |
|---|---|---|---|
| Phone-OTP login (Firebase) + conditional name step + guest browsing | mobile | IMPLEMENTED BUT UNVERIFIED (runtime) | code + `PENDING_WORK.md` W106/W107/W108; Firebase console dependency |
| `__DEV__` placeholder login path | mobile `features/auth/LoginScreen.tsx` | MOCKED/HARDCODED (dev-only seam, documented) | `KNOWN_GAPS.md` |
| Home feed + SDUI sections/heroes | mobile + gateway `internal/sdui` | IMPLEMENTED BUT UNVERIFIED | router.go:301-305; `KNOWN_GAPS` SDUI rows |
| Hero deep links | mobile `components/sdui/heroResolver.ts` | PARTIALLY IMPLEMENTED — fixed route table only | `KNOWN_GAPS.md` |
| Mart / Food / Pharma feeds & drill-ins | mobile + catalog/directory contexts | IMPLEMENTED BUT UNVERIFIED | `DATA_CONTROL.md` |
| Search (FTS + Tamil + voice) | mobile + `internal/search`, `internal/voice` | IMPLEMENTED BUT UNVERIFIED; category Tamil search MISSING | `KNOWN_GAPS.md` |
| Cart (guest local, auth server-backed) | mobile `state/cartStore.ts` + `internal/cartstock` | IMPLEMENTED BUT UNVERIFIED; guest cart lost on app kill (in-memory) | `KNOWN_GAPS.md`, W108 |
| Checkout: pricing, tax, splits, coupons, coins, festival discount, tips | `internal/checkout` + `internal/tax`/`promo`/`rewards` | IMPLEMENTED BUT UNVERIFIED (integration tests exist); timing-only rule gap (G11) | pipeline doc §1.1/6.2 |
| Payments: UPI intent, COD, Razorpay customer orders + webhook | mobile payment screens + `internal/platform/razorpaypay` | PARTIALLY IMPLEMENTED — client-asserted method; **capture/signature verification open**; native SDK mock seam | root `PENDING_WORK.md` (W22), `razorpay_handler_test.go` |
| `/orders/{id}/payments` (COD/switch) | `internal/checkout/handler.go:188,745+` | BROKEN (idempotency): duplicate PAID rows on retry | `KNOWN_GAPS.md` + `place_order_integration_test.go` `TestPayOrderRepeatedRecordsSecondPayment_KNOWN_GAP`; route confirmed at handler.go:188 |
| Invoice PDF | `internal/checkout/handler.go` invoice projection | MISSING — `pdf_key` never written; no download | `KNOWN_GAPS.md` |
| Order cancellation (customer) | mobile `profile/OrderDetailsScreen.tsx` | MISSING — `mailto:` hand-off, no API/state | `KNOWN_GAPS.md` |
| Order lifecycle seller accept/reject/decisions | portal `seller/orders/*` + `PUT /seller/orders/{id}/(accept|reject)` | IMPLEMENTED BUT UNVERIFIED | `SELLER_WORKFLOWS.md` 13–14; `0056` |
| Catalog write (products, variants, addons, menus, Rx quotes) | portal + `internal/catalog`, `internal/directory` | IMPLEMENTED BUT UNVERIFIED | SELLER_WORKFLOWS 5–12; `catalog/*_test.go` |
| Seller onboarding (app + web) → KYC → activation → credential handover | mobile `seller-onboarding/*`, `internal/sellers` | IMPLEMENTED BUT UNVERIFIED; gov-KYC validation not linked (format-only), PENDING still activatable | `KNOWN_GAPS.md` seller rows |
| Seller drafts (server-side) + admin draft board | `internal/sellers/draft.go`, portal `sell-with-us-drafts` | PARTIALLY IMPLEMENTED — `businessAddress` + `shopPhoneSameAsOwner` stored, never rendered (G6) | pipeline doc §4.1 |
| Portal login, sessions, devices, credentials board, sub-users/invites | `internal/portal` | IMPLEMENTED BUT UNVERIFIED; password change leaves other devices' 15-min access tokens live (G4); invite delivery is manual links (no mail provider) | pipeline §2.1; `KNOWN_GAPS` |
| Admin hierarchy (super sub/zonal, district sub) | `internal/hierarchy`, `0179` | IMPLEMENTED BUT UNVERIFIED; JILLA/ZONAL_ADMIN dormant schema (G3); 4 overlapping people-management surfaces | pipeline §2.2; root `PENDING_WORK.md` |
| District master, vertical toggles, coverage, geo serviceability | `internal/districts`, `internal/geo`, mobile `services/serviceability.ts` | IMPLEMENTED BUT UNVERIFIED; district fixtures mirror manually (offline) | pipeline §2.4; `KNOWN_GAPS` |
| Payouts: seller manual ledger, district payout accounts, rider payouts | `internal/payouts`, `internal/delivery/payout_repo` | IMPLEMENTED BUT UNVERIFIED; disbursement **manual by design** (no Razorpay Route) | `KNOWN_GAPS.md`, `0077` |
| Ads: SDUI banners (super admin) + seller product rails | `internal/sads`+`sdui`, portal ads pages | PARTIALLY IMPLEMENTED — rails cannot be bought by sellers yet (`ads.placements` has no rail rows; `requestAdSlot` uncalled) | root `PENDING_WORK.md` work items 4 |
| Seller combos | `catalog.seller_combos` (0223/0224) | MISSING — schema only, zero code, counters never increment (G8) | pipeline §5.3 |
| Delivery: registration, KYC docs, face gate, availability, slots, dispatch, OTP pickup, handover, COD, calls | `internal/delivery`, mobile `features/delivery-partner`, `src/delivery` | IMPLEMENTED BUT UNVERIFIED (Android); many product-level gaps (see §11) | delivery forensics headline [via root PENDING_WORK]; `KNOWN_GAPS` delivery rows |
| Rider identity linking | `internal/checkout/repo.go` `ProvisionUserID` | BROKEN for riders: `delivery_boys.user_id` never set by customer provisioning; push pings no-op for phone-OTP riders (`notifyRider` early-return) | `KNOWN_GAPS.md` delivery row |
| Rider order history | `internal/delivery/handler.go` | PARTIALLY IMPLEMENTED — derived from paid-ledger only | `KNOWN_GAPS.md` |
| Calls (VOIP masked + PSTN bridge) | mobile `features/call`, `internal/delivery/call_provider.go` | PARTIALLY IMPLEMENTED — Exotel wired but **unprovisioned**; iOS PushKit code never device-verified; rider `tel:` raw-dial inconsistency on trip screen | `KNOWN_GAPS.md`; delivery headline |
| Blood donor network | `internal/blood`, mobile `pharma/blood-donor/*` | IMPLEMENTED BUT UNVERIFIED; targeted donor request never notifies donor; rate-limit fails open without Valkey | `KNOWN_GAPS.md` code-hygiene rows |
| Prescriptions (upload → vendor quotes → Rx checkout) | `internal/pharma`, mobile `pharma/prescription/*` | IMPLEMENTED BUT UNVERIFIED; multi-batch stock not representable (single-lot) | `KNOWN_GAPS.md` seller row |
| Rewards/streaks/coins/referral (credit on delivery) | `internal/rewards/referral.go`, wired `router.go:167` | IMPLEMENTED BUT UNVERIFIED | pipeline §3.2 |
| Reviews/ratings (product + vendor, replies, flags) | `internal/reviews` | IMPLEMENTED BUT UNVERIFIED | SELLER_WORKFLOWS 33 |
| Favourites | mobile + `internal/favourites` | IMPLEMENTED BUT UNVERIFIED (flow page still missing) | `KNOWN_GAPS.md` coverage list |
| Super admin financials/User-360/analytics/velocity | `internal/analytics`, `internal/users` | IMPLEMENTED BUT UNVERIFIED; vertical mix counts lines not orders (G5); products board lacks geo/period drill-down UI (G10); no finance/tax/settlement/invoices pages | pipeline §1.4/§3.1/§5 |
| Item admin lock/override | `internal/catalog/handler.go` `PATCH /admin/items/product/{id}/override` | PARTIALLY IMPLEMENTED — products only; menus lock columns unused (G9) | pipeline §5.3 |
| Legal documents versioning | `internal/legal` | IMPLEMENTED BUT UNVERIFIED | router.go:329 |
| Notifications (seller/customer/rider, preferences, read-state) | `internal/notifications`, push services | IMPLEMENTED BUT UNVERIFIED; degrade honestly without FCM/APNs; `lowStock`/`campaigns` toggles have no producer | `KNOWN_GAPS.md` seller rows |
| Seller local-only surfaces (support tickets, hub checklist, offline reason) | portal | MOCKED/HARDCODED (client-local, no gateway write) — documented | `KNOWN_GAPS.md`, SELLER_WORKFLOWS 36–39 |
| Toast-only admin actions (content publish, orders escalate, pricing-audit contact, settings save) | portal admin | BROKEN (UI success without gateway write) | `KNOWN_GAPS.md` |
| Store fee/cover change UI | `PUT /seller/stores/{id}/fee|cover` | MISSING (admin-only fee; no client calls cover) | `KNOWN_GAPS.md` |
| Fee-change request cancel | schema allows CANCELLED | MISSING (no endpoint) | `KNOWN_GAPS.md` |
| Category listing rail ("View all") | `GET /categories/{id}/products` | BACKEND ONLY — no mobile screen consumes it | `KNOWN_GAPS.md` last row |
| Category Tamil search | `taxonomy.categories.name_ta` | MISSING (display-only) | `KNOWN_GAPS.md` |
| Transliteration (ta/kn/hi/ml) | `internal/translit`, portal auto-fields | PARTIALLY IMPLEMENTED — server auto-spells Tamil only on seller writes (G13) | pipeline §6.1 |
| Media (R2 registry, GC sweeper, CDN purge) | `internal/media`, `0025`/`0026` | IMPLEMENTED BUT UNVERIFIED — Phase 0 Cloudflare ops blocked (no credentials); R2 backfill not run | root `PENDING_WORK.md` storage table |
| Multi-vendor split orders, per-store pickup OTP | `0221`, `internal/checkout/service.go` | IMPLEMENTED BUT UNVERIFIED; auto-dispatch refuses multi-store orders (G1) | pipeline §1.1 |
| GatewayClient (single mobile data surface) | `src/services/api/GatewayClient.ts` (4,302 ln) | IMPLEMENTED BUT UNVERIFIED (server-only by policy) | ARCHITECTURE.md |
| Delivery preview build + web reference | `index.delivery.preview.js`, `data/delivery/*`, vite reference | MOCKED/HARDCODED by design (preview scenarios) | `data/delivery/previewController.ts`; `mocked-videos/` |

---

## 4. Business workflow inventory + matrix

Workflows are indexed by `SELLER_WORKFLOWS.md` (39 seller rows), `docs/user-interaction-workflow/` (customer/seller/delivery/shared pages, 152 files) and `pipeline-forensic-inspection.md`. The repository enforces that every user-facing flow have a documented page; coverage gaps are tracked in `KNOWN_GAPS.md §Documentation coverage gaps`.

### 4.1 Workflow matrix

| Workflow | Applications involved | Backend endpoints | Database tables | Current status | Missing verification |
|---|---|---|---|---|---|
| Customer phone-OTP login → name → session | mobile | Firebase SDK + `GET /profile`, `PUT /profile` | `checkout.users`, `accounts.profile` | IMPLEMENTED BUT UNVERIFIED | device E2E; `__DEV__` mock seam isolation |
| Location pin → serviceability gate → vertical gate | mobile | `GET /geo/districts`, `POST /geo/district-verticals/view` | `admins.district_master`, `geo.*`, `admins.district_vertical_views` | IMPLEMENTED BUT UNVERIFIED | E2E against real districts; boundary cases |
| Sell-with-us application (app or web) | mobile/landingpage | `POST /sellers` → `PENDING_REVIEW`; drafts `POST /sellers/draft` | `sellers.sellers`, `sellers.drafts`, `media.assets` | IMPLEMENTED BUT UNVERIFIED | Playwright web spec exists (`e2e/tests/sell-with-us-form.spec.ts`); mobile submission E2E missing |
| Admin review → verify KYC / activate → credential handover | portal | `POST /seller/requests/{id}/verify|reject`, `PATCH /sellers/{id}/status` | `sellers.*`, `admins.portal_users` | IMPLEMENTED BUT UNVERIFIED | gov-KYC is format-only; E2E activation→portal login missing |
| Seller adds store / product / menu / price / inventory | portal (+seller app) | `POST /seller/stores|products|menus`, `PUT /seller/pricing|inventory` | `directory.stores`, `catalog.products`, `directory.menus`, `inventory.stock` | IMPLEMENTED BUT UNVERIFIED | cross-surface propagation to mobile reads (contract test) |
| Take shop live / availability / pause / rush | portal | `PUT /seller/stores/{id}/live`, `PUT /seller/stores/{id}/availability` | `directory.stores` (open/paused/override cols, 0155/0199/0213) | IMPLEMENTED BUT UNVERIFIED | mobile store-hours mirror parity test |
| Add to cart (guest + signed-in) | mobile | `/cart*` (skipped for guests) | `cartstock.*` (auth), local store (guest) | IMPLEMENTED BUT UNVERIFIED | app-kill persistence gap (guest cart) |
| Coupon validate → checkout settle | mobile | `POST /checkout/validate-coupon`, settle in `POST /orders` | `promo.coupons`, `promo.coupon_redemptions` | IMPLEMENTED BUT UNVERIFIED | concurrency test of caps inside placement tx (server tests cover; no cross-app E2E) |
| Place order (single store, auto-dispatch) | mobile | `POST /orders` | `checkout.orders(+splits,order_items,payments)`, `delivery.delivery_orders` | IMPLEMENTED BUT UNVERIFIED | full E2E customer→seller→rider on real stack (none exists) |
| Place multi-seller order | mobile | `POST /orders` | same + `checkout.order_splits` per store | IMPLEMENTED BUT UNVERIFIED — **G1: auto-dispatch bails when >1 store; manual allocation board required** | dispatch E2E for splits |
| Pay (COD / switch-to-COD) | mobile | `POST /orders/{id}/payments` | `checkout.payments` | **BROKEN — not idempotent; duplicate PAID rows** | idempotency test exists as known-gap marker; fix + verification outstanding |
| UPI intent / Razorpay order + webhook | mobile | `POST /razorpay/customer/orders`, `POST /webhooks/razorpay/payments` | `checkout.payments` | PARTIALLY IMPLEMENTED — method is client-asserted; capture/signature verification open | signed webhook path E2E; mock seam (`payments/checkout.ts`) removal |
| Seller sees new order (push + poll) | portal | push + `GET /seller/orders` | `checkout.orders`, `admins.notifications` | IMPLEMENTED BUT UNVERIFIED | FCM unset → silent degradation test |
| Seller accept/reject order | portal | `PUT /seller/orders/{id}/accept|reject` | `checkout.orders/splits` status | IMPLEMENTED BUT UNVERIFIED | state-machine test incl. illegal transitions |
| Seller accepts → auto-dispatch → rider offer | mobile + gateway | dispatch inside checkout/delivery | `delivery.delivery_orders`, rider availability | IMPLEMENTED BUT UNVERIFIED; multi-store excluded (G1); dispatch filters `ACTIVE + is_available + current_load < max_capacity` only (no health/blacklists) | rider-offer E2E; dispatch filter tests |
| Rider online/offline toggle + slots | mobile | `PUT /delivery/...`, `POST /delivery/slots` | `delivery.delivery_boys`, slot tables (0204, 0242) | IMPLEMENTED BUT UNVERIFIED; no slot-driven auto on/off; no 12h cap; no lunch-break enforcement end-to-end [delivery forensics headline] | slot lifecycle E2E |
| Rider accepts offer → face gate re-run | mobile | `POST /delivery/face/*` + accept | face anchor `vector(192)` (0241), rider row | IMPLEMENTED BUT UNVERIFIED (device-verified only; a modified client could post a chosen vector) | server-side liveness proof; penalty path MISSING |
| Pickup: store QR / rider OTP | mobile + portal | `GET /seller/orders/{id}/pickup-qr`, `POST /delivery/pickup/verify` | `checkout.order_splits.pickup_otp`, OTP attempts (0045) | IMPLEMENTED BUT UNVERIFIED | cross-app handover E2E (QR ↔ OTP) |
| Rider en-route tracking + customer view | mobile | tracking service (native) + gateway | `delivery_orders`, heartbeat | IMPLEMENTED BUT UNVERIFIED | background-location limits documented, untested |
| Calls customer↔rider (VOIP/PSTN) | mobile | `POST /delivery/{orderId}/call`, `POST /orders/{orderId}/delivery-call`, PSTN webhook | `delivery.calls` (0104), voip tokens (0105) | PARTIALLY IMPLEMENTED — bridge unprovisioned; iOS unverified; raw `tel:` inconsistency on trip screen | end-to-end call test needs PSTN creds [runtime] |
| Drop → handover OTP → DELIVERED → referral credit | mobile | `POST /delivery/{orderId}/drop`-family + delivered hook | `delivery_orders`, `rewards.referrals`, ledger | IMPLEMENTED BUT UNVERIFIED (hook wired at `router.go:167`) | referral-on-delivery E2E |
| COD collected (cash / UPI-QR) | mobile | drop update | `collected_mode/amount` (0221) | IMPLEMENTED BUT UNVERIFIED; CASH+COD_UPI merge into one in-hand figure | COD reconciliation test |
| Rider payouts ledger + manual mark-paid | mobile + portal admin | `GET /delivery/payouts*`, mark-paid | `delivery.delivery_payouts` (0052/0055) | IMPLEMENTED BUT UNVERIFIED — manual by design | reconciliation E2E |
| Delivery completion → order history / feedback | mobile | `GET /orders`, feedback write | `checkout.orders`, reviews/feedback (0090) | IMPLEMENTED BUT UNVERIFIED | history-ordering E2E |
| Cancellation/refund | mobile + admin | **none for customers**; admin-side support flows | — | MISSING (customer) / UNVERIFIED (admin) | define + test |
| Inventory decrement/reservation on order | gateway | inside placement tx | `inventory.stock`; `stock_reservations` swept-only | IMPLEMENTED BUT UNVERIFIED; reservations unused by Go code | stock-race concurrency test |
| Item availability windows / timing-only | gateway + portal | reads + `AssertStoresOpenTx` | `availability_slots`, `timing_only_mode` (0195/0226) | PARTIALLY IMPLEMENTED — checkout ignores `timing_only_mode` (G11); menus editor lacks toggle (G12) | window-boundary unit + integration |
| Account deletion / data deletion | mobile | `DELETE /users/me`, `POST /users/me/data-deletion` | scrub across `checkout.users`, `accounts.profile`, route ids | IMPLEMENTED BUT UNVERIFIED; dangling route-id list for unlinked riders | scrub completeness test |
| Referral code apply | mobile | `POST /rewards/referrals`-family | `rewards.referrals`, `balances` | IMPLEMENTED BUT UNVERIFIED | double-apply concurrency test |
| Rewards screen | mobile | `GET /rewards*` | `rewards.balances`, ledger | IMPLEMENTED BUT UNVERIFIED | — |
| Vendor/product ratings | mobile | `PUT /vendors/{id}/rating`, review routes | `reviews.*` | IMPLEMENTED BUT UNVERIFIED (auth-scoped writes) | auth negative tests |
| Notifications prefs + read state | portal/mobile | `PUT /seller/notifications/preferences`, `/notifications/{id}/read` | notification tables (0085) | IMPLEMENTED BUT UNVERIFIED; `lowStock`/`campaigns` no producer | producer addition |
| Sub-user invite lifecycle | portal | `POST /seller/sub-users`, `POST /seller/sub-users/accept` | `admins.portal_users` + invite state (0098/0131) | IMPLEMENTED BUT UNVERIFIED; delivery is manual links | accept-invite E2E (web) |
| Bank change request → admin approve | portal | `POST /sellers/{id}/change-requests`, `PATCH /admin/seller-change-requests/{id}/approve|reject` | change-request tables (0212) | IMPLEMENTED BUT UNVERIFIED | maker–checker E2E |
| District admin invite + roster | portal | `POST /district-admins` | `admins.district_admins` | IMPLEMENTED BUT UNVERIFIED | invite-accept E2E |
| Maker–checker approvals | portal | `admins.approvals` gate + replay middleware | `admins.approval_requests` (0179) | IMPLEMENTED BUT UNVERIFIED | dual-control E2E |
| SDUI publish → app layout | portal super | `GET /sdui/layout`, control plane writes | `admins.sdui_layout_versions` (0148) | IMPLEMENTED BUT UNVERIFIED | publish→render parity test (0248 seeded pharma) |
| Super admin hero banner authoring | portal | SDUI widget writes | same | IMPLEMENTED BUT UNVERIFIED | — |
| Ads KPI events | mobile | `POST /ads/events` | ads ledger | IMPLEMENTED BUT UNVERIFIED | — |
| Blood: post request / donor match / alerts | mobile | `blood/*` | `blood.*` (0010/0029/0121/0157/0170) | IMPLEMENTED BUT UNVERIFIED; targeted ask silent (no push) | push-configured E2E |
| Prescription upload → quotes → Rx checkout | mobile + portal | `POST /pharma/prescriptions…`, `PUT /seller/prescriptions/{id}/quote`, `POST /prescriptions/{id}/checkout` | prescriptions (0009/0018/0023/0086) | IMPLEMENTED BUT UNVERIFIED | privacy surface test (0023) |
| Weather/festival pricing | gateway | `weather.*`, `festival.*` | `0054` | IMPLEMENTED BUT UNVERIFIED | — |
| Error sink / telemetry | mobile | `errorsink`, `0237` telemetry | error tables | IMPLEMENTED BUT UNVERIFIED | — |
| Delivery web reference (preview) | vite reference | none (mocks) | none | MOCKED/HARDCODED (by design) | exclude from prod QA |

### 4.2 Cross-application dependency map (data propagation)

```
Firebase OTP ────────────────► checkout.users / accounts.profile (customer identity)
                                        │ ProvisionUserID
                                        ├─► (GAP) delivery.delivery_boys.user_id — never set for riders
seller apply (mobile|web) ─► sellers.sellers ─► admin verify/activate ─► admins.portal_users (SELLER login auto-provisioned)
sellers.sellers ─ owns ─► directory.stores (vendor) ─ owns ─► catalog.products (store_id) / directory.menus (venue_id)
cart ─► POST /orders ─► checkout.orders + order_splits + order_items + payments + tax.tax_invoices
                     ─► delivery.delivery_orders (one job per store split, split_id + pickup_otp + tip)
                     ─► notifications EnqueueSeller (SELLER_ORDER_NEW) ─► portal bell + FCM
seller accept/reject ─► order/split status ─► seller boards + admin boards
auto-dispatch (single store only) ─► delivery offers ─► rider accept (face gate) ─► pickup QR/OTP ─► drop
drop ─► rewards.CreditReferralOnDelivery ─► rewards.balances/ledger ─► mobile wallet
drop ─► delivery_payouts / COD collected_mode ─► admin payout boards (manual mark-paid)
media ─► media.assets (R2) ─► CDN URLs on every catalog/directory/SDUI read; GC sweeper + CF purge
SDUI publish ─► admins.sdui_layout_versions ─► Valkey flush + Cloudflare purge ─► GET /sdui/layout ─► mobile
portal writes ─► purgeOnWrite middleware ─► console cache invalidation (hierarchy writes: KNOWN_GAPS notes misses)
```

Broken/incomplete edges are called out in §11 (G1, G3, rider-user linking, notification producers, mail provider, PSTN provisioning, Razorpay capture).

---

## 5. Database audit

**Scale:** ~276 migration files, prefixes 0001–0250 (a few prefixes unused: 0011, 0020, 0035 — each file has a unique numeric prefix enforced by `make verify-migrations`). Core schemas (0001_mvp_schemas.sql + evolution): `directory, catalog, checkout, delivery, sellers, admins, rewards, promo, ads, media, pharma, blood, tax, inventory, accounts, analytics, users, geo, appconfig, errorsink/telemetry`.

**Key model facts (from migrations + audit docs):**
- Orders: `checkout.orders` (status enum `order_status`, `fulfillment`, `vendor_store_ids`, `tip_paisa`, `payment_mode`, `collected_mode/amount`) + `checkout.order_splits` per (order, store) with per-leg tax/fee/payout/pickup_otp (0221); order_items carry `split_id` (0221:44–47); per-leg invoices `tax.tax_invoices.split_id`; per-leg delivery jobs `delivery.delivery_orders.split_id` (0221:56–59).
- Identity model: customer identity in `checkout.users` + `accounts.profile`; portal/role identity in `admins.portal_users` (0032→0179→0222) with session family revocation (0038) and device labels (0183); seller account (`sellers.sellers`) is brand-agnostic and owns many vendors (0068–0073, 0149); rider rows in `delivery.delivery_boys` resolve identity by phone.
- Money: `taxmath.Compute` per store split; platform fee/GST columns; seller payouts derived; commission rate-cards in `sellers.contract_tiers` (0100, **seed-only**).
- Inventory: `inventory.stock` per product with TTL (0003), batch/expiry single-lot (0123), restock qty/ETA per shop (0123), `stock_reservations` (0001:119) **swept but unused by any Go reader/writer** [KNOWN_GAPS].
- Lifecycle/status columns are generally enums or constrained text; store open/pause/rush/override columns (0155/0199/0213) asserted by the `cmd/dbcheck` schema gate.

**Integrity findings (evidence-based):**

| # | Finding | Evidence | Class |
|---|---|---|---|
| DB-1 | Duplicate payment ledger rows possible (no idempotency key on `POST /orders/{id}/payments`) | `checkout/handler.go:188,745+`; `place_order_integration_test.go` KNOWN_GAP test | Confirmed (code + test marker) |
| DB-2 | `inventory.stock_reservations` unused by Go; expiry sweep only | 0001:119, 0003:24–40 | Confirmed (dead seam) |
| DB-3 | Legacy tables retained read-only: `checkout.coupons`, `payments.settlement_ledger`, `sellers.seller_vendor_counts` | KNOWN_GAPS server table | Confirmed (by policy) |
| DB-4 | `catalog.seller_combos` exists; no writer/reader; counters never increment | 0223:171–188, 0224:23–40 | Confirmed (dead schema) |
| DB-5 | Menus admin-lock columns (`0223:117–120`) unused by any route | pipeline G9 | Confirmed |
| DB-6 | Rider rows never linked to `user_id`/`auth_uid` by provisioning; route-id scrub misses unlinked riders | checkout/repo.go `ProvisionUserID` | Confirmed |
| DB-7 | JILLA/ZONAL_ADMIN + `scope_jillas/scope_zones` (0222) accepted by constraints, rejected by hierarchy API | auth.go:47–55; hierarchy/repo.go:565 | Confirmed (dormant) |
| DB-8 | Empty-slot semantics conflict resolved in 0226; SQL evaluator `is_item_available_ist_timed` has no callers | 0223 vs 0226 | Confirmed (doc/code divergence) |
| DB-9 | Multi-batch pharmacy stock not representable (single lot per product row) | 0123 | Confirmed (design limit) |
| DB-10 | Fee-change `CANCELLED` state has no endpoint | KNOWN_GAPS | Confirmed |
| DB-11 | Migration `0195` documented as "must be applied by hand" — CI applies all files in numeric order, so the note may be stale; runtime verification required | KNOWN_GAPS server table vs `verify.yml` migration loop | **[runtime verification required]** |
| DB-12 | Concurrency: coupon caps + coin redemption + stock decrement enforced inside the placement transaction (repo.go:2032–2044); payOrder lacks the same protection (DB-1) | pipeline §4.3 | Confirmed |
| DB-13 | Orphan/consistency risks needing a probe suite: `order_items.store_id` backfill (0082), split↔delivery job 1:1, invoice↔split, media asset↔CDN URL, district_master vs fixture drift | migrations + KNOWN_GAPS | Potential — write invariant probes |

---

## 6. API audit (gateway)

**Shape:** one Chi router (`internal/server/router.go`); each of the 44 contexts `Register(r)`s its own routes; middleware chain: CORS → auth (Firebase RS256 → portal HS256 → legacy Supabase HS256 verifier order) → sub-user read-only → maker–checker approvals gate → `purgeOnWrite` cache invalidation → handlers. Health at `/health`; error envelope `httpx.Fail` with generated contract parity (`cmd/contractgen --check` in `make contracts`); admin route→capability coverage enforced by a Go test (`TestAdminRouteCapabilityCoverage`, run by `server-gateway.yml`). Wire contract is generated into `shared/generated/gateway-contracts.ts` — clients must consume `@contracts/*`.

Endpoint enumeration per context lives in `docs/architecture/mvp-backend.md` and `monolith-breakdown.md` (authorities; not re-derived here). Checkout route block spot-read (handler.go:181–236): `/orders`, `/checkout/validate-coupon`, `/checkout/delivery-fee`, `/orders/tracking/{id}`, `/orders/{id}`, `/orders/{id}/invoice`, `/orders/{id}/payments`, `/orders/{id}/payment-status`, `/prescriptions/{id}/checkout`, `/razorpay/customer/orders`, `/payments`, `/profile*`, `/webhooks/razorpay/payments`.

| # | Finding | Evidence | Class |
|---|---|---|---|
| API-1 | `POST /orders/{id}/payments` not idempotent (see DB-1) | handler.go:188,745+ | Confirmed defect |
| API-2 | Razorpay capture/signature verification incomplete; gateway records the client-asserted method, so "paid" is not proven until SDK + webhook verification land | root PENDING_WORK (W22) | Confirmed gap |
| API-3 | Webhook handler exists (`/webhooks/razorpay/payments`) — processing behavior unverified | handler.go:236 | **[runtime verification required]** |
| API-4 | Auto-dispatch refuses multi-store orders | checkout/handler.go `autoDispatch` (pipeline G1) | Confirmed |
| API-5 | No customer cancellation endpoint; PSTN webhook fail-closed reconcile exists but provider unprovisioned (503-class degradation, honest) | KNOWN_GAPS; delivery/call_provider.go | Confirmed gap / config |
| API-6 | `/admin/orders` filter set lacks zone + payment-mode; rows lack payment_mode/tip/splits | pipeline G2 | Confirmed |
| API-7 | Jilla/Zonal create rejected (G3); `PATCH /admin/items/product/{id}/override` only (menus unguarded G9); `PUT /seller/stores/{id}/fee` admin-only | pipeline; KNOWN_GAPS | Confirmed |
| API-8 | Degrade-honesty contract: R2 unset → media disabled; Razorpay unset → `503 payments_disabled`; FCM unset → push disabled; Valkey unset → rate limits fail open (blood `Incr`, documented) | KNOWN_GAPS server table | Confirmed (by design, still a test target) |
| API-9 | `GET /delivery/register/{id}` admin-gated; re-upload endpoint retired as `410 Gone` | KNOWN_GAPS delivery/code-hygiene | Confirmed (intentional) |
| API-10 | Pull-to-refresh cache TTL (Valkey 300 s) means non-SDUI reads may repeat rows | KNOWN_GAPS (narrowed) | Confirmed behavior |
| API-11 | Mobile `GatewayClient` is a 4,302-line hand-maintained client; contract parity is enforced for the portal (generated TS) — mobile uses the same generated types per AGENTS rule 4 | AGENTS Verification Constitution 3–4 | Coverage exists; no runtime contract test of GatewayClient vs gateway |

---

## 7. Implementation shortcuts found

These are the "button works only in the demo" class. Evidence per item is in the repo's own gap registers (file:line); classification CONFIRMED unless noted.

1. **Toast-only admin actions** — district `content` publish, `orders` escalate, `pricing-audit` contact, super `settings` save report success without a gateway write (`KNOWN_GAPS.md` seller table). CONFIRMED.
2. **Client-local seller surfaces** — support tickets, hub checklist, offline reason, delivery settings, rush mode: no persistence (`SELLER_WORKFLOWS.md` 36–39 + KNOWN_GAPS). CONFIRMED.
3. **Guest cart in-memory only** — lost on app kill before sign-in (`KNOWN_GAPS.md`, W108 remainder). CONFIRMED.
4. **`__DEV__` placeholder login** — mock session seam under `__DEV__` when Firebase unconfigured (`KNOWN_GAPS.md`). CONFIRMED (dev-only).
5. **Invoice PDF never generated** — on-screen invoice only, no download (`KNOWN_GAPS.md`). CONFIRMED.
6. **Order cancellation is `mailto:`** (`OrderDetailsScreen.tsx`). CONFIRMED.
7. **Preview-mock tooling in production code paths** — ~2,400 lines of preview mock tooling under `src/` for the delivery flavor; More/Feed sections render from `previewBridge()` and are dead in production (root `PENDING_WORK.md` AI-slop register). CONFIRMED.
8. **Hardcoded client constants** — `StockRecord.lowStockThreshold = 12` in `src/lib/api/sync.ts`; client-constant bonus slabs in FeedScreen; tax constants displayed on new-product page; vehicle caps in `models.go:24-29` (BICYCLE 1 / TWO_WHEELER 2 / FOUR_WHEELER 5). CONFIRMED (display/backend policy mismatches).
9. **Dormant schema with UI absence** — combos (G8), menu admin-lock (G9), fee/cover UI, ads rail purchase, Jilla/Zonal (G3). CONFIRMED.
10. **Data that is created but never propagated** — targeted blood-donor ask never notifies the donor; seller `lowStock`/`campaigns` notification toggles persist but nothing emits those events; rider row unlinked from identity (see §11). CONFIRMED.
11. **Map/specialized inputs** — `PinLocationPicker.tsx` (384 ln) and `SellerLocationPicker.tsx` (585 ln) exist as real pickers; no finding of plain text inputs standing in for maps was made in inspected areas — the remaining screens were not individually verified (UNKNOWN, low risk).
12. **TODO/FIXME scan: zero matches** in `*.{ts,tsx,go,swift}` — the repo's "no placeholder" rule appears mechanically respected; shortcuts instead take the documented-partial form above.

---

## 8. Existing testing infrastructure

| Layer | What exists | Count / evidence | Gaps |
|---|---|---|---|
| Go unit + integration | 100+ test files, ~482 `func Test`; integration tests run against real Postgres (pgvector image) + Valkey service containers; `testenv` harness skips loudly when `TEST_DATABASE_URL` unset (never fakes) | `server-gateway.yml`; verify.yml backend job; test files listed | Some contexts' handlers untested (not enumerated); no cross-context E2E above package level |
| Schema gate | `cmd/dbcheck` asserts migrated-but-unseeded state between migrations and seed | Makefile verify-db; verify.yml ordering | Needs a live DB; loud-skip otherwise |
| Contract gates | `contractgen --check` (Go→TS wire structs), `gen-types` capabilities drift | Makefile; verify.yml types job | No OpenAPI; no runtime contract test |
| Authorization gate | `TestAdminRouteCapabilityCoverage` — every admin route must map to a capability | server-gateway.yml step | Negative/role-scope authorization tests only as far as this + per-handler tests go |
| Migration hygiene | Unique-prefix check; CI applies all migrations then seed | Makefile; verify.yml | No rollback/down testing; no RLS probe suite beyond migrations |
| Mobile unit | Jest: 34 test files under `src/**/__tests__/` | listed | ~200 screens; only leaf logic tested; no store integration suite beyond location/call/address |
| Mobile typecheck/boundaries | `ts:check` + dependency-cruiser `check:boundaries` in gate | Makefile | — |
| Mobile E2E | **Maestro flows for the rider app only** (`.maestro/rider/` 01–06: login, online toggle, accept offer, pickup scanner, OTP handover, reject) | 6 YAML files + README | Not wired into any GitHub Action; customer/seller apps have zero Maestro/E2E |
| Portal | Vitest 26 test files + `tsc --noEmit` + `next build` in CI | listed; verify.yml | No component-library visual tests; no auth-flow E2E |
| Landing | Bun typecheck + `check:theme` + vitest + build; Playwright spec for `/sell-with-us` + gateway envelope probe (skips loudly without `E2E_GATEWAY_URL`) | Makefile; e2e/ | 2 specs only |
| Cross-app E2E | **None.** No test drives customer→order→seller→rider→payout across surfaces | absence | The single biggest QA hole |
| Fixtures/seed | `server/supabase/seed/0001_seed.sql` (+ generate.mjs, backfill_r2.mjs); test rider seed `test_delivery_rider.sql`; test accounts documented | `client/mobile/docs/TEST_ACCOUNTS.md` | R2 backfill blocked on credentials; district fixtures mirror manual |
| UI checks (bespoke) | `scripts/check-ui.mjs`, `.ui-baseline.json`, `check-brand-contrast.mjs`, `check-drillin-coverage.mjs`, portal `check:theme` | files | Not a real visual-regression system |
| CI/CD | `verify.yml` (5 jobs: types, backend, frontend, landing, e2e), `server-gateway.yml` (server-only fast gate), `android-debug.yml` (dispatch builds), `release-apk.yml`, `delivery-preview-apk.yml`, `ios-release.yml`, `deploy-migrations.yml` (applies SQL to Supabase on main via `DATABASE_URL` secret) | workflow files | Native app build smoke only; no scheduled/nightly E2E; no artifact re-run harness for rider flows |

**Existing automated tests (totals):** ~482 Go test functions in 100+ files; 34 mobile jest files; 26 portal vitest files; ~7 landing vitest files (incl. journey-targets test that enforces the seller-tour script against the UI); 2 Playwright specs; 6 Maestro rider flows; 1 admin-route capability coverage test; 1 schema gate; 2 generated-contract drift gates.

---

## 9. CI/CD audit

- **`verify.yml`** — the whole gate, one wrapper over Makefile targets: `types` (gen-types drift), `backend` (migrations → `verify-db` schema gate → seed → `test-backend`: build/vet/targeted contract subset/`go test ./...`/importlint) with Postgres pgvector + Valkey services, `frontend` (mobile ts/boundaries/jest + portal tsc/vitest + `next build` with `NEXT_PUBLIC_GATEWAY_URL`), `landing` (Bun gate), `e2e` (Playwright; gateway probe against `https://api.faazio.com`, read-only posts). Triggers: `ai/**`, `feat/**`, `fix/**`, `main`, PRs, dispatch; concurrency cancels superseded runs.
- **`server-gateway.yml`** — server-only fast gate with the same DB/cache services; annotates failing tests; runs the capability-coverage test.
- **`deploy-migrations.yml`** — applies new/changed migration files to the production Supabase DB on push to `main` (AGENTS.md; body not re-read).
- **Native builds are CI-only** (AGENTS mandate): `android-debug.yml` (workflow_dispatch), `release-apk.yml`, `delivery-preview-apk.yml`, `ios-release.yml` (331 ln, not read).
- **Two-commit red/green protocol** is institutionalized in AGENTS.md ("Test-before-fix CI protocol").
- Gaps: no nightly/cron E2E; no mobile E2E job; no performance/load job; no dependency-audit job visible; no artifact-based device test farm.

---

## 10. Defect register

Severity: Critical = money/identity/data-loss or a user-visible broken core flow; High = feature-level broken or propagation loss; Medium = partial/quality; Low = polish. "Dep. apps" = dependent applications affected.

### 10.1 Confirmed defects (code/documentary evidence, exact anchors)

| ID | App | Feature | Source anchor | Evidence observed | Expected | Actual | Sev | Dep. apps | Verification method |
|---|---|---|---|---|---|---|---|---|---|
| DEF-001 | gateway | COD pay / switch-to-COD | `server/gateway/internal/checkout/handler.go:188,745+`; `place_order_integration_test.go` `TestPayOrderRepeatedRecordsSecondPayment_KNOWN_GAP` | Payment endpoint inserts a new `checkout.payments` row per call, no dedup key | Retried pay call must not double-record | Second PAID row on retry → ledger over-counts | **Critical** | mobile, portal financials | API test: fire identical POST ×2; assert single PAID row (Go integration, already scaffolded as known-gap test) |
| DEF-002 | gateway/mobile | Rider identity & push | `internal/checkout/repo.go` `ProvisionUserID`; `internal/delivery/handler.go` `notifyRider` | Customer provisioning never sets `delivery_boys.user_id`; `notifyRider` early-returns when `rider.UserID == ""` | Riders get order-ping push | Phone-OTP riders never pinged for orders | **High** | delivery app | Integration test: provision user, link rider, assert push enqueued |
| DEF-003 | gateway | Multi-seller dispatch | `internal/checkout/handler.go` `autoDispatch` guard `len(dc.StoreIDs) != 1` | Auto-dispatch bails on >1 store | Split orders dispatch automatically | Manual-allocation board required; riders see nothing until an admin acts | **High** | mobile, portal | API test: place 2-store order with eligible riders; assert offers created |
| DEF-004 | portal | Razorpay proof-of-payment | root `PENDING_WORK.md` W22; `internal/platform/razorpaypay` | Method is client-asserted; capture/signature verification open | Charged amount proven server-side | "Paid" recorded without proof | **Critical** [runtime] | mobile, portal | Signed-webhook integration test with test-mode Razorpay |
| DEF-005 | mobile | Guest cart | `state/cartStore.ts` `canSyncCart()`; KNOWN_GAPS | Guest cart is in-memory only | Survives app restart | Lost on app kill before sign-in | Medium | — | Instrumented device test / Maestro |
| DEF-006 | portal | Admin toast-only actions | KNOWN_GAPS seller table | Content publish, orders escalate, pricing-audit contact, settings save | Persisted writes | Success toast, no gateway write | **High** | portal users | API audit + E2E click-through |
| DEF-007 | portal | Seller local-only surfaces | SELLER_WORKFLOWS 36–39 | Support/hub/offline/delivery-settings/rush client-local | Persisted | Device-local only | Medium | seller app | Contract test: assert no endpoint exists, decide intended design |
| DEF-008 | gateway | Invoice PDF | `checkout/handler.go` invoice projection; KNOWN_GAPS | `pdf_key` never written | Downloadable GST invoice | `invoiceURL` empty | Medium | mobile | Unit: generate PDF writer; E2E download |
| DEF-009 | mobile | Cancellation | `features/profile/OrderDetailsScreen.tsx` mailto | No cancel API/state | In-app cancel with policy | Support hand-off | **High** | portal support | Define API; negative + state-transition tests |
| DEF-010 | gateway | Jilla/Zonal roles dormant | `auth.go:47–55,344–350,431–471`; `hierarchy/repo.go:565` (G3) | Create rejects the roles; scope helpers omit them | 4-tier hierarchy usable | Roles uncreatable; login refused | Medium | portal | Authorization test matrix |
| DEF-011 | gateway | Password-change token window | `portal/handler.go:1189–1192` (G4) | Only refresh families revoked; other devices' 15-min access tokens live | Immediate revocation | ≤15-min exposure on other devices | Medium | portal | Security test: change password from device B |
| DEF-012 | gateway | Timing-only availability | `checkout/service.go:537–547` vs `directory/repo.go:2452–2459` (G11) | Placement uses plain `IsItemAvailable` | Store hours irrelevant in timing-only mode | Stricter gate at checkout | Medium | mobile, portal | Property test: same item, same time, read vs checkout verdict |
| DEF-013 | portal | Menus timing toggle | `app/seller/menus/page.client.tsx` (G12) | Toggle only on product edit | Available on menus editor | Dish can't be switched from UI | Medium | portal | UI probe |
| DEF-014 | gateway | Auto-spell non-Tamil | `catalog/repo.go:1735`; `directory/repo.go:2051` (G13) | Server spells Tamil only on seller writes | All five languages | kn/hi/ml blanks fall back to English | Medium | portal | Integration write test per language |
| DEF-015 | gateway | Admin order filters | `checkout/handler.go:1310–1323`; `repo.go:184–221` (G2) | No zone/payment-mode filter; rows lack fields | Full ledger filtering | Analytics-only aggregation | Medium | portal | API contract test |
| DEF-016 | gateway | 360 vertical mix | `internal/users/users.go:139–150` (G5) | Counts order lines | Distinct orders | Inflated counts | Low | portal | SQL probe |
| DEF-017 | portal | Draft board omissions | `sellers/draft.go:60,63` vs `DraftFormView.tsx` (G6) | `businessAddress`, `shopPhoneSameAsOwner` hidden | Rendered | Admins miss fields | Medium | portal | UI audit |
| DEF-018 | gateway | Menu admin-lock unused | `0223:117–120`; authz map (G9) | No route sets menu lock | Dish override | Only products lockable | Medium | portal | API test |
| DEF-019 | gateway | Combos dead schema | 0223/0224 only references (G8) | Sellers create combos | Table with zero code | Nothing | Medium | portal | Code audit (already conclusive) |
| DEF-020 | portal | Ads rail purchase | root PENDING_WORK ads item 4 | `ads.placements` seeded hero-only; `requestAdSlot()` uncalled | Sellers buy rails | Read-only rail board | Medium | portal, mobile | E2E purchase flow |
| DEF-021 | gateway | Payment channel `payments_disabled` honesty | KNOWN_GAPS server table | 503 when Razorpay unset | Honest failure | Correct | Low (verify) | mobile | Config-matrix test |
| DEF-022 | gateway | Rate limits fail open | `blood/handler.go` `Cache.Incr` | 0 = unlimited without Valkey | Capped | Uncapped on cache-less node | Low | — | Cache-off unit test |
| DEF-023 | gateway | Targeted donor ask silent | `blood/handler.go` `createMatch` | No push to donor | Notify | Only seen on dashboard mount | Medium | mobile | Push-configured integration test |
| DEF-024 | gateway/mobile | iOS PushKit ring | `delivery/calling/index.md` | Code exists, never device-compiled/installed | iOS customer rings | Unverified | **High** [runtime] | iOS app | macOS pod install + device build (external dependency) |
| DEF-025 | gateway | PSTN bridge unprovisioned | `delivery/call_provider.go`; env `PSTN_*`/`EXOTEL_*` | Wired, dormant | Real PSTN calls | Dial-only masked handoff | Medium [runtime] | mobile | Needs credentials + public webhook URL |
| DEF-026 | mobile | Trip-screen raw dial | `OrderDetailsScreen.tsx:170–176` [delivery forensics headline] | `tel:` instead of masked call | Masked | Privacy-leak risk to rider/customer numbers | **High** | gateway calls | Code change + call-flow test |
| DEF-027 | gateway | KYC validation format-only | `internal/sellers/compliance.go` | GSTIN/PAN/FSSAI shape+checksum only | Government verification | Manual review authority | Medium (policy) | portal | External provider decision |
| DEF-028 | gateway | Compliance PENDING activatable | `setStatus`/`verifyKYC` block only FAILED | Block pending | Activation allowed with PENDING | Policy risk | Medium | portal | State-transition test |
| DEF-029 | gateway | `stock_reservations` unused | 0001:119, 0003 | Swept only | Reservation honored at checkout | Oversell race possible beyond single-tx decrement | Medium | — | Concurrency test on stock decrement |
| DEF-030 | mobile | Low-stock threshold constant | `src/lib/api/sync.ts` = 12 | Per-shop threshold absent | Per-shop | Global 12 | Low | portal inventory | Column + API + UI |
| DEF-031 | gateway | `GET /categories/{id}/products` unconsumed | `catalog/handler.go`; KNOWN_GAPS last row | Backend-only | Mobile route | Rail CTA opens old target | Medium | mobile | UI probe + route addition |
| DEF-032 | portal | Payout marking manual | 0077 removal | Mark-as-paid only | (documented design) | No disbursement rails | Low (by design) | portal | Confirm with stakeholder |
| DEF-033 | gateway | Hierarchy cache invalidation misses | KNOWN_GAPS | `/admin/hierarchy/*` writes absent from purge table | Immediate reads | Stale console up to TTL | Low | portal | Cache probe after write |
| DEF-034 | portal | Delivery admin boards under-documented | KNOWN_GAPS | Manual-allocation/boards lack flow pages | Doc coverage | Partial | Low | — | Doc work |

### 10.2 Potential risks (need runtime or deeper code verification)

| ID | Risk | Anchor | Why unverified |
|---|---|---|---|
| RISK-1 | Migration `0195` "apply by hand" note vs CI loop ordering | KNOWN_GAPS vs verify.yml | Contradiction resolved only by checking the live DB (`is_item_available_ist` present?) |
| RISK-2 | Razorpay webhook processing correctness | handler.go:236 | No observed handler logic read this audit |
| RISK-3 | Scan-column-count drift class (SELECT vs `rows.Scan`) | AGENTS protocol §2 | Compiler-invisible; static pass mandated, none performed repo-wide here |
| RISK-4 | `notifySellerNewOrder`/drain behavior when FCM/APNs unconfigured | router.go:279–286; KNOWN_GAPS | Degrades by design; needs config-matrix test |
| RISK-5 | District fixture vs `admins.district_master` drift | KNOWN_GAPS | Fixtures are mirrors; no generated snapshot test |
| RISK-6 | Maestro rider flows passing against a real backend | `.maestro/rider/*` | Never executed in CI |
| RISK-7 | `GatewayClient` (4,302 ln) field drift vs Go structs | GatewayClient.ts | Contract gate covers portal types; no mobile runtime contract test |
| RISK-8 | Multi-context Go tests share one DB and rely on `-p 1` serialization | server-gateway.yml comment | Parallelism or environment drift could surface new races |

---

## 11. Recommended testing architecture (design only — nothing installed)

| Layer | Tool | Target |
|---|---|---|
| Go unit + integration (exists, extend) | `go test` + `testenv` (real Postgres/Valkey, skip-loud) | Every mutation endpoint under the Verification Constitution: happy path, concurrent double-submit, retry-after-failure, stale replay — sellers already model this (`public_flow_integration_test.go`, `public_conflict_test.go`); add checkout pay, delivery dispatch, portal sessions |
| DB invariant probes | Go probes or SQL diagnostics (`server/supabase/diagnostics/`) run in `verify-db`-adjacent job | Split↔delivery-job 1:1, invoice↔split, order_items↔store backfill, orphan sweep, reservation usage |
| Contract testing | Extend `contractgen` to emit an OpenAPI/JSON-schema; add a mobile-side runtime contract test that plays recorded gateway responses against `GatewayClient` | Kill RISK-7 |
| Authorization matrix | Go test generating every (role × route) pair from `authz.go` map | DEF-010/011 class |
| Web E2E (Playwright, exists) | Portal: login, seller accept/reject order, super-admin dual-control, invite-accept; landing: seller application (exists) | Cross-surface web flows |
| Cross-app E2E (new) | Playwright for web surfaces + gateway API orchestrator for mobile-only steps (or Maestro cloud): place order → seller accept → rider accept → pickup OTP → drop → payout ledger → referral credit | The #1 gap |
| Mobile E2E (Maestro, exists for rider) | Add customer-app flows (login, add-to-cart, place COD order) and wire **all** Maestro suites into a GitHub Action job with an emulator + gateway seeded by migrations/seed | DEF-005 class, rider flows RISK-6 |
| Idempotency/concurrency suite | Go integration: parallel `POST /orders`, parallel pay, coupon-cap races | DEF-001, DB-12 |
| Visual regression | Replace bespoke `check-ui.mjs`/`.ui-baseline.json` with Playwright screenshot suites on the portal + Storybook-lite on shared mobile components | Portal admin UI |
| Config-matrix tests | Gateway boot matrix: R2/Razorpay/FCM/Valkey unset → expected honest degradations | DEF-021/022, RISK-4 |
| Push/realtime verification | FCM emulator or token-capture harness; require credentials to prove DEF-002/023 end-to-end | Needs secrets |
| Nightly E2E against staging | `workflow_dispatch`/cron job running verify-e2e with a staging `E2E_GATEWAY_URL` instead of production API | Remove prod dependency from CI |

---

## 12. Prioritized implementation roadmap (for the QA program)

1. **P0 — Money & ledger correctness.** DEF-001 (pay idempotency), DEF-004 (Razorpay capture/webhook verification), DEF-002 (rider push linking), concurrency suite for order placement. Tests first (repo's two-commit red/green protocol).
2. **P0 — Cross-app E2E happy path.** One Playwright + gateway-orchestrated spec: customer order → seller accept → rider offer/accept → OTP pickup → drop → payouts/referral. This exercises ~60% of the workflow matrix at once.
3. **P1 — State machines.** Formalize order/split/delivery-job status transitions in tests; illegal-transition negatives; timing-only mode (DEF-012/013).
4. **P1 — Authorization matrix + capability coverage extension** to non-admin routes (customer-scoped writes like `PUT /vendors/{id}/rating`, `POST /ads/events`).
5. **P1 — Mobile E2E in CI** (Maestro for customer + rider apps; emulator job; seeded gateway).
6. **P2 — UI truthfulness sweep** (toast-only actions DEF-006, local-only surfaces DEF-007, `{View all}` route DEF-031), visual regression.
7. **P2 — Data integrity probes** (DB-13) added to the schema gate job.
8. **P3 — Config-matrix + nightly staging E2E;** resolve external dependencies (R2 creds, PSTN provisioning, APNs `.p8`, mail provider) which gate several features regardless of tests.
