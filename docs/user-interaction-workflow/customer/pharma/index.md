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
- Tapping **Add** on a medicine (category grid, search results, Popular Medicines) increments the line to **1** and then opens the medicine's `MedicalShopDetails` page, resolved from the row's `storeId`; a row with no store id stays a safe no-op.
- The **Upload Prescription** floating pill (`UploadPrescriptionFAB`) is stacked above the floating bottom navbar — and above the cart pill when one is showing — via `prescriptionFabBottom` from `SubAppWrapper`, so it is never hidden behind the nav.

- `PharmaScreen` loads `fetchPharmaSections` (`GET /sdui/pharma`), `fetchStores('PHARMA')`,
  coupons (`GET /coupons?app=PHARMA`), and server discounts (`GET /promo/active-discounts`).
- The Pharma home hero is the published `pharma/home` SDUI layout (`GET /sdui/layout`) rendered as
  the first scroll row below the pinned header. While a hero is live, `SubAppWrapper` squares the
  header bottom and paints a Pharma-teal backdrop behind the poster (same band treatment as Mart),
  and it owns the `pharma` layout read so the live check and the band share one fetch.
- Every Pharma home section — Quick Reorder, Top Offers, Popular Medicines, Health Essentials,
  Featured Brands, Health Corner and Local Medicals — renders as a fixed three-column grid
  (`pharma-home/PharmaGrid.tsx`), not a horizontal carousel; cell width is floored from the live
  window width so three cells plus their gaps never overflow.
- The Pharma home carries the same curated category rail as Mart, directly under the hero and above
  Quick Reorder / Popular Medicines: `SubAppWrapper` passes `<CategoryImageRail app="PHARMA"
  categoryApp="PHARMA" />` as `headerRail`, fed by `GET /categories/rail` (the v2 roots curated
  `show_on_home_rail`, art from `rail_image_url`) with the grid shape from
  `GET /categories/rail-layout?app=PHARMA`. Tapping a tile opens `CategoryDrillIn` on that node with
  the PHARMA product pool (`handleRailCategoryPress`). Rail keys/TTLs are unchanged.
- Pull-to-refresh on the Pharma home feed (`AppRefreshControl`) re-runs `usePharmaFeed`
  (`{ feed, refreshing, refresh }`), and only when the drag began at the top (`usePullToRefreshGate`). A failed read keeps the current rails and stops the spinner —
  it never fabricates or blanks. The underlying 300 s Valkey cache means a pull can return the same
  doc until the key lapses (see [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md)).
- Customer-facing pharmacy identity is server-controlled (migration `0169`): when a Super Admin turns
  a store's **Customer visibility** off in the seller ledger, the store list and `MedicalShopDetails`
  read return **"Faazio store"** and omit the registered address. The app renders the server value as-is.
- `MedicalShopDetailsScreen` loads `getStore` + products. The page ends with a **Disclaimer** block
  (medical store decides availability & pricing; prescription medicines need a valid prescription;
  the copy is not medical advice), then the pharmacy's **Drug License No** when its store record
  carries `drugLicenseNumber`, and the store name + registered address. A pharmacy with no licence on
  file shows the block without the licence line (no placeholder).
- Product detail uses the shared PDP path.

## Bottom navbar

The Pharma capsule (`SubAppWrapper.tsx`, PHARMA preset) carries **Home / Alerts / Cart / History /
Donor**. **Alerts** is the bell tab: it opens the shared `Notifications` inbox (no search tab — the
pinned header's search field still searches medicines inline). See
[`../profile/notifications.md`](../profile/notifications.md).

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
