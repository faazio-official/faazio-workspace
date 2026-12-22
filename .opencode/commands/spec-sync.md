---
description: Fold a verified delta into its flow spec and update traceability (only after exit 0)
---

You are syncing a flow spec after a change has been verified. Input: `<slug>` of a delta in
`docs/flows/changes/<slug>/delta.md`.

1. Confirm the linked acceptance test exited `0` (for runtime/DB/E2E checks it must have been
   run through `scripts/verify-local.sh`). If it did not, STOP and report the failure.
2. Fold the delta's ADDED / MODIFIED / REMOVED / RENAMED scenarios into
   `docs/flows/<flow-id>.md`. Keep the spec under 150 lines.
3. Update `docs/flows/TRACEABILITY.md` rows (flow, test path, status).
4. Update `Last synced` in the flow spec with the date and the verify command that exited 0.
5. Move the change directory to `docs/flows/changes/archive/<slug>/`.
6. If an ADR was required, ensure it exists in `docs/decisions/`.

Do not touch `.planning/STATE.md` or any application code.
