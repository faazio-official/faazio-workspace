# Blood donor + request board

**App / route:** customer · `BloodDonor` (`features/pharma/blood-donor/BloodDonorScreen.tsx`),
`BloodDonorDetails`, `BloodRequestDescription`; `DonorDashboard` is an embedded component inside
`BloodDonorScreen`, not a navigator route
**Status:** Shipped
**Trigger:** Pharma home blood-donor entry, request board, or incoming match notification.

## Steps

### Donor registration wizard
1. `BloodDonorScreen` renders `BLOOD_DONOR_STEPS` (blood details → health info → availability →
   notifications → review).
2. Each step validates with `stepValidation.ts`; the header chevron goes back one step.
3. Review → `useBloodDonorStore.register()` → `gateway.saveDonorProfile(profile)`
   (`PUT /donors/me`).
4. Writes return `BloodWriteOutcome` (`synced` / `offline` / `signed-out`); offline writes go to the
   `pendingOps` outbox and reconcile on hydration/foreground (server wins).

### Request board + matching
1. `useBloodRequests` loads `gateway.fetchBloodRequests()` (`GET /blood-requests`) with no filter
   arguments. The board refetches on five event-driven triggers so a stale feed can never hide a new
   request: the caller-local `reloadKey` (`DonorDashboard` bumps it from `AskBloodSheet.onPosted`),
   the store's `requestsReloadKey` (bumped in `bloodDonorStore.applyOutcome` when a `request` op
   becomes `synced`), a foreground push (`subscribeBoardRefresh` → `refreshBoards('blood-requests')`
   from `services/customerPush.ts` when the `BLOOD_REQUEST_NEW` message arrives), screen refocus, and
   app foreground (`AppState` → `active`), which is the no-push fallback for an already-focused board.
   Responses are ticket-guarded so a slow earlier fetch cannot overwrite a newer one. There is **no
   polling** — a write on another device is pushed, never guessed, and every trigger is free while idle.
2. `donorDirectory` loads `gateway.fetchBloodDonors(filters)` (`GET /donors`).
3. Interested/accept calls `gateway.setBloodInterest` / `clearBloodInterest`
   (`PUT/DELETE /blood-requests/{id}/interest`).
4. Targeted request: `gateway.createDonorMatch(donorUserId, bloodGroup, city)`
   (`POST /donor-match-requests`).
5. Recipient sees `gateway.getIncomingDonorMatches()` (`GET /donor-match-requests/incoming`) and
   responds with `gateway.setDonorMatchStatus(id, status)` (`PUT /donor-match-requests/{id}/status`).
6. Posting a public request — the **Ask for Blood** sheet
   (`components/AskBloodSheet.tsx`) — is a single form with no donor to pick: blood group chips,
   a searchable **District** dropdown (`gateway.fetchDistricts()` → `GET /geo/districts`, the
   `admins.district_master` rows), **Patient name**, and **Contact number** behind a fixed `+91`
   prefix with a **Same as my login number** checkbox that fills and locks the field from
   `useAuthStore.user.phone` (the checkbox is disabled with a note when the account has no phone).
   The post button stays disabled until group + district + 2-char name + a valid 10-digit Indian
   mobile (`lib/phone` `isValidPhone` semantics) are present. Submitting calls
   `gateway.createBloodRequest({ districtCode, city, bloodGroup, patientName, contactPerson, contact })`
   (`POST /blood-requests`). The server resolves `districtCode` against `admins.district_master`
   (deriving `city`/`state`; `unknown district` → 400), caps the account at
   `maxBloodPostsPerDay` posts per UTC day (`cache.BloodPostRate`), stamps and persists, purges the
   whole board cache namespace, and best-effort fans `BLOOD_REQUEST_NEW` out to **every customer in
   that district** (`bloodRepo.DistrictRecipientIDs` over `checkout.users.district_code`, no consent
   or blood-group filter) through `Notifier.EnqueueManyInbox` — one capped bulk insert where
   tokenless users get a `SENT` inbox row instead of being dropped. Payload is PII-free
   (`kind` + `requestId`); the receiving device refetches the board rather than trusting a push
   payload, and tapping the notification opens the request detail (or the board when the id is
   missing). A `400`/`429` is reported as `rejected` and is **not** queued in the offline retry
   outbox, because replaying it can never succeed. The sheet's four outcomes are posted, queued
   offline, signed out, and rejected.
