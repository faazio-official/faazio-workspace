# Feature inventory

Ground rule: a feature is listed only once its source has been read. Everything below is
`VERIFIED_STATIC` at best. Nothing is `VERIFIED_RUNTIME` — no test was executed in this session.

## Applications and components

| # | Component | Directory | Framework | Responsibility |
| --- | --- | --- | --- | --- |
| 1 | Customer app | `client/mobile/` (entry `index.js`) | React Native (bare) | Customer shopping, cart, checkout, orders, rewards |
| 2 | Delivery partner app | `client/mobile/` (entry `index.delivery.js`) | React Native | Rider onboarding, offers, pickup, handover, earnings |
| 3 | Seller WebView shell | `client/mobile/` (entry `index.seller.js`) | React Native WebView | Wraps the portal's seller console in the app |
| 4 | Delivery preview | `client/mobile/` (entry `index.delivery.preview.js`) | React Native | Preview build with a local gateway simulator (`data/delivery/previewController.ts`) |
| 5 | Seller / district admin / super admin portal | `client/web/platform/` | Next.js App Router | Seller console, district and super admin surfaces |
| 6 | Public website + seller intake | `client/web/landingpage/` | TanStack Start + Vite + Nitro (Bun) | Marketing pages and the public `sell-with-us` application |
| 7 | Delivery reference app | `client/web/Delivery app vite Reference./` | Vite + React, local mocks only | Named reference; its `src/mocks/*` are the data source — not a production surface |
| 8 | Gateway | `server/gateway/` | Go 1.22 + Chi modular monolith | HTTP API, auth, business services |
| 9 | Database | `server/supabase/` | PostgreSQL (pgvector) migrations + seed | Schema, constraints, RLS, fixtures |
| 10 | Fixtures | `data/` | JSON/TS | SDUI and seed fixtures — **not** production data |
| 11 | E2E workspace | `e2e/` | Playwright | Landing-page spec + gateway-backed envelope probe |

Not a component: `.agents/**` and `.opencode/**` are agent skill documents only.

## Feature rows (inspected only)

