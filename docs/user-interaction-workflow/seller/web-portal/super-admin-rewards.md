# Super admin — Rewards (FaazioCoins program)

**App / route:** web portal · `/admin/super/rewards` (`app/admin/super/rewards/page.client.tsx`)
**Status:** Shipped (server-backed)
**Role:** SUPER_ADMIN (lives under the Operations group of the console nav).

## Trigger

The superadmin opens **Rewards** from the console to tune the FaazioCoins programme: how many
rupees earn one coin on each app, where coins may be spent, the streak milestones and the discount
card. Every field is a `rewards.rates` column — the customer app hardcodes none of them.

## Steps

1. The page reads `rewardRates` from the portal store, hydrated by `sync.ts` from
   `GET /rewards/rates` (camel-cased: `coinEarnRate`, `earnMartRate`, `earnFoodRate`,
   `earnPharmaRate`, `redeemApp`, `coinRedeemRate`, `streakTargetDays`, `milestone6Percent`,
   `discountCardPercent`, `cardValidityDays`). A failed read leaves the last store value in place.
2. **Earn rates by app** — three ₹-per-coin fields (Mart / Food / Pharma; ₹100 / ₹50 / ₹50 seeded)
   plus a **Coins can be spent on** select (Food only / Mart only / Pharma only, `FOOD` seeded).
3. **FaazioCoins program** — the legacy `coinEarnRate` fallback, redeem rate, streak target days,
   day-6 milestone percent (≤ day-7), discount-card percent and validity days.
4. **Achievers** — customers who reached a streak milestone, from `GET /rewards/achievers`.
5. **Save** validates: every number finite and non-negative, each per-app earn rate ≥ ₹1, and a
   spendable app picked. It then optimistically sets the store and `PUT /rewards/rates`s only the
   changed fields; a failed put reverts to the pre-save snapshot and toasts the error.

## Data path

- Portal `updateRewardRates(patch)` → `PUT /rewards/rates` (`internal/rewards`) → `rewards.rates`.
- Server read of the same row: `GET /rewards` (`earnRates`, `milestones`) for the customer app and
  `GET /rewards/rates` for this page; the row is read live (never cached), the auth-scoped rewards
  view is cached 24 h.
- Effect on checkout: the next paid order on an app earns at that app's rate (snapped onto the
  ledger entry), and a coin redemption is accepted only when the order's app equals `redeem_app`
  (`400 coins_not_redeemable` otherwise).

## Success / error / empty

- **Success:** "Rewards program updated"; the row echoes on the next hydrate.
- **Error:** invalid input toasts before any request; a rejected put reverts the store.
- **Empty:** with no `rewards.rates` row the endpoints return the built-in defaults, so the page
  still renders editable values.