6b. Board controls (`DonorDashboard`): a **district pill** and a **blood-group pill** sit under the
   search field (the old funnel button is gone). Each opens a bottom sheet — the district sheet lists
   `GET /geo/districts` rows with a search field and an **All districts** row, the group sheet lists
   the ABO/Rh chips with **Any group** — and a pick applies the filter immediately (no Apply button).
   The pills show the active choice and tint red while constrained; filtering is client-side on the
   fetched board (district matches the request's `city`, which the server derived from district).
   The header carries an **edit blood-group** pill (droplet + the donor's current group) that opens the
   same group sheet and writes the change through `useBloodDonorStore.updateBloodGroup()`
   (`PUT /donors/me`); the bell beside it opens `Notifications`, where `BLOOD_REQUEST_NEW` entries
   appear and deep-link to the request detail (or the board when the id is missing).
7. Posting uses the **Request expires in** dropdown (1, 2, 5 or 7 days; default 2) sent as
   `expiresInDays`; the server validates the set (`400` otherwise), stamps
   `blood.requests.expires_at = now() + days`, and an hourly sweeper (`blood.Sweeper`, started in
   `cmd/server/main.go`) hard-deletes expired rows in batches so the request's PII leaves the
   database. The board hides a request the moment its deadline passes (`expires_at > now()`), even
   before the sweep lands; legacy rows with a NULL `expires_at` stay listed.
8. The board detail screen (`BloodRequestDescriptionScreen`) shows **Patient** and **Ask for** (the
   patient name, which now stands in for the retired contact-person field) above
   age/gender/contact/location, and the share text names both. All three identity fields are
   server-owned PII: a signed-in caller receives them, an anonymous caller gets them redacted
   (blank), and they are never backfilled from a fixture. The primary action dials the stored number
   through the native dialer as `tel:+91…` (`toE164`), matching the Sell With Us form's `+91`
   convention, next to share and map.

## State

- `useBloodDonorStore` (`src/state/bloodDonorStore.ts`) — draft, registration, outgoing/incoming
  matches, interested ids, `pendingOps` outbox, and `requestsReloadKey` (device-local, not persisted;
  the board refetch trigger bumped when a posted request becomes durable). Reconciliation is internal:
  module-private `hydrateFromServer()` and the foreground `flushPendingOps()` replay, not a public
  `reconcile()`.
- `useAuthStore` — donor identity.

## Data path

- `gateway.getDonorProfile` / `saveDonorProfile` → `GET/PUT /donors/me` → `blood.donors`.
- `gateway.getBloodDonors` → `GET /donors` → `blood.donor_directory` view.
- `gateway.getBloodRequests` / `createBloodRequest` → `GET/POST /blood-requests` →
  `blood.requests`.
- `gateway.setBloodInterest` / `clearBloodInterest` → `PUT/DELETE /blood-requests/{id}/interest` →
  `blood.interests`.
- `gateway.createDonorMatch` / `getDonorMatches` / `getIncomingDonorMatches` /
  `setDonorMatchStatus` → `blood.match_requests`.
- Cache: `faazio:v1:blood:requests:group={bloodGroup};city={city}` 60 s (public/redacted); never
  edge-cached.

## Success / error / empty

- **Success:** donor profile saved / request posted / match responded.
- **Offline:** queued in `pendingOps`, shown as pending; server-wins reconcile on reconnect.
- **Error:** inline message; no fabricated donor/match rows.
- **Empty:** no requests/donors → honest empty board.

## Known gaps

- The donor-detail and request-description screens are documented separately in
  [`blood-donor-details.md`](./blood-donor-details.md).
- `StepPlaceholder` is defensive dead code (code hygiene only, not a partial user flow); see
  [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md) → "Code hygiene".

## Linked docs

- `docs/architecture/mobile-app.md` (blood donor)
- `docs/architecture/monolith-breakdown.md` (blood row)
- `client/mobile/src/features/pharma/blood-donor/README.md`
