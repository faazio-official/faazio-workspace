# Delivery secondary surfaces — cockpit nav, profile, settings, support, alerts, history

**Status:** Shipped — persistent rider cockpit shell under `Main`. The cockpit replaced the former
five-tab bar (`Dashboard` · `Payouts` · `OrderHistory` · `Notifications` · `RiderProfile`) with three
destinations (`Feed` · `Pocket` · `More`); see `../README.md` for the full route map.
**Routes:** `OrderDetails`, `ZoneMap`, `PaymentQr`, `Notifications`, `EditProfile`, `Settings`, `Support`
**Trigger:** The rider taps a cockpit tab (Feed · Pocket · More) or a row on the `More` hub.

## Bottom navigation

The authenticated rider area is a persistent `@react-navigation/bottom-tabs` navigator
(`src/delivery/CockpitTabs.tsx`) hosted by the single `Main` stack screen. Its custom `tabBar`
(`CockpitTabBar` in `src/delivery/Shell.tsx`) renders the raised active-order HUD (step pill + payout,
navigating to `OrderDetails`) above three equal buttons (icon over label, active tab bold in Faazio
Blue). Route names are the tab keys, so switching tabs uses `navigation.navigate(name)` without
pushing onto the stack:

| Tab | Route | Screen |
|---|---|---|
| Feed | `Feed` | `src/delivery/screens/FeedScreen.tsx` |
| Pocket | `Pocket` | `src/delivery/screens/PocketScreen.tsx` |
| More | `More` | `src/delivery/screens/MoreScreen.tsx` |

`IncomingOfferHost` is mounted once inside the tab shell, so a dispatch offer can arrive on any tab
without the rider losing their place. Auth/onboarding screens, the `AcceptReject` modal, `OrderDetails`,
`Route`, `ZoneMap`, `PaymentQr` and the detail screens (`EarningsDetail`, `Settings`, `Support`,
`Notifications`) are stack routes above `Main` and do not render the bar.

## Flows

### Pocket tab (`Pocket`)

1. `PocketScreen` renders the payout ledger for the selected day (default today) from
   `gateway.getDeliveryPayouts(100)` plus `gateway.getDeliveryPayoutsSummary()` and
   `gateway.getDeliveryShiftSummary()`.
2. Header: **Payout summary** card with the week's earnings, **COD cash in hand** (collect and hand
   back to the hub), and the day strip (**This week**, tap a day to inspect it).
3. Rows are real payout records (delivery earnings, tips, settlement state), newest first; each row
   opens `EarningsDetail`.
4. **Data path:** `GET /delivery/payouts?limit=` → `delivery.delivery_payouts`,
   `GET /delivery/payouts/summary`, `GET /delivery/shift-summary`. There is **no** separate rider
   order-history endpoint; completed trips come from the ledger (no fabricated history).
5. **Empty:** an honest "no trips on this day" state rather than a zeroed table.
6. **Empty:** honest "No completed orders yet" state; a filter with no rows shows "No {filter} orders".

### Notifications (`Notifications`)

1. `NotificationsScreen` loads `gateway.getNotifications()` on focus.
2. Opening a row marks it read (`gateway.markNotificationRead`); the header button marks all read
   (`gateway.markAllNotificationsRead`).
3. **Data path:** `GET /notifications`, `POST /notifications/{id}/read`,
   `POST /notifications/read-all` → `notifications.outbox`. Push delivers the alert; this screen is
   the durable in-app record when FCM is unavailable.

### More hub (`More`)

1. Loads `gateway.getDeliveryPartnerMe()` (`GET /delivery/me`) through the shared cockpit data hook.
2. Identity header: partner avatar with initials, name, rating and hub zone. Quick tiles: **My
   Profile** (`EditProfile`), **Floating Cash** (COD in hand sheet), **Order Issues** (`Support`) and
   **Inbox** (`Notifications`).
3. **My Gigs / Shifts** — the section header carries a **Book Hourly Slots** pill that pushes
   `ShiftSlots` (see `../shifts/index.md`); below it, the rider's shift history with today's live
   totals. **Offers & Incentives** — active incentive cards from the gateway.
4. Rows: **Payment QR** (`PaymentQr`), **Refer & Earn**, **Support**, **Legal** (Terms / Privacy via
   `openTrustedUrl`), and **Logout** — which clears the session, availability and background location
   before returning to `PhoneEntry`.
