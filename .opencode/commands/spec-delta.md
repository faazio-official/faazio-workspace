---
description: Draft a behavior-change spec delta under docs/flows/changes/<slug>/
agent: plan
---

You are drafting a Spec Delta before any code is edited. Read `docs/flows/README.md`,
the affected flow spec in `docs/flows/`, and any relevant ADR in `docs/decisions/`.
Do not edit application code.

Write `docs/flows/changes/<slug>/delta.md` using this template:

# Spec Delta: <slug>

- **Date:** YYYY-MM-DD
- **Author:** <name / agent>
- **Affected flow:** `docs/flows/<flow-id>.md`
- **Layers affected:** <DB schema | gateway handler | contracts | mobile | portal | landing>
- **ADR needed:** yes/no — if yes, link `docs/decisions/ADR-NNNN.md`

## Intent

One paragraph: what behavior changes and why.

## Delta

### ADDED
- <new behavior / scenario / test>

### MODIFIED
- <changed behavior / scenario / test>

### REMOVED
- <removed behavior / scenario / test>

### RENAMED
- <renamed flow, route, key or test>

## Acceptance Test Updates

| Test | Action | File |
|---|---|---|
| <test name> | ADD / MODIFY / REMOVE | <path> |

Stop after writing the delta and ask the user to confirm before editing code.
