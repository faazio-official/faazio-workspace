---
id: platform.auth-rbac
title: Authentication and capability-based authorization
domain: platform
tier: spine
status: VERIFIED
evidence: VERIFIED_RUNTIME
roles: [all_authenticated_roles]
entities: [server/gateway/internal/platform/auth/capabilities.json, client/web/platform/src/lib/auth/capabilities.generated.ts, shared/generated/gateway-contracts.ts]
statuses_events: [capability deny, token_stale]
contracts:
  - server/gateway/internal/platform/auth/capabilities.json
  - client/web/platform/src/lib/auth/capabilities.generated.ts
source_globs:
  - server/gateway/internal/platform/auth/*.go
tests:
  - server/gateway/internal/platform/auth/auth_test.go
  - server/gateway/internal/platform/auth/grantstate_test.go
  - client/web/platform/src/lib/auth/capabilities.generated.test.ts
  - server/gateway/internal/hierarchy/rules_test.go
  - e2e/scripts/verify-subadmin.sh
  - client/web/platform/src/lib/api/sync.sellerOrder.test.ts
adrs: []
last_reviewed: 2026-12-23
---

# Authentication and capability-based authorization

## Purpose & Scope

Verify caller identity (Firebase token) and enforce capability/permission checks across gateway
routes and generated portal typings. Out of scope: domain-specific business authorization rules
(owned by each flow).

## Preconditions & Permissions (RBAC / Auth / Scoping)

- Protected routes use `auth.Require` (and owner-scoped wrappers such as
  `auth.RequireSellerOwner`).
- Capability definitions live in `server/gateway/internal/platform/auth/capabilities.json`;
  the web portal consumes the generated `capabilities.generated.ts` — never hand-edit generated code.

## Intended Contract

- **Given** a request with a valid token, **When** the handler checks a capability,
  **Then** access is granted only if the caller holds the required grant for the target scope.
- **Invariant:** denied requests fail with 401/403 and no domain mutation.
- **Invariant:** `make gen-types` regenerates portal capabilities and fails on drift.
- **Invariant:** revoked/stale grants (grant state) are re-evaluated, not trusted indefinitely.
- **Decision (2026-12-23):** `DISTRICT_SUB_ADMIN` stays zero-baseline in `capabilities.json`; access
  is granted only by an explicit parent grant. A child's effective `active` is own AND parent and
  its `grant_version` is `greatest(child, parent)` (`internal/portal/grantstate.go`), so parent
  suspension/shrink cascades immediately. Delegated verticals cannot exceed the parent
  (`internal/hierarchy/repo.go` `delegatedVerticalAllowed`, tested by
  `TestDelegatedVerticalAllowedRejectsElevation`). The portal `NoAccess` view names the exact
  missing capability key and who can grant it.

## Canonical State Transitions & Machine Contracts

| From | Event / Action | To | Trigger Role | Guard | Side Effect |
|---|---|---|---|---|---|
| anonymous | valid token presented | authenticated | caller | token verification | request proceeds |
| authenticated | capability check | allowed | caller | capability + scope | handler runs |
| authenticated | capability check | denied | caller | missing grant | 403, no mutation |
| granted | grant revoked | stale/denied | admin/system | grant state | next request denied |

Contracts: `server/gateway/internal/platform/auth/capabilities.json`,
`client/web/platform/src/lib/auth/capabilities.generated.ts`,
`shared/generated/gateway-contracts.ts`.

## Cross-Role Handoff Table

| Step | Role | Action / Interface | Writes / Emits | Next Role Reads | Gate / Notification | Code vs Contract |
|---|---|---|---|---|---|---|
| 1 | client (mobile/portal) | attach auth token | request header | gateway | token verify | MATCH |
| 2 | gateway | `auth.Require` + capability check | request context | all handlers | RBAC | MATCH |
| 3 | build pipeline | `make gen-types` | `capabilities.generated.ts` | web portal | drift check | MATCH |

## Actual Code Today vs. Contract (Gaps Only)

No gap confirmed in static review. Runtime tests executed 2026-12-23 with Go 1.24.6 (exit `0`).

## Verification & Linked Tests

- `server/gateway/internal/platform/auth/auth_test.go`
- `server/gateway/internal/platform/auth/grantstate_test.go`
- `client/web/platform/src/lib/auth/capabilities.generated.test.ts`
- Verify: `cd server/gateway && go test -count=1 ./internal/platform/auth/`
- Executed 2026-12-23 with cached Go 1.24.6: both packages exited 0.
- `LOCAL_E2E_MODE=true bash e2e/scripts/verify-subadmin.sh` — exit 0 (scoped sub-admin 200 on
  orders/analytics, 403 on super-admin route; zero-baseline 403), 2026-12-23.
- Visual (2026-12-23, local portal in Chromium): zero-baseline sub-admin sees "No access to
  Dashboard" naming `analytics.read`; scoped sub-admin sees the district Orders monitor.

## Open Questions & Decisions

- Token refresh/revocation propagation window across gateway instances.
