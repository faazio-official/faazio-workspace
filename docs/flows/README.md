# Flow Specs

Small, living, per-flow behavior specs — the anchor for product behavior and acceptance tests.
Layout: `<FLOW_ROOT>/<domain>/<flow-id>.md`, with `INDEX.md` and `TRACEABILITY.md` at the root.

UI-first Gherkin flows (in progress) use a different tree: `<role>/<area>/<single-action>.feature`,
for example `admin/colleges/add-college.feature`. One `.feature` file covers one user action only;
never use catch-all names such as `*-console`, `*-dashboard`, `*-portal`, `*-operations`,
`*-overview`, `misc`, `general` or `all-*`.

## UI-first Gherkin rules

- **One action = one file.** Never combine a role, dashboard or console into one file. Split add,
  edit, delete, approve, reject, suspend, export and other actions into separate files.
- **UI-first truth.** Quote navigation labels, tab names, button text, field labels, checkbox
  wording, confirmations and error messages verbatim from the real frontend code. Verify the
  matching backend handler before writing. If no screen exists, mark the scenario `@missing-ui`;
  if the screen contradicts backend behavior or an approved spec, mark it `@conflict` and record
  the mismatch in `docs/flows/TRACEABILITY.md`.
- **Plain English only.** A non-technical stakeholder must understand every `Feature`,
  `Background`, `Rule` and `Scenario` line. Do not put database tables or schemas, SQL, HTTP
  methods or status codes, URLs, API paths, code terms (`RLS`, `middleware`, `handler`,
  `repository`, `service`, `regex`, `hook`, `state`, `props`, `component`, `UUID`, `endpoint`,
  `schema`), file paths or file extensions inside the feature body. Put those only in
  `docs/flows/TRACEABILITY.md`.
- **Mandatory depth.** Each file needs a clear `Feature` title and 2–3 line description,
  a `Background` with the signed-in role and exact click path, happy-path scenario(s), validation
  and refusal scenarios, a wrong-role or unauthenticated scenario, and edge cases or side effects
  such as audit entries, status badges, wallet changes or notifications.
- **Inventory and progress.** Track every page and single action in
  [INVENTORY.md](./INVENTORY.md). Flip a row to `[x]` only after its `.feature` file exists and is
  verified against the real UI code; add its developer-only row to
  [TRACEABILITY.md](./TRACEABILITY.md).
- **Test safety.** `.feature` files are standalone Gherkin today. They can later be wired to a
  BDD runner such as `playwright-bdd` without rewriting the feature text.

## Rules

- **One file per flow, ~80-150 lines.** Hard fail above 300 lines. Link contracts and tests;
  never copy SQL columns, JSON schemas or PII into prose.
- **Intended Contract vs. Actual Code:** never rewrite the Intended Contract to match buggy code.
  Record factual gaps under `## Actual Code Today vs. Contract (Gaps Only)` and set
  `status: MISMATCH_FOUND`.
- **Evidence honesty:** `VERIFIED` requires the linked test command to exit `0` with the DB-backed
  tests actually executed (a skip is never a pass). Provide `TEST_DATABASE_URL` (Postgres with all
  migrations + seed applied) and `TEST_VALKEY_URL`, matching the CI backend job; without them the
  integration tests skip. Code-reading only is `VERIFIED_STATIC`. Never claim runtime verification
  you did not run. On machines with Go 1.22, run gateway tests with
  `go env -w GOTOOLCHAIN=go1.24.6` (cached 1.24 toolchain).
- **Delta lifecycle:** behavior changes start in `changes/<slug>/delta.md` (from
  `_DELTA_TEMPLATE.md`), the linked acceptance test is made to pass (exit `0` via
  `scripts/verify-local.sh` for runtime/DB/E2E checks), then the delta is folded into the flow
  spec and the change directory moved to `changes/archive/`.
- **Legacy master doc policy:** `docs/FAAZIO_USER_FLOW_GUIDE.md` is a legacy, non-normative
  snapshot. Do not load it into context for building; flow specs in this directory are the
  source of truth.
- Traceability lives in [TRACEABILITY.md](./TRACEABILITY.md); the registry in [INDEX.md](./INDEX.md).

## Future Edit Loop (4 steps)

1. **Impact:** before editing, run `node scripts/check-flows.mjs --impact <paths>` (or `/flow-impact`)
   and check `INDEX.md` for shared entities/statuses — cover every affected role, not just the reporter.
2. **Delta:** for behavior changes, run `/spec-delta <slug>` to draft `changes/<slug>/delta.md`
   (skip for tiny bug fixes, typos, styling, 1-file refactors with no behavior change).
3. **Implement + prove:** update code, the canonical flow spec, and `INDEX.md`/`TRACEABILITY.md`;
   run the linked test command (via `scripts/verify-local.sh` for runtime/DB/E2E).
4. **Sync:** only after exit `0`, run `/spec-sync <slug>` to fold the delta into the flow spec,
   update traceability, and archive the delta.

## Validation

`node scripts/check-flows.mjs` — zero-dependency Node validator. Checks frontmatter schema, the 8
required sections, line budgets, INDEX ↔ files ↔ TRACEABILITY integrity, contract/test path
existence, `VERIFIED` needs a test, `MISMATCH_FOUND` needs gap evidence, and delta hygiene.

CI hook (not wired yet — `CI_GATE: SCRIPT_ONLY`), add to the `types` job in
`.github/workflows/verify.yml` (which already has Node 22):

```yaml
      - name: Flow specs valid
        run: node scripts/check-flows.mjs
```
