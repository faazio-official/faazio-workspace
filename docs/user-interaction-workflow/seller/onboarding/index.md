# Seller onboarding — domain index

**Status:** Shipped (by design: the seller's login is auto-provisioned on approval; the seller app is a WebView over the portal). The landing page `/sell-with-us` now runs the **same 2-step, OTP-gated application as the app** and files a full KYC row with `source = 'web'` (see [`seller-web-intake.md`](./seller-web-intake.md)); the old public enquiry intake (`POST /seller-inquiries`) and its admin queue are retired. Vendor fee/cover steps remain tracked as separate gaps in [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).
**Surfaces:** mobile `SellWithUs` (`SellerRegistrationScreen.tsx`) for application + KYC upload,
the landing page `/sell-with-us` for the same application in a browser (Firebase phone OTP, no install),
portal `/seller/onboarding` for vendor creation, district-admin review at
`/admin/district/sellers/[id]` (super admin has a list only), fee-change boards, and the landing
page `/help-centre` — an illustrative walkthrough of the application that shows no data and submits
nothing. The tutorial's onboarding chapter (`seller-onboarding.ts`) covers this application; the
remaining chapters cover the rest of the seller journey (see
[`../help-centre.md`](../help-centre.md)).
**Trigger:** "Sell with us" entry in the customer app or the landing-page `/sell-with-us` link; a
seller opens onboarding/stores in the portal; an admin opens a seller application.

## Flows

| Flow | Doc |
|---|---|
| Public web application (landing page, 2-step) | [seller-web-intake.md](./seller-web-intake.md) |
| Registration / application (mobile) | [seller-registration.md](./seller-registration.md) |
| KYC documents + review | [kyc-documents.md](./kyc-documents.md) |
| Store/vendor setup | [store-setup.md](./store-setup.md) |

## Steps (application → store)

0. A visitor applies at `/sell-with-us` — Firebase OTP → step 1 (account) → step 2 (shop) →
   `POST /sellers` with `source = 'web'`. It is the same application the app files, so there is no
   enquiry row and no promotion step.
1. Applicant completes `SellWithUs` on mobile and submits `POST /sellers`.
2. Applicant uploads KYC documents through the mobile media pipeline.
3. District/super admin verifies documents and the application.
4. Seller opens portal `/seller/onboarding` and creates a vendor via `POST /seller/stores`.
5. Seller adds products (`PENDING_REVIEW` → `ACTIVE`), then receives orders and payouts.

## Lifecycle

```
web application (/sell-with-us → Firebase OTP → POST /sellers, source 'web')
  → application (POST /sellers, mobile — same handler, source 'app')
  → KYC documents uploaded (media.assets)
  → district/super review (verify-doc, verify-kyc)
  → store/vendor created (POST /seller/stores)
  → products created (PENDING_REVIEW → ACTIVE)
  → orders / payouts
```

## State

- Mobile: `useAuthStore` (Firebase session for the customer app entry) and the portal WebView
  session for the seller app.
- Portal: `usePortalStore` + `src/lib/portal/*` (HttpOnly cookies; no bearer in the browser).
- Landing page `/sell-with-us`: local component state only (React state, no store); the Firebase
  phone session lives in memory and its ID token is read fresh per upload/submit.
- `POST /sellers` (authenticated) → `sellers.sellers` with `source` = `'web'` (landing page) or
  `'app'` (mobile); the portal Sellers list shows the source badge. The legacy `POST
  /seller-inquiries` intake and its admin queue are removed from the gateway.
- `POST /sellers`, `GET /sellers/me`, `GET /sellers/{id}` → `sellers.sellers`.
- `POST /media/upload-url` + `POST /media/confirm` → `media.assets`.
- `POST /sellers/{id}/verify-doc/{docType}` → `sellers.kyc_documents`,
  `sellers.kyc_verification_log`; `POST /sellers/{id}/verify-kyc` sets
  `sellers.sellers.status` to ACTIVE after re-running the compliance check (it writes no
  document/log rows).
- `PATCH /sellers/{id}/status` sets the moderation status; an optional `reason` is recorded in the
  audit entry and persisted to `rejection_reason` + `rejection_history` on a REJECTED transition
  (ACTIVE clears the rejection trail). An activation re-runs compliance first.
- `PUT /sellers/{id}/bank-account` (admin or seller) corrects the payout account and revalidates
  compliance, so a fixed IFSC clears a stale `FAILED` verdict. `PATCH /sellers/{id}` and
  `POST /sellers/{id}/edit` also revalidate.
- `POST /seller/stores`, `PUT /seller/stores/{id}` → `directory.stores`.

## Success / error / empty

- **Success:** application submitted, KYC verified, vendor live.
- **Error:** inline portal errors; no fabricated approval.
- **Empty:** no application → onboarding entry state.

## Designed, not partial

- **Application is intentionally mobile-only:** `POST /sellers` is called only from the customer
  app's `SellWithUs`; the portal deliberately has no application form. This is the completed design.
  The landing page's `/sell-with-us` form is deliberately **not** an application: it collects no
  KYC identifiers and writes a `sellers.sellers` row with `status = 'INQUIRY'` that an admin follows up
  in the portal queue ([`seller-web-intake.md`](./seller-web-intake.md), [`seller-inquiry-queue.md`](./seller-inquiry-queue.md)).
- **Portal login is auto-provisioned on approval:** `POST /sellers/{id}/verify-kyc` (or
  `PATCH /sellers/{id}/status` → `ACTIVE`) creates a `SELLER` `admins.portal_users` row scoped to
  `seller_id` from the application's `contact_email` (`must_change=true`), and returns the one-time
  temporary password to the approving admin in the response (never logged). Provisioning is
  idempotent — an existing login is reused, and an email already owned by another account is
  reported as skipped, in which case a superadmin can still issue one at `/admin/super/credentials`
  (HS256 JWT in HttpOnly cookies). Every approval surface **shows** that one-time credential with
  copy + WhatsApp hand-over (super board sheet, district review card); a login whose password was
  missed is reset and re-shared from `/admin/super/credentials` (the role-tabbed board, Sellers tab)
  — see [`web-portal/credential-handover.md`](../web-portal/credential-handover.md).
- **Compliance is recomputed, not frozen:** the format/checksum adapter runs at application creation
  and is re-run on `PUT /sellers/{id}/bank-account`, `PATCH /sellers/{id}`, `POST /sellers/{id}/edit`,
  and at activation (`verify-kyc` / `PATCH status → ACTIVE`). A `FAILED` verdict blocks activation
  until the flagged field is corrected; the district review page's **Registered details → Edit**
  lets the admin fix a bad payout IFSC (account number stays masked) and shows the blocking reason
  on the **Decision** card.
- **Seller app is a WebView over the portal:** the seller partner app loads the portal, so there is
  no native seller auth or separate seller web app to build.

## Known gaps

- A web enquiry is promoted to the application it becomes only when the merchant applies with the
  same contact phone or email (`POST /sellers` matches and updates that same row, `0129`); a different
  phone *and* email creates a second row, and the enquiry is then rejected by hand
  ([`seller-inquiry-queue.md`](./seller-inquiry-queue.md)).
- Mobile seller onboarding OTP is unavailable when Firebase Auth is unconfigured
  (`SellerRegistrationScreen.tsx` reports it).
- See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Linked docs

- `docs/architecture/web-portal.md`
- `docs/architecture/monolith-breakdown.md` (sellers/media rows)
- `docs/RUNBOOKS/PORTAL_AUTH.md`
