---
id: sellers.public-application
title: Public seller application and admin approval
domain: sellers
tier: spine
status: VERIFIED
evidence: VERIFIED_RUNTIME
roles: [applicant, admin]
entities: [sellers.sellers, admins.approval_requests]
statuses_events: [PENDING_VERIFICATION, ACTIVE, rate_limited]
contracts:
  - server/gateway/internal/sellers/handler.go
  - shared/generated/gateway-contracts.ts
source_globs:
  - server/gateway/internal/sellers/*.go
tests:
  - server/gateway/internal/sellers/public_flow_integration_test.go
  - server/gateway/internal/sellers/onboarding_test.go
  - server/gateway/internal/sellers/phone_claim_test.go
  - e2e/tests/sell-with-us-form.spec.ts
adrs: []
last_reviewed: 2026-12-23
---

# Public seller application and admin approval

## Purpose & Scope

An unauthenticated prospect applies to join as a seller; the application is rate-limited, stored,
and reviewed by admins through KYC/verification until the seller becomes active. Out of scope:
seller catalog management and payouts.

## Preconditions & Permissions (RBAC / Auth / Scoping)

- `POST /public/sellers` is public and rate-limited per connection/day (`429 rate_limited`).
- Admin review routes (`/sellers/{id}/verify-kyc`, `/reject`, `/status`, etc.) require admin
  capability; seller self routes require `auth.Require` and seller ownership.

## Intended Contract

- **Given** a valid public application form, **When** submitted to `POST /public/sellers`,
  **Then** a seller record is created in a pending state and appears to admins for review.
- **Invariant:** repeated submissions from one connection beyond the limit return
  `429 rate_limited` without creating duplicate sellers.
- **Invariant:** phone claim prevents two accounts claiming the same seller phone identity.
- **Handoff:** approved seller transitions to active and can sign in; rejected applications stay
  with reason and require resubmission.

## Canonical State Transitions & Machine Contracts

| From | Event / Action | To | Trigger Role | Guard | Side Effect |
|---|---|---|---|---|---|
| none | `POST /public/sellers` | pending application | applicant | rate limit | seller row + approval request |
| pending | admin verify KYC/docs | `PENDING_VERIFICATION` progress | admin | capability | docs verified |
| pending | admin approve/status | `ACTIVE` | admin | required docs | seller can access portal |
| pending | admin reject | rejected | admin | capability | reason recorded |

Contracts: `server/gateway/internal/sellers/handler.go`,
`shared/generated/gateway-contracts.ts`.

## Cross-Role Handoff Table

| Step | Role | Action / Interface | Writes / Emits | Next Role Reads | Gate / Notification | Code vs Contract |
|---|---|---|---|---|---|---|
| 1 | applicant | public apply form / `POST /public/sellers` | `sellers.sellers` | admin | rate limit | MATCH |
| 2 | admin | review, KYC verify, approve/reject | seller status, `admins.approval_requests` | applicant | capability check | MATCH |
| 3 | applicant | login with claimed phone | seller session | seller portal | phone claim guard | MATCH |

## Actual Code Today vs. Contract (Gaps Only)

- **MISMATCH (district_code not stamped on approved store, found live 2026-12-23):** the vendor
  store INSERT writes `state_code` but omits `district_code`
  (`server/gateway/internal/sellers/repo.go:1700-1718`), and the ACTIVE cascade only flips
  `approval_status`/`is_live` (`server/gateway/internal/sellers/repo.go:1880-1885`). Readers that
  filter stores by district — `directory.Repo.ByAppPage` (`$6` district filter,
  `server/gateway/internal/directory/repo.go:92-97`) — therefore never return a freshly approved
  store. Intended contract: an approved store carries the application's `district_code` and is
  visible in that district's store list.

## Verification & Linked Tests

- `server/gateway/internal/sellers/public_flow_integration_test.go`
- `server/gateway/internal/sellers/onboarding_test.go`
- `server/gateway/internal/sellers/phone_claim_test.go`
- `e2e/tests/sell-with-us-form.spec.ts`
- Verify: `cd server/gateway && go test -count=1 ./internal/sellers/`
- Executed 2026-12-23 against a seeded local Postgres (263 migrations + seed) and Valkey with Go 1.24.6: exit `0` (71 tests passed); the linked Playwright e2e spec was not run locally.

## Open Questions & Decisions

- Whether all rejection paths notify the applicant in-app vs email.
