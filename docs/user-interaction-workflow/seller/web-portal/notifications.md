# Seller notifications

**App / route:** portal `/seller/notifications` (`app/seller/notifications/page.client.tsx`)
**Status:** Shipped
**Trigger:** Seller opens the bell in the console header (`OutletHeader`) or navigates to
`/seller/notifications`.

## Steps

1. The page calls `GET /notifications` (auth-scoped, `notifications.outbox` for the signed-in
   portal user) through `src/lib/api/hooks.ts` → `useNotifications`.
2. Rows are newest-first. An unread row shows the accent dot + soft tint; the header shows the
   unread count.
3. Tapping a row calls `POST /notifications/{id}/read` and deep-links to the described surface.
   The row payload's `data.deepLink` is used when present (internal paths only), otherwise a
   `kind` map links the row (`SELLER_ORDER_NEW` → `/seller/orders`, `RX_READY` →
   `/seller/prescriptions`). Product kinds (`PRODUCT_APPROVED` / `PRODUCT_CHANGES_REQUESTED` /
   `PRODUCT_REJECTED` / `PRODUCT_SUBMITTED`) resolve `data.productId` to
   `/seller/products/{id}/edit`, so a change request always opens the form to fix — including rows
   written before the payload carried `deepLink`.
4. Each row gets a kind icon (warning tint for changes requested / rejected, success for approved),
   a relative timestamp, and a soft info tint while unread; the list re-reads the inbox on
   `visibilitychange` so a decision that landed while the tab was hidden is already shown.
5. "Mark all read" calls `POST /notifications/read-all` and is disabled when nothing is unread.

## Product moderation notifications

Admin approve / request-changes / reject of a listing (`PUT /seller/products/{id}/status`, see
[../catalog/add-product.md](../catalog/add-product.md)) enqueues a `PRODUCT_APPROVED`,
`PRODUCT_CHANGES_REQUESTED` or `PRODUCT_REJECTED` outbox row via
`contracts.Notifier.EnqueueSeller` from `server/gateway/internal/catalog/handler.go`. The payload is
PII-free: `productId`, `storeId`, `status`, and a `/seller/products/{id}/edit` deep link, so the
seller lands directly on the edit screen to fix and resubmit a listing that was sent back. The edit
save persists the correction through `PUT /seller/products/{id}`, which also enqueues
`PRODUCT_RESUBMITTED` to every super admin (a create enqueues `PRODUCT_SUBMITTED`), so the review
inbox matches the queue without polling.

## Alert permission + FCM recovery

`src/lib/notifications/alertManager.ts` owns the 3-state permission (`default` / `denied` /
`granted`), the on-demand FCM Web SDK token (`getToken` + `/firebase-messaging-sw.js` served with
the project config in its registration query string), and the live recovery listeners:

- **`default`:** no prompt on mount; the top strip shows **Turn on Order & Review Alerts** and the
  header bell/dropdown shows **Alerts off**. Clicking calls `Notification.requestPermission()`
  strictly inside the handler, then registers the web FCM token (`platform: "web"`).
- **`denied`:** the top strip shows **Unblock Alerts**, opening a dialog with the exact
  Chrome/Edge/Brave/Safari/Firefox two-step instructions and **Check Again**. A `Permissions` API
  `change` listener plus window `focus` / `visibilitychange` re-check flips the banner off and
  registers the FCM token automatically when the admin allows the site — no reload.
- **`granted`:** silently ensures `/firebase-messaging-sw.js`, re-registers the token on sign-in and
  periodically, shows foreground FCM pushes as an in-app toast + chime, and lets the service worker
  show background pushes and click-route `data.deepLink` / `data.url` / `data.orderId`. The header
  bell keeps a compact Active / Off / Blocked dot at all times.
- **Android Seller WebView shell:** `window.FaazioShell` (injected by `SellerWebViewScreen`) is
  detected before `window.Notification`; check/ask/settings/token delegate to the native
  `readNotificationPermission` / `requestOrOpenNotificationSettings` / `getFcmToken` bridge, and the
  native FCM token registers as `platform: "android_shell"`. Returning from Android App notification
  settings re-checks the permission and syncs the token on `AppState → active`.

## Super admin review inbox

`/admin/super/notifications` reads the same `GET /notifications` feed for the signed-in admin
(`GET /admin/notifications` for the outbox tab), labels the product kinds, and deep-links a
`PRODUCT_SUBMITTED` / `PRODUCT_RESUBMITTED` row to `/admin/super/products?productId=<id>`, which opens
that request's review form. See
[super-admin-notifications.md](./super-admin-notifications.md).

