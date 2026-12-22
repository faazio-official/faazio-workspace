# Flow Specs

Small, living, per-flow behavior specs — the anchor for product behavior and acceptance tests.

## Rules

- **One file per flow, ≤150 lines.** When a spec grows past that, split the flow or move detail
  into linked test files.
- **Delta lifecycle:** behavior changes start in `changes/<slug>/` (using
  `_DELTA_TEMPLATE.md`), the linked acceptance test is made to pass (exit `0` via
  `scripts/verify-local.sh` for runtime/DB/E2E checks), then the delta is folded into the flow
  spec and the change file moved to `changes/archive/`.
- **Legacy master doc policy:** `docs/FAAZIO_USER_FLOW_GUIDE.md` is a legacy, non-normative
  snapshot. Do not load it into context for building; flow specs in this directory are the
  source of truth. When a flow is first spec'd here, add a deprecation banner pointing at it
  to the legacy doc section.
- Traceability lives in [TRACEABILITY.md](./TRACEABILITY.md).
