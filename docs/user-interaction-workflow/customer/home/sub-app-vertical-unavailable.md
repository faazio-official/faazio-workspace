# Sub-app switched off for the district (vertical availability)

**App / route(s):** customer app `SubApp` (`src/features/sub-app/SubAppScreen.tsx` — Mart `FA_MART`,
Pharma `PHARMA`) and `FoodApp` → `FoodHome` (`src/features/food/screens/FoodHomeScreen.tsx`), both
rendering `src/components/shared/VerticalUnavailablePage.tsx`.
**Status:** Shipped
**Trigger:** the customer opens a sub-app's home page while the super admin has that vertical switched
off for their district (unticked for every active district admin in
`/admin/super/district-admins` → **Vertical access**).

## Steps

1. **Availability source.** The customer app already reads `GET /geo/districts` for the service-area
   gate. Each district row now carries `verticals: {mart, food, pharma}`, derived in the gateway from
   the district's district admins: a vertical is **on** when at least one active admin for the district
   has it ticked, and on by default while the district has no active admin. `resolveServiceability`
   keeps the flags on the match and `serviceabilityStore` holds them as `verticals` (`null` = not
   reported → never blocks).
2. **Gate.** `useVerticalGate(vertical)` blocks only when coverage is `serviceable` and the matched
   district reports that vertical `false`. `SubAppScreen` maps `FA_MART`→`mart`, `PHARMA`→`pharma`;
   `FoodHomeScreen` uses `food`. The notice replaces the feed — no feed request is made for a switched
   off vertical, and loading/error states of the feed never mask it.
3. **Notice.** `VerticalUnavailablePage` shows the Faazio logo, a muted icon, the headline
   **"<Mart|Food|Pharma> from Faazio is not active in your area"**, a line naming the district and
   saying the visit was logged, **Back to home** (goes back) and **Check again** (re-runs
   `serviceabilityStore.check(true)`; the page lifts as soon as the district read says the vertical is
   live, no restart needed).
4. **Count.** On mount while blocked, `useVerticalGate` POSTs `/geo/district-verticals/view`
   `{districtCode, vertical}` (best effort, failures ignored). The gateway re-checks availability
   itself (`district_verticals` is never trusted from the client) and either counts one visit
   (`admins.district_vertical_views`, one row per district+vertical+sha256(account), `views` bumped per
   load) or, if the vertical is live again, clears that district's counter and answers
   `{recorded:false}`.
5. **Reset.** Every district-admin create/update/delete (`internal/admins`) and every view report
   clears the counters of verticals that are live again, so a later switch-off starts from zero.

## Portal side

`/admin/super/district-admins` polls `GET /admin/district-verticals/views` and the roster's **Access**
column shows each switched-off app name struck through with the district's distinct-customer count
next to it (tooltip: viewers, page loads, and that switching it back on clears the count). See
[district-admin-roster.md](../../seller/web-portal/district-admin-roster.md).

## Success / error / empty

- **Success:** the notice renders and the count lands (`{recorded:true}`).
- **Not counted:** the vertical was switched back on (gateway answers `{recorded:false}` and clears the
  stale counter) — the next **Check again** shows the feed.
- **Offline / failed coverage read:** the gate stays open (status `failed`/`unknown`, `verticals`
  `null`); the customer is never falsely told a sub-app is unavailable.
- **Empty counter:** a district whose vertical is off but nobody has opened the notice shows the struck
  badge with no number.
