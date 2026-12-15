# Seller web intake — landing-page "Sell on Faazio" application

**App / route:** landing page `/sell-with-us` (`client/web/landingpage/src/routes/sell-with-us.tsx`)
**Status:** Shipped. Public two-step application submitted directly to `POST /public/sellers` with
`source = 'web'`; no Firebase, OTP, bearer token, client fixture or fallback.
**Trigger:** the "Sell with us" link in the landing-page header/footer, or the seller CTA on
`/partners`.

## Steps

1. **Business & shop details** (`StepBusiness`,
   `src/components/sell-with-us/step-business.tsx`): owner name, 10-digit owner mobile, contact email
   and a shop card. The shop card selects FA MART / Food / Pharma, shop name, 10-digit shop phone with
   a **Same as owner number** tick (mirrors the owner number and keeps the field read-only and in
   step while ticked), a read-only shop address filled by the map pin, an active root category plus an
   active direct-child sub-category from the live taxonomy, and one to five shop photos. The pin is
   resolved client-side (`src/lib/seller-geo.ts`, `resolveShopArea`) against the active state + district
   master by name (folded/loose) and the derived **Serviceable area** (state · district) is shown under
   the map. A district name that matches no master row is never replaced by a centroid guess: inline
   state + district pickers appear under the map with the state pre-seeded from the pin, so a code the
   gateway would reject is not submitted. A missing Maps API key shows an explicit alert instead of
   silently dropping the map.
2. **Owner PAN, licence & bank** (`StepPayout`,
   `src/components/sell-with-us/step-payout.tsx`): PAN (`^[A-Z]{5}[0-9]{4}[A-Z]$`), the vertical licence
   (FSSAI for Food, drug licence for Pharma, optional registration certificate for Mart) with its
   private upload, payout beneficiary / bank / account number (6–20 digits) / IFSC in the gateway's
   bank format (`^[A-Z]{4}0[A-Z0-9]{6}$`) and the mandatory passbook image. State and district are not
   re-asked — they come from the pinned shop. The lowest-commission live rate card is auto-selected and
   shown read-only (name, commission %, settlement days) with a retry if the catalogue cannot be read;
   **Submit** stays disabled until a tier loads and while a licence/passbook upload is in flight or has
   failed. There are no agreement tick-boxes: submitting the application is the acceptance of the Terms
   of Service, Seller / Partner Agreement and content licence (the request still carries all three
   flags).
3. **Submit.** One `POST /public/sellers` carrying the full `createSellerRequest` shape (one shop in
   `vendors[]`), `source: 'web'` and `otpVerified: false`. The gateway ignores the OTP flag on the
   public route, runs the same field/identifier/compliance/tier/clickwrap gates as the app, and writes
   `sellers.sellers.user_id = NULL`. The owner mobile is stored canonical (`+91XXXXXXXXXX`, migration
   `0197`), so the same number entered as `+91 98765 43210` or `9876543210` is one merchant.
