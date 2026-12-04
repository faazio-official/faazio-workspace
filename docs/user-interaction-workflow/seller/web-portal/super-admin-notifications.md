# Super admin — notifications inbox + outbox

**App / route:** portal `/admin/super/notifications` (`app/admin/super/notifications/page.tsx` →
`page.client.tsx`)
**Status:** Shipped — review inbox (per-admin `GET /notifications`), outbox log
(`GET /admin/notifications`), read / mark-all-read, product deep links into the review modal, and an
unread badge on the shell's bell.

## Trigger

- The bell in `AdminShell` (`src/components/admin/AdminAlertBell.tsx`, fed by `useNotifications()`)
  shows the unread count; tapping it goes to `/admin/super/notifications`.
- Arriving from a push/deep link or the sidebar "Notifications" entry opens the same page.

## Steps

1. **Load.** `useNotifications()` polls `GET /notifications` (last-known slice kept on a transport
   error). Two tabs: **Inbox** (this admin's rows, newest first) and **Outbox**
   (`AdminNotificationsConsole` → `GET /admin/notifications`, the delivery log the gateway wrote).
2. **Read a row.** Tapping a row marks it read (`POST /notifications/{id}/read`) and navigates:
   - `data.deepLink` when it is an internal path,
   - else `data.productId` → `/admin/super/products?productId=<id>` (the catalog board opens that
     request's `ProductReviewDialog`),
   - else `/admin/super/products` for any product kind.
   Product kinds labelled: `PRODUCT_SUBMITTED` (New submission), `PRODUCT_RESUBMITTED`
   (Resubmitted), `PRODUCT_APPROVED` (Approved), `PRODUCT_REJECTED` (Rejected),
   `PRODUCT_CHANGES_REQUESTED` (Changes requested).
3. **Mark all read.** `POST /notifications/read-all`; disabled when nothing is unread.

## State

- `useNotifications` — inbox slice in the portal store (read state persisted server-side).
- Local tab state only.

## Data path

- `GET /notifications` → `notifications.inbox` (per admin user).
- `POST /notifications/{id}/read`, `POST /notifications/read-all`.
- `GET /admin/notifications` → `notifications.outbox` (delivery log, super-admin scope).
- Producers: `server/gateway/internal/catalog/handler.go` enqueues `PRODUCT_SUBMITTED` on create,
  `PRODUCT_RESUBMITTED` on a resubmission, and `PRODUCT_APPROVED` / `PRODUCT_CHANGES_REQUESTED` /
  `PRODUCT_REJECTED` to the seller on a decision (see
  [notifications.md](./notifications.md)).

## Success / error / empty

- **Success:** unread count drops immediately; the outbox tab shows the delivered rows.
- **Error:** a failed read rolls back the optimistic tick and toasts; the slice keeps the last fetch.
- **Empty:** "You're all caught up" for an empty inbox, "Nothing sent yet" for an empty outbox.