## State

- `useNotifications` local React state; optimistic read marking, reconciled on reload.
- No Zustand store and no fixture rows (the retired `INITIAL` list is gone).

## Data path

- `GET /notifications` → `notifications.outbox` (`user_id` = caller).
- `POST /notifications/{id}/read`, `POST /notifications/read-all` → `notifications.outbox.read_at`.
- Cache: `faazio:v1:notifications:inbox:{userId}` (30 s), invalidated on enqueue.

## Success / error / empty

- **Success:** live rows render; read state persists across reloads.
- **Loading:** skeleton rows while the first fetch is in flight; no fabricated latency.
- **Error:** the list falls back to empty (the gateway is the only source; no fixtures).
- **Empty:** "You're all caught up — no new notifications".

## Known gaps

None for the inbox itself. Push delivery still depends on the outbox drain worker + FCM being
configured (`docs/RUNBOOKS/TROUBLESHOOTING.md`); the in-app inbox works without push.

## Unread badge

The hub-header bell (`OutletHeader` in `src/components/sellers/shells.tsx`) renders an unread badge
from `useUnreadNotifications()` → `GET /notifications/unread-count` (polled every 60 s + on tab
visibility). The count excludes ephemeral `incoming_call` rows.

## Seller onboarding notifications

Approving/rejecting/suspending a seller (`PATCH /sellers/{id}/status` → `ACTIVE`/`REJECTED`/
`SUSPENDED`, `POST /sellers/{id}/verify-kyc`, `POST /sellers/{id}/reject`) enqueues a
`SELLER_APPROVED` / `SELLER_REJECTED` / `SELLER_SUSPENDED` notification to the applicant and the
owner portal logins (`server/gateway/internal/sellers/handler.go` `notifyStatus`). The row deep-links
to `/seller/orders` (approved — the orders queue is the console's landing page) or
`/seller/outlet-info` (rejected/suspended). `GET /sellers/me` still drives the real status banner on
the portal's onboarding/settings surfaces (no hardcoded "KYC verified" fixture).

## Admin console

District and super admins have a cross-user console at `/admin/{district,super}/notifications`
(`src/components/admin/AdminNotificationsConsole.tsx`). It has two parts:

- **Seller activity** — `GET /admin/seller-activity` derives recent events straight from the seller
  tables: new registrations (`sellers.sellers`), uploaded KYC documents (`sellers.kyc_documents`) and
  fulfilled document requests (`sellers.document_requests`). Each card opens the seller detail page
  (`/admin/district/sellers/{id}`). This is why seller-registration and document-upload events appear
  here even though they are not customer push-outbox rows (the outbox has no admin recipient).
- **Outbox** — `GET /admin/notifications`, filterable by delivery status (PENDING / SENT / FAILED).
  Rows are clickable: a row carrying `data.sellerId` opens the seller detail, `data.orderId` opens the
  order (super detail / district orders), and `PRODUCT_*` opens the product queue.

The page carries no descriptive copy (titles only).

## Linked docs

- `docs/architecture/web-portal.md`
- `docs/architecture/monolith-breakdown.md` (notifications row)
- `docs/architecture/db-schema.md` §12.12


## Update 0212 — the inbox is a bottom tab

`/seller/notifications` is reachable from the 4th mobile tab (with an unread badge) as well as the
header bell. Both read `GET /notifications/unread-count` through `useUnreadNotifications()` (60 s poll + on
focus), so one read state backs both surfaces. See
[seller-console.md](./seller-console.md#update-0212--notifications-is-the-4th-mobile-tab).

## Update — the missing-setup reminder lives only here

What is still missing from the shop setup is listed at the top of this page by `SetupReminderCard`
(`src/components/sellers/ShopStatusStrip.tsx`), fed by the readiness of `GET /sellers/me`
(`useSellerMe()` → `readiness`). The card names each missing field (GSTIN, PAN, bank, shop address and
pin, FSSAI and drug licence), each missing document, an unverified phone OTP and unsigned agreements.

- It is derived on every read — no stored flag — and disappears the moment `setupComplete` is true.
- It carries no link and no button: the reminder just lists what is missing.
- The "Set up your shop" page (`/seller/setup`) no longer asks for missing business details (only the
  KYC documents, the phone OTP and the agreements), and the Orders tab's `ShopStatusStrip` no longer
  shows a "Complete your shop setup" card, so this page is the only place the reminder appears.
- Product and dish creation is gated only on `creationReady` (phone verified + agreements signed, see
  `server/gateway/internal/contracts/contracts.go`), so a seller missing a GSTIN or a document can
  still add a product or a dish.
