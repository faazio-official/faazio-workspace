# Refer & Earn

**App / route:** customer · `Referral` (`features/rewards/ReferralScreen.tsx`)
**Status:** Shipped (server-authoritative)
**Trigger:** Profile → Faazio Rewards → **Refer & Earn** row at the foot of the How You Earn card
(`FaazioRewardsScreen` → `navigation.navigate('Referral')`). The rewards card is hidden for guests, so
this screen inherits the same auth gate.

## Steps

1. On focus the screen calls `gateway.getMyReferrals()` → `GET /rewards/referrals/me`, which returns
   `{ referralCode, rewardCoins, earnedCoins, items[] }`. The code is minted on first read
   (`rewards.EnsureReferralCode`), so a new account never sees an empty hero.
2. **Code hero** — the code in large type; tapping it opens the OS share sheet with
   *"Join me on Faazio — use my code `<CODE>` and we both earn 50 coins after your first delivered
   order."* The green rule pill states the same rule on screen.
3. **Tiles** — `Signed up` (all referrals), `Coins earned` (`REWARDED`), `Waiting` (`PENDING`), counted
   from `items` exactly as served.
4. **Friend rows** — one per `rewards.referrals` row, newest first: masked referee id, join date and a
   status pill — `Signed up` (`PENDING`) or `50 Coins Earned` (`REWARDED`). Empty state:
   *"No friends referred yet"*.
5. **Apply a friend's code** — the field uppercases input and calls
   `gateway.applyReferral(code)` → `POST /rewards/referrals/apply` with `{ referralCode }`. The gateway
   answers `400 referral_self` for the caller's own code and `409 referral_already_applied` once an
   account has used one; the screen shows a single friendly alert for either and reloads on success.
6. Reward payout is **not** a client action: when the referee's first order reaches `DELIVERED`, the
   delivery drop transaction (`delivery.Repo.WithDeliveredHook` → `rewards.CreditReferralOnDelivery`)
   credits 50 coins to the referrer's `rewards.ledger` and flips the row to `REWARDED`. The screen shows
   the change on its next focus read.

## States

- **Loading** — spinner under the header.
- **Error** — *"Could not load referrals. Pull down to retry."* (re-reads on return to the screen).
- **Empty** — *"No friends referred yet"* with the invite row still available.
- **Success** — code applied alert, then a refreshed list.

## API / data

- `GET /rewards/referrals/me` — any signed-in account; `rewards.referrals`, `rewards.balances`.
- `POST /rewards/referrals/apply` — one PENDING row per referee (`referee_user_id` UNIQUE).
- Admin read: `GET /admin/referrals` on `/admin/super/referrals`.
