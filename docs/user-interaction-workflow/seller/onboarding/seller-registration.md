# Seller registration / application

**App / route:** customer app `SellWithUs` (`features/seller-onboarding/SellerRegistrationScreen.tsx`)
**Status:** Shipped (mobile-only by design; the portal deliberately has no seller-application form.
On approval the seller's portal login is auto-provisioned from `contact_email` — role `SELLER`,
scoped to `seller_id`, `must_change=true`; the seller app is a WebView over the portal.)
Contract acceptance, the server-owned rate card and the compliance status gate are **Partial**: the
acceptance/IP/tier audit is live, but no government GSTIN/PAN/FSSAI/bank provider is linked yet. The
application form itself no longer has a signature step or agreement tick-boxes: submitting the form
while signed in is the applicant's acceptance (see step 4).
**Trigger:** "Sell with us" entry in the customer app. A visitor without the app can submit the
separate public landing-page application at `/sell-with-us` (`POST /public/sellers`, `source = 'web'`,
no OTP); it is a full KYC application, not an enquiry row (see [`seller-web-intake.md`](./seller-web-intake.md)).

## Steps

1. Applicant enters account fields (owner name, PAN, optional GSTIN) and one shop entry
   (app, category, per-store fee, FSSAI or drug licence, own pin, optional masked
   bank override, and **at least one shop-front photo**, up to five).
    The applicant first chooses the app brand (Mart / Food / Pharma), then a required searchable
    **Shop category** dropdown opens the active root categories from that brand's server taxonomy. A
    required searchable **Sub-category** dropdown directly below it lists only the picked root's active
    children (one real `/categories` read per app); both remain disabled with honest loading/unavailable
    placeholders while the tree is loading or cannot be read. **Next** refuses with *"Choose where to
    sell — Mart, Food or Pharma."*, *"Pick the shop’s category."* or *"Pick the shop’s sub-category."*
    until the required choices are made. Changing the app or root category clears the sub-category pick;
    a restored draft keeps its saved choices.
   That pair is the shop's **Mart binding** (`0192`): one active root category and one of its leaves,
   enforced by a database trigger and re-checked on every seller product write. Since **`0233` one
   shop phone maps to one account, while an owner number may own many accounts**: the same owner
   number may be reused for another shop, but the **shop number** must be one no other shop uses and
   the **contact email** must be new (it becomes that account's portal login). Each accepted
   submission is therefore a full application — its own KYC, bank and passbook — and the
   under-review / approved card still lists the shops the account already holds in two labeled
   sections — **Active shops** (Live, with **Request change** per shop) and **Under review**
   (`category › sub-category`) — above the **Register another shop** button.
   The pinned shop location is stored as the **full reverse-geocoded address** the pin resolves to,
   which is what the merchant's application, the under-review card and the admin review page show —
   no map lookup is repeated on the admin side.
   The **shop number** is a single field like the fields around it: the `+91` dial code is plain
   inline text at the start of the value line (no separate box or control), followed by the 10
   national digits — the field strips non-digits and caps at 10. A **Same as owner number** tick below it mirrors the owner number into the shop
   number and keeps them in step while the owner edits theirs, leaving the field read-only. The tick
   is pre-selected for new drafts and off for drafts saved before it existed.
   **Every shop must share its location** before submission: the "Pin your shop" picker shows a
   native `MapView` with a draggable marker (matching the landing page's `sell-with-us` map) so the
   seller can tap or drag the pin onto the shop door itself. The marker is always drawn — before any
   choice it sits at the camera centre so the "tap or drag the pin" hint has a pin to point at, and
   **Confirm pin** stays disabled until a real point exists. Address search and "use my current
   location" remain the reliable alternatives when map tiles are unavailable (a missing/restricted
   Google Maps SDK key renders a blank canvas): when the map fires no load callback within 6 seconds
   the picker shows an in-card notice — with a red pin glyph — telling the seller to set the pin by
   search or current location instead of leaving a silent blank canvas. Permission-aware error copy
   and a Settings fallback are kept. The first shop's reverse-geocoded point sets the account
   state/district.
   The Business account step carries no per-question description text: field labels (dark ink, not
   muted grey) plus the controls only. The same applies to the Owner PAN & licence and Payout
   account steps — no section notes, licence hints, passbook hints or district status line.
   Step 2's **Submit** button is always enabled; tapping it with missing or
   invalid fields shows a red inline message naming exactly what to fill in (and jumps back to
   Step 1 when a Step 1 field is the problem) instead of being greyed out.
2. Contract tier: no rate-card question is shown. The screen reads `GET /sellers/contract-tiers` in
   the background (server-owned rate card, nothing hardcoded on the client) and puts the shop on the
   lowest-commission published tier, which `POST /sellers` receives as `contractTier`; the Terms of
   Service summary states that Faazio charges that commission per delivered order. If the catalogue
   cannot be read, submit is blocked with "Could not load the rate card. Reconnect and try again."
   and re-fetches it, never substituting a local card.
3. No clickwrap UI: there are no agreement tick-boxes in the form. Submitting the application is the
   acceptance, and `POST /sellers` still receives the three consent flags the gateway requires
   (`termsAccepted`, `partnerAgreementAccepted`, `ipLicenseGranted`) as accepted. The full public
   merchant disclosure is `https://faazio.com/seller-terms` (landing-page route
   `src/routes/seller-terms.tsx`; `/partner-terms` 301-redirects there); the acceptance audit stays
   server-side.
4. No OTP signature step: the Signature card (Send OTP, 6-digit code, Verify, resend countdown,
   "OTP verified" panel) is gone, and `otpVerified` is no longer sent as a claim — migration `0158`
   made the column tri-state and the gateway leaves it `null` on submission. The applicant is already
   a signed-in customer-app user, and the gateway separately rejects a bearer token whose phone claim
   does not match `contactPhone` (`401 otp_unverified`). Seller OTP helpers
   (`sendSellerOtp`/`verifySellerOtp`, Firebase phone auth) are no longer used by this screen.
5. KYC documents upload (`uploadSellerDocument`), and per-vendor **shop photos**: each picked image is
   POSTed to `POST /media/avif`, which re-encodes it to AVIF server-side and returns an
   `assetId`/`key`. The gateway converts because React Native has no AVIF encoder; the bytes are
   re-encoded from pixels, so camera EXIF/GPS never reaches storage. The conversion runs on a
   **detached 45 s deadline**, not the router's 10 s request timeout: a full-resolution camera JPEG
   takes several seconds to decode/downscale (long edge 1280)/encode on a shared instance, and the
   old 10 s deadline cancelled the asset-row insert mid-submit, surfacing as a 500
   (`media_unavailable`, "could not register image") for real phone photos. The client uploads
   these one at a time so several full-resolution photos cannot oversubscribe the encoder.
   Client-side hardening: `DocumentCapture` selects a ≤1280px camera format (`useCameraFormat`
   `photoResolution`) so captures stop sending full-sensor 12–50 MP bodies, and `uploadShopPhoto`
   fails fast locally with `photo_too_large` when a body still exceeds 4 MiB (shown as the
   "retake" copy); `media_unavailable` itself now reads as "converter busy — try again", since it
   is a server fault rather than a bad photo. The capture defaults to **flash auto** with an
   auto → on → off toggle (a hardcoded flash-off produced near-black KYC/shop frames in poor
   light), the review step uses `contain` so the whole frame is visible with a "dark or blurry?
   retake" prompt, and the JPEG's EXIF orientation is applied server-side before the AVIF re-encode
   so a portrait shot is never stored sideways. The
   application then sends each vendor's ids as `shopPhotoIds`.
6. `gateway.submitSellerApplication(input)` → `POST /sellers` stores `sellers.sellers.user_id` from
   the auth subject, the `vendors[]` payload, the acceptance audit (timestamp, IP hash, account id),
   the resolved tier/rate-card version and the compliance status. `districtCode` is derived from the
   first pinned shop's reverse-geocoded district and is **required** (`400 district is required`).
7. `GET /sellers/me` returns the newest application linked by `user_id` (`404` = none), including the
   `vendorCount`/`vendorApps` rollup from `directory.stores`, so the "Shops" row survives a
   cross-session reload (the create response carries the same rollup). When the account has no linked
   application, the handler claims one: a landing-page submission (`source = 'web'`) is written with
   `user_id` NULL, so a row whose owner phone matches the verified phone on the caller's token
   (`auth.Phone`, trailing-10-digit compare) is bound to the account (`user_id` + `otp_verified = true`,
   audited as `SELLER_CLAIM`, migration `0197`) and returned. That is what makes "applied on the
   website, then installed the app and signed in with the same number" a single application instead of
   a blank form. A row that already belongs to another account is never re-claimed. The admin detail
   (`GET /sellers/{id}`) returns each vendor's stored name, app, fee, licences, **address, phone,
   hours, latitude/longitude** and its **AVIF shop-photo CDN URLs**, so the review page can show every
   shop's pin and gallery (not just its fee).
8. A rejected application can be edited with `POST /sellers/{id}/edit` (REJECTED only; currently
   seller-role-gated, so the customer-app applicant cannot use it — see Known gaps).
9. **Local autosave draft (no Save button):** every change — account fields, shop cards, captured
   document/shop-photo URIs and the resolved tier — is debounced
   (~600 ms) into an AsyncStorage draft keyed per account
   (`faazio:seller-onboarding:draft:v1:<userId>`, `features/seller-onboarding/sellerDraft.ts`) and
   restored on the next open, so a half-filled application survives leaving the screen, backgrounding
   or an app restart. The phone number is kept. The draft is cleared on a
   successful submit and whenever `GET /sellers/me` reports `PENDING_REVIEW`/`ACTIVE`. Captured image
   URIs point at the app's local cache — if the OS purged a file, only that field needs a re-capture;
   KYC bytes are never copied or uploaded to persist a draft.
10. **Admin document requests:** `GET /sellers/me/document-requests` is read on open (and works even
    while the application is under review). A `PENDING` request renders a card above the status
    screen — "Faazio has requested you to upload your <document>" — with **Capture & upload**. Tapping
    the `SELLER_DOC_REQUEST` push notification (or the in-app notification) deep-links straight to
    this `SellWithUs` screen. The captured file uploads and fulfils the request
    (`POST /sellers/me/document-requests/{id}/fulfill`), which writes a fresh unverified KYC document,
    copies a licence onto the shop row the admin card renders (`fssai_cert_*` for Food/Mart,
    `drug_license_cert_*` for Pharma, `store_id` coming from the request), and removes the card. Both
    payloads always carry the private `fileKey` and the media `assetId` of the upload. See
    [`kyc-documents.md`](./kyc-documents.md).
11. **Under-review card** lists the application exactly as the gateway stored it, so a reload shows
    the submitted values instead of an empty form (`features/seller-onboarding/sellerSubmission.ts`):
    **Shop**, **Category** (Mart / Food / Pharma), **Licence** (`FSSAI licence` / `Drug licence` /
    `Shop certificate` — number plus `document attached` or `document missing`), **Address**,
    **Phone**, **Submitted** date, then **Application ID**, **Contract** and **Compliance**.
    The licence row reads the vendor's `fssaiNumber`/`fssaiCertKey` or, for Pharma,
    `drugLicenseNumber`/`drugLicenseCertKey` from `GET /sellers/me`.
    The card opens with the **Seller workspace** eyebrow. **Register another shop** reopens the full
    form as a **new application** for the same owner number (the `addingShop` branch always wins
    over the status card, so an under-review or approved seller can reach the form) with a cancel
    bar back to this card: the owner details are carried over, the contact email is cleared (the
    first account's email is taken), the shop number starts empty with **Same as owner number**
    unticked (one shop phone, one account), and step 2 asks for the bank and passbook again because
    the new account has its own payouts. Each account's shops render in two labeled sections —
    **Active shops** (each row: name, category › sub-category, **Live**) and **Under review** (name,
    category, **Under review**).
12. **Rejected card** shows the moderator's `rejectionReason` and, when `complianceStatus` is
    `FAILED`, the compliance note. Below it, **What to fix** names each submitted field that is
    actually blank — licence number, licence document, shop address, shop photo, owner PAN — with the
    fix for that field, so the applicant is not sent back to a generic "check your details". The
    **Fix in the seller portal** button opens
    `https://app.faazio.com/login?next=<page>`: `/seller/stores` when a shop or licence field fails,
    `/seller/settings` when the owner PAN does, with `next` set so the portal returns there after
    sign-in. Portal credentials are provisioned on approval, so an applicant without them corrects the
    fields in the form below the card and submits again — `POST /sellers` rewrites the same rejected
    row (see Known gaps).

## State

- `useAuthStore` — applicant identity (customer-app session).
- Local form state (including the resolved tier).
- `sellerDraft.ts` — device-local autosave draft (AsyncStorage, per-account key), restored on mount and
  reconciled with `GET /sellers/me` (cleared when an application is already in flight/active).

## Data path

- `gateway.listContractTiers` → `GET /sellers/contract-tiers` → `sellers.contract_tiers`.
- `gateway.submitSellerApplication` → `POST /sellers` → `sellers.sellers` +
  `sellers.compliance_validations`.
- `gateway.getMySellerApplication` → `GET /sellers/me`.
- `gateway.uploadSellerDocument` → `/media/upload-url` + R2 `PUT` + `/media/confirm` →
  `media.assets`.
- `gateway.uploadShopPhoto` → `POST /media/avif` (raw JPEG/PNG body) → AVIF object in R2 +
  `media.assets` (`owner_type = 'SHOP'`, PUBLIC, claimed by `POST /sellers`) →
  `directory.stores.photo_keys`/`photo_asset_ids`.
- `gateway.resubmitSellerApplication` → `POST /sellers/{id}/edit`.
- Local autosave only: AsyncStorage key `faazio:seller-onboarding:draft:v1:<userId>` (never sent to the
  gateway; no KYC bytes, no OTP stored).
- No fixture seller rows or local rate cards are presented as live.

## Success / error / empty

- **Success:** application pending review (`201`, `PENDING_REVIEW`), with `complianceStatus`
  `PENDING` (or `FAILED` when a format/checksum check rejects an identifier).
- **Error:** inline validation/API error; no fake approval. Server-side failure modes:
  - `400 bad_request` — missing names/PAN/email/bank/passbook, invalid platform fee/lat-lng, an
    inactive/unservable `stateCode` (validated against `admins.states`, 0073), a missing `districtCode`
    (`district is required`), or a `districtCode` whose parent state does not match `stateCode`.
  - `400 unknown_district` — `districtCode` is not in the active master (`admins.district_master`).
  - `400 otp_required` — `otpVerified` was sent as `false` (the screen no longer sends the flag at
    all; since `0158` the column stays `null` on submission).
  - `400 agreements_required` — any consent flag is missing (this screen always sends all three).
  - `400 invalid_contract_tier` — the selected tier is absent/inactive.
  - `401 otp_unverified` — the bearer token's phone claim does not match `contactPhone`.
  - `409 email_taken` — the lower-cased `contactEmail` already belongs to another application
    (`sellers_contact_email_lower_uniq`, 0068); surfaced on both `POST /sellers` and
    `POST /sellers/{id}/edit`. Since `0197` the handler answers `application_already_exists` first, so
    this is the database-level backstop (a race between two submits) — and the `23505` is classified
    by its constraint name, so it is only this code when the email is what collided.
  - `409 phone_taken` — the shop phone is already used by another account's shop
    (`stores_phone_active_uniq`, 0232) or equals another live account's owner number: the trailing
    ten digits already belong to an application the guard did not read (a concurrent submit) — and
    the `23505` is classified by its constraint name, so it is only this code when the shop phone is
    what collided. (0233 dropped the old `sellers_phone_active_uniq`; an owner phone alone is never
    a conflict any more.)
  - `409 shop_photo_unavailable` — an attached shop photo is no longer a claimable `PUBLIC` `image/avif`
    asset (swept, or owned by someone else). The landing page drops the photo references and asks for
    a re-upload; the app empties the shop's photo picks on that code and shows the gateway's message,
    so the retry re-captures the photo instead of resending the same files.
  - `409 application_already_exists` — the submitted **shop phone** already belongs to a
    `PENDING_REVIEW`, `ACTIVE` or `SUSPENDED` account (a non-rejected shop of it, or its owner
    number), or the **contact email** is already on such an account (0233; the owner phone may be
    reused). The body carries `{ status, businessName, maskedPhone, matchedField }` and no row is
    written; `matchedField` (`shop_phone` / `email` / `both`) says which input collided, and
    `error.message` names it too. The screen replaces the form with the "Application already submitted"
    card that names the shop and the number to sign in with — and, when the collision is the email, the
    email address — plus a **Use a different email** / **Use a different shop number** button that
    returns to Step 1 with that field cleared and focused. A `REJECTED` row is promoted back to
    `PENDING_REVIEW` instead.
  - `409 compliance_failed` — an admin tried to activate an application whose format/checksum
    compliance status is `FAILED`.
  - `50x media_unavailable` — the AVIF converter or the media registry/storage is temporarily busy
    (a full-resolution phone photo normally takes 15–25 s on a shared instance). The copy tells the
    seller the photo itself is fine and to retry; it no longer claims the photo reached the server
    when the failure was a converter/storage step.
  A KYC/passbook media failure is re-tagged client-side as `document_upload_failed` ("We couldn’t
  upload your document") so the seller is not told the shop-photo converter is busy.
  The mobile screen maps the gateway `code` to specific copy (duplicate email, unverified phone,
  unknown district, missing agreements, invalid tier) instead of one generic "try again" message.
- **Empty:** no application → onboarding entry state.

## Known gaps

- Mobile OTP verification is unavailable when Firebase Auth is unconfigured; the screen says so.
- **Government validation is not linked.** The default `FormatComplianceValidator` checks PAN/
  GSTIN/FSSAI/IFSC shape and the GSTIN checksum, records `sellers.compliance_validations`, and leaves
  the account `PENDING`. A real provider is a server-side adapter (`Handler.WithCompliance`).
- Compliance `PENDING` does not block activation; only `FAILED` does. The district admin's manual KYC
  review is still the verification authority until a provider is linked.
- A rejected application resubmits in place: `POST /sellers` matches the caller's own `REJECTED` row
  (`Repo.matchRejectedApplication`: `user_id`, then contact email, and — for a legacy row with no
  email on file — the owner phone by its trailing 10 digits; 0233 made the email the primary match
  because one owner phone may own many accounts), rewrites it with the
  corrected fields, sets `PENDING_REVIEW`, clears `rejection_reason`, keeps `rejection_history`, and
  replaces the old pending shops / `sellers.kyc_documents` rows (the shop gallery is inherited when
  the resubmission sends none; a shop that already went live keeps its row). `POST /sellers/{id}/edit`
  still needs a SELLER role the applicant only gets on approval, so the app uses `POST /sellers`.
- The rejected card's **Fix in the seller portal** link lands on the portal sign-in: portal
  credentials are issued by the activate step, so an applicant rejected straight out of the app has
  none yet and must use the in-app form. Opening the portal edit pages to a rejected applicant needs a
  signed, single-use link from the gateway.
- See [`../../../KNOWN_GAPS.md`](../../../KNOWN_GAPS.md).

## Local verification (no Firebase / SMS)

The gateway verifies Firebase ID tokens first and falls back to legacy Supabase/GoTrue **HS256**
tokens signed with `SUPABASE_JWT_SECRET`. That makes the exact server path
(`auth.Require` → `checkout.ProvisionUserID` → `auth.OTPSigned` → `sellers.CreateExtended`) drivable
locally without Firebase:

```bash
# gateway running with SUPABASE_JWT_SECRET set; local Postgres migrated to the latest migration + seed
export SUPABASE_JWT_SECRET='<same secret the gateway uses>'
export SHOP_PHOTO_IDS='<id1>,<id2>'   # one unclaimed DRAFT AVIF asset per applicant
server/gateway/scripts/simulate-seller-registration.sh 5 http://localhost:8080
```

Every application must carry at least one shop-front photo (the public web application shares the
same `shopPhotoIds` rule), and a claim promotes the asset `DRAFT → ACTIVE`, so each applicant needs its own
id. Without R2 credentials locally, seed N drafts directly in `media.assets` (the script's header has
the exact `insert … 'DRAFT'` one-liner) and pass their ids.

The script mints one HS256 token per applicant (`sub` + matching `phone` claim) and submits a valid
`POST /sellers` body (`otpVerified: true`, unique sub/phone/email), then asserts `201`,
`PENDING_REVIEW`, and that `GET /sellers/me` returns the same `sellerId`. Exit code is non-zero on
any failure. It writes real rows through the real handler — no fixtures.

## Admin review page (`/admin/district/sellers/[id]`)

The district admin detail page mirrors the app's two-part Sell with us form as **stacked form blocks**,
in the merchant's own order, so a reviewer checks the application the way it was filled in:

1. **1 · Business account** — owner name, owner number, contact email (masked until **Show hidden
   details**), shop name and shop address, plus OTP-verified ("Not recorded" until an operator records
   one, since `0158`) and terms-accepted timestamps. Its own
   **Edit** writes owner name, phone and address (an address change re-enters review).
2. **2 · Owner PAN, licence & payout** — owner PAN (masked until revealed), GSTIN (checksum-validated), the
   category licence number and contract tier, then, inside the same block, **Documents on file**: every
   KYC document with **View**, **Verify** and **Request** (re-upload), plus request buttons for the
   missing document types. **View** opens the file in an in-page preview dialog (image or PDF embed)
   instead of a new tab. The block closes with the **Payout account** — beneficiary, bank name, masked
   account number and IFSC with its own **Edit**; a corrected IFSC clears a compliance block on save.

Each block shows labelled 12px labels over 14px values, two columns on desktop and one on phones. The
shop itself renders inside block 1 as its own card with live/paused state, address, phone, hours,
category, map pin, licence number + **View certificate** (same in-page preview dialog), shop photos
(natural-aspect previews, not square crops — tapping one opens the preview dialog with prev/next
across the gallery) and the inline platform-fee editor. The shop card also carries
**Request re-upload** (licence: `FSSAI` for FOOD, `SHOP_LICENSE` otherwise — the ask lands in the KYC
set) and **Request new photos** (`SHOP_PHOTO` with the shop's `storeId` — fulfilment appends to that
shop's `directory.stores` gallery). Each button disables while its request is pending. **Decision**
(verify & activate, reject, suspend) and the one-time **Seller login** credential follow the forms.

## Draft autosave and the superadmin draft board

Every keystroke debounces 600 ms into the local draft (`sellerDraft.ts`) and, for a signed-in
applicant, a gateway mirror (`PUT /seller-drafts/me` carrying the **whole form as typed** plus a
per-slot attachment status). Backing out, closing the app or tapping **Next** flushes the same mirror
on unmount. The mirror is the applicant's answers only — KYC/bank text and a `captured`/`missing`
status per attachment (shop photo, licence document, passbook). Draft image and PDF bytes stay on
the device and are uploaded only when the application is submitted.

The superadmin console reads the mirrors at `/admin/super/sell-with-us-drafts` (who started, which
phone to call, how far they got, when they last typed) and renders each draft in the **same form
layout the applicant sees** — `01 Business account`, `02 Owner PAN & licence`, `03 Payout account`,
`04 Rate card` — with an `answered / total` meter, every unanswered question shown as *Not
answered*, and each attachment stamped **Captured** or **Missing**. The form is rendered by one shared
component (`DraftFormView.tsx`) in the inline row expansion **and** in the **View form** dialog, so the
popup is never a pared-down field list. Submitting or emptying the form clears the row
(`DELETE /seller-drafts/me`, migration `0164`). The board's read is `GET /seller-drafts` and answers a
**bare JSON array** (no envelope) whose rows carry `details` (migration `0184`); the portal renders
the empty state if the payload is not an array instead of failing the render.

The board reads the app's **two** wizard steps, not a longer rail: `1 · Business account (owner,
shop & address)` and `2 · Licence, bank & passbook`. Rows untouched for more than 14 days carry a
**Stale** badge, phone numbers are masked (first three and last two digits) in both the row and the
dialog, and the dialog's **Dismiss draft** action calls `DELETE /seller-drafts/{userId}`
(superadmin-only) to clear a lead that will not come back — it removes the autosave only, never the
account or the application. The read excludes any account whose application is not `REJECTED`, so a
submitted applicant whose post-submit clear failed (offline, transient) cannot sit on the board
forever; a rejected applicant is kept because the form reopens for them. Signed-out visitors never
mirror a row, so their starts do not reach the board.

## Linked docs

- `docs/architecture/mobile-app.md` (seller onboarding)
- `docs/architecture/web-portal.md`
- `client/web/landingpage/src/routes/seller-terms.tsx` (public Seller & Partner Terms)
- `docs/RUNBOOKS/FIREBASE_AUTH.md`
- `server/gateway/scripts/simulate-seller-registration.sh`
