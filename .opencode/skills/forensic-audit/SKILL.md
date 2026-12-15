---
name: forensic-audit
description: "Use when auditing a flow, a handler, a repository method or a whole feature for real bugs and fake coverage — traces form state through HTTP, Go handlers, SQL and back, lists every assumption against real Postgres, and reports only facts it read."
---

# Forensic audit

One pass over a flow, from the control the user touches to the SQL that persists it. Used before a
verification or contract-parity change lands, and when asked "is this actually tested?".

## Method

1. **Scope the flow**, not the file. Name the entry point (route, handler, repo method), then follow
   the request: client control → request serializer (`file:line`) → Chi route → handler →
   repository → SQL statement → response shape → client parser → UI state.
2. **Read every branch.** Every `if`/`else`, error return, early exit and transaction boundary on
   that path, with `file:line` for each. A branch nobody tests is a finding, not a footnote.
3. **Check the four-scenario mutation matrix** (AGENTS.md "Verification Constitution" §2): clean
   happy path, concurrent double-submit, retry with byte-identical payloads, stale client replay.
   Name the test that covers each, or say it is uncovered.
4. **Check persistence realism.** Any test that passes a `fakePhotos`, an in-memory map, or a mocked
   `Querier` for `sellers`/`media`/`checkout`/`orders`/`payouts`/`auth` is stale evidence — the real
   row is what production reads. Confirm what the `testenv` harness would prove instead.
5. **Check contract parity.** Every field the UI reads must exist in `shared/generated/gateway-contracts.ts`
   (regenerate with `make contracts`, never hand-edit). A `matchedField`, error `code` or detail key
   read by a client but absent from the generated file is a bug that no `tsc` run fixes.
6. **Write findings as facts**, each with `path:line`, what the code does, and what breaks. Never
   report an unread file, a guessed line number or a "should work".

## Output

- **Flow map** — entry point → branches → persistence, one line each with `file:line`.
- **Coverage matrix** — the four scenarios, each with its test name or "uncovered".
- **Findings** — real defects only, ordered by blast radius, each with the exact line.
- **Not verified** — what you could not run (no DB, no gateway, no browser) and why.
