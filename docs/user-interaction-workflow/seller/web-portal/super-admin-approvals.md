# Super admin — approvals (maker–checker)

**App / route(s):** portal `/admin/super/approvals` (`app/admin/super/approvals/page.client.tsx`)
**Status:** Shipped (server + UI); migration `0179` must be applied.
**Authority:** `docs/architecture/admin-hierarchy.md`

## Trigger

A delegated admin tries an action above their own limit (for example a payout above
`maxPayoutAmount`). The gateway queues it instead of executing it, so a second person must decide.

## Steps

1. Approver opens **Governance → Approvals**. Default tab **Waiting** loads
   `GET /admin/approvals/?status=pending`; tabs switch to `approved`, `rejected` or all.
2. Each card shows the capability, action, requester role/district, request time and the payload.
3. **Approve** → `POST /admin/approvals/{id}/decide {decision:"approve", note}`. The gateway replays
   the registered action; a success means the underlying write happened. A failed replay is stored on
   the request and shown as `Execution failed:`.
4. **Reject** → same endpoint with `decision:"reject"`; nothing is executed.
5. The pending tab drops a decided row; other tabs replace it in place.

## Errors and empty states

- No `approvals.read` → no-access state from `AdminShell`.
- Empty queue explains that nothing needs a second pair of eyes.
- Failed load: error panel with **Try again**.
