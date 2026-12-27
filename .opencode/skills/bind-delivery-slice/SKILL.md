---
name: bind-delivery-slice
description: "Use when fixing ONE delivery-binding ledger ID (docs/ledgers/delivery-binding-ledger.json) end-to-end across DB, seed, Go gateway, mobile/web client and tests. Generator role: finishes at NEEDS_EVAL, never VERIFIED."
---

# Bind one delivery slice (Generator)

You own **implementation** for exactly ONE ledger ID from
`docs/ledgers/delivery-binding-ledger.json`. Pick the single `FAILING` item, confirm its
`binary_gate` currently fails, then bind every layer for that ID. Do NOT touch other ledger IDs.

## Required order (no layer skipped, no mocks)

1. **Read the contract first.** Read the item's `locked_rule`, `layer_refs`, the matched
   `docs/flows/<domain>/<flow-id>.md` (`node scripts/check-flows.mjs --impact <paths>`), RBAC
   `server/gateway/internal/platform/auth/capabilities.json` and `authz.go`.
2. **DB / migration (additive only).** New migration in `server/supabase/migrations/` with the next
   number; `alter table ... add column if not exists` / default / trigger / index. Never rewrite
   existing migrations or drop columns/tables. Keep `cmd/dbcheck` probes accurate.
3. **Seed (2x idempotent).** Update `server/supabase/seed/*.sql` and/or `e2e/seed/*` so running the
   seed twice leaves the same state (`on conflict ... do update`, guarded inserts). Include every
   probed column (e.g. `variant_group_id`), explicit RBAC grants (`e2e/seed/seed_e2e_rich.sh`
   district admin rows need `riders.blacklist` where required), and LIVE zone rows with non-empty
   H3 cells. Never point local seeds at hosted DBs (`scripts/verify-local.sh`).
4. **Gateway handler + RBAC + audit.** Implement the real handler in `server/gateway/internal/delivery`
   (or `geo`), register the route, map the capability in `authz.go` + `capabilities.json` (with
   `make gen-types` for generated clients), validate at the boundary with typed errors, and write
   audit rows to `admins.audit_logs` — never `ops.audit_log`. Return real DB-backed data only.
5. **Mobile / Web client.** Wire the real endpoint through `GatewayClient.ts` /
   `client/web/platform/src/lib/api/*.ts`; remove any preview/mock fallback on that path and any
   stale locked-rule copy (`"regenerate the QR"`, `qr_scan_required`, straight-line
   `EncodePolyline(order.Stops)`). Replace by the real response, never hardcode policy values.
6. **Automated test (zero silent swallows).** Extend the existing test file from `layer_refs.test`
   (append a function; do not weaken or skip existing assertions). No `t.Skip` / `test.skip` on
   missing data/config, no `catch {}`, no log-only `if err != nil`, no deprecated table names.
7. **Run the gate.** Run the item's exact `binary_gate` command (DB/runtime commands through
   `scripts/verify-local.sh`) and `node scripts/scan-bindings.mjs --strict`; both must report the
   slice's defects gone.
8. **Flip status only to `NEEDS_EVAL`.**
   Edit `docs/ledgers/delivery-binding-ledger.json`: set `status: "NEEDS_EVAL"` and keep
   `evidence: null`. **The Generator may NEVER set `VERIFIED`, `BLOCKED` is only for a stated
   external blocker, and `EXCLUDED_BY_DESIGN` needs explicit user approval.** Run
   `node scripts/check-flows.mjs` to confirm the ledger JSON is valid.

## Hard stops

- Never weaken, delete or skip tests to make a gate pass; a spec/test conflict is reported, not edited.
- Never run Gradle / native Android builds locally (`AGENTS.md`); APK verification is CI-only.
- Never commit secrets or add unapproved dependencies.
- One slice per session; if the slice grows past one concern, stop and split it in `.planning/STATE.md`.
