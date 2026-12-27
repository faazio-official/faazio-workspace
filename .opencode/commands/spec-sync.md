---
description: Fold a verified delta into its flow spec and update traceability (only after exit 0)
---

You are syncing a flow spec after a change has been verified. Input: `<slug>` of a delta in
`docs/flows/changes/<slug>/delta.md`.

1. Confirm the linked acceptance test exited `0` (for runtime/DB/E2E checks it must have been
   run through `scripts/verify-local.sh`). If it did not, STOP and report the failure.
2. Fold the delta's ADDED / MODIFIED / REMOVED / RENAMED contract items into the flow spec at
   `docs/flows/<domain>/<flow-id>.md`. Keep the spec ~80-150 lines and never edit the Intended
   Contract to match buggy code — record gaps under `Actual Code Today vs. Contract (Gaps Only)`.
3. Set frontmatter `status` (`VERIFIED` only after exit 0), `evidence` (`VERIFIED_RUNTIME` only if
   the test ran, else `VERIFIED_STATIC`), `last_reviewed`, and linked `tests`.
4. Update `docs/flows/TRACEABILITY.md` rows (flow, test path, layer, status, verify command) and
   the matching row in `docs/flows/INDEX.md`.
5. Move `docs/flows/changes/<slug>/` to `docs/flows/changes/archive/<slug>/`.
6. If an ADR was required, ensure it exists in `docs/decisions/`.
7. Run `node scripts/check-flows.mjs` and report its real exit status.

Do not touch `.planning/STATE.md` or any application code.
