---
description: Draft a behavior-change spec delta under docs/flows/changes/<slug>/delta.md
agent: plan
---

You are drafting a Spec Delta before any code is edited. Read `docs/flows/README.md`,
`docs/flows/INDEX.md`, the affected flow spec at `docs/flows/<domain>/<flow-id>.md`, and any
relevant ADR in `docs/decisions/`. Do not edit application code.

Input: `<slug>`. First run `node scripts/check-flows.mjs --impact <planned changed paths>` (or
`/flow-impact`) so the delta lists every cross-role affected flow.

Write `docs/flows/changes/<slug>/delta.md` using the exact structure of
`docs/flows/changes/_DELTA_TEMPLATE.md` (YAML frontmatter: `slug`, `type`, `status`,
`affected_flows`, `adrs_needed`; then Intent & Why, Contract Changes with
ADDED / MODIFIED / REMOVED / RENAMED, Cross-Role Impact Matrix, Machine-Contract & Test Plan,
Sync Checklist).

Stop after writing the delta and ask the user to confirm before editing code.
