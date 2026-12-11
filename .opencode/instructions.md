# opencode — harness overlay

**Runner: TERMINAL.** opencode runs on the dev machine, so the gate runs here: `make verify-all`
before reporting done, `make verify-go` / `verify-mobile` / `verify-web` for one area. Never delegate
a check this shell can run to GitHub Actions (root `AGENTS.md` → "Verification runner").

Everything else — mandate, repo map, hard rules, docs map, context economy — is `AGENTS.md`; this
file declares the runner and nothing else, so it cannot drift from the shared rules.
