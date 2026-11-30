# Location picker (customer)

**App / route:** customer · `Location` (`src/features/auth/LocationScreen.tsx`)
**Status:** Shipped
**Trigger:** After language selection; after skipping phone auth (`Skip` on the phone/OTP step);
on an authenticated cold start with no usable origin (`useLocationStore.status === 'idle'`); and the
"Enter address" action in the Home location nudge. (The Home location chip no longer pushes this
route — it opens the **Pin your delivery point** map picker below.) The screen has **no skip**: an
origin is required before the catalogue, in every funnel.

## Two locations, deliberately

`useLocationStore` (`src/state/locationStore.ts`) keeps **two separate facts**:

- **`deviceFix`** — what the hardware says. Written only by a real GPS read (`setDeviceFix`). It
  keeps updating in the foreground even after the user picks another address, because the checkout
  distance guardrail needs the truth about where the phone is.
- **`activeLocation`** — where the order goes and which feeds sort from (`useLiveOrigin()`). It is
  the only thing sent to the gateway as the delivery origin, and carries
  `source: 'gps' | 'saved' | 'pinned'`.

Collapsing them into one field makes two real flows impossible: ordering to a saved address in
another city, and warning the user that they are nowhere near it. `overrideActive` records a
deliberate choice; while it is set, proximity auto-select stands down.

## Map pin — "Pin your delivery point"

Tapping the Home header location chip pushes the dedicated **PinLocation** route
(`src/features/home/PinLocationScreen.tsx`), a separate page (slide-in, own **← Back** header and
native back gesture) titled **Pin your delivery point**. It renders the shared map body
(`PinLocationBody` in `src/components/shared/PinLocationPicker.tsx`); confirming sets the origin and
returns to Home. The same body is reused **inline as an overlay** by the saved-address editor
(`PinLocationPicker` → `OverlaySurface`), so the map logic lives in one place.

- **Centre balloon:** a large red balloon pin is fixed at the visual centre; the map moves under it.
  The SVG tip is drawn at the exact bottom edge and the box is lifted by half its height, so the
  pointed tip rests on the precise map-centre coordinate that gets confirmed — not the glyph body.
- **Drag / pan:** only the map centre is used; `onRegionChangeComplete` sets the pin to the region
  centre, so the confirmed point always matches where the tip is pointing.
- **Use my location:** calls `refreshLiveLocation(true)` (runtime permission → device Location
  switch → high-accuracy fix), then animates the map to the fix with `MapView.animateToRegion` at a
  tight delta (`0.0025`) so the balloon tip lands on the device position, and re-resolves the
  address. The map visibly travels to the user instead of snapping the marker. An "Approximate"
  grant (coarse-only, the OS Precise/Approximate choice) still centres the map on the coarse fix
  and opens the `PreciseLocationSheet`; "Keep approximate" closes it and the manual pin-drop flow
  is the precision fallback.
- **Confirm point:** writes `setActiveLocation({ coordinates, address, place, source: 'pinned' })`;
  the origin's reverse geocode carries `place` so the pincode/district sync still fires. The
  app-level `useServiceability` re-checks the new coordinate. A viewport-only fallback (Karaikal
  town) is never confirmable until the user taps, drags or locates.

## Steps

1. A returning user with `useLocationStore.activeLocation` starts in `manual`; a first-time user
   starts in `request`.
   - The OS location permission dialog is **only** spent by the primer's **Allow location access**
     CTA. Signing in does not prompt: the app-level readiness check (`App.tsx`) does a *silent*
     refresh of an already-granted fix and never opens the OS dialog, so the prompt cannot appear on
     the language screen before the user reaches this page.
