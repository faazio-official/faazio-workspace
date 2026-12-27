---
id: platform.pricing-control-plane
title: Unified pricing, tax, weather, festival, contract and offer control plane
domain: platform
tier: leaf
status: VERIFIED
evidence: VERIFIED_STATIC
roles: [super_admin, seller]
entities: [tax.platform_settings, tax.tax_rule_versions, tax.gst_rate_categories, tax.category_gst_rates, tax.order_pricing_settings, tax.delivery_fee_settings, ops.weather_overrides, ops.weather_api_usage, ops.festival_calendar, sellers.contract_tiers, sellers.contract_assignments, promo.coupons, promo.offer_policy]
statuses_events: [DRAFT, PUBLISHED, PENDING_REVIEW, ACTIVE, REJECTED, KILLED, SAFETY_PAUSE, MANUAL_OVERRIDE, AUTO_RULE, OFF]
contracts: [server/supabase/migrations/0267_pricing_control_plane.sql, server/supabase/migrations/0268_store_offer_scope.sql, server/gateway/internal/pricing/simulate.go, server/gateway/internal/tax/ruleversions_handler.go, server/gateway/internal/weather/overrides_handler.go, server/gateway/internal/sellers/contract_admin.go, server/gateway/internal/promo/governance.go]
source_globs: [server/gateway/internal/pricing/**, server/gateway/internal/tax/**, server/gateway/internal/weather/**, server/gateway/internal/festival/**, server/gateway/internal/sellers/contract_admin.go, server/gateway/internal/promo/governance.go, client/web/platform/app/admin/super/gst-rates/**, client/web/platform/app/admin/super/pricing/**, client/web/platform/app/admin/super/weather/**, client/web/platform/app/admin/super/festival/**, client/web/platform/app/admin/super/contract-tiers/**, client/web/platform/app/seller/offers/**, client/web/platform/src/components/admin/PricingSimulator.tsx, client/web/platform/src/components/admin/TaxSettingsPanel.tsx, client/web/platform/src/components/admin/TaxRuleLedger.tsx, client/web/platform/src/components/admin/FestivalCalendarPanel.tsx, client/web/platform/src/components/admin/StoreOffersGovernance.tsx, client/web/platform/src/lib/api/pricingControl.ts]
tests: [server/gateway/internal/pricing/pricing_test.go, server/gateway/internal/tax/orderpricing_test.go, server/gateway/internal/weather/checker_test.go, server/gateway/internal/festival/handler_test.go, server/gateway/internal/sellers/handler_test.go, server/gateway/internal/promo/repo_test.go, server/gateway/internal/server/router_test.go]
adrs: []
last_reviewed: 2026-12-24
---

# Unified pricing control plane

## Purpose & Scope

One money-math engine (`internal/pricing`) backs every preview and control screen. Super Admins
manage GST slabs, platform tax defaults, versioned tax rules, order pricing, weather surge
overrides, festival envelopes, contract tiers/assignments and store-offer governance; sellers see
their offer's approval status, funding split and budget cap. Checkout and legacy
`/tax/order-pricing` / `/tax/bill-preview` behaviour is unchanged (out of scope).

## Preconditions & Permissions (RBAC / Auth / Scoping)

Super Admin routes are `SUPER_ADMIN` only (role guard on the gateway). Legal tax rates and global
caps require CA confirmation before publish; published rule versions are immutable. Sellers read
only their own store offers.

## Intended Contract

- **Given** a draft order-pricing card **When** an admin opens the preview **Then** the four-chunk
  bill comes from `POST /admin/tax/simulate`, never local React math.
- **Given** a draft tax rule **When** the admin publishes it **Then** a reason is required and a
  published version cannot be edited.
- **Given** a weather override with mode `MANUAL_OVERRIDE` or `SAFETY_PAUSE` **When** saved
  **Then** `expiresAt` is required and an active `SAFETY_PAUSE` shows a banner.
- **Given** a store offer in `PENDING_REVIEW` **When** an admin approves, rejects or kills it
  **Then** checkout stops applying killed/rejected offers and the seller sees the new status.
- **Given** a contract assignment with `expiresAt` **When** the time passes **Then** the seller
  reverts to the base tier automatically.
- **Given** `GET /public/sellers/contract-tiers` **When** called publicly **Then** internal
  columns (`notes`, `actorId`, `reason`) are not exposed.

## Canonical State Transitions & Machine Contracts

| From | Event | To | Trigger Role | Guard | Side Effect |
|---|---|---|---|---|---|
| DRAFT | publish | PUBLISHED | super_admin | caConfirmed, reason | immutable snapshot |
| PENDING_REVIEW | approve | ACTIVE | super_admin | sellerShareBps 0..10000 | offer live |
| PENDING_REVIEW | reject | REJECTED | super_admin | — | offer blocked |
| ACTIVE | kill | KILLED | super_admin | reason | offer blocked |
| MANUAL_OVERRIDE | expire/revert | OFF | super_admin / time | expiresAt | auto weather resumes |

## Actual Code Today vs. Contract (Gaps Only)

- Contract is implemented as described above; the public contract-tier endpoint keeps internal
  columns out of its payload (`TestPublicContractTierPayloadHasNoInternalFields`).
- Legacy `tax.platform_settings`, `/tax/order-pricing`, `/tax/bill-preview` and the
  `rainSurgePaisa` behaviour remain the fallback when no DB override or rule version applies.
- Store offers use the `STORE` scope (`0268_store_offer_scope.sql` adds it to `campaign_scope`)
  and leave `state_code` empty; the seller-offers delete path returns `204` with no body.
- The portal surfaces the five single-action flows in
  `docs/flows/super-admin/{finance/manage-tax-rule-ledger,growth/manage-festival-calendar,sellers/govern-store-offers,sellers/manage-contract-tiers,delivery/control-weather-overrides}.feature`.

## Verification & Linked Tests

- `cd server/gateway && go test -count=1 ./internal/pricing ./internal/tax ./internal/weather
  ./internal/festival ./internal/sellers ./internal/promo` — exits 0 (2026-12-24).
- `go build ./...` and `go vet ./...` exit 0; `npx tsc --noEmit` in `client/web/platform` exits 0.
- `node scripts/check-flows.mjs` exits 0; `e2e/tests/pricing-control-plane.spec.ts` runs the
  route-guard and public-payload contract against a live gateway when `E2E_GATEWAY_URL` is set.

## Open Questions & Decisions

- None blocking. The payment-gateway fee share and offline fallback for the weather checker stay
  on their existing behaviour.

## Cross-Role Handoff Table

| Step | Role | Action / Interface | Writes / Emits | Next Role Reads | Gate / Notification | Code vs Contract |
|---|---|---|---|---|---|---|
| 1 | super_admin | save tier/override/rule | DB rows in control-plane tables | checkout | role + CA guard | MATCH |
| 2 | seller | view offers | `GET /seller/store-offers` | seller | own store scope | MATCH |
| 3 | system | checkout/evaluate | `internal/pricing` | customer bill | rule versions + overrides | MATCH |

