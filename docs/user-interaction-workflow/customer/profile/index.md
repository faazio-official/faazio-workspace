# Customer profile — domain index

**Status:** Partial (core profile + addresses + rewards shipped; `RateVendor`, `DeleteAccount`,
`RequestDataDeletion` are documented only as coverage gaps)
**Routes:** `MainTabs` → `You` (`AccountScreen.tsx`), `You` pushed (`YouScreen.tsx`), `UserDetails`,
`SavedAddresses`, `DeleteAccount`, `RequestDataDeletion`, `Notifications`, `FaazioRewards`,
`RateVendor`, `Language`
**Trigger:** Tapping the You tab or an account row. Signed-out users see a guest account surface (sign-in card + Preferences) instead of account rows.

## Flows

| Flow | Doc |
|---|---|
| Profile details | [user-details.md](./user-details.md) |
| Saved addresses | [saved-addresses.md](./saved-addresses.md) |
| Rewards ledger | [rewards-ledger.md](./rewards-ledger.md) |
| Refer & Earn | [referral.md](./referral.md) |
| Rate vendor | [rate-vendor.md](./rate-vendor.md) |
| Language (English / Tamil) | [language.md](./language.md) |
| Notifications (in-app inbox + badge) | [notifications.md](./notifications.md) |

## Account surfaces

- `AccountView.tsx` is shared by the tab (`AccountScreen`) and pushed (`YouScreen`).
- **Hero band header:** the band has no "My Account" title — the top row holds only the back button and
  the notifications bell, and the account name itself is the heading (`accessibilityRole="header"`).
  The **Edit** pill (→ `UserDetails`) is pinned to the far right of the identity row, styled white with
  ink text/icon; the name is capped at 22 characters with a trailing ellipsis and truncates on one
  line, so a long name never crowds it.
  Guests have no identity row, so no Edit pill is rendered for them.
- **Discount-streak card:** sits directly on the hero artwork (no dark wash). The streak row shows
  five larger flames for the first five days, then the 6th and 7th slots as big `5%` and `10%`
  milestone numbers — per-flame percentage captions are gone. The `n/7` counter, current/next reward
  headline and FaazioCoins chip follow below, then the footer row: the gold-outline **My coins** pill
  (opens FaazioRewards for the balance and applied-offers history) on the left and the **Order now**
  pill (returns to the Home tab) beside it.
- **Guest mode:** when `useAuthStore.isAuthenticated` is false the page renders a "Sign in to
  Faazio" card, gated Orders / Favourites / FaazioCoins rows, and the Preferences (Language) row.
  Account nav (`GET /account-nav`), live rewards/notification data, addresses and logout are not
  rendered; tapping a gated row opens `Login` with that destination remembered. Sign-in opens the root
  `Login` with `{ resume: true }`, so it closes back to the account tab after success. Sign-out now
  returns to `MainTabs` (guest browsing), never a forced login wall.
- Account nav rows come from `useAccountNav` → `GET /account-nav` → `accounts.nav_defaults`
  (universal rows) + `accounts.nav` (per-user overrides). Groups whose effective rows are empty are
  omitted, and the client filters empty groups defensively; there is no `@data` runtime fallback.
- **Language** is the client-side Preferences row added after the server groups (the server catalog
  is untouched). It opens `LanguageScreen` → `useLanguageStore` → AsyncStorage
  `faazio:selectedLanguage`; no gateway/DB read or write. The list comes from
  `src/lib/languages.ts`, shared with onboarding. See [language.md](./language.md).
- Profile details: [`UserDetailsScreen` → `getProfile` / `getDetails`](./user-details.md) →
  `accounts.profile` / `accounts.details`.
- Delete account / partial data deletion: `DeleteAccountScreen` / `RequestDataDeletionScreen` →
  `DELETE /users/me`, `POST /users/me/data-deletion` → `checkout`/`accounts` erasure paths.
- Notifications: `NotificationsScreen` → `GET /notifications`, `POST /notifications/{id}/read`,
  `POST /notifications/read-all` → `notifications.outbox`.

## State

- `useAuthStore` — session and sign-out.
- `useRewardsStore` — rewards summary.
- `useFavoriteStore` — favourites (Favourites surface, not the account screens).

## Data path

- `getAccountNav`, `getProfile`, `getDetails` → `GET /account-nav`, `/profile`, `/profile/details` →
  `accounts.*` (nav: `accounts.nav_defaults` + `accounts.nav`).
- `gateway.getMembership` / `getOrderStatus` exist on the client but no profile screen calls them.
- No `@data` account rows are substituted on a live read failure.

## Success / error / empty

- **Success:** server account rows render (four titled groups with real destinations).
- **Error:** honest retry; no fixture profile/order rows.
- **Empty:** empty notifications/orders show honest empty states; an empty nav projection shows the
  "No account options available" retry state, never a blank or fabricated menu.

## Known gaps

- `DeleteAccount`, `RequestDataDeletion` and `Notifications` exist in code but have no dedicated flow
  page yet; they are tracked in [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md) → "Documentation
  coverage gaps". This is why the domain index is **Partial**.
- `RateVendor` is documented at [rate-vendor.md](./rate-vendor.md).
- See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Linked docs

- `docs/architecture/mobile-app.md` (account/profile)
- `docs/architecture/monolith-breakdown.md` (checkout row)
- `data/DATA_CONTROL.md` (`@data/account`)
