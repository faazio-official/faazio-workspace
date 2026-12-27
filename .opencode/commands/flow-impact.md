---
description: Map changed paths to affected flow specs and cross-role blast radius before editing
agent: plan
---

You are mapping a planned or in-progress change to the flow specs it touches. Read-only; do not
edit code.

Input: changed/planned repo paths (or `--git-diff` to use the current working tree).

1. Run `node scripts/check-flows.mjs --impact <paths>` (or `--git-diff`).
2. If the command reports no matches, check `docs/flows/INDEX.md` for shared entities, status and
   event literals the change touches, and grep the literals across `server/gateway`,
   `client/mobile`, `client/web`, `data/`, and migrations.
3. For each matched flow, read its spec and identify:
   - Contract rules / permissions / state transitions affected.
   - Writer-side vs reader-side impact for shared statuses/events/notifications.
   - Other flows listed in `INDEX.md` sharing the same entities or literals (cross-role blast radius).
   - Linked tests that must be updated (never weakened) and the verify command.
4. Output:
   - Affected flow specs and file paths.
   - Cross-role impact matrix: Flow | Role | Impacted? | Required contract/test update.
   - Whether a new spec is needed (untouched leaf flow: deep-trace it first) and whether a
     `docs/flows/changes/<slug>/delta.md` is required (behavior change: yes; tiny fix: no).
   - Suggested next steps: `/spec-delta <slug>`, then implement, then `/spec-sync <slug>`.