2. **Primer (pre-permission):** the `request` step shows a benefit card ("Find stores delivering
   near you") plus "Allow location access" and "Enter location manually".
   - **Allow:** calls `requestAndRefreshLocation()` in strict order — runtime permission first, then
     the device Location master switch, then a high-accuracy fix + reverse geocode, then
     `adoptDeviceAsActive()` (an explicit "follow me" clears any override) and proximity auto-select.
     - On Android, two native OS dialogs are chained: first
       `PermissionsAndroid.requestMultiple([ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION])`
       shows the system app-permission dialog — with the OS-owned **Precise / Approximate**
       choice on Android 12+ (no app can remove it) — then, if the device-wide toggle is off, the
       native `FaazioGeocoder.requestEnableLocation` (Play Services
       `SettingsClient.checkLocationSettings` + `ResolvableApiException.startResolutionForResult`)
       shows the Google-Maps-style "Turn on" / "No thanks" device-location dialog. No custom
       turn-on sheet is used. Accepting either path runs the fix without another tap.
       - **Approximate is a grant, not a denial:** both permissions are declared in the manifest
         because Android 12+ drops the fine grant when the user picks Approximate, and a fine-only
         manifest would then leave the app with no usable grant. `requestLocationAccess()` reports
         `'approximate'` when coarse was granted without fine; `getLocationAccuracyAuthorization()`
         (coarse without fine → `reduced`) exposes the same fact to the store (`accuracy`).
         The coarse fix is accepted so the map and feeds still work, and the **PreciseLocationSheet**
         (`src/components/shared/PreciseLocationSheet.tsx`) opens over the picker: "Use precise
         location" re-requests `ACCESS_FINE_LOCATION` (Android re-shows the dialog until the user
         declines fine twice, then the sheet opens the app's Settings page via
         `Linking.openSettings()`), and "Keep approximate — I'll set my pin manually" continues
         onboarding with the coarse fix (the manual pin-drop is the fallback). The sheet never
         dead-ends: closing it always proceeds.
     - On iOS the global switch has no in-app prompt; the screen shows an inline Settings hint and
       the "Open settings" link (`Linking.openSettings()`).
       - iOS keeps its own "Precise" switch inside the permission dialog and it cannot be removed.
         When the grant is reduced accuracy, `requestPreciseAccuracy()` calls the native
         `FaazioGeocoder.requestFullAccuracy` (`CLLocationManager.requestTemporaryFullAccuracyAuthorization`,
         purpose key `FaazioPreciseLocation` from `NSLocationTemporaryUsageDescriptionDictionary`)
         and iOS shows its "Allow precise location?" sheet. If the user declines, the same
         `PreciseLocationSheet` appears after the fix so they can retry or open Settings; the
         kilometre-scale grant still stands and onboarding continues.
   - **Enter location manually:** skips the OS dialog entirely and goes to `manual`.
   - **No escape:** the former guest close button and "Browse without a location" link are gone;
     a guest who skipped phone auth must pick an origin before the catalogue.
   - **First denial (Android):** inline error; the manual path stays available and a later tap can
     show the OS dialog again.
   - **Services off after the native prompt:** if the user dismisses the system location dialog, the
     screen shows a short inline hint only (no instructional bottom sheet); the manual path stays
     available.
   - **Blocked (iOS "Don't Allow", Android "Don't ask again"):** the OS will never show the
     permission dialog again. The screen shows a Settings instruction, opens the Settings app via
     `Linking.openSettings()`, and the manual path stays available.
3. **Manual:** `usePlaceAutocomplete` searches places; `resolvePlaceLocation(placeId)` resolves the
   selected suggestion to coordinates + address.
4. Selecting a place or a confirmed fix calls `useLocationStore.setActiveLocation(...)` —
   `source: 'pinned'` for a picked area, `source: 'gps'` for the GPS path — and moves to `loader`.
   A picked place is reverse-geocoded once so the origin carries its `postalCode`/district/region.
5. After a ~5 s confirmation dwell (enough for the live map tiles and street names to paint), the screen navigates to `MainTabs` only when
   `status === 'ready'` and the origin is not `(0, 0)` — the same `selectOrigin` guard the feeds
   use. Otherwise it returns to `manual` with an error.
   - **The loader backdrop** is a real map preview of the confirmed point
     (`LoaderMapPreview` in `LocationScreen.tsx`), not hand-drawn street art or a flat static
     snapshot: a `react-native-maps` `MapView` with every gesture disabled and no `googleMapId`, so
     Android serves it from the unlimited Maps SDK SKU (Dynamic Maps billing only starts with a cloud
     map ID) and iOS uses MapKit. It opens on a tight street-level `initialCamera` with `pitch: 45`
     (tilted 3D view with street names, `showsBuildings`/POIs on) rather than `liteMode`. It mounts
     only when the stored origin is usable, so no map load happens for a `(0, 0)` sentinel. A red
     balloon (`DeliveryBalloon`, shared with the pin-drop page) is fixed at the map centre with its
     tip on the confirmed point, and the "Delivering to" card sits above it.
   - **Guest:** after a confirmed origin the funnel is complete — `useAuthFunnelStore` is set to
     `home` and the screen navigates to `MainTabs`, skipping the authenticated serviceability
     check (the coverage store returns `unknown` without a session). The stored stage means a
     later cold start opens the catalogue, not this picker.
   - **Signed in:** the enabled-district check is forced and an `unserviceable` origin is left to the
     app-level `ServiceAreaBlockedPage` — the screen never navigates around that verdict.

## Profile location sync (state/district/pincode)

`useCustomerLocationSync` (mounted in `App.tsx` next to `useLiveLocation`/`useServiceability`) reports
the covered origin to the gateway once it is `serviceable` with a valid 6-digit pincode:

