---
description: Deep-audit an existing flow spec against code and tests, tag mismatches, and update INDEX/TRACEABILITY
agent: plan
---

You are performing a read-only forensic audit of one existing flow against the repository code.
Do NOT change application code, tests, or the Intended Contract section to match observed bugs.

Input: `<domain>.<flow-id>` or a domain name.

1. Read `docs/flows/INDEX.md`, `docs/flows/README.md`, and the flow spec at
   `docs/flows/<domain>/<flow-id>.md` (if missing, use `_TEMPLATE.md` and create it only after
   fully tracing the flow).
2. Trace the flow end-to-end from disk: routes, handlers, services/repositories, SQL migrations,
   contracts (`shared/generated/`, `capabilities.json`), notifications, and every caller.
3. Check EVERY transition in the Canonical State Transitions table and EVERY row in the
   Cross-Role Handoff Table against real code (`path:line` evidence). Check writer side AND
   reader side for statuses/events (grep the literal strings).
4. Inspect the linked tests: confirm they exist and assert the contract (not just compile). Note
   any test that is authored but unexecuted.
5. Update the flow spec:
   - Fill the Cross-Role Handoff Table `Code vs Contract` column with
     `MATCH | MISMATCH_FOUND | PARTIAL | MISSING`.
   - Put any mismatch in `## Actual Code Today vs. Contract (Gaps Only)` with `path:line` evidence.
   - Set frontmatter `status` to `MISMATCH_FOUND` if any gap exists, otherwise keep `DRAFT`/`PARTIAL`
     (use `VERIFIED` only after the linked test command exits `0`).
   - Set `evidence` honestly (`VERIFIED_STATIC` for code reading, `VERIFIED_RUNTIME` only after a run).
   - Update `last_reviewed` to today's date.
6. Update `docs/flows/TRACEABILITY.md` (test paths, layer, status COVERED/PARTIAL/MISSING_TEST,
   verify command) and `docs/flows/INDEX.md` row (status, evidence, tests) to match.
7. Run `node scripts/check-flows.mjs` and report its real exit status. If errors remain, fix
   integrity issues (dead links, schema) without weakening the contract checks.
8. Report: flows audited, gaps found (with evidence), tests not executed, and the validator result.
