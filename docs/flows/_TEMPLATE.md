---
id: <domain>.<flow-slug>
title: <Short human title>
domain: <domain>
tier: spine | leaf
status: DRAFT | MISMATCH_FOUND | PARTIAL | VERIFIED
evidence: INFERRED | VERIFIED_STATIC | VERIFIED_RUNTIME | UNKNOWN
roles: [<role-1>, <role-2>]
entities: [<schema.table_or_entity_or_topic>]
statuses_events: [<EXACT_STATUS_OR_EVENT_LITERAL>]
contracts: [<repo-relative path to OpenAPI/Proto/Schema/SQL migration/type file>]
source_globs: [<repo-relative glob matching implementing files>]
tests: [] # ONLY real existing test paths; leave empty if uncovered (MISSING_TEST in TRACEABILITY)
adrs: [] # e.g. [ADR-0001]
last_reviewed: YYYY-MM-DD
---

<!-- Keep this file thin (~80-150 lines). Link contracts and tests; never copy schemas or SQL columns. -->

# <Short human title>

## Purpose & Scope

2-3 lines on the business outcome. State explicitly what is **out of scope**.

## Preconditions & Permissions (RBAC / Auth / Scoping)

Who can initiate, tenant/region/seller scoping rules, forbidden callers.

## Intended Contract

Business rules and `Given / When / Then` acceptance criteria. State invariants (atomicity,
idempotency, locking, currency/units, immutability, forbidden states, rollback behavior).
No volatile `file:line` references here.

- **Given** ... **When** ... **Then** ...

## Canonical State Transitions & Machine Contracts

| From | Event / Action | To | Trigger Role | Guard | Side Effect |
|---|---|---|---|---|---|
| <STATE> | <event> | <STATE> | <role> | <guard> | <effect> |

Link the schemas/constraints that enforce these: <contract paths>.

## Cross-Role Handoff Table

| Step | Role | Action / Interface | Writes / Emits | Next Role Reads | Gate / Notification | Code vs Contract |
|---|---|---|---|---|---|---|
| 1 | <role> | <route / event> | <table / event literal> | <role> | <gate / notification> | MATCH |

Last column values: `MATCH | MISMATCH_FOUND | PARTIAL | MISSING`.

## Actual Code Today vs. Contract (Gaps Only)

Leave empty when `VERIFIED`. For `MISMATCH_FOUND`, put writer side vs. reader side evidence with
`path:line` here — never rewrite the Intended Contract to match buggy code. Remove once resolved
through a `changes/<slug>/delta.md`.

## Verification & Linked Tests

Exact test files and verify command from `TRACEABILITY.md`, or `MISSING_TEST`.
Tests that were authored but not executed in this environment must say so.

## Open Questions & Decisions

Unresolved product rules and links to `docs/decisions/ADR-NNNN.md`.
