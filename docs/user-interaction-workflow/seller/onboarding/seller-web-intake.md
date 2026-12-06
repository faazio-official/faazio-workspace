# Seller web intake — landing-page "Sell with us" application (2-step port)

**App / route:** landing page `/sell-with-us` (`client/web/landingpage/src/routes/sell-with-us.tsx`)
**Status:** Shipped. The page now runs the **same 2-step, OTP-gated registration as the customer app**
(`seller-registration.md`), filed as a full KYC application with `source = 'web'`. The old anonymous
enquiry form and the `POST /seller-inquiries` intake it used are retired (the queue pages were
removed from the portal nav; the legacy route files were deleted from the gateway, and the portal's
`/admin/*/seller-inquiries` pages are deprecated and unreachable from navigation).
**Trigger:** the "Sell with us" link in the landing-page header/footer, or the seller CTA on
`/partners`.

## Steps

1. **Verify your number (Firebase OTP).** `PhoneGate`
   (`src/components/sell-with-us/phone-gate.tsx`) collects the mobile number, shows the `+91` prefix,
   and sends a real SMS through Firebase `signInWithPhoneNumber` with an invisible `RecaptchaVerifier`
   (`firebaseAuth` is built lazily in `src/lib/firebase.ts` from
   `VITE_FIREBASE_API_KEY / AUTH_DOMAIN / PROJECT_ID / APP_ID / MESSAGING_SENDER_ID`). There is **no
   bypass**: without a verified Firebase identity the rest of the flow does not exist, and with no
   Firebase config the gate says verification is unavailable instead of faking a send. Recognised
   failure codes get their own copy (invalid number, too many attempts, wrong/expired code, quota).
2. **Step 1 — account** (`StepAccount`, `src/components/sell-with-us/step-account.tsx`): owner name,
   owner mobile, contact email, PAN (required, `^[A-Z]{5}[0-9]{4}[A-Z]$`), optional GSTIN, then the
   payout block — beneficiary, bank name, account number (6–20 digits), IFSC (11 chars) — and a
   **bank passbook** upload. `validateAccount` (`src/lib/seller-registration.ts`) is the mobile
   step-1 port; the passbook goes through the 3-step private upload below.
3. **Step 2 — shop** (`StepShop`, `src/components/sell-with-us/step-shop.tsx`): shop name, shop
   phone, app (MART/FOOD/PHARMA), category and sub-category from the live taxonomy
   (`GET /categories`), shop address, the **map pin** (`MapLocationPicker` — search, drag or
   current-location; `administrative_area_level_3` is the district), the app-matched licence
   (drug licence for PHARMA, FSSAI for FOOD, optional certificate for MART) with its document, and
   **shop photos** (≥1, ≤5) via `ShopPhotosField`.
4. **Submit.** `seller-registration.tsx` resolves the pin to a Faazio state + district
   (`GET /geo/states` → `GET /geo/districts/{state}`), picks the lowest-commission contract tier from
   `GET /contract-tiers` when the background load has not set one, and calls
   `submitSellerApplication` → **`POST /sellers`** with the Firebase ID token and
   `source: 'web'`, `otpVerified: true`. An existing application (`GET /sellers/me`) is shown as a
   status banner instead of a second form; a 401/`otp_unverified` sends the visitor back to the OTP
   gate with their answers kept.

### Uploads (real endpoints, no stubs)

- **Documents** (passbook, licence) — `DocumentField`: `POST /media/upload-url` (auth required) →
  `PUT` the bytes to the presigned R2 URL → `POST /media/confirm`. Only the returned key + assetId
  travel with the application.
- **Shop photos** — `ShopPhotosField`: downscaled on a canvas to ≤1600px and re-encoded JPEG (EXIF/GPS
  dropped client-side), then `POST /media/avif` (public by design; IP rate-limited) which re-encodes
  AVIF from pixels and returns `{assetId, key, url}` as an unclaimed DRAFT the create call claims.

## API / DB touched

- `POST /sellers` (`server/gateway/internal/sellers/handler.go`, `auth.Require`): `Source` defaults
  to `app`, anything other than `app|web` is a `400 bad_request`, and it is persisted through
  `Repo.CreateExtended` (which no longer overwrites a supplied source).
- `POST /seller-inquiries` and its admin queue routes are **removed** from the gateway (handlers,
  throttle entry, `enquiries.*` authz grants); `seller_leads` was already merged by migration `0129`.

## Success / error / empty

- **Success:** "Application received" with the `sellerId` reference; the partner team reviews it in
  the portal Sellers list, where it carries the **Landing Page** source badge.
- **Error:** field-level validation copy mirrors the mobile app; gateway errors surface their real
  message (`GatewayError`); upload failures keep the previous document and report the reason.
- **Empty:** no Firebase config → an honest "verification unavailable" state, nothing submitted.

## Verify

```bash
cd client/web/landingpage && npx tsc --noEmit && npx vitest run   # wire contract + step tests
cd server/gateway && go build ./... && go test -count=1 ./internal/sellers/
```

`src/lib/inquiries.test.ts` reads the Go `createSellerRequest` / `vendorApplication` structs from
`handler.go` and fails if the payload this page builds drifts from the wire contract.

## Linked docs

- [`seller-registration.md`](./seller-registration.md) — the mobile application this page now matches.
- [`index.md`](./index.md) — the onboarding domain index.
- `docs/architecture/db-schema.md` §12.41, `monolith-breakdown.md` §1 (sellers row).
