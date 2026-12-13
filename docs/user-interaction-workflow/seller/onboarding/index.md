# Seller onboarding — domain index

**Status:** Shipped (by design: the seller's login is auto-provisioned on approval; the seller app is a WebView over the portal). The landing page `/sell-with-us` runs a public **2-step application without OTP** and files a full KYC row with `source = 'web'` (see [`seller-web-intake.md`](./seller-web-intake.md)); the old public enquiry intake (`POST /seller-inquiries`) and its admin queue are retired. Vendor fee/cover steps remain tracked as separate gaps in [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).
**Surfaces:** mobile `SellWithUs` (`SellerRegistrationScreen.tsx`) for application + KYC upload,
the landing page `/sell-with-us` for a public browser application (no OTP, no install),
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

0. A visitor applies at `/sell-with-us` — step 1 (business and one shop) → step 2 (KYC, bank,
   contract tier and agreements) → public `POST /public/sellers` with `source = 'web'` and
   `otpVerified: false`. No enquiry row or promotion step.
1. Applicant completes `SellWithUs` on mobile and submits `POST /sellers`.
2. Applicant uploads KYC documents through the mobile media pipeline.
3. District/super admin verifies documents and the application.
4. Seller opens portal `/seller/onboarding` and creates a vendor via `POST /seller/stores`.
5. Seller adds products (`PENDING_REVIEW` → `ACTIVE`), then receives orders and payouts.

## Lifecycle

```
web application (/sell-with-us → public form → POST /public/sellers, source 'web', no OTP)
  → application (POST /sellers, mobile — source 'app')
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
- Landing page `/sell-with-us`: local component state only (React state, no store). Private KYC
  bytes go to `POST /public/media/kyc`, which mints a private asset under a generated applicant owner
  ID. There is no Firebase session or token.
- `POST /public/sellers` (public landing page) and `POST /sellers` (authenticated mobile) →
  `sellers.sellers` with `source` = `'web'` or `'app'`; the portal Sellers list shows the source
  badge. The legacy `POST /seller-inquiries` intake and its admin queue are removed.
- `GET /sellers/me`, `GET /sellers/{id}` → `sellers.sellers`.
- `POST /public/media/kyc` (landing page) and
  `POST /media/upload-url` + `POST /media/confirm` (mobile) → `media.assets`.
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

- **The portal has no application form; the public landing page does.** The customer app submits
  through `POST /sellers`; `/sell-with-us` submits the full KYC application through
  `POST /public/sellers` without OTP. Neither creates an enquiry row
  ([`seller-web-intake.md`](./seller-web-intake.md)).
- **Portal login is auto-provisioned on approval:** `POST /sellers/{id}/verify-kyc` (or
  `PATCH /sellers/{id}/status` → `ACTIVE`) creates a `SELLER` `admins.portal_users` row scoped to
  `seller_id` from the application's `contact_email` (`must_change=true`), and returns the one-time
  temporary password to the approving admin in the response (never logged). Provisioning is
  idempotent — an existing login is reused, and an email already owned by another account is
  reported as skipped, in which case a superadmin can still issue one at `/admin/super/credentials`
  (HS256 JWT in HttpOnly cookies). An `ACTIVE` patch whose contact email already owns another
  seller's login is **refused before the status changes** (`409 login_email_conflict`, naming that
  account) so no seller is approved with a login that can never exist; the fixes are
  `POST /sellers/{id}/merge-into/{targetSellerId}` (the shop joins the existing login), an alternate
  `loginEmail`, or `forceOverride` (that login is transferred here). Every approval surface **shows**
  that one-time credential with copy + WhatsApp hand-over (super board sheet, district review card); a
  login whose password was missed is reset and re-shared from `/admin/super/credentials` (the
  role-tabbed board, Sellers tab) — see
  [`web-portal/credential-handover.md`](../web-portal/credential-handover.md).
- **Compliance is recomputed, not frozen:** the format/checksum adapter runs at application creation
  and is re-run on `PUT /sellers/{id}/bank-account`, `PATCH /sellers/{id}`, `POST /sellers/{id}/edit`,
  and at activation (`verify-kyc` / `PATCH status → ACTIVE`). A `FAILED` verdict blocks activation
  until the flagged field is corrected; the district review page's **Registered details → Edit**
  lets the admin fix a bad payout IFSC (account number stays masked) and shows the blocking reason
  on the **Decision** card.
- **Seller app is a WebView over the portal:** the seller partner app loads the portal, so there is
  no native seller auth or separate seller web app to build.

## Known gaps

- Mobile seller onboarding still requires Firebase phone OTP; that separate authenticated mobile flow
  reports an honest failure when Firebase Auth is unconfigured (`SellerRegistrationScreen.tsx`).
- See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Linked docs

- `docs/architecture/web-portal.md`
- `docs/architecture/monolith-breakdown.md` (sellers/media rows)
- `docs/RUNBOOKS/PORTAL_AUTH.md`