- pincode comes from the origin's reverse geocode (`activeLocation.place` for a pinned origin, else
  `deviceFix.place`);
- state/district come from `useServiceabilityStore` (already matched against the active district
  master);
- `PUT /profile/location` stores `checkout.users.state_code`/`district_code`/`pincode` and mints the
  stable public customer id `fa<pincode><phone>` once (0132).

The last-sent tuple is persisted (`faazio:profile-location:v1`), so an unchanged origin does not
re-PUT on a cold start; a move or a newly-known pincode re-syncs. Failures are silent and retried on
the next change/foreground check. This never blocks the location flow.

## Proximity auto-select

While `overrideActive` is false, every device fix is matched against the caller's saved addresses
(`utils/addressProximity.findNearbySavedAddress`, 200 m radius, using each row's stored
`latitude`/`longitude`). The nearest match becomes `activeLocation` with `source: 'saved'`; with no
match the origin follows the device fix. Unpinned rows are skipped — matching a text address per poll
would need a network call and could match a different point than the user saved.
`useAddressesStore` caches the server list for this.

## Resume-time permission detection

`useLiveLocation` (mounted once in `App.tsx`) re-reads the native state on every `AppState` →
`active`:

- `getLocationAuthorizationStatus()` — the app grant.
- `isLocationServicesEnabled()` — the OS Location Services master switch (native
  `FaazioGeocoder` on iOS/Android).

A user who enabled location in the OS Settings app while Faazio was closed is detected on the next
foreground: the store flips to granted and a silent coarse fix runs, so the nearby feeds re-sort with
no restart and no second OS prompt. A chosen origin (`source: 'saved'` / `'pinned'`) is never
silently replaced by a GPS fix — the grant is adopted, the chosen address stays the origin.

## Blocked / denied users

`denied` and `blocked` are non-fatal: `MainTabs` still opens and `HomeTabScreen` shows a dismissible
banner ("Location following is off") with **Open Settings** (deep link to the OS screen) and
**Enter address** (`Location`) actions. No screen is held behind a location lockout. A chosen origin
stays `ready`, so nearby sorting keeps working from it even with GPS denied.

## State

- `useLocationStore` (`src/state/locationStore.ts`) — `status` (`idle`/`loading`/`ready`/`denied`/
  `blocked`), `deviceFix`, `activeLocation` (`source: 'gps' | 'saved' | 'pinned'`, with the origin's
  reverse-geocoded `place` when known), `overrideActive`, foreground-only fix, permission + services
  flags, persisted under `faazio:location:v2`.
- `useAddressesStore` (`src/state/addressesStore.ts`) — cached saved list for proximity matching.
- `useRemoteConfigStore` — supplies the Places API key via `selectPlacesApiKey`.
- `useCustomerLocationSync` (`src/hooks/useCustomerLocationSync.ts`) — reports the covered origin to
  `PUT /profile/location`; see "Profile location sync" above.

## Data path

- Device location permission + fix (no server write at this step).
- Reverse geocode via native `FaazioGeocoder` (`Geocoder` / `CLGeocoder`).
- Places autocomplete uses the configured Places API key (remote config override or bake-time
  default). No fixture coordinates are used as a live location.
- Once serviceable, `useCustomerLocationSync` calls `PUT /profile/location` with the state/district/
  pincode so the admin directory has the customer's real location and public id (0132).
- The chosen origin later drives `GET /stores/nearby` / `GET /products/nearby` (Haversine +
  bounding box), delivery-fee quotes, and `POST /orders`' `deliveryLocation`.

## Success / error / empty

- **Success:** `MainTabs`.
- **Permission denied / no fix:** inline message, manual entry remains available.
- **Unresolvable place:** inline message; user can retry or use current location.
- **Empty:** no suggestions → the user can still type/select manually.

## Known gaps

- Places availability depends on a valid API key; see `docs/RUNBOOKS/TROUBLESHOOTING.md`.
- Permission and services state are read through the local `FaazioGeocoder` native module
  (`getLocationAuthorizationStatus`, `isLocationServicesEnabled`, `requestEnableLocation`,
  `geocodeAddress`, `reverseGeocode`). On Android, `requestEnableLocation` uses
  `com.google.android.gms:play-services-location` for the system "Turn on location" dialog and falls
  back to `Settings.ACTION_LOCATION_SOURCE_SETTINGS` when an OEM build cannot show that dialog. A
  native rebuild (CI) is required when this module changes.

## Linked docs

- `docs/architecture/mobile-app.md` (live location + nearby reads)
- `docs/architecture/caching-cloudflare-valkey.md` (geo cache keys)
- [`../profile/saved-addresses.md`](../profile/saved-addresses.md)
- `data/DATA_CONTROL.md` (`seedLocation` is `@seed` + `@unused`)
