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
