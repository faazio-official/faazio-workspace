---
description: Execute exactly one [ ] slice from .planning/STATE.md and verify it with its listed command
---

Execute exactly one slice. Work top-down and stop when it is verified or truly blocked.

1. Read `.planning/STATE.md` and pick the first `[ ]` row; if none, say so and stop.
2. Read `AGENTS.md`, the nested `AGENTS.md` for every directory the slice touches, and any skill
   the slice needs. Check `git branch --show-current` and `git status --short`; never touch
   unrelated uncommitted work.
3. Before changing code, run the slice's existing relevant tests once as a baseline if they run
   quickly; note pre-existing failures separately.
4. Implement only the scope of that slice. Do not pull later slices in; if the slice turns out too
   large, stop and ask to split it with `/plan-slices`.
5. Run the slice's exact Verify Command from `.planning/STATE.md`, preceded by
   `scripts/verify-local.sh` for any local runtime/DB/E2E command. Use the runner's real exit
   status (no `| tail`/`|| true` masking). A non-zero exit means the slice is not done; fix and
   rerun. Never edit or skip tests to pass.
6. Only when the command exits `0`: change that row to `[x]`, update the 4-bullet Handoff (last
   verified commit, blocked, ruled out, env rule), keeping `.planning/STATE.md` ≤35 lines.
7. Report what changed, the verify command and its real result. Do not commit or push unless the
   user explicitly asked; if asked, follow `.agents/skills/git-hygiene/SKILL.md`.
