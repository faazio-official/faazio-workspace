# Blood Donor Module

Blood Donor is a Pharma sub-app feature entered through the Droplet/Donor tab. It
supports donor registration, targeted donor requests, and the district-wide donation-request
board.

## Entry and navigation

- `SubAppWrapper` → Pharma → Donor: unregistered users open `BloodDonor` registration;
  registered users see `DonorDashboard` inside the Pharma wrapper.
- `BloodDonorDetails` is a root-stack route opened from Ask Blood matching results.
- `BloodRequestDescription` is the root-stack route for board requests; a `BLOOD_REQUEST_NEW`
  notification opens it directly when its payload carries `requestId`, else the `BloodDonor` board.

## Current workflows

- Registration remains the five-step wizard: blood details, health and eligibility,
  availability and location, alerts, and review/consent.
- **Ask Blood is a single public-request form — there is no donor to pick.** It collects the blood
  group, the **district** (searchable dropdown fed by `GET /geo/districts`), the **patient name**,
  and the **contact number** with a `+91` prefix and a **Same as my login number** checkbox (disabled
  with a note when the account has no phone). The post button stays disabled until a group, a
  district, a 2+ character name and a valid 10-digit Indian mobile are present.
- The post goes to `POST /blood-requests` as `{ districtCode, bloodGroup, patientName, contact }`
  (outcome-returning; never a fabricated local row). The gateway resolves city/state from
  `admins.district_master`, so client text is never trusted, and fans `BLOOD_REQUEST_NEW` out to
  every customer whose `checkout.users.district_code` matches — not only consented donors. Identity
  fields are PII: the server strips them from the public/anon projection, so only signed-in viewers
  see who the patient is and who to call. `contactPerson` is not asked for any more; the patient
  name is stored in both fields so legacy card copy still reads sensibly.
- The requester still sees the four honest write outcomes: posted, queued offline (the `request`
  outbox op replays it), signed out, and rejected (daily rate limit / unknown district).
- Targeted donor requests are unchanged and remain a separate flow: `DonorDetailsScreen` sends a
  request to exactly the selected donor, the recipient sees it in `Requests for You`, and
  `IncomingDonorRequestCard` accepts or declines (`PUT /donor-match-requests/{id}/status`,
  recipient-only, pending-only, outcome-returning; the server enqueues a PII-free
  `MATCH_ACCEPTED`/`MATCH_DECLINED`). **Contact is not disclosed on acceptance** (reveal-gated future).
- Board freshness is explicit, not incidental: `useBloodRequests` refetches on the caller-local
  `reloadKey`, on the store's `requestsReloadKey` (bumped in `applyOutcome` only once a `request` op
  is `synced`, never on the optimistic enqueue), on a foreground `BLOOD_REQUEST_NEW` push
  (`services/pushRefresh.ts` `subscribeBoardRefresh`, fed by `services/customerPush.ts`), and on
  refocus. Concurrent loads are ticket-guarded (newest wins).
- The board lists every **live** request (`expires_at is null or expires_at > now()`); a request past
  its Ask-Blood deadline drops off the board and the hourly sweeper deletes the row. Each card opens
  `BloodRequestDescription`, whose primary action dials the stored number through the native dialer
  as `tel:+91…` (`toE164` from `lib/phone`, the same +91 convention as the Sell With Us form), next
  to share and map.
- The request feed is fully server-backed (`GET /blood-requests` via `useBloodRequests`): a server
  `200 []` is an honest empty, and offline shows a labelled stale/offline chip — never fixture rows.
  The feed keeps its chips, search, details page, Interested
  action, Accept & Proceed action, share, phone, map, and nearby-request behavior, with district and
  blood-group filtering through the two pills under the search field (`BoardFilterSheets`).

## Key files

- `BloodDonorScreen.tsx` — registration wizard and registered-dashboard mode gate.
- `DonorDashboard.tsx` — incoming targeted requests plus the district request board.
- `components/AskBloodSheet.tsx` — the public district request form and its outcome states.
- `components/SelectField.tsx` — bottom-sheet select; `searchable` adds a filter box for long
  sources such as the 777-row district master.
- `components/MatchingDonorCard.tsx` — safe donor search result card.
- `DonorDetailsScreen.tsx` — selected donor details and targeted request action.
- `components/IncomingDonorRequestCard.tsx` — donor-specific incoming request card.
- `services/donorDirectory.ts` — async donor discovery repository seam.
- `state/bloodDonorStore.ts` — registration, hospital interactions, targeted request state,
  persistence, hydration, and logout reset.

## State and privacy

`DonorMatchRequest` stores requester ID/name, selected donor ID/name, blood group, city,
request timestamp, and a lifecycle `status` (`pending` | `accepted` | `declined` | `completed`
— mirrors the server `match_status`). `bloodDonorStore` keeps the outgoing list
(`donorMatchRequests`) and the server-hydrated incoming list (`incomingMatchRequests`), and mirrors
responses to `PUT /donor-match-requests/{id}/status` as an outcome-returning write; the
`faazio/bloodDonor/v1` AsyncStorage blob is the optimistic cache (`register`/`interest`/
`interest-remove`/`match`/`match-status`/`request` outbox ops flush on hydration + foreground). A
queued response is never reverted by a stale server read.

Donor contact details are not exposed in search results, donor details, or on acceptance. Health
data is never logged. The gateway/`blood.*` schema is the durable home (RLS own-rows; the
`blood.donor_directory` view is the display-safe public projection).

## Data and backend seam

`data/pharma/bloodDonors.ts` retains the typed `@mock` `DonorProfile` registry as an unused
type-checked seam (no runtime imports).
`services/donorDirectory.ts` exposes `findMatchingDonors(city, bloodGroup)` →
`{ donors, source }` and `getDonorById(donorId, source)`. It reads the server directory through the
no-fallback `GatewayClient.fetchBloodDonors` (`GET /donors`), so the caller can tell a live
(possibly-empty) consented directory from an offline failure: a `200 []` is an honest
`empty-authoritative`, a failure is `offline-fallback` (an empty directory, labelled — never
fixture donors). The `source` rides the `BloodDonorDetails` route so a donor opened from a live
search resolves only from server rows and a fixture donor is never shown as consented live.
Un-tapping interest calls
`GatewayClient.clearBloodInterest` (`DELETE /blood-requests/{id}/interest`), queued as an
`interest-remove` outbox op when offline.

The Go Chi gateway owns donor search, authorization, request creation, district fan-out,
recipient-scoped incoming reads, and status transitions. Still future: secure contact disclosure
after an accepted response (reveal gate), per-district board filtering on the client, and real geo
distance (device coords + an earthdistance/lat-lng index).
