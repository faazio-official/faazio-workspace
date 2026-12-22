---
name: faazio-audit-readonly
description: "Use when auditing a flow, page, handler or feature in Faazio without mutating production — Super Admin route audits, read-only prod checks on app.faazio.com, evidence logging, and safe idempotent DB migration checks. Triggers: 'audit this page', 'check prod', 'Super Admin audit', 'review this flow'."
---

# Faazio read-only audit

One page (or one flow) per iteration. Evidence over impressions. Production is **strictly
read-only**; all mutations are tested locally.

## Rules

1. **One target per iteration.** Pick the next route/flow from `docs/SUPERADMIN_AUDIT.md` (or the
   requested flow), finish the loop, update the tracker, stop.
2. **No vision assumptions.** Use accessibility snapshots plus DOM geometry from the browser:
   `getBoundingClientRect()` for horizontal overflow, clipped text, overlapping nodes, wrapped
   tabs/buttons, inconsistent KPI card height, click targets < 36px, column misalignment.
3. **Zero fabricated passes.** Log every console error/warning, every `4xx`/`5xx` (method, URL,
   status, response snippet), every missing column/metric and every unverified step verbatim in
   `docs/SUPERADMIN_AUDIT.md`. Not run = "Not verified", never "pass".
4. **Secrets safety.** Never print, echo, log or commit keys, tokens, DB URLs, passwords or `.env`
   values. `.env` files are read by tooling only, never pasted into reports.
5. **Prod browser is STRICTLY READ-ONLY** on `https://app.faazio.com`: navigate, filter, search,
   open read-only drawers and inspect console/network/DOM only. **Never** click Delete, Archive,
   Refund, Payout, Approve, Save, status toggles or any mutating control on production.
6. **Local mutation testing only.** Any create/edit/delete/status flow is exercised against a local
   gateway + local migrated DB.
7. **Migration safety.** Before applying any migration: print the SQL summary, verify idempotence
   (`IF NOT EXISTS`, safe `create or replace`, no destructive `DROP`/`TRUNCATE` on live data), run a
   read-only row-count pre-check first. Apply via `server/supabase/apply-migration.sh`
   (`docs/RUNBOOKS/DATABASE_MIGRATIONS.md`); never via Render.

## Loop per page

- **A — Read-only prod audit:** open the route, snapshot DOM/geometry, capture console + network.
- **B — Map to the rubric:** `docs/UI_AUDIT_RUBRIC.md` metrics/columns vs what the page shows.
- **C — Fix in code:** only after A and B are recorded; keep fixes scoped to the one page.
- **D — Local verify:** `cd client/web/platform && npx tsc --noEmit && npm run test` plus the
  browser check locally (`make verify-web`, or `make verify` for the full gate).
- **E — Safe migration:** only if the fix needs schema/data; follow rule 7 and add a `cmd/dbcheck`
  probe for the new invariant.
- **F — Re-verify prod read-only**, update `docs/SUPERADMIN_AUDIT.md`, stop for "next".

## References

- `references/evidence-template.md` — the verbatim evidence block to paste into the tracker.
- Authorities: `docs/UI_AUDIT_RUBRIC.md`, `docs/SUPERADMIN_AUDIT.md`,
  `docs/user-interaction-workflow/KNOWN_GAPS.md`, `client/web/AGENTS.md`.