4. **One shop phone, one account (0233).** An owner number may own **many** seller accounts — each
   with its own shop phone, its own contact email (its portal login) and its own payouts. Before
   inserting, the gateway looks the submission up by **shop phone** (any non-rejected shop of a live
   account, or a live account's owner number) and by **contact email**. If either is already
   `PENDING_REVIEW`, `ACTIVE` or `SUSPENDED` the submit answers `409 application_already_exists` with
   `{ status, businessName, maskedPhone, matchedField }` (`matchedField` = `shop_phone` / `email` /
   `both`) and no row is written; the form replaces itself with a status card naming the shop, the
   masked number and the field that is already taken, with **Sign in to Seller Console →**
   (`https://app.faazio.com/seller/stores`) and a **Use a different email** / **Use a different shop
   number** button that returns to Step 1 with that input cleared and focused. The owner number is
   **not** a conflict: the same owner number with a fresh shop phone and a fresh contact email
   creates a second, separate account. A `REJECTED` application is **not** blocked — the
   resubmission promotes that row back to `PENDING_REVIEW` in place with the newly uploaded KYC and
   shop media, matched by the owner account, then the contact email (so a row recorded before
   `0197` in another format still matches), then the owner phone's trailing 10 digits as a fallback
   for a legacy row with no email on file.

### Uploads

- **Private KYC documents** (passbook and the vertical licence) — `DocumentField` posts raw image
  bytes to `POST /public/media/kyc`. The gateway rate-limits per IP, writes a `PRIVATE` `KYC` asset to
  the private R2 bucket under a generated applicant owner id, and returns only `{ assetId, key }`; no
  read URL is exposed. Those values travel with the application.
- **Shop photos** — `ShopPhotosField` downsizes to ≤1600px, re-encodes JPEG to remove EXIF/GPS, and
  posts the bytes to `/media/avif`. The returned AVIF asset IDs are claimed by the seller application.

### Public data reads

- Contract tiers: `GET /public/sellers/contract-tiers`.
- State and district masters: `GET /public/geo/states` and `/public/geo/districts` (optional `?state=`).
- Categories/subcategories: `GET /public/categories?app=…&top_level=true` and the same route with
  `parent_id=…`. This is the existing public taxonomy; no fixture or fallback taxonomy is used.

## Success / error / empty

- **Success:** "Application received" with the seller ID reference; the portal Sellers list shows
  the **Landing Page** source badge.
- **Already applied:** `409 application_already_exists` renders "Application already submitted" —
  the shop name, the status in words (under review / active / on hold), the masked number to sign in
  with, and **which submitted field collided** (`matchedField`: `shop_phone` / `email` / `both`), with
  a **Sign in to Seller Console →** link (`https://app.faazio.com/seller/stores`) and a **Use a
  different email** / **Use a different shop number** button that returns to Step 1 with that input
  cleared and focused. Every duplicate answers with this one body — the guard before the write and
  the shop-phone / email unique indexes after it — so a conflict the guard could not see (a
  concurrent submit, a held `PENDING_DELETION` row) still renders the card and names the right field.
  The draft is cleared on this answer: the application is on the server, so its stored asset IDs must
  never be resent.
- **Photos no longer claimable:** `409 shop_photo_unavailable` (the media asset was swept or is no
  longer one this merchant may claim) empties the photo field and asks for a re-upload; the merchant
  adds the photos again and resubmits. It is a conflict, not a server fault.
- **One submit at a time:** the form latches a synchronous in-flight ref and takes a cross-tab lock on
  the stored draft, so a double click, Enter plus a click, or two restored tabs send one application;
  the second surface is told it is already being sent.
- **Error:** field-level checks identify missing or malformed details; gateway failures and failed
  uploads are reported inline, with no fake success state.
- **Empty:** unavailable category/tier/geo data or a map that cannot load blocks submission honestly.

## After submit — the owner phone is the link

The application has no account (`user_id` NULL), so the owner phone is the only handle on it. When the
merchant installs the customer app and signs in with that number, `GET /sellers/me` claims one of the
rows filed under that number (`user_id` + `otp_verified = true`, audited as `SELLER_CLAIM`) and the app
shows the live status and any document Super Admin requested. Since `0233` one owner number may hold
several applications (one per shop phone), and each approved one mints its own portal login from its
own contact email. See `seller-registration.md` and `kyc-documents.md`.

## Verify

```bash
cd client/web/landingpage && npm run typecheck && npm run build
```

The public endpoint aliases and KYC upload route are the gateway contract for this flow.

## Linked docs

- [`seller-registration.md`](./seller-registration.md) — the separate customer-app application.
- [`index.md`](./index.md) — the onboarding domain index.
- [`../../../architecture/sell-with-us-web-vs-app.md`](../../../architecture/sell-with-us-web-vs-app.md)
  — forensic trace of this page against the app pipeline: payload diff, the 409 guard, why this page
  cannot add a shop to an existing account, and the login-provisioning collision behind "No shop linked
  to this account yet".
- `docs/FAAZIO_USER_FLOW_GUIDE.md` — landing page application flow and control inventory.
