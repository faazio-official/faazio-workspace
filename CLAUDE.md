# CLAUDE.md — Faazio SuperApp (Claude Code entry point)

`AGENTS.md` is the single source of truth for this repo (mandate, repo map, hard rules, docs map,
graphify usage, the Context Economy / Graphify / Scratchpad Rule, verify commands). It is imported
below rather than copied, so the two files can never drift apart: edit `AGENTS.md`, never this file,
when a rule changes.

@AGENTS.md

## Mandatory Engineering Change Protocol

Every new feature, user flow, business action, API modification, database change, permission change or
UI behaviour modification MUST follow this protocol.

### Phase 1: Investigation (No Coding)

1. Read relevant project documentation.
2. Explore the existing implementation.
3. Query the Graphify knowledge graph.
4. Identify affected frontend components, backend services, APIs, database tables, relationships and
   authorization policies.
5. Identify existing user journeys that depend on the affected functionality.
6. Identify potential breaking changes and backward compatibility concerns.

### Phase 2: Change Planning (No Coding)

Produce an implementation specification containing:

- Requirement and expected behaviour.
- Existing functionality affected.
- Proposed frontend modifications.
- Proposed backend modifications.
- Database schema and migration requirements.
- Authentication and authorization requirements.
- API contract changes.
- Error and edge-case handling.
- Regression test requirements.
- Documentation updates.
- Deployment and rollback considerations.

Do not implement until the user approves the plan.

### Phase 3: Controlled Implementation

After approval:

1. Implement only the approved scope.
2. Preserve existing business logic unless explicitly authorized to change it.
3. Use version-controlled database migrations.
4. Maintain backward compatibility where necessary.
5. Never bypass or weaken security policies to resolve errors.
6. Avoid unrelated refactoring.

### Phase 4: Validation

Before considering implementation complete:

1. Run relevant unit tests.
2. Run integration and API tests.
3. Verify role-based permissions at frontend, backend and database levels.
4. Run affected end-to-end user journeys.
5. Validate database migrations.
6. Check existing functionality for regressions.
7. Report all failed, skipped and successful tests honestly.

### Phase 5: Knowledge Synchronization

Update all affected:

- User flow documentation.
- System flow documentation.
- Database documentation.
- API contracts.
- Role and permission documentation.
- Architecture Decision Records.
- Regression tests.
- Graphify knowledge graph.

Never claim documentation or graph synchronization succeeded unless it was actually completed.

### Phase 6: Release Readiness

Do not declare a change production-ready if:

- Critical tests fail.
- Authorization is unverified.
- Database migrations are unsafe.
- Required documentation is outdated.
- A known critical regression remains unresolved.

Provide a final change report documenting what changed, what was tested, what remains unverified and
any deployment risks.

## Claude Code specifics

- **Runner: TERMINAL.** This harness runs on the dev machine, so `make verify-probe` is not needed:
  run `make verify-all` here before reporting done, never delegate a check this shell can run to CI
  (root `AGENTS.md` → "Verification runner").
- Sub-tree rule files also apply: `client/web/AGENTS.md` for anything under `client/web/` and
  `client/mobile/AGENTS.md` for the app. A more specific file wins over the root file.
- **Working memory:** during multi-file audits or multi-step implementations keep
  `.opencode/scratchpad.md` up to date after every batch of reads (`file:line` facts only), read it
  first after any context compaction, and empty it once the thread is complete and verified.
- **Graphify first:** `graphify-out/` is pre-built and committed to `main` by
  `.github/workflows/graphify.yml`. Before any raw directory scan, grep or full-file search read
  `graphify-out/GRAPH_REPORT.md` and `graphify-out/wiki/index.md` first, then traverse the
  relevant community Markdown files under `graphify-out/wiki/` to trace dependencies,
  architecture and key functions before opening source files. Without shell access, rely strictly
  on those pre-built files — the `graphify` CLI cannot be run (see root `AGENTS.md` →
  "Knowledge graph first"). With a terminal, run a terse lookup — `graphify def NAME`,
  `graphify callers NAME`, `graphify callees NAME`, `graphify importers FILE`, `graphify chain
  FROM TO` or `graphify outline FILE` — capped (`--budget 1500 --depth 2`) before opening a large
  file set, and `graphify update .` after code changes.
- **Verify before reporting done:** `make verify-all` from the repo root must exit 0; never run
  Gradle locally (builds are CI-only); never create branches without an explicit request.
- `.opencode/` holds the shared agent config (skills, plugins, agents, scratchpad). It is working
  configuration, never a deliverable.
