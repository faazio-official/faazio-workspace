# CLAUDE.md — Faazio SuperApp (Claude Code entry point)

`AGENTS.md` is the single source of truth for this repo (mandate, repo map, hard rules, docs map,
graphify usage, the Context Economy / Graphify / Scratchpad Rule, verify commands). It is imported
below rather than copied, so the two files can never drift apart: edit `AGENTS.md`, never this file,
when a rule changes.

@AGENTS.md

## Claude Code specifics

- **Runner: TERMINAL.** This harness runs on the dev machine, so `make verify-probe` is not needed:
  run `make verify-all` here before reporting done, never delegate a check this shell can run to CI
  (root `AGENTS.md` → "Verification runner").
- Sub-tree rule files also apply: `client/web/AGENTS.md` for anything under `client/web/` and
  `client/mobile/AGENTS.md` for the app. A more specific file wins over the root file.
- **Working memory:** during multi-file audits or multi-step implementations keep
  `.opencode/scratchpad.md` up to date after every batch of reads (`file:line` facts only), read it
  first after any context compaction, and empty it once the thread is complete and verified.
- **Graphify first:** `graphify-out/graph.json` exists locally; run a terse
  `graphify def|callers|callees|importers|chain|outline` lookup (capped, `--budget 1500 --depth 2`)
  before opening a large file set, and `graphify update .` after code changes.
- **Verify before reporting done:** `make verify-all` from the repo root must exit 0; never run
  Gradle locally (builds are CI-only); never create branches without an explicit request.
- `.opencode/` holds the shared agent config (skills, plugins, agents, scratchpad). It is working
  configuration, never a deliverable.
