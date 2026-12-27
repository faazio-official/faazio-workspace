# CLAUDE.md — Faazio SuperApp

@AGENTS.md

Update `docs/MASTER_AUDIT.md` whenever any feature, route, action, migration, or test status
changes; never create new standalone audit markdown files.

Claude Code reads `AGENTS.md` via the import above; nested `AGENTS.md` files apply inside their
directories. Project skills live in `.opencode/skills/`; `.agents/skills/` holds vendored
cross-tool skills. OpenCode's runner declaration (`.opencode/instructions.md`) is TERMINAL: run
`make verify` locally before reporting done.
