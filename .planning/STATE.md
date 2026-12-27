# Active State

> Keep under ~35 lines. Work top-down: 1 `[ ]` row per fresh OpenCode session (`/new` -> `/next-slice`). Archive completed `[x]` batches once merged.

## Queue
| ID | Slice (Vertical Scope + Layers) | Verify Command | Status |
|---|---|---|---|
| T1 | <single user-visible fix or flow> | `<exact command that exits 0>` | [ ] |

## Handoff (Max 4 Bullets — Replace, Don't Append)
- **Last verified commit:** `fcff2c74` (`not re-run in this setup`)
- **Blocked / Waiting on human:** None
- **Ruled out / Do not retry:** None
- **Env rule:** Run all local runtime/DB/E2E checks via `scripts/verify-local.sh` (never hosted/prod URLs or DSNs).
