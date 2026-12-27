---
slug: <short-slug>
type: feature | bugfix | refactor | rule-change
status: PROPOSED | IN_PROGRESS | READY_TO_SYNC | ARCHIVED
affected_flows: [<domain>.<flow-id>]
adrs_needed: []
---

# Spec Delta: <slug>

- **Date:** YYYY-MM-DD
- **Author:** <name / agent>
- **Layers affected:** <DB schema | gateway handler | contracts | mobile | portal | landing>

## Intent & Why

One paragraph: what business/user outcome changes and why.

## Contract Changes

### ADDED
- <rule / permission / entity / status / event / API / schema / notification / edge case>

### MODIFIED
- <changed contract item>

### REMOVED
- <removed contract item>

### RENAMED
- <renamed flow, route, key or test>

## Cross-Role Impact Matrix

| Affected Flow | Role | Impacted? | Notes |
|---|---|---|---|
| <domain>.<flow-id> | <role> | yes / no (checked) | <effect> |

Discovered via `INDEX.md` shared entities/statuses and
`node scripts/check-flows.mjs --impact <changed paths>`.

## Machine-Contract & Test Plan

- Contract/schema/type/migration changes: <paths or "none">
- Tests to add or update before sync:

| Test | Action | File |
|---|---|---|
| <test name> | ADD / MODIFY / REMOVE | <path> |

## Sync Checklist

- [ ] Code updated
- [ ] Contracts regenerated/verified
- [ ] Linked tests pass (exit 0)
- [ ] Canonical flow updated & status set
- [ ] INDEX.md & TRACEABILITY.md updated
- [ ] Delta moved to archive/
