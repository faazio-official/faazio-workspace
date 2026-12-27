---
description: Decompose the current goal into atomic vertical slices in .planning/STATE.md (read-only planning)
---

Plan only. Do not edit app code, tests, config or dependencies in this command.

1. Read `AGENTS.md` and the relevant nested `AGENTS.md`; check `git branch --show-current` and
   `git status --short` (report, do not clean).
2. Read `.planning/STATE.md`. Keep it ≤35 lines; archive completed `[x]` batches instead of
   letting the table grow.
3. Break the goal into atomic **vertical slices**: each one independently shippable, one concern
   end-to-end, small enough for a single fresh session, and with an exact verify command that
   exits `0` when done (e.g. `scripts/verify-local.sh go test ./...` or `scripts/verify-local.sh
   make verify-mobile`). No slice may list "typecheck only" as its verify command.
4. Resolve order and dependencies between slices; the first row is the only one marked ready.
5. Write the queue table into `.planning/STATE.md` using the exact columns:
   `| ID | Slice (Vertical Scope + Layers) | Verify Command | Status |` with `[ ]` status.
6. Replace (do not append to) the 4-bullet Handoff with: last verified commit (`git rev-parse
   --short HEAD`), blocked/waiting-on-human, ruled-out/do-not-retry, env rule.
7. Output the updated table and the first slice to run with `/next-slice`. Ask the user to
   confirm the plan before any execution.