| Feature | App / screen | Source | API | Tables | Consumers | Implementation class | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Customer place order (COD) | mobile customer, cart/checkout | `client/mobile/src/features/cart/CartView.tsx`, `client/mobile/src/services/api/GatewayClient.ts` | `POST /orders` | `checkout.orders`, `checkout.order_items`, `checkout.payments`, `checkout.idempotency_keys` | portal seller orders; delivery dispatch | `REAL_AND_PERSISTED` | `VERIFIED_STATIC` — integration test `TestPlaceOrderCODHappyPathTransaction` asserts the rows in one transaction |
| Place-order idempotency | same | gateway `internal/checkout/service.go` | `POST /orders` (`idempotencyKey`) | `checkout.idempotency_keys` | — | `REAL_AND_PERSISTED` | `TestPlaceOrderIdempotencyReplay` (static) |
| Record payment against an order | customer order details | `client/mobile/src/services/paymentLinks.ts` | `POST /orders/{id}/payments` | `checkout.payments`, `checkout.orders.payment_status` | dispatch gate, seller packing gate | was `PARTIALLY_IMPLEMENTED` (duplicate rows on retry) → now `REAL_AND_PERSISTED`, needs runtime proof | `handler.go` `payOrder`; DEF-001 |
| UPI payment rail (Razorpay) | customer payment screens | `client/mobile/src/features/cart/payment/*` | `POST /payments/razorpay/order`, `GET /orders/{id}/payment-status`, `POST /webhooks/razorpay/payments` | `checkout.payments` (`razorpay_order_id`, `razorpay_payment_id`) | seller packing gate, `autoDispatch` | `PARTIALLY_IMPLEMENTED` | `handler.go` webhook is HMAC-verified and idempotent per webhook; live signature/capture path unproven here |
| Payment status poll | `PaymentStatusScreen.tsx` | `usePaymentPolling.ts` | `GET /orders/{id}/payment-status` | `checkout.payments` | dispatch release on capture | `REAL_AND_PERSISTED` | `Repo.PaymentStatusForOrder` |
| Payable/receipts list | customer account | — | `GET /payments` | `checkout.payments` | — | `REAL_AND_PERSISTED` | `Repo.PaymentsByUser` |
| Seller accept/reject | portal seller orders | — | seller order decision handlers | `checkout.orders` (status), `checkout.payments` (REFUNDED on reject) | customer order status, notifications | `REAL_AND_PERSISTED` | `handler.go` comment + `rejectSellerOrder` |
| Seller pack → dispatch | portal seller orders | `app.(client).tsx` order screens | status update | `checkout.orders` | `autoDispatch` → delivery | `REAL_AND_PERSISTED` | `handler.go` `autoDispatch` call sites |
| Auto-dispatch to a rider | gateway background | — | internal (not HTTP) | `delivery.*` jobs | rider app offer screen | `PARTIALLY_IMPLEMENTED` | best-effort, background; skipped when delivery context lacks store ids/coords or payment is not `PAID` |
| Rider offer notification | rider app | `client/mobile/src/features/delivery-partner/*` | — | notifications outbox | FCM push | `PARTIALLY_IMPLEMENTED` | `notifyRider` returns early when `rider.UserID == ""` (see RISK-1) |
| Rider offer accept/reject | `AcceptRejectScreen.tsx` | `data/delivery/offers.ts` (preview only) | delivery offer endpoints | `delivery.*` | customer tracking | `UNKNOWN` | not traced to the end in this session |
| Pickup verification / OTP handover | `PickupOtpSheet.tsx`, `OtpVerifyScreen.tsx` | Maestro rules 04/05 | delivery handover endpoints | `delivery.*` | customer order completion | `UNKNOWN` | harness exists (`internal/delivery/handover_test.go`) but the mobile call chain was not traced here |
| Seller onboarding (public intake) | landing `sell-with-us` | `client/web/landingpage/src/components/sell-with-us/seller-registration.tsx`, `lib/seller-registration.ts` | `POST /public/sellers` | sellers tables | portal seller login | `REAL_AND_PERSISTED` | E2E spec `seller-application-envelope.spec.ts` (201 then 409); DEF-003 on where it runs |
| Seller auth (portal) | portal login | — | portal auth endpoints | portal users/devices | seller console | `REAL_AND_PERSISTED` | `internal/portal/*` tests exist (static) |
| SDUI home layout | customer home | `src/components/sdui/*`, `src/services/api/sduiLayout*.ts` | `GET /sdui/...` | sdui tables | customer home, mart, pharma, food rails | `REAL_AND_PERSISTED` | `internal/sdui/db_integration_test.go` (static) |
| Search (food/mart/pharma) | search screens | `src/features/search/*` | search endpoints | catalog tables | — | `REAL_AND_PERSISTED` | `internal/search/handler_test.go` (static) |
| Cart stock reservation | cart | `src/features/cart/utils.ts` | stock endpoints | `inventory.stock`, `cartstock` tables | order placement | `PARTIALLY_IMPLEMENTED` | `internal/cartstock/{repo,window}_test.go` (static); concurrency unproven |
| Rewards and referrals | `FaazioRewardsScreen.tsx`, `ReferralScreen.tsx` | `rewardsLogic.ts` | rewards endpoints | rewards tables | order coins redemption | `PARTIALLY_IMPLEMENTED` | `internal/rewards/repo_test.go`; coins validated in `payOrder` |
| Blood donor | `pharma/blood-donor/*` | `useBloodRequests.ts` | blood endpoints | blood tables | notifications | `PARTIALLY_IMPLEMENTED` | `internal/blood/{manage,repo,sweeper,alert_recipients}_test.go` |
| Pharmacy prescription | `pharma/prescription/*` | — | prescription endpoints | pharma tables | seller fulfilment | `PARTIALLY_IMPLEMENTED` | `internal/pharma/handler.go` `Create`; payment rail gated on config (503) |
| Admin console actions | portal `app/admin/**` | e.g. `content/page.client.tsx` | admin endpoints | admin tables | seller/customer visible state | `UNKNOWN` per page | previous audit claimed toast-only on several; **not re-verified in this session** |
| Live location / route tracking | rider `RouteScreen.tsx` | `useLiveLocation.ts`, `routeGeometry.ts` | location endpoints | delivery route tables | customer map | `UNKNOWN` | not traced here |

## Not inspected in this session

The mobile screens under `client/mobile/src/features/**` (≈200 files), the portal route pages
under `client/web/platform/app/**` (≈100 `page.client.tsx`), and the gateway contexts not named
above were **listed but not read**. They stay `UNKNOWN` until someone reads them.
