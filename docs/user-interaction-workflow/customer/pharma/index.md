# Pharma — domain index

**Status:** Shipped (pharmacy discovery is server-driven; prescription and blood flows shipped)
**Routes:** `SubApp` `PHARMA` (`PharmaScreen.tsx`), `MedicalShopDetails`, `ProductDetail`,
`PrescriptionFlow`, `BloodDonor`, `BloodDonorDetails`, `BloodRequestDescription`
**Trigger:** Home → Pharma, pharmacy card, prescription entry, or blood-donor entry.

## Flows

| Flow | Doc |
|---|---|
| Prescription upload + quote | [prescription-upload.md](./prescription-upload.md) |
| Blood donor / request board | [blood-donor.md](./blood-donor.md) |
| Blood donor detail + request description | [blood-donor-details.md](./blood-donor-details.md) |

## Pharmacy discovery

- All product cards (e.g., in `PharmaScreen` and `MedicalShopDetailsScreen`) hide the price, displaying a "Price on prescription" placeholder. The underlying price is still used for cart/checkout logic.

- `PharmaScreen` loads `fetchPharmaSections` (`GET /sdui/pharma`), `fetchStores('PHARMA')`,
  coupons (`GET /coupons?app=PHARMA`), and server discounts (`GET /promo/active-discounts`).
- The Pharma home hero is the published `pharma/home` SDUI layout (`GET /sdui/layout`) rendered as
  the first scroll row below the pinned header. While a hero is live, `SubAppWrapper` squares the
  header bottom and paints a Pharma-teal backdrop behind the poster (same band treatment as Mart),
  and it owns the `pharma` layout read so the live check and the band share one fetch.
- Pull-to-refresh on the Pharma home feed (`AppRefreshControl`) re-runs `usePharmaFeed`
  (`{ feed, refreshing, refresh }`), and only when the drag began at the top (`usePullToRefreshGate`). A failed read keeps the current rails and stops the spinner —
  it never fabricates or blanks. The underlying 300 s Valkey cache means a pull can return the same
  doc until the key lapses (see [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md)).
- `MedicalShopDetailsScreen` loads `getStore` + products.
- Product detail uses the shared PDP path.

## State

- `useCartStore` — pharmacy cart lines.
- `useBloodDonorStore` — donor draft, registration, matches, offline outbox.
- `useLocationStore` — nearby pharmacy origin.
- Prescription flow uses local component state + `useOrdersStore`; `usePharmaStore` is not part of
  that flow (it is only used by account-deletion/logout cleanup).

## Data path

- `pharma.prescriptions`, `pharma.quote_items`, `pharma.status_history`.
- `blood.donors`, `blood.requests`, `blood.interests`, `blood.match_requests`.
- `directory.stores`, `catalog.products`, `inventory.stock`.

## Success / error / empty

- **Success:** pharmacy rail/detail render server rows; prescription submits with a server Rx id;
  donor profile/request writes return a sync outcome.
- **Refreshing:** branded pull-to-refresh on the Pharma home; rails stay visible while it runs.
- **Error:** inline error on the failing step; prescription/donor/match reads never fabricate rows.
  The category grid shows a retryable error after a failed read — never authored rows while online.
- **Empty:** no nearby pharmacies / no blood requests → honest empty state.

## Known gaps

- `MedicalShopDetails` has no dedicated page yet (described here only); tracked as a coverage gap.
- See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Linked docs

- `docs/architecture/mobile-app.md` (prescription + blood donor)
- `docs/architecture/monolith-breakdown.md` (pharma/blood rows)
- `data/DATA_CONTROL.md` (`@data/pharma`)