5. **Data path:** `GET /delivery/me` → `delivery.delivery_boys`.
6. **Note:** the full application detail endpoint (`GET /delivery/register/{id}`) is
   admin/superadmin-gated, so the rider sees their own record only — documents are reviewed by the
   admin team.

### My profile editor (`EditProfile`)

1. Opened from the profile hub. Shows name and phone read-only, and lets the rider edit **email**,
   **vehicle**, **capacity** and the **hub zone** at any time. The hub zone is the Live Zone Card
   (same component as registration): it resolves the rider's live GPS fix through
   `GET /delivery/geo/resolve-zone` and shows the read-only badge for the real DB zone — there is no
   free-text zone field.
2. Save is enabled only while the form is dirty and valid (email format, a resolved or picked zone).
   It calls `gateway.updateDeliveryPartnerProfile()` (`PUT /delivery/me`), which lowercases/validates
   the email, normalises the vehicle, caps capacity by vehicle (`BICYCLE` 2, `TWO_WHEELER` 3,
   `FOUR_WHEELER` 4), rejects a capacity below `current_load`, and checks a changed zone against
   the active `delivery.zones` row for the rider's state (`400 invalid_profile` otherwise); the
   response replaces the rider projection so the hub reflects the change immediately.
3. The capacity stepper clamps to `[max(1, current_load), vehicle cap]`; vehicles whose cap is below
   the rider's current load are disabled.
4. **Data path:** `PUT /delivery/me` → `delivery.delivery_boys` (`email`, `vehicle_type`,
   `max_capacity`, `hub_zone`).

### Settings (`Settings`)

1. Shows the account summary, app version (`lib/config.APP_VERSION`) and platform.
2. **Language** is the rider's own five-language picker (`RiderLanguagePicker`, reused by `Settings`
   and reachable from `More`): English, தமிழ், ಕನ್ನಡ, हिन्दी and മലയാളം, the current one ticked.
   Choosing a row writes `state/riderLanguageStore` (AsyncStorage `faazio:riderLanguage`) — never the
   shopper's `faazio:selectedLanguage` — and saves `delivery.delivery_boys.preferred_language` on the
   rider profile, so a rider who also shops keeps one language for the cockpit and another for the
   storefront. The value is hydrated with auth in `DeliveryPartnerApp`, so the first cockpit frame is
   already in the rider's language.
3. The **Vibrate on new offer** preference is persisted locally via
   `useDeliverySettingsStore` (AsyncStorage `faazio.delivery.settings`) and honoured by `Feed`
   (haptic alert when a genuinely new offer arrives after mount). Beside it, **Sound on new offer**
   plays the bundled offer chime (`features/delivery-partner/offerAlert.ts`, `orderBeep.wav`); both
   default on and each toggle persists the pair.
4. **System notification settings** opens Android settings (`Linking.openSettings`).
5. Sign out clears the session and returns to `PhoneEntry`.

### Support (`Support`)

1. Email support (`mailto:` `lib/site.SUPPORT_EMAIL`), a report-an-issue mailto, an FAQ and links to
   the Terms / Privacy pages (opened through `openTrustedUrl`, restricted to `faazio.com`).
2. **No server write:** it is a client-local contact surface, mirroring the customer app.

## State

- `useDeliveryPartnerStore` — rider projection.
- `useDeliverySettingsStore` — `vibrateOnOffer` and `soundOnOffer` (AsyncStorage-persisted local
  preferences; each setter writes both).
- `useRiderLanguageStore` — the rider's own language (`faazio:riderLanguage`, independent of the
  shopper's choice); hydrated in `DeliveryPartnerApp` and written by `RiderLanguagePicker`.

## Success / error / empty

- **Success:** each tab renders real data or an honest empty state.
- **Error:** `DPErrorState` with retry; no fabricated rows.
- **Empty:** profile/history/inbox empty states are explicit.

## Known gaps

- Order history is derived from the earnings ledger (completed orders only); a dedicated rider
  order-history endpoint does not exist.
- See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Linked docs

- `docs/architecture/mobile-app.md` (delivery partner)
- `docs/user-interaction-workflow/delivery/earnings/earnings-detail.md`
