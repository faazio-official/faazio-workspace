# Testability matrix

Which seam each kind of behaviour can be tested at, and what blocks it today.

| Seam | Test level | Harness in tree | Blocked by |
| --- | --- | --- | --- |
| Gateway handler + service + Postgres (order placement, payments, stock, idempotency) | Go integration | `internal/platform/testenv.Pool(t)` / `Cache(t)` + `authtest.Middleware()` + `httptest` router (`newCheckoutRouter` in `internal/checkout/place_order_integration_test.go`) | Needs `TEST_DATABASE_URL` (and `TEST_VALKEY_URL`); skips loudly when unset |
| Gateway pure logic (pricing, taxmath, geo hexgrid, locale, imgconv) | Go unit | package `_test.go` files already exist | none |
| Schema and data invariants | Go diagnostic | `cmd/dbcheck` via `make verify-db` | Needs a migrated, **unseeded** database |
| Races and duplicate rows | Go integration + `-race` | `make test-backend-race` (added this session) | Same DB/Valkey services as `verify.yml` |
| Landing page routes and forms | Vitest (jsdom) | `client/web/landingpage/src/test/*`, `vitest.config.ts` | none |
| Landing page in a real browser | Playwright | `e2e/tests/sell-with-us-form.spec.ts` (webServer starts the landing dev server) | Bun install |
| Seller application envelope against a real gateway | Playwright `request` | `e2e/tests/seller-application-envelope.spec.ts` (the throwaway stack in `docker-compose.test.yml`, started by `scripts/verify-e2e.sh`) | docker (present in CI); `vars.E2E_GATEWAY_URL` may name **staging** instead (DEF-003) |
| Portal pages | Vitest + `next build` | `client/web/platform` (`npm test`), build in `verify.yml` | Build needs `NEXT_PUBLIC_GATEWAY_URL` |
| Mobile stores, components, libs | Jest | `client/mobile` `npm test` (34 test files listed) | none |
| Mobile UI flows (customer, seller) | Maestro | None exist; only `.maestro/rider/` flows exist | No emulator in CI, no workflow calls Maestro (DEF-007) |
| Cross-application workflow (customer → seller → rider) | Go integration across handlers | Nothing exists yet | Requires a single test that registers both the checkout and delivery routers (roadmap Phase 6) |
| Razorpay signature and webhook | Contract simulation + sandbox | No test for a bad signature or a replayed webhook | Razorpay test key (external config) |
| FCM / APNs delivery | Contract simulation | None | Credentials; push cannot be asserted in a simulator without a double |
| Maps / Routes API | Contract simulation | `internal/platform/geo`, `internal/geo/routes_test.go` (static) | Real sandbox key for a live call |
| Cloudflare R2 / Valkey / MongoDB | Contract simulation | `internal/platform/r2`, `cache` tests exist | Sandbox credentials for live mode |

Rule: a hermetic double proves the application's own behaviour; it never proves the provider
contract. Label it "simulated" in the test name or the doc comment.
