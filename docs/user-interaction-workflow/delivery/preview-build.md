# Delivery partner — preview build (`deliveryPreview`)

**Status:** Shipped (preview tooling only; the production `delivery` flavor is unchanged).
**Flavor:** `deliveryPreview` · `applicationId` `com.faazio.deliverypartner.preview` ·
`versionName <delivery version>-preview` · label "Faazio Delivery Preview".
**Entry:** `client/mobile/index.delivery.preview.js` → `installPreviewGateway()` →
`src/DeliveryPartnerApp.tsx`, which renders `PreviewScenarioRail` as its `children` overlay.

The preview APK exists so every delivery screen, sheet and edge state can be reviewed on a phone
without a store release, a live gateway, GPS or a camera. It is a **sideload-only CI artifact** —
never published to Play, never signed with a production-only key (it reuses `releaseDelivery`).

## Isolation contract

- The production entry (`index.delivery.js`), the production flavor (`delivery`) and every screen
  outside `src/features/delivery-partner/preview/` must never import `data/delivery/` or the
  `preview/` folder. `.dependency-cruiser.cjs` enforces this in `check:boundaries`:
  `no-preview-fixtures-in-app-code`, `no-preview-modules-outside-preview`.
- `scripts/configure.js` maps `APP_VARIANT=deliveryPreview` to the delivery product's env file,
  version and Firebase app, and checks `android/app/src/deliveryPreview/google-services.json`.
- Production code reads the preview only through `src/lib/previewBridge.ts`, an inert global that
  nothing sets in a production build (GPS fix, iOS background watch, document camera).

## Flow

1. `index.delivery.preview.js` calls `installPreviewGateway()` before the app module is evaluated.
2. `installPreviewGateway()` (once, guarded by a global) sets the preview bridge, keeps the rider
   signed in (`authStore` is patched so the keychain guard never drops to `PhoneEntry`), seeds
   `deliveryPartnerStore` + `callStore`, and replaces the delivery methods on the `gateway`
   singleton with the in-memory `data/delivery/previewController`.
3. `PreviewScenarioRail` floats above the tab bar (bottom-right **Preview** pill). It is passed to
   `DeliveryPartnerApp` as host-level `children`, so it renders inside the app root's single
   `SafeAreaProvider` + `OverlayHost`: its panel and the sheets it opens portal like any app-level
   surface, and the panel itself is an `OverlaySurface` (never RN `<Modal>`). Mounting the rail as a
   *sibling* of the app put `PickupOtpSheet` → `SlideUpSheet` outside every safe-area provider and
   crashed the APK on launch ("No safe area value available"). It opens a sheet with a network-error
   switch, a duty switch, 16 scenarios and 18 screen jumps; `PickupOtpSheet` and
   `PayoutBreakdownModal` are mounted by the rail because they are not routes.
4. Interactive transitions run in memory: accepting an offer moves it into the active route, pickup
   code **4829** advances a stop to `PICKED_UP`, drop code **6241** delivers, and a delivered drop
   credits the order's payout to `shiftSummary.shiftEarningsPaisa`. `0000` returns the locked copy,
   `1111` the expired copy, anything else "not correct".

## Screens and states covered

| Screen | Preview states |
| --- | --- |
| `PhoneEntry`, `OtpVerify` | idle, sending, verifying, inline error (no real Firebase) |
| `Register` | document pills, `DocumentCapture` returns a bundled sample image |
| `SubmissionSuccess` | `APPLIED`, `PENDING_REVIEW`, `VERIFIED`, `ACTIVE`, `SUSPENDED`, `BLACKLISTED`, `REJECTED` (`REUPLOAD_REQUESTED` notes) |
| `Dashboard` | online/offline shift bar, shift summary, offer list + 45 s countdown, accepted CTA, empty inbox |
| `AcceptReject` | single offer, stacked 2-pickup/2-drop offer, expired, busy, error |
| `Route` | pickup OTP gate, COD "Confirm Payment received" gate (₹485), POD OTP, failed-drop `failureReason` + "Submit failure" |
| `Payouts`, `PayoutBreakdownModal`, `EarningsDetail` | settled + pending ledger, itemised lines (base, distance, surge, tip) |
| `OrderHistory`, `Notifications`, `RiderProfile`, `EditProfile`, `Settings`, `Support` | rows, unread badge, save/logout states |
| `ActiveCall` | `RINGING`, `ACTIVE`, `ENDED`, `MISSED`, `BUSY`, `FAILED` |

Network error switch: every preview read throws, so each screen's `DPErrorState` / retry path is
reachable without unplugging anything.

## Build

```bash
cd client/mobile/android
APP_VARIANT=deliveryPreview ENTRY_FILE=index.delivery.preview.js \
  ./gradlew assembleDeliveryPreviewRelease
# → app/build/outputs/apk/deliveryPreview/release/app-deliveryPreview-release.apk
```

On this developer machine the Gradle build must not run locally (SIGKILLed by `systemd-oomd` —
see `docs/RUNBOOKS/TROUBLESHOOTING.md`); it is built in CI. The JS/hardware stubs need nothing from
the gateway: the APK runs fully offline.

GitHub Actions (`.github/workflows/delivery-preview-apk.yml`) builds and uploads it as the
`faazio-delivery-preview-release-apk` artifact. It signs with the delivery release key and uses the
delivery Firebase config (`GOOGLE_SERVICES_DELIVERY_JSON`); the preview `google-services.json` is
generated from it by `android/app/build.gradle` at build time. Nothing is published to Play.

```bash
gh workflow run delivery-preview-apk.yml
gh run watch
gh run download <run-id> -n faazio-delivery-preview-release-apk
adb install -r app-deliveryPreview-release.apk
```
