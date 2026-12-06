# Seller web intake — landing-page "Sell on Faazio" application

**App / route:** landing page `/sell-with-us` (`client/web/landingpage/src/routes/sell-with-us.tsx`)
**Status:** Shipped. Public two-step application submitted directly to `POST /public/sellers` with
`source = 'web'`; no Firebase, OTP, bearer token, client fixture or fallback.
**Trigger:** the "Sell with us" link in the landing-page header/footer, or the seller CTA on
`/partners`.

## Steps

1. **Business & shop details** (`StepBusiness`,
   `src/components/sell-with-us/step-business.tsx`): owner name, business address, 10-digit owner
   mobile, contact email and a shop card. The shop card selects FA MART / Food / Pharma, shop name,
   10-digit shop phone, address and map pin, an active root category plus an active direct-child
   sub-category from the live taxonomy, and one to five shop photos.
2. **KYC, bank & agreement** (`StepPayout`,
   `src/components/sell-with-us/step-payout.tsx`): PAN (`^[A-Z]{5}[0-9]{4}[A-Z]$`), optional GSTIN,
   state and district from the public geo masters, the vertical licence (FSSAI for Food, drug licence
   for Pharma, optional registration certificate for Mart) with its private upload, payout beneficiary
   / bank / account number (6–20 digits) / IFSC and the mandatory passbook image. The applicant then
   selects the live contract tier and accepts the Terms, Seller / Partner Agreement and content
   permission.
3. **Submit.** One `POST /public/sellers` carrying the full `createSellerRequest` shape (one shop in
   `vendors[]`), `source: 'web'` and `otpVerified: false`. The gateway ignores the OTP flag on the
   public route, runs the same field/identifier/compliance/tier/clickwrap gates as the app, and writes
   `sellers.sellers.user_id = NULL`.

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
- **Error:** field-level checks identify missing or malformed details; gateway failures and failed
  uploads are reported inline, with no fake success state.
- **Empty:** unavailable category/tier/geo data or a map that cannot load blocks submission honestly.

## Verify

```bash
cd client/web/landingpage && npm run typecheck && npm run build
```

The public endpoint aliases and KYC upload route are the gateway contract for this flow.

## Linked docs

- [`seller-registration.md`](./seller-registration.md) — the separate customer-app application.
- [`index.md`](./index.md) — the onboarding domain index.
- `docs/FAAZIO_USER_FLOW_GUIDE.md` — landing page application flow and control inventory.
