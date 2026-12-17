# Super Admin stale-order alerts + manual immediate allocation

**App / route(s):** portal `/admin/super/*`, `/admin/district/*` (bell in the admin shell);
gateway `GET /admin/alerts`, `POST /admin/alerts/{alertId}/ack`, `POST /admin/delivery/allocate`
**Status:** Partial — the alert feed, the scanner and the backend `immediate` flag are live; the
portal has no `immediate` toggle yet (see Known gaps).

## Trigger

A 30 s gateway worker (`internal/alerts`, migration `0177`) scans open orders and rider state. When
a condition holds it keeps one open row per `(customer_order_id, kind)` in `admins.order_alerts`;
when the condition clears it auto-resolves the row. Admins see the result without asking for it.

## Alerts

| Kind | Fires when | Clears when |
|---|---|---|
| `STALE_SELLER_ACCEPT` | order is `NEW` for more than 3 min | the store accepts (→ `ACCEPTED`) or rejects |
| `STALE_NO_RIDER` | order is `ACCEPTED`/`PACKED` for more than 5 min with no live delivery job | a rider job is allocated |
| `STALE_PICKUP` | an assigned pickup stop sits `PENDING` more than 10 min; age is measured from `arrived_at` when present, otherwise the delivery's accepted/assigned time (stops have no `created_at`) | the rider scans the pickup QR |
| `RIDER_UNREACHABLE` | an active rider's heartbeat is older than 5 min | the rider heartbeats again or the job ends |

A `NEW` order does not raise rider-allocation alarms: no store has taken it yet, so the seller
escalation owns that case.

## Steps

1. The admin shell (`components/layout/AdminShell.tsx`) renders `AdminAlertBell`, which polls
   `GET /admin/alerts` every 30 s (60 s when the tab is idle). `DISTRICT_ADMIN` sees only its own
   district; `SUPER_ADMIN` sees every district.
2. The bell shows an amber banner with up to five alerts, each linking to
   `/admin/super/orders?order=<customerOrderId>`.
3. Each new alert raises one browser notification (permission is only asked from the header's
   alert control click — never on mount, and a blocked permission opens the browser-specific unblock
   dialog instead of a dead-end label) and starts an 8 s chime loop. Browser audio needs a user
   gesture, so the chime only sounds after the admin has clicked once in the page. The top strip also
   shows **Turn on Order & Review Alerts** (default) or **Unblock Alerts** (denied) with a 24-hour
   dismiss cooldown; the header control keeps an always-visible Active / Off / Blocked dot. A live
   Permissions API + focus/visibility listener clears the banner and registers the FCM token the
   moment an existing admin flips the permission back to Allow, without a reload.
4. **Acknowledge** (check button) posts `POST /admin/alerts/{alertId}/ack`, stamping `acked_at` /
   `acked_by` and dropping the row from the open feed. A failed ack keeps the row on the server and
   it returns on the next poll.
5. To fix a `STALE_NO_RIDER`, the admin allocates a rider from Manual allocation:
   `POST /admin/delivery/allocate` with `{riderId, payoutMode, immediate}`.
   - `immediate: false` (default, and the only mode auto-dispatch uses) gives the rider a 45 s
     accept window.
   - `immediate: true` is the Super Admin manual-immediate path: the job lands already `ACCEPTED`
     with `expires_at = null`, so a rider already carrying a stacked route takes it without
     ringing. The rider's `current_load` is locked and incremented in the same transaction (a rider
     at capacity is refused with `rider is at capacity`), and afterwards the rider's whole open
     route is re-optimised so the new pair takes its best slot rather than always landing last.

## State

- Portal: `useLiveJson` body in `AdminAlertBell` (SWR poll, last good body kept on failure).
- Server: one open row per (order, kind) in `admins.order_alerts`; nothing cached in Valkey or at
  the edge.

## Data path

- `internal/alerts.Repo.Scan` → `checkout.orders` + `delivery.delivery_orders` /
  `delivery.delivery_stops` → `admins.order_alerts`.
- `GET /admin/alerts` → `alerts.Repo.Active`; `POST /admin/alerts/{alertId}/ack` → `acked_at`.
- `POST /admin/delivery/allocate` → `delivery.delivery_orders` (+ `delivery.delivery_stops`,
  `delivery.delivery_boys.current_load`), audit event `DELIVERY_MANUAL_ALLOCATE`.

## Success / error / empty

- **Success:** a new alert appears within 30 s, the chime rings, acking removes it.
- **Empty:** with no open alerts the bell renders nothing (no placeholder card).
- **Error:** a failed poll keeps the previous alert list; the feed never shows a fabricated alert.
- **Allocation conflict:** an at-capacity rider or an excluded rider returns `409`; the order keeps
  its alert until a real allocation succeeds.

## Known gaps

- No portal control sends `immediate: true` yet — the flag is API-only, so admins currently reach
  it through the API/tooling.
- No automated test covers `/admin/alerts` or the `immediate` allocation path.
