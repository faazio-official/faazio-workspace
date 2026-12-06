# Code graph (Graphify) — local, token-capped codebase navigation

Graphify builds a **local AST knowledge graph** of the repo so agents answer structural
questions from a small subgraph instead of reading whole files. Code extraction is
deterministic and needs **no LLM, no API key, and no token spend**. The graph is
**local-only** (`graphify-out/` is gitignored); every clone rebuilds it in seconds.

This runbook wires it for **opencode** and **mlai**, and keeps the main agent's context clean.

## 1. Install (once per machine)

```bash
pipx install "graphifyy[mcp,sql]"   # command: graphify (and graphify-mcp)
graphify --version
```

`graphifyy` (two y's) is the official package. `[mcp]` adds the optional MCP server;
`[sql]` adds the SQL grammar so the 200+ Supabase migrations are indexed instead of skipped.

## 2. Build / refresh (AST-only)

```bash
scripts/graphify-refresh.sh          # incremental if a graph exists, else full code-only
scripts/graphify-refresh.sh --full   # force a full code-only re-extract
```

Equivalent manual commands:

```bash
graphify extract . --code-only       # full build (no LLM)
graphify update .                    # incremental, changed files only
graphify cluster-only . --no-label --no-viz   # regenerate GRAPH_REPORT.md without an LLM
```

Outputs live in `graphify-out/`: `graph.json` (~21 MB, **never read directly**),
`GRAPH_REPORT.md` (broad architecture only), `manifest.json`, `cache/`.

Scan scope is the committed **`.graphifyignore`**: archives, binaries, docs, fixtures, and the
read-only web reference apps are excluded. Widen it only with a reason.

## 3. Query (always cap the budget)

Terse `file:line` lookups are preferred — they cost tens of tokens:

```bash
graphify def NAME
graphify callers NAME --depth 3     # callers of callers
graphify callees NAME
graphify chain FROM TO
graphify importers FILE_OR_MODULE
graphify tests NAME
graphify outline FILE
graphify path "A" "B"
graphify explain "X"
# graphify section "<markdown heading>"  # only if docs were indexed (this build is code-only)
```

Broad "how does this feature span files" questions:

```bash
graphify query "<question>" --budget 1500 --depth 2
```

`god-nodes` is for orientation only. Never paste raw graph JSON or the full report into a prompt.

## 4. Freshness

`graphify hook install` is already applied to this checkout. On a fresh clone, run it once:

```bash
graphify hook install
```

It installs background `post-commit`, `post-checkout`, `post-merge`, and `post-rewrite` hooks that
rebuild only changed code files (non-blocking, logged to `~/.cache/graphify-rebuild.log`). Manual
refresh: `scripts/graphify-refresh.sh`. After a rename/refactor, run it before trusting `file:line`
output.

## 5. Agent wiring

- **opencode**
  - `.opencode/skills/graphify/` — official `/graphify` skill.
  - `.opencode/agent/explore.md` — project override of the built-in `explore` subagent:
    graph-first, budget-capped, read-only, verifies every `file:line` with `Read`.
  - `.opencode/plugins/graphify.js` — first-shell-command reminder (no-op when no graph).
  - `.opencode/opencode.json` — registers the `graphify` MCP server via
    `scripts/graphify-mcp.sh` (portable, no absolute path).
- **mlai**
  - `.agents/skills/graphify/` — same skill, read by mlai's project skill scan.
  - `.mlai/agents/explorer.md` — read-only explorer with the same graph-first rules.
  - `.mlai/mcp.json` — registers the `graphify` MCP server via `scripts/graphify-mcp.sh`.
- **AGENTS.md** — the always-on rule: query the graph before grep/read; keep it inside
  `@explore`; never read `graph.json`; verify line numbers; grep dynamic/string edges.

## 6. Context discipline (the five failure modes)

1. **Unbounded queries** — always pass `--budget` and `--depth`; never dump `graph.json`.
2. **Stale graph** — rebuild after refactors; `@explore` re-checks every `file:line` with `Read`.
3. **Non-code indexing** — build with `--code-only`; `.graphifyignore` keeps docs/media out.
4. **AST blind spots** — string events (`emit('x')`), route strings (`fetch('/api/...')`),
   dynamic keys/reflection, and cross-language hops are not edges; use `rg`/`Grep` too.
5. **Monorepo noise** — `.graphifyignore` excludes archives, binaries, and reference apps.

## 7. Troubleshooting

| Symptom | Fix |
| --- | --- |
| `graphify: command not found` | `pipx install "graphifyy[mcp]"` then `pipx ensurepath` |
| `No module named 'mcp'` from MCP | Reinstall with the extra: `pipx install --force "graphifyy[mcp]"` |
| `graphify-out/graph.json` missing | `scripts/graphify-refresh.sh --full` |
| SQL files contribute nothing | Optional grammar: `pipx inject graphifyy tree-sitter-sql` |
| Stale `file:line` | `scripts/graphify-refresh.sh`, then verify with `Read` |
| `outline` shows the wrong file | Common basenames (`repo.go`, `store.ts`) can mis-resolve; use `graphify def FILE:NAME` and verify with `Read` |
| `callers` says "rg cross-check skipped" | Install ripgrep (`sudo apt install ripgrep`) or use the `Grep` tool |
| Query truncated | Lower `--depth` or use a terse command; raise `--budget` only when needed |
