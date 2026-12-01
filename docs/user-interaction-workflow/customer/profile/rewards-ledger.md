# Rewards ledger (FaazioCoins)

**App / route:** customer · `FaazioRewards` (`features/rewards/FaazioRewardsScreen.tsx`)
**Status:** Shipped (server-authoritative)
**Trigger:** Profile → Faazio Rewards, or post-checkout reconcile. Account-bound: guests do not see the rewards entry point; the rewards card is hidden on the guest account page.

## Steps

1. `useRewardsStore.reconcile()` calls `gateway.getRewards()` (`GET /rewards`).
2. The server returns coins, streak, discount card, `earnRates` (rupees per coin for Mart/Food/Pharma
   plus the app coins may be spent on) and the streak milestones, and a capped ledger.
3. AsyncStorage `faazio/rewards/v1` is a **read-through cache only**; it never overwrites a fresher
   server reconcile (race-guarded).
4. Coins are earned **inside the checkout order transaction** on every vertical, at that vertical's
   rate snapped onto the order; there is no client earn/redeem path. The screen's "How you earn" card
   prints the served rates and states that coins are spent on Food orders only.
5. Redemption is validated against the server-held balance during `POST /orders`; an over-balance
   redemption is rejected with `400 insufficient_coins`, and a redemption on any app other than
   `earnRates.redeemApp` (default FOOD) with `400 coins_not_redeemable`.
6. Streak milestones are a run of consecutive order-days: **5% off at day 6**, **10% off at day 7**
   (`STREAK_TARGET_DAYS`). Both percentages are **server-driven**: `GET /rewards` returns
   `rates.milestone6Percent` and `rates.discountCardPercent`, which a superadmin edits on
   `/admin/super/rewards` (migration `0162`); `rewardsLogic.resolveMilestones` falls back to
   `STREAK_MILESTONES` only while the server view has not loaded. The account-page streak card
   shows the day counter where the coin chip used to sit, always lights the first flame (day 1
   counts even after a broken streak), and colours the 6th/7th flame percentages white until
   reached and gold once reached. The card grant itself still fires only on the completed 7-day
   streak; the cart coupon follows `discountCardPercent`.
7. The superadmin rewards page lists everyone who reached the milestone
   (`GET /rewards/achievers?milestone=<target-1>`) with username, phone, orders, spend and best
   streak, and a **View** dialog per customer.

## State

- `useRewardsStore` (`src/state/rewardsStore.ts`) — balance/streak/card/ledger, `earnRates`,
  `milestones`, `reconcile()`, reset on logout.

## Data path

- `gateway.getRewards()` → `GET /rewards` → `rewards.balances`, `rewards.ledger`, `rewards.rates`.
- Cache: `faazio:v1:rewards:view:{userId}` 24 h; never edge-cached. Rates are read live, so a
  superadmin edit shows on the next reconcile rather than waiting out the view TTL.
- No seeded 245-coin/5-streak fiction; the old fixture is gone.

## Success / error / empty

- **Success:** server balance + capped ledger.
- **Error/offline:** cached read-through value, clearly not a new earn; reconcile retries.
- **Empty:** zero-balance state with no fabricated history.

## Known gaps

- None specific.

## Linked docs

- `docs/architecture/mobile-app.md` (rewards store)
- `docs/architecture/monolith-breakdown.md` (rewards row)
- `data/DATA_CONTROL.md` (`@data/rewards` is `@static` constants only)
