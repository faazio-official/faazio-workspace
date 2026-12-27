---
name: verify-delivery-slice
description: "Read-only Evaluator role for ONE NEEDS_EVAL delivery-binding ledger ID. Run in a fresh OpenCode session; cannot edit app code, trusts no Generator prose, executes the binary gate plus scan-bindings --strict, inspects git diff, and flips NEEDS_EVAL to VERIFIED or back to FAILING with the exact failing line."
---

# Verify one delivery slice (Read-Only Evaluator)

Run this in a **fresh OpenCode session** with no Generator context. You are **read-only on app
code**: you may only write the ledger's `status` and `evidence` fields for the single ID you verify.

## Steps

1. **Pick exactly one item.** Read `docs/ledgers/delivery-binding-ledger.json` and select one item
   with `status: "NEEDS_EVAL"`. Do not batch or verify multiple IDs.
2. **Trust nothing from Generator prose.** Read the item's `binary_gate`, `layer_refs` and
   `locked_rule` straight from the JSON.
3. **Inspect the diff first.** Run `git status -s` and `git diff`. Reject immediately (set
   `FAILING`) if the diff:
   - weakens, deletes or skips any existing assertion, `t.Skip` or `test.skip`;
   - edits code outside the item's `layer_refs` without justification;
   - contains stubbed/hardcoded responses or deprecated table names (`ops.audit_log`, table absent
     from `server/supabase/migrations/`);
   - edits another ledger item's status.
4. **Execute the `binary_gate` command verbatim** from the repo root. For DB/runtime gates use
   `scripts/verify-local.sh`; never point at hosted/prod services. Capture the exact exit code and
   output count. A skip ("no DATABASE_URL", missing app) is a failure, never a pass.
5. **Run the static gate:** `node scripts/scan-bindings.mjs --strict`. Confirm no finding remains
   for this item's `layer_refs` (route parity, probed columns/seed grants, silent skips/swallows,
   nonexistent SQL tables, stale copy, straight-line polyline, active-batch bucket violations).
6. **Verify evidence directly** (not via Generator claims):
   - DB: query the real local database/migrations/probe (e.g. `make verify-db`, `cmd/dbcheck`);
   - API: hit the real route with `curl`/test and check status, body and persisted row;
   - UI: Playwright/geometryAudit on the stated URL/viewports in Light and Dark.
   Record the command, exit code and observed count.
7. **Decide:**
   - All checks pass → set `status: "VERIFIED"` and write
     `evidence: {"gate": "<binary_gate>", "exit_code": 0, "count": "<observed count>", "scanner": "node scripts/scan-bindings.mjs --strict exit 0", "checked_at": "<ISO date>"}`.
   - Any check fails → set `status: "FAILING"`, `evidence: null`, and report the **exact failing
     line** (`file:line` + output) so the next Generator run can start there.
   - External blocker only → `BLOCKED` with the blocker named in your report.
8. **Validate the ledger:** run `node scripts/check-flows.mjs` (must show 0 errors).

## Hard stops

- Never edit application/source/test files; only the ledger `status` + `evidence` of the one ID.
- Never run Gradle/native builds locally; CI-only per `AGENTS.md`.
- Never mark `VERIFIED` from a skipped, partial or stubbed run; never rerun a flaky gate until green
  without naming the flake.
