---
slug: close-e2e-findings
type: bugfix
status: ARCHIVED
affected_flows: [platform.auth-rbac, delivery.fulfillment-lifecycle]
adrs_needed: []
---

# Spec Delta: close-e2e-findings

- **Date:** 2026-12-23
- **Author:** ML AI Code agent
- **Layers affected:** gateway (`internal/portal`, `internal/hierarchy`), portal (`lib/auth`, `AdminShell`, `nav`), local E2E seed/scripts, recording docs

## Intent & Why

Close the E2E/admin findings from the local place-to-accept and role-suite runs without
inventing roles, mocks or fake states: `DISTRICT_SUB_ADMIN` gains access only through explicit
parent grants (zero baseline stays), parent suspension/shrink cascades to delegated children, and
delegated verticals cannot be elevated past the parent. Roles absent from the schema are recorded
as `NOT_IN_SCHEMA`.

## Contract Changes

### ADDED

- `DISTRICT_SUB_ADMIN` zero-baseline role stays; access only via explicit parent grant.
- Delegated vertical no-elevation rule (child vertical subset of parent/actor).
- Parent grant suspension/shrink cascades to child (`active` = own AND parent, version = greatest).
- `NoAccess` names the exact missing capability key and who can grant it.
- Local-only `e2e/scripts/verify-subadmin.sh` guardrail check.

### MODIFIED

- `GrantSnapshot` joins parent login (`server/gateway/internal/portal/grantstate.go`).
- Hierarchy update/delete invalidates delegated children (`server/gateway/internal/hierarchy/repo.go`).

### REMOVED

- None.

### RENAMED

- None.

## Cross-Role Impact Matrix

| Affected Flow | Role | Impacted? | Notes |
|---|---|---|---|
| platform.auth-rbac | `SUPER_ADMIN` | yes | grants/updates cascade; no-elevation check |
| platform.auth-rbac | `DISTRICT_ADMIN` | yes | child sub-admin grants inherit parent state |
| platform.auth-rbac | `DISTRICT_SUB_ADMIN` | yes | zero baseline; scoped grant yields 200, else 403 |
| platform.auth-rbac | `CASH_HEAD` | no (checked) | `NOT_IN_SCHEMA` — COD deposit method, not a role |

## Machine-Contract & Test Plan

- Contract/schema/type/migration changes: none (`capabilities.generated.ts` untouched)
- Tests to add or update before sync:

| Test | Action | File |
|---|---|---|
| `TestDelegatedVerticalAllowedRejectsElevation` | ADD | `server/gateway/internal/hierarchy/rules_test.go` |
| sub-admin API guardrail (200/200/403 vs 403/403) | ADD | `e2e/scripts/verify-subadmin.sh` |

## Verification (this run)

- `BUG-E2E-16` (web audio): `e2e/scripts/record-web-suites.mjs` + `e2e/scripts/mux-audio.sh` mux
  PipeWire monitor audio into every suite video; 9/9 suites recorded with `audio=true` (AAC stream
  confirmed, mean −16.6 dB). Phone recordings stay silent (Android 9 OS limit).
- `BUG-E2E-14`: `e2e/scripts/reset-and-boot.sh` restores and asserts `adb reverse` mappings and
  probes the lazy sub-app bundle URL host-side (Android 9 lacks curl/wget/nc); bundle URL 200.
- `PRICE-001`: `OrderRecord.priceBreakdown` mapped from server fee fields and rendered on the seller
  order card; `src/lib/api/sync.sellerOrder.test.ts` passes.

## Open

- Phone (Android 9) in-app recordings stay silent (OS limit); web suites have audio.

## Sync Checklist

- [x] Code updated
- [x] Contracts regenerated/verified (none changed)
- [x] Linked tests pass (exit 0)
- [x] Canonical flow updated & status set (`docs/flows/platform/auth-rbac.md`)
- [x] INDEX.md & TRACEABILITY.md updated
- [x] Delta moved to archive/
