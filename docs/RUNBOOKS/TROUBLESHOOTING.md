# Troubleshooting Runbook

> Common build / runtime failures for the Faazio mobile app.

## 🔧 Device not found

```
adb devices            # must show "<id>  device"
```

- If the device is missing, enable **USB debugging** and re-authorize the computer.
- If it shows `unauthorized`, accept the RSA prompt on the phone.
- Set `ANDROID_HOME` (e.g. `export ANDROID_HOME=$HOME/Android/Sdk`) and ensure
  `platform-tools` is on `PATH`.

## 🔧 Metro / port 8081

- **"Port 8081 is being used by another process"** → a previous Metro is running.
  The debug app reuses it, or kill it:
  ```bash
  pkill -f "react-native start"   # or kill the pid on :8081
  ```
- **Stale bundle / weird UI** → clear Metro cache:
  ```bash
  npm run start -- --reset-cache
  ```
- **`npm run start` hangs forever at "Starting Metro Bundler" (no QR, :8081 never binds)** → the
  workspace is on an **NTFS3 mount** (`/dev/nvme0n1p5 ntfs3 /media/faizal-basha/Codespace`).
  The kernel ntfs3 driver deadlocks when several threads `readdir` the same tree concurrently,
  which is exactly what Metro's file-map crawl does with multiple workers. Fixed in
  `metro.config.js` with two knobs:
  - `config.maxWorkers = 1` — serializes the crawl.
  - `resolver.blockList` skips Gradle artifacts (`node_modules/*/android/build/`) that are
    never imported but hold ~26k files.
  Cold first build on NTFS is slow (~2 min); subsequent cached builds are fast. If a crawl was
  interrupted, re-run with `npm run start -- --reset-cache`.
  Long-term: hosting the repo on a native Linux filesystem (ext4) avoids the whole class of
  ntfs3 watcher/crawl issues.

## 🔧 "Faazio isn't responding" (ANR) or silent crashes

- **App frozen / ANR on launch** → the device is usually running an **old debug build** (a debug
  APK is un-optimized and ANR-prone). Reinstall a fresh **release** build from CI (never build
  locally — systemd-oomd kills Gradle):
  ```bash
  gh workflow run "Release APK"
  gh run watch && gh release download v<version> --pattern "*.apk" --clobber
  adb uninstall com.faazio.customer && adb install -r app-release.apk
  ```
- **Stuck on the splash / never advances** → startup (fonts/hydration) stalled. `App.tsx` now has a
  **splash failsafe** (auto-dismiss after 10 s) and **4 s hydration timeouts**, so a hanging native
  module no longer blocks launch. (The branded splash normally shows for a **minimum of 5 s**.)
  If it still hangs, `adb logcat -s ReactNativeJS` for `[Faazio:hydrate]`.
- **Crashes with no error shown** → release builds strip `console.*`; unhandled JS/render errors now
  surface via the global `ErrorUtils` handler (`[Faazio:global-error]` in dev). Add remote
  telemetry (Sentry/Crashlytics) for production visibility — tracked in `PENDING_WORK.md`.
- **Delivery preview APK dies on launch with `No safe area value available`** → the
  `PreviewScenarioRail` used to be mounted as a *sibling* of `DeliveryPartnerApp`, so the sheets it
  mounts (`PickupOtpSheet` → `SlideUpSheet`) rendered outside the app root's `SafeAreaProvider` and
  the first render threw (unhandled render error = process exit; see `adb logcat -s ReactNativeJS`).
  The rail is now passed to `DeliveryPartnerApp` as `children`, i.e. inside the root's single
  `SafeAreaProvider` + `OverlayHost` — never mount a preview overlay *next to* an app root. Jest
  cannot catch this class: `jest.setup.js` mocks `react-native-safe-area-context`, so the invariant
  only fails on a device build.
- **Native SIGSEGV on `mqt_v_js` right after a sheet opens** → this was **RN 0.86.3 Fabric crashing
  when a `<Modal>` surface was created and torn down in quick succession**. It is not catchable from
  JS (no `ErrorBoundary` can intercept a SIGSEGV). Symptom in the tombstone (`adb logcat -b crash -d`):
  ```
  Fatal signal 11 (SIGSEGV), code 1 (SEGV_MAPERR), fault addr 0x0 in tid (mqt_v_js)
  #00 MountingCoordinator::pullTransaction(bool) const
  #15 UIManager::completeSurface(int, ...)      ← completing a surface that was already destroyed
  ```
  and in the window log (`adb logcat -d | grep PopupWindow`) a modal attaches, detaches after a few
  hundred ms, re-attaches, then dies — the churn that precedes the fault.
  **Fix (shipped, JS-only):** `components/shared/SlideUpSheet` no longer uses `<Modal>`; it renders
  through the root `OverlayHost` (`src/components/shared/OverlayHost.tsx` + `src/state/overlayStore`)
  mounted once per app root (`App.tsx`, `src/DeliveryPartnerApp.tsx`, `src/SellerPartnerApp.tsx`), so
  no extra Fabric surface is ever created. Verify with five open/close cycles while running
  `adb logcat -d | grep -c 'Attaching PopupWindow'` — it must stay **0**. Any remaining `<Modal>` in
  a customer-facing sheet is on the same crash path and should migrate to the overlay host.

## 🔧 "Something went wrong" error screen (Mart / Pharma sub-app)

An error thrown while a sub-app is mounting is caught by the boundary and shows
**"Something went wrong"**. Since release builds strip `console.*`, **read the thrown `message`
rendered on the error card** (plus the first stack frame in a dev build) — that is the signal.

- The **root** boundary (`scope="App"`, `AppNavigator`) wraps the whole navigator; the **scoped**
  `scope="SubApp"` boundary in `SubAppScreen` contains a Mart/Pharma-only failure so Home/Food keep
  working. Both offer **"Go to Home"** (resets navigation via `navigationRef`).
- For a **full stack immediately**, install a **debug build from CI** (`gh workflow run
  android-debug.yml`, then `adb install` + `npm run start`) — dev does **not** strip `console.*`,
  so the RedBox and `adb logcat -s ReactNativeJS` both show it. Do **not** build locally.
- Likely causes: an unknown `subAppId` (handler: "Unsupported sub-app" state, no crash), a bad
  `initialVendorStoreId` (guarded), or a release-only native/keep-rule gap (message mentions
  `requireNativeComponent` / `UIManager` / `Invariant Violation`).
- **Reinstall caveat:** a debug build and a release APK are signed differently. After installing a
  debug build, `adb uninstall com.faazio.customer` before installing a release APK (otherwise
  `INSTALL_FAILED_UPDATE_INCOMPATIBLE` / "package appears to be invalid").

## 🔧 Stale / wrong app icon after an update

- The launcher icon is baked into the APK at build time — it only changes on **reinstall**.
- If the icon is unchanged after `adb install`, the installed APK predates the icon assets, or the
  OS didn't see a version change. **Bump `versionCode`/`versionName`** in
  `app-versions.json` (that app's entry), rebuild, and reinstall.
- Shipped launcher assets are committed (not generated at build time) and are **per product**:
  - Customer (main): `android/app/src/main/res/` + iOS `AppIcon.appiconset`.
  - Delivery: `android/app/src/delivery/res/`.
  - Seller: `android/app/src/seller/res/`.
  - Android legacy (API 24–25): `mipmap-*/ic_launcher.webp` + `ic_launcher_round.webp`.
  - Android adaptive (API 26+): shared `res/mipmap-anydpi-v26/ic_launcher.xml` +
    `ic_launcher_round.xml` (in `src/main`), using the flavor's `@color/iconBackground` and
    `@mipmap/ic_launcher_foreground` directly. The generated foreground already fits the mark
    inside the 66% adaptive safe circle, so no inset drawable is needed.
  - iOS: the full customer app-icon set (iPhone + iPad legacy sizes plus the 1024×1024
    App Store icon), RGB with no alpha.
    iOS does not support adaptive icons, so the variant background colour is baked into each PNG.
- Each flavor manifest declares its own `android:icon`/`android:roundIcon`; the resources resolve
  from the flavor source set (overriding `src/main`), and the launcher label comes from the
  per-flavor `resValue app_name`. The iOS build setting `ASSETCATALOG_COMPILER_APPICON_NAME` selects
  `AppIcon`.
- Regenerate the delivery/seller icons from the committed artwork
  (`src/assets/icon-delivery.png` / `icon-seller.png`) with
  `python3 scripts/generate-partner-icons.py`; it recolours the old blue field to `#1627E9`
  and rewrites the Android mipmaps. Regenerate the customer icons, adaptive
  foregrounds, iOS `AppIcon` set, ICO and splash with `python3 scripts/regenerate-icons.py`
  and `python3 scripts/generate-splash-logo.py`. All of these read the two masters under
  `client/mobile/assets/brand/` (`logo-square.png`, `logo-rectangle.png`); do not hand-edit
  derived bitmaps.

## 📍 Location / maps

- **Map is blank (customer "Sell with us" pin picker, or delivery route)** → `GOOGLE_MAPS_API_KEY_ANDROID`
  was empty when `scripts/configure.js` ran, or the key is not restricted to that app's package +
  signing SHA-1. For a Play-installed build that is the **Play App Signing** SHA-1 (customer
  `DE:0E:7A:EF…`), not the upload key — see `SIGNING_FINGERPRINTS.md` §6. Set the repository
  variable/secret the workflows read, re-run `npm run configure`
  (writes the gitignored `android/app/src/main/res/values/google_maps_api_key.xml`) and rebuild in CI.
  The customer build needs the key restricted to `com.faazio.customer` and the delivery build to
  `com.faazio.deliverypartner`. The **seller** APK has no native map (WebView shell) and deliberately
  embeds no Maps key, so there is nothing to fix there.
- **No address suggestions on the Location screen** → `GOOGLE_PLACES_API_KEY` is empty or the key
  lacks Places API (New); the screen intentionally falls back to static suggestions. On a
  **sideloaded/CI release APK** a typed search that loads then shows the red "Search is unavailable"
  message is almost always an **HTTP 403**: the Places key's Android restrictions do not include the
  installed APK's signing SHA-1 (the CI APK uses the upload key, not Play App Signing). Add that
  SHA-1 to the key restrictions (digests: `SIGNING_FINGERPRINTS.md` §2) and rebuild. Dev builds log
  `[places] autocomplete failed: 403` (see `usePlaceAutocomplete.ts`). A location instead of the
  fingerprint is not the cause when typing works but "Use my current location" fails — that is now a
  high-accuracy fix timing out and falling back to a coarse fix; if both fail the device's GPS/
  network provider is off.
- **"Faazio is not responding" / Android ANR on Home** → this is separate from a process crash. Check
  `adb logcat` or DropBox `data_app_anr` for `synchronouslyUpdateUIProps failed` and
  `RetryableMountingLayerException: Unable to find SurfaceMountingManager for tag`, with
  `NativeProxy.synchronouslyUpdateUIProps` called from `react-native-svg` `VirtualView.setClientRect`
  during `SvgView.onDraw`. On React Native 0.86, Reanimated 4.5.1 reflectively updates Fabric props
  for views that may already be unmounted; each stale tag prints a full stack trace on the UI thread
  and can cause an ANR. `patches/react-native-reanimated+4.5.1.patch` skips updates for missing views
  and avoids full stack-trace logging. This changes Android native code: install a newly built
  customer APK from CI; a JS reload is not sufficient.
- **App exits after granting Approximate location** → check `adb logcat` for
  `Listener must not be null` from `PlayServicesLocationManager$2.onLocationResult`. This is a native
  geolocation-library callback race fixed by `patches/@react-native-community+geolocation+3.4.0.patch`;
  JS reloads do not update native code. Install a newly built customer APK from CI after confirming
  `npm ci` applied the patch (the built callback must remove `this`, not the mutable
  `mSingleLocationCallback` field).
- **"Use my current location" spins then shows the red location error** → both the high-accuracy
  fix (`getHighAccuracyPosition`, 15 s) and the coarse fallback (`getCoarsePosition`, 10 s) failed.
  Usually the OS Location master switch is off or permission was revoked — re-check the Location
  screen's own hint and Settings → Location. A timed-out high-accuracy provider now falls back to
  the network fix instead of failing the action outright (`requestAndRefreshLocation`).
- **Nearby lists fall back to fixture order** → no foreground fix yet. Check that permission was
  granted via the Location screen; the customer app never prompts on launch and never tracks in
  background.

## 🛵 Delivery Partner background tracking

- **Rider disappears from dispatch after backgrounding** → the Android partner build should keep an
  ongoing "Faazio Delivery Partner is online" notification and wake `FaazioDeliveryHeartbeat` every 120 s.
  Verify the delivered artifact is the **delivery** flavor/entry (`index.delivery.js`), location
  permission is granted, and the service was not killed by OEM battery optimisation (whitelist
  Faazio Delivery Partner in Settings → Battery → Unrestricted).
- **No notification on Android 13+** → POST_NOTIFICATIONS was denied. The service can still run, but
  ask the rider to allow notifications; a missed heartbeat removes them from candidates after the
  300 s Valkey TTL.
- **Push tap opens the dashboard instead of the offer** → the notification data must include
  `orderId` (the gateway sends it in `notifyRider`). Check `adb logcat` for
  `faazio-delivery://accept-reject?orderId=...`, verify the Android delivery manifest has the
  scheme/host intent filter, and confirm the
  rider is authenticated (an unauthenticated cold start keeps the offer queued until the dashboard
  mounts). When testing without a push bridge use
  `adb shell am start -a android.intent.action.VIEW -d "faazio-delivery://accept-reject?orderId=<id>"`.
- **Offer screen says it is no longer available** → the 45 s window elapsed, another rider accepted,
  or dispatch reassigned the job. This is expected; the screen never resurrects a non-`ASSIGNED`
  order.

## 🔧 Seller WebView shell

- **"Portal not configured" inside the seller app** → `WEB_PORTAL_URL` was empty at build time.
  A seller build now **fails `configure.js`** (dev and release) rather than shipping — set it in
  `client/mobile/.env.local` / the CI repo variable and rebuild (release requires https). If the
  release APK was built before this guard, rebuild.
- **"You're offline" (branded Faazio offline page) inside the seller app** → the portal origin was
  unreachable (no internet, TLS, cold start). This is the same branded `OfflinePage` the
  customer/delivery apps use; tap **Try again** to reload the WebView once connectivity returns.
  Not a white blank anymore and no raw `net::ERR_*` detail line; a blank WebView means the origin
  loads but the page threw (check the portal logs).
- **Blank white WebView (page loads, then blank)** → mixed content blocked or a portal JS error.
  Verify the URL opens in the phone browser, check the release network-security config contains the
  portal host, and remember the portal session is a cookie: clearing app data signs the seller out.
- **New-order beep/push missing** → the seller build needs its own Firebase app
  (`GOOGLE_SERVICES_SELLER_JSON`, registered for `com.faazio.sellerpartner`), notification permission
  granted, and the portal open at least
  once after login so `SellerPushBridge` can register the
  FCM token. `DELETE /notifications/register` runs on portal sign-out.
- **"App not installed" when upgrading a seller APK** → a debug-signed vs release-signed mismatch;
  `adb uninstall com.faazio.sellerpartner` before installing the release APK.
- **Seller drawer missing on a phone** → the console shows the drawer below the Tailwind `lg`
  breakpoint; a tablet in landscape uses the desktop sidebar by design.

## 🔧 Customer notifications / push

- **No push on the device** → Android 13+ needs the runtime notification permission; iOS needs the
  APNs `.p8` key uploaded to Firebase (the Push Notifications entitlement is committed in
  `ios/Faazio/Faazio.entitlements` = production / `Faazio-Debug.entitlements` = development) **and**
  an App Store/development provisioning profile that carries the Push Notifications capability
  (`FIREBASE_AUTH.md` Part 6). On the gateway, the embedded
  FCM sender must have `FCM_SERVICE_ACCOUNT_JSON` **and** `FCM_PROJECT_ID` set (startup log
  `using FCM HTTP v1 sender`). The
  token is registered after sign-in by `services/customerPush.ts`; check the app logs for
  `POST /notifications/register`.
- **`401` from FCM** → the service-account JSON is malformed or was regenerated. Check the gateway
  logs for `fcm sender disabled`; regenerate the key in Firebase Console → Project Settings →
  Service Accounts and update `FCM_SERVICE_ACCOUNT_JSON`.
- **`403` from FCM** → the Firebase Cloud Messaging API is not enabled in the Google Cloud project
  linked to Firebase (GCP Console → APIs & Services → Firebase Cloud Messaging API). Enable it, then
  re-test.
- **Push works but the inbox is empty** → `NotificationsScreen` reads `GET /notifications`
  (owner-scoped, 30 s cache). Pull to refresh; an empty outbox is an honest empty state.
- **Signed-out device still receives pushes** → `logout.ts` calls `DELETE /notifications/register`
  best-effort; if it failed offline, sign in and out again while online.
- **Admin `POST /notifications/drain` returns `503 push_unconfigured`** → expected when **no sender
  is configured** (`FCM_PROJECT_ID`/`FCM_SERVICE_ACCOUNT_JSON` not both set). The
  drain refuses to run and leaves `PENDING` rows untouched (the sender gate is a real nil interface,
  so rows are never marked `FAILED` without a provider); the in-app inbox keeps working. Set the FCM
  credentials on the gateway to actually deliver pushes. (The endpoint is a bounded 10-row batch and
  returns `500 drain_failed` with a context error if it hits the request timeout mid-batch — re-run
  it or let the background worker continue.)
- **Worker not starting** → the FCM credentials are not set; the gateway
  logs `notifications_push=disabled reason=fcm_credentials_unset` at startup (plus, when a malformed
  key was detected, `notifications: fcm sender disabled (...)`), and
  `notifications worker disabled (no sender configured)`. This is the intended no-push mode.
- **A delivery failed but the push should retry** → `FAILED` is no longer terminal. The worker
  retries with capped exponential backoff (1s→2s→4s→… ≤1h, up to 6 attempts, `0058`); only rows past
  the budget stay `FAILED`. The admin outbox exposes the `attempts` count. Re-deploying a fixed
  sender does not re-drain a terminal row — re-enqueue or reset `attempts`/`next_attempt_at` to
  retry it.
- **Device uninstalled but pushes keep retrying** → not anymore: FCM `UNREGISTERED` is now handled —
  the row goes terminal immediately (no retry budget spent) and the dead token is pruned from
  `push_tokens` atomically. Future notifications for that user simply stay in the inbox until the
  app is reinstalled and a fresh token is registered (they are not push-able).
- **Cart/order changes did not persist** → check `GET /cart` / `GET /orders` and the `syncError`
  banner; a failed write rolls the optimistic UI back rather than faking success.
- **Seller shop-photo upload returns `500 media_unavailable` ("could not register image")** →
  `POST /media/avif` decodes/downscales/encodes the image server-side. A full-resolution phone JPEG
  can take longer than the router's 10 s request timeout on a shared instance; the old timeout
  cancelled the asset-row insert and surfaced as a 500. The handler now runs the conversion on a
  detached 45 s deadline and caps the long edge at 1280 px. The client side was also hardened:
  `DocumentCapture` picks a ≤1280px camera format (`useCameraFormat` `photoResolution`) so full-sensor
  captures never reach the wire, and `GatewayClient.uploadShopPhoto` rejects a body over 4 MiB locally
  with a `photo_too_large` error (the "retake" copy) instead of a 20 s upload that ends in
  `media_unavailable` (which now reads as "converter busy, try again" — a server fault, not a bad
  photo). Verified live 2026-11-27: before the fix a 4032×3024 camera JPEG reproduced the 500;
  after the Render deploy the same images return 201 in 15–23 s (the converter is CPU-bound on a
  shared instance, so the client caps captures at 1280 px). The HTTP server's `WriteTimeout` is now
  60 s so the socket outlives the 45 s detached conversion bound. If it still
  fails after deploy, check instance CPU/memory and the R2 credentials; the client reads the gateway
  `media_unavailable` code, and a KYC/passbook failure is re-tagged `document_upload_failed` so it is
  not misreported as the shop-photo converter being busy.

## 🔧 Gradle / native build failures

> **Rule: do not run Gradle locally on this machine.** Build in GitHub Actions
> (`gh workflow run android-debug.yml` for a debug artifact, `gh workflow run "Release APK"` for a
> signed release) and read errors with `gh run view --log-failed`. The diagnosis below is kept for
> reference / when forcing a build on a freed machine.

- **Native module changed (e.g. `react-native-vision-camera` added/updated)** → an APK built
  before the change will crash with a missing module error. Rebuild the app **in CI**
  (never locally):
  ```bash
  gh workflow run android-debug.yml -f app=customer   # or -f app=delivery
  gh run watch
  gh run download <run-id> -n faazio-customer-debug-apk
  adb install -r app-customer-debug.apk
  ```
  > Changing a permission string (`AndroidManifest.xml`, or the iOS plist —
  > `ios/Faazio/Info.plist` `NSLocationWhenInUseUsageDescription` for
  > checkout live-address auto-fill) **also requires a native rebuild** (CI debug build, as above)
  > so the new prompt text is baked into the client.
- **iOS `registerForRemoteNotifications()` fails / no APNs token in release** → `xcodebuild` signed
  the app with a provisioning profile whose environment does not match the committed entitlement.
  `*Release` configs use `Faazio/Faazio.entitlements` (`aps-environment = production`); `*Debug`
  configs use `Faazio/Faazio-Debug.entitlements` (`development`). A profile without the Push
  Notifications capability fails the archive with an entitlements/profile mismatch — regenerate the
  App Store profile for `com.faazio.customer` with Push Notifications enabled.
- **`compileDebugKotlin FAILED` — `Module was compiled with an incompatible version of Kotlin`
  (`firebase-auth-*.jar`, metadata 2.4.0, expected 2.1.0)** → the Android Kotlin version is older
  than the Firebase/Kotlin metadata used by `@react-native-firebase/auth`. Keep
  `kotlinVersion = "2.4.0"` (and the explicit `kotlin-gradle-plugin:$kotlinVersion` classpath) in
  `android/build.gradle`; do not downgrade Firebase to work around it.
- **`compileDebugKotlin FAILED` — `Unresolved reference 'ReactNativeHostWrapper'`**
  → a generated `android/` project (or leftover generated files) is present. This repo is bare RN:
  `settings.gradle` must use `@react-native/gradle-plugin`, `MainApplication.kt` must use
  `DefaultReactHost`, and there must be no third-party Gradle plugins or autolinked module entries.
  If `android/` was overwritten by a prebuild/generator, restore it from git (`git checkout --
  android/`) — never regenerate it.
- **Native project corrupted / wrong package after a bad generator run** → restore the committed
  shell from git rather than patching it by hand:
  ```bash
  git checkout -- android/ ios/
  ```
  Then verify `namespace`/`applicationId` = `com.faazio.customer` (partner flavors;
  `com.faazio.deliverypartner` / `com.faazio.sellerpartner`), the per-app
  `versionCode`/`versionName` in `app-versions.json`, and that `ios/Faazio/AppDelegate.swift` sets
  moduleName `main`.
- **NDK / CMake issues** → the project pins NDK `27.1.12297006` (see `android/build.gradle`).
  Install via Android Studio SDK Manager; confirm `ANDROID_HOME` points at the SDK.
- **Out of memory (OOM) on a memory-pressured laptop** → **lower** concurrent Gradle memory,
  do **not** raise it. The machine is out of RAM, so a bigger heap makes it worse. `android/`
  `gradle.properties` already caps this: `org.gradle.jvmargs=-Xmx2048m -XX:MaxMetaspaceSize=512m`,
  `org.gradle.workers.max=2`, `org.gradle.parallel=false`. Free RAM first (close Chrome/VS Code
  windows, or `sudo swapoff -a && sudo swapon -a` to flush exhausted swap).
  > **CI is tuned separately.** The release workflow writes `~/.gradle/gradle.properties`
  > (`-Xmx6144m`, `workers.max=4`, `parallel=true`) which **overrides** these laptop caps on the
  > GitHub runner only — the repo's `gradle.properties` intentionally stays laptop-capped.
- **`npm run android` / `./gradlew` exits 1 with no Gradle error text (empty output)** →
  **confirmed root cause (2026-09-12): `systemd-oomd` kills the Gradle processes when the
  user-session cgroup exceeds its memory-pressure threshold**. `oomctl dump` showed the
  entire `user@1000.service` slice (Chrome + VS Code + terminals + Gradle, ~9.6G) monitored
  at **50% pressure for 20s** (`DefaultMemoryPressureDurationSec=20s`), and swap limit 90%.
  The kernel OOM killer never fires (`/proc/vmstat` `oom_kill 0`) because systemd-oomd
  SIGKILLs the whole process group first — the daemon's last line reads `dispatching the
  build result: Success` followed by `EOFException`, i.e. the client died mid-build and the
  build produced nothing. Build attempts consistently died ~2 minutes in, detached or not,
  `--no-daemon` or not, any gradle.properties tuning. Diagnose:
  ```bash
  oomctl dump                       # Memory Pressure Monitored CGroups + current usage
  grep oom_kill /proc/vmstat        # 0 = kernel OOM never fired → it's systemd-oomd
  ls -t ~/.gradle/daemon/*/daemon-*.out.log | head -1   # EOFException right after "Success"
  ```
  Fix: free substantial RAM (close Chrome/VS Code windows; the aarvethu `next-server` +
  postgres leftovers from another project eat ~1.5G) or flush swap
  (`sudo swapoff -a && sudo swapon -a`), then retry — pressure must stay under 50% for the
  whole build. **Realistically: use the CI pipeline** (`gh workflow run "Release APK"` or
  `gh workflow run android-debug.yml`, see `docs/RUNBOOKS/CI_PIPELINE.md`) — CI has repeatedly
  built the same code successfully (release v1.0.2) while every local attempt on this machine
  failed under memory pressure.
  > **Gotcha for tooling/agents:** do NOT use `pkill -9 -f "GradleDaemon"` — the `-f` pattern
  > matches your own shell command line and kills your session. Kill by PID from
  > `ps -eo pid,args | grep "[G]radleDaemon"`.

## 🔧 Reanimated dev-mode crash: "set the key `current` … on an immutable/frozen object"

On **React 19.2 + RN 0.86 (New Architecture)** a dev-only crash can surface when mounting a
screen that uses `useAnimatedStyle` (e.g. the Home tab):

```
ERROR [Error: You attempted to set the key `current` with the value `undefined`
       on an object that is meant to be immutable and has been frozen.]
  at useAnimatedStyle.ts:597 (react-native-reanimated)
```

This is an upstream reanimated bug (issue #8454, still open) — reanimated deep-freezes the
`styleUpdaterContainer` shared object during render, then the hook's passive effect tries to
reassign `.current` and throws. It is **not** caused by app code and reproduces on a cold
reload, not just Fast Refresh.

**Fix** — a `patch-package` patch in `client/mobile/patches/react-native-reanimated+4.5.1.patch`
guards the mutation so it's skipped when the container is already frozen:

```diff
-      animatedUpdaterData.current.styleUpdaterContainer.current = fun;
+      const updaterContainer = animatedUpdaterData.current.styleUpdaterContainer;
+      if (updaterContainer && !Object.isFrozen(updaterContainer)) {
+        updaterContainer.current = fun;
+      }
```

The mapper (`startMapper`) still drives the animation, so behavior is unchanged. The patch is
re-applied automatically on `npm install` via the `postinstall: patch-package` script.

- **After editing the patch**, the native build must be rebuilt **in CI** so the JS source change
  is picked up: `gh workflow run android-debug.yml` → download artifact → `adb install -r`.
- **Quick verification** that Metro serves the patched code:
  ```bash
  curl -s "http://localhost:8081/index.bundle?platform=android&dev=true&minify=false" | grep -c "Object.isFrozen(updaterContainer)"   # expect >= 1
  ```

## 🔧 Add / stepper tap crashes: "[Reanimated] The easing function is not a worklet"

Tapping **Add** on a product card (or any `withTiming`-driven control) blanks the app through the
error boundary in dev:

```
ERROR [Error: [Reanimated] The easing function is not a worklet.
       Please make sure you import `Easing` from react-native-reanimated.]
  at AddToCartControl
```

Cause: `src/theme/motion.ts` exported `Easing.bezier(...)` from **react-native** and passed it to
Reanimated's `withTiming`. RN's easing is a plain function, not a worklet, so Reanimated rejects it
the first time an animation runs (render is fine, the tap is not).

**Fix:** use the `RE_EASE_*` exports (plus `Easing` from `react-native-reanimated`) for every
`withTiming` / `withSequence` call. Keep the plain `EASE_*` / `EASING` tokens only for RN
`Animated.timing` (`SlideUpSheet`, `OnboardingScreen`, `DPMotion`, `DPPress`). Verify by tapping
**Add** and checking `adb logcat | grep ReactNativeJS` is clean.

## 🔧 Header overlaps status bar / first content under the header

If a header slides under the OS status bar (clock/battery/cutout) or the first section of
content renders behind the header, the screen is using the wrong top inset.

**Convention:** always reserve top space with `useSafeAreaInsets().top` (the Home header,
`SubAppHeader` via `subAppHeaderH(topInset, compact, withRail?)`, and all `STATUS_BAR_INSET`
consumers now
do). **Never use `StatusBar.currentHeight`** — it is a static module constant that is `0` on iOS
and stale on Android edge-to-edge, so it reserves no real space on iOS.

- The Home header is a **collapsing overlay**: `headerOuter` is `position:absolute` and its height,
  plus the inner `headerSlid` height, shrink by `SECTOR_ART_H` as the Mart/Food/Pharma tile art
  collapses (so the header genuinely gets shorter, never an empty band); the rest of the stack
  slides via `translateY`, and the list is full-screen with
  `contentContainerStyle.paddingTop = expandedHeaderH(top)`. The inset-aware `collapseCap`
  (`HEADER_TOP_GAP + topBlockH + HEADER_ROW_GAP`, i.e. exactly the location block) slides the search
  bar to exactly `insets.top` at full collapse (the top block fades out via a UI-thread opacity
  curve), and the list content starts flush below the header. If it regresses, check that
  `collapseCap` equals the measured location-block height, that the list's `paddingTop` equals
  `expandedHeaderH(top)` (never the shrinking visual height), and that the art/label heights shrink
  in step.
- After changing inset code, verify on device: Home at rest (first section flush, no ghost
  overlap or gap), scroll-down collapse (search bar stops below the status bar), and iOS notch
  spacing.

## 🔧 Ghosting / artifacts under the collapsing Home header

The Home header is an **opaque overlay** (see `docs/architecture/mobile-app.md`), so scrolling
content passes behind it. Two causes produce the "broken pixels"/artifact look and are both
already fixed in code — if they regress, this is what to check:

- **Semi-transparent gradient bleed-through.** `HubGradient` previously used
  `<Stop stopOpacity={0.85}>` across the band, so ~15% of every scrolling pixel bled through the
  header and the compositor had to per-pixel-blend the list under the header every frame. All
  gradient stops must be `stopOpacity: 1` (the tail is `#f1f5f9`, identical to the list
  background). Keep the decorative circles.
- **Elevation inside a clipped + transformed + opacity-animated subtree.** The search bar must not
  use `shadow*`/`elevation` — the documented Android artifact trio RN #32078 / #25093 / #23090
  (clipped octagons, broken opacity+radius). It uses `borderWidth: 1` +
  `borderColor: rgba(0,0,0,0.05)` instead. Reintroducing elevation anywhere in the sliding/fading
  header will re-trigger these.

**Measure objectively (release only — debug exaggerates jank):** compare before/after a change
with the frame stats over a fling through the collapse zone + to the bottom:
```bash
adb shell dumpsys gfxinfo com.faazio.customer
```
Look at `Janky frames` % / 90th-percentile frame time. Don't judge smoothness on a debug
build (Reanimated is far slower in debug); use a **CI release** build.

## 🔧 Blank list body (Home / Pharma / drill-in / restaurant grid)

If a screen renders its header/chrome but the list body (products, Home feed, vendors) is empty —
with no loading or empty-state text — the `refreshControl` is the prime suspect on Android.

Android's `ScrollView` clones the `refreshControl` element and passes the scroll content as its
`children` (it wraps everything in an `AndroidSwipeRefreshLayout`; see
`node_modules/react-native/Libraries/Components/ScrollView/ScrollView.js`). Any custom component
used as `refreshControl` **must forward `children` and extra props** to the native `RefreshControl`,
or the entire list body is discarded. `AppRefreshControl` (`src/components/shared/`) is the single
owner of that contract — never drop `...rest`.

React Native cannot diagnose the call site — it throws nothing and logs nothing, `renderItem` is
never called, and the list's `onLayout` never fires. Do not "fix" it by swapping
`Animated.FlatList` for `FlatList` or removing `onScroll`; the cause is the `refreshControl` wrapper.

## 🔧 Typecheck / boundary failures

- `npm run ts:check` — if it only fails with
  `TS5101 Option 'baseUrl' is deprecated …`, that's a **pre-existing** `tsconfig.json`
  deprecation (unrelated to your change). Verify your code with:
  ```bash
  npx tsc --ignoreDeprecations 6.0
  ```
- `npm run check:boundaries` fails → you imported another sub-app's internals. **Only
  `Home` may cross sub-apps.** Move the import to the sanctioned owner
  (shared primitive, theme, state, or `@data/*`), or route through Home.
- `npm run check:drillin` fails → a taxonomy `searchQuery` (from `server/supabase/seed/lib/taxonomy.mjs`)
  resolves 0 vendors (the drill-in page would render "No vendors yet" with no ad carousel). Add/extend a
  mart/pharma product whose name/category/desc/attributes contain **every** query token (see
  `data/DATA_CONTROL.md` → "Drill-in coverage seeding").

## 🔧 Gateway / backend (Go) run failures

- `panic: chi: attempting to Mount() a handler on an existing path, '/'` → you used `r.Mount("/", …)`
  for a context. Contexts expose `Register(r)` and add routes to the **shared** router; only the
  composition root (`internal/server`) builds the router. See `server/gateway/README.md`.
- `go run ./tools/importlint` fails → a context imported a sibling context. Route the call through a
  `internal/contracts` interface injected at the composition root
  (`docs/architecture/monolith-breakdown.md` §2).
- `/health` shows `"db":false` / `"mongo":false` → the matching env var is unset
  (`DATABASE_URL`/`MONGO_URI`); the gateway starts without them for `/health`-only runs. Use
  `docker compose up --build` in `server/gateway/`, or set `.env` from `.env.example`.
- Search/detail returns `*_unavailable` → Postgres reachable but migrations/seed not applied. Apply
  the **pending** migrations (and seed) from a dev terminal with
  `server/supabase/apply-migration.sh --from NNNN --seed` (reads `DATABASE_URL` from
  `server/gateway/.env`; `docs/RUNBOOKS/DATABASE_MIGRATIONS.md` — Render never auto-applies; local
  compose applies migrations + seed on first boot).
- Mongo `home feed unavailable` → `mongodb` not seeded. Run `server/supabase/seed/mongo/seed.js`
  (compose mounts it into `/docker-entrypoint-initdb.d`).

### Gateway container exits: `exec /server: no such file or directory`

The runtime image is `distroless/static` (no libc), but `gen2brain/avif` pulls in `ebitengine/purego`,
whose fakecgo shim makes go **link the binary against musl** (`PT_INTERP /lib/ld-musl-x86_64.so.1`).
The exec fails even though `/server` exists. The Dockerfile builds with `-tags nodynamic`, which keeps
AVIF on the wazero/WASM encoder and produces a genuinely static binary — verify with
`readelf -l ./server | grep -i interpreter` (must print nothing) or
`docker compose logs gateway | grep 'exec /server'` (must be absent). Never drop the tag.

## 🧪 Gateway integration tests + seller-product simulation

- **Integration tests skip, they do not fail, without a DB.** The `testenv` helpers
  (`internal/platform/testenv`) skip any test when `TEST_DATABASE_URL`/`DATABASE_URL` or
  `TEST_VALKEY_URL`/`VALKEY_URL` are unset. To actually run them, point at the local compose stack:
  ```bash
  cd server/gateway
  TEST_DATABASE_URL="postgres://postgres:faazio@localhost:5432/faazio?sslmode=disable" \
  TEST_VALKEY_URL="redis://localhost:6379/0" \
    go test -count=1 ./internal/catalog/... ./internal/media/...
  ```
  A `--- SKIP` line means the service was not reachable — not a pass. Start the stack first
  (`docker compose up -d postgres valkey`, or `docker start faazio-local-pg faazio-local-valkey`).
- **`connect postgres: ...` skip** → the URL is wrong or Postgres is not up; check the port
  (`5432`) and that migrations/seed ran (`GET /health` shows `"db":true`).
- **`TestCreateProductHandlerCachePurge` / any cache test skips** → `TEST_VALKEY_URL` unset; the
  no-op cache has no keys to purge. Set `TEST_VALKEY_URL` to run it.
- **Run packages serially when they share one database.** `go test ./...` builds each package's
  test binary in parallel, and every context's integration tests point at the **same** Postgres.
  Several tests assert on global state (a district's store count in `internal/directory`, picking a
  stocked product in `internal/checkout`, an arbitrary menu row), so a concurrent package's writes
  make them fail intermittently with a different test each run. Use `-p 1` (what CI does):
  ```bash
  go test -count=1 -p 1 ./...
  ```
  A single flaky failure that passes when the package is run alone
  (`go test ./internal/directory/`) is this race, not a product bug.
- **Portal unit tests** (`client/web/platform`): `npm test` (vitest). No DB/Docker needed —
  `createProduct` is exercised with mocked network/store.
- **Workflow integration tests** (COD order + delivery fulfilment): `scripts/e2e-delivery-flow.sh`
  runs the checkout/delivery/reviews HTTP-handler contracts against the local stack. The same tests
  skip without `TEST_DATABASE_URL`. Compile/behaviour checks: `go vet ./...` and
  `go test ./internal/checkout ./internal/delivery ./internal/reviews`.
- **Mobile unit tests** (`client/mobile`): `npm test` (Jest + React Native Testing Library). No
  device, emulator or Gradle. The suite runs `scripts/configure.js` first so generated
  `src/lib/config.ts` exists; `GatewayClient` is mocked per-file as the network seam. If a render
  fails with "render has not been called", `await` the RNTL 14 async `render`/`fireEvent` calls.
  Reanimated 4/worklets are resolved through `react-native-worklets/jest/resolver`
  (`jest.config.js`); without it, mounting an `Animated` component fails at `loadUnpackers`.
- **Local DB migration drift** (`column ... does not exist` in `catalog`/`categories`/`sellers`
  tests) means the `faazio-local-pg` volume predates the newest migrations. Reset and re-seed with
  `docker compose down -v && docker compose up -d` (see `DEVELOPER_ONBOARDING.md` §4a).
- **Seller-product simulation** (`server/gateway/scripts/test-seller-product-create.sh`) drives the
  real HTTP contract against a **running** gateway and needs: `SUPABASE_JWT_SECRET` (same value the
  gateway uses), `SELLER_ID` (an ACTIVE seller with a live store; look it up with
  `docker exec faazio-local-pg psql "$TEST_DATABASE_URL" -tAc "select seller_id from
  sellers.sellers where status='ACTIVE' limit 1"`), and a reachable `GATEWAY_URL`
  (default `http://localhost:8080`). It skips the real R2 `PUT` (no creds needed) and only touches
  `media.assets`. Any `FAIL` line exits non-zero.

## 🔧 Central remote config (`admins.app_config`, `0059`)

- The app fetches `GET /app-config` best-effort under the splash (`remoteConfigStore`). A failure is
  **silent** — the app keeps the bake-time `scripts/configure.js` defaults (`config.ts`), so "missing
  config" usually means the gateway was reachable but the row is empty/not-public, or `0059` is not
  applied. On a fresh local volume run `docker compose down -v && docker compose up -d` so the
  migration + defaults seed.
- A portal edit on `admin/super/app-config` is **not cached** — it is served to apps on the next
  cold boot. If an app still shows the old value immediately, restart it; if it persists, confirm the
  row is `is_public` and `app_variant` includes the app (`all` matches everything).
- `maps.places_api_key` is the first live consumer (`usePlaceAutocomplete`). An **empty** value keeps
  the baked key — blanking the seed row does not disable autocomplete, it restores the baked default.
- `GET /app-config` never returns secret rows and `value_secret` values are `null` in the portal
  list. To change a secret value, PUT the other fields and leave Value blank ("keep"); the gateway
  preserves the stored secret (a `null` value would overwrite it).
- **Permanently baked, not remote-manageable:** `GATEWAY_URL`, `APP_VARIANT`, native Android/iOS Maps
  keys (consumed natively at build time), `CERT_PINS`, Firebase config. Changing these still needs a
  build + store release — do not try to change them via app-config.

## 🔧 Audit-log retention / purge (`admins.audit_logs`, `0037`)

Portal audit rows are a **rolling 7-day window** for all roles — the gateway worker on Render purges
rows older than 7 days nightly at **00:00 IST** (see `db-schema.md` §12.20). There is **no archive**;
purged rows are unrecoverable.

- **Did tonight's pass run?** The cleanest proof is in-trail: every pass writes a surviving
  `AUDIT_PURGE` row (`after` carries `deleted` + `cutoff`), visible on the audit page / via
  `GET /audit-logs?entity=admins.audit_logs`. The gateway log line `audit purge pass complete` adds
  the deleted count. If the gateway was sleeping (free tier) across midnight, the pass simply fires on
  the next midnight and purges the now-wider window in the same batched delete.
- **Run one now without waiting for midnight** (SUPER_ADMIN token):
  ```bash
  curl -X POST $GATEWAY/audit-logs/purge -H "Authorization: Bearer $TOKEN"   # {"deleted":N,"retention":"7d"}
  ```
  Or from psql under the postgres role (SECURITY DEFINER — no anon/authenticated DELETE needed):
  ```bash
  psql "$DATABASE_URL" -c "select admins.purge_audit_logs(interval '7 days');"
  ```
- **Estimate the damage before a first deploy** (the first 00:00 IST pass deletes all pre-existing
  history older than 7 days in one batched run):
  ```sql
  select count(*), min(created_at), max(created_at)
    from admins.audit_logs where created_at < now() - interval '7 days';
  select actor_role, count(*) from admins.audit_logs
    where created_at < now() - interval '7 days' group by 1;
  ```
- **Adjust the window / manually trigger-only mode:** the retention is the `AuditRetention`
  (`= 7 \* 24h`) constant in `server/gateway/internal/admins/purger.go` and the `'7 days'` default in
  `admins.purge_audit_logs()` — change both together, then redeploy. To disable background purging
  entirely, remove the `go auditPurger.Run(workerCtx)` line in `cmd/server/main.go` (the manual
  `POST /audit-logs/purge` trigger stays wired via `Deps.AuditPurger`).

## 🔧 Partner Portal returns 503 on sign-in

A `503` on `/api/auth/portal/login` has three distinct origins (A/B/C) — the portal now preserves the
body `code` and shows distinct copy, and `GET /api/auth/portal/status` returns a one-call verdict.
Full triage table + commands: `docs/RUNBOOKS/PORTAL_AUTH.md` §0.

- **`not_configured` (A)** → the deployed build has no valid `NEXT_PUBLIC_GATEWAY_URL`. It is inlined at
  `next build`: set the GitHub Actions repository variable (`vars.NEXT_PUBLIC_GATEWAY_URL`) to the
  bare gateway origin (e.g. `https://api.faazio.com`, with no `/api` or `/v1` path, credentials,
  query or fragment) and **redeploy** (merge to `main` — `Verify` then deploys the portal — or
  `gh workflow run deploy-portal.yml`). Locally,
  copy `.env.example` → `.env.local`. `scripts/check-env.mjs` (`predev`/`prebuild`) warns/fails on this.
- **Product creation returns 404** → open the failed request's response body and `X-Request-Id`. A
  JSON `code: "not_found"` with `store not found or not owned` means the chosen store is offline,
  missing, or outside the seller account's ownership; the add-product picker now permits only live
  stores. A plain-text `404 page not found` points to a gateway base URL with an incorrect path or
  a stale/wrong upstream. Check `/api/auth/portal/status` for the effective gateway host and verify
  the deploy workflow's `NEXT_PUBLIC_GATEWAY_URL` (GitHub Actions repository variable) is a bare
  origin, then redeploy after changes. The
  portal proxy maps `/api/gateway/seller/products` to gateway `POST /seller/products`; `gatewayBase()`
  rejects any configured gateway URL that includes a path, and the portal build env guard blocks it.
- **`gateway_unavailable` (B)** → `GET $GATEWAY/health` is down/unreachable (wrong origin, TLS,
  cold start, origin lock). Check the origin and Cloudflare tunnel, then retry.
- **`portal_auth_unavailable` (C)** → `PORTAL_JWT_SECRET` is empty on Render. Set it and roll the
  deploy; the boot log line `portal_auth=disabled reason=jwt_secret_empty` confirms it.
- **`portal_unavailable` (500, D)** → Postgres reachable but a portal migration is not applied.
  Check the boot log (`portal_tables=missing|partial hint=apply migration …`) and the sanitized
  request log (`portal_error op=login_session_create sqlstate=42703 column=absolute_expires_at`).
  `0038` is the common one: a valid password reaches `CreateSession`, which writes the lifetime
  columns and 500s when `0038` is missing. Render never runs migrations — apply the named file from
  a dev terminal with `server/supabase/apply-migration.sh server/supabase/migrations/<file>.sql`
  (`DATABASE_MIGRATIONS.md`); for an existing compose volume `docker compose down -v`
  (dev only) or `psql -f 0038_portal_session_lifetime.sql`. `0034` is
  data-only (clears the superadmin forced-rotation flag) and can be applied separately.
- After C/D are fixed, a **valid** email still returns `401 invalid_credentials` until the account is
  provisioned (`PORTAL_AUTH.md` §2) — that is expected, not a failure.

## 🔧 401 on `/ads/events` or `/vendors/{id}/rating` (paid-ad KPIs / durable rating rejected)

These two writes sit behind `auth.Require`. A configured app signs in with real Firebase phone OTP
(`firebaseAuth.ts`), so the Firebase ID token verifies on an `AUTH_DISABLED=false` gateway. A `401`
means the session is missing/expired or Firebase is unconfigured/misconfigured. Diagnose:

- **Configured build:** `google-services.json` / `GoogleService-Info.plist` must be present and the
  release `FIREBASE_PROJECT_ID` must match the token's project. A forced refresh with no native user
  clears the Keychain + `authStore` (`GatewayClient.recoverSession` → `authStore.expireSession()`),
  and the root navigator returns the customer app to Login / the delivery app to Phone entry. Token
  failures are rarely `401` at the source: check `iss`/`aud` first (see `docs/RUNBOOKS/FIREBASE_AUTH.md`).
- **Dev build console:** `recordAdEvent` logs `[ads] impression not recorded (401, auth=…)`; a
  `auth=dev-bypass` result means the dev header is in play. `GatewayClient.authStatus()` returns
  `dev-bypass` / `enterprise` / `none`.
- **Dev without Firebase:** the app still falls back to a placeholder session (dev builds only); run
  the gateway with `AUTH_DISABLED=true`.
- **Local dev fix:** run the gateway with `AUTH_DISABLED=true` (`DEV_USER_ID=user-1`) and set
  `DEV_USER=user-1` in `client/mobile/.env.local` (dev builds only; re-run `npm run configure`/Metro). A production/release
  build never sends `X-Dev-User`, so do not expect the KPIs there.
- **Shopper impact:** none — local last-click attribution (`services/adsAttribution`) and the
  device-local vendor rating still work; the rating screen surfaces `signed-out`/`not-verified`
  inline instead of claiming a server write. See `client/mobile/PENDING_WORK.md` W49.

## 🔧 Scroll jank / slow first load

**Rule: judge performance on a release build, not dev.** Dev mode (Metro, debug build) exaggerates
jank and startup time. Verify before/after with a **CI release** build:
```bash
gh workflow run "Release APK"
```

Conventions that keep the Home feed smooth (see `docs/architecture/mobile-app.md`):
- **Never mirror scroll position into JS state.** Home reads `scrollY`/`viewportH` as Reanimated
  `SharedValue`s; `renderItem` stays a stable identity. If the feed starts hitch/scrolling again,
  check `FilterFeedSection` / `HomeView` for a new `setState` in the scroll handler or a new prop
  that changes `renderSection`/`renderItem` identity per frame.
- **Hot lists run on `Animated.FlatList` today** with flat-list tuning already applied; migrating
  to **FlashList v2** (`@shopify/flash-list`, recycling + scroll anchoring on by default) is a
  tracked follow-up in `PENDING_WORK.md`. Don't regress the existing tuning
  (`initialNumToRender`/`windowSize`/`maxToRenderPerBatch`) without a measured reason.
- **Network images use the shared `AppImage`** (RN `Image` with `resizeMode="cover"`, disk/HTTP
  cache) via `ProductCardBase` — never a raw per-component `Image` on the feed (raw pop-in,
  re-decode during scroll).
- **Non-initial routes are lazy-loaded** (`React.lazy` in `AppNavigator`/`MainTabs`) and fonts are
  trimmed + Android-gated (`useAppFonts`). If startup regresses, keep `Onboarding`/`Login`/
  `MainTabs`/`Home` eager and confirm no screen statically imported the removed font weights.
- **Discover-grid batch load** is edge-triggered on the UI thread (`useDerivedValue` + `runOnJS`)
  at ~60% of the visible grid, deferred with `requestAnimationFrame` so the 8-card mount doesn't
  land mid-fling, and the next batch's images are prefetched (`Image.prefetch` via `AppImage`). The
  header collapse is **1:1** with the finger (`DAMPING = 1.0` in `HomeView`) — don't reintroduce
  damping (it caused the "content outruns the finger" surge).
- **Header collapse is transform-only** (see the header-overlap section above) — never animate the
  header's `height` (a per-frame layout pass on the whole list is the source of the old lag +
  "violent jumping"). Don't reintroduce a `y <= 0` teleport in the scroll handler: rubber-band
  deltas already decay `clamp` smoothly to 0, and a hard `clamp = 0` slams the header open in one
  frame. **Do not call `ReactNativeFeatureFlags.override(...)` in `MainApplication.kt`.** RN 0.86's
  `loadReactNative(this)` already performs the single allowed override
  (`DefaultNewArchitectureEntryPoint.load()` → `RNOSS_Stable`), so a manual override either crashes
  at launch with `SoLoader.init() not yet called` (if called first) or
  `Feature flags cannot be overridden more than once` (if called after). The
  `preventShadowTreeCommitExhaustion` flag is only on in RN's `EXPERIMENTAL` release level
  (`DefaultNewArchitectureEntryPoint.releaseLevel`), which flips many other flags and is not for
  production — solve residual header jitter in the scroll/render code instead.

### Perf baseline harness (Phase 0)

Judge every perf change against a measured baseline, never by feel. On a **release** build:
- **Cold start → interactive:** stopwatch from launch to the Home feed being tappable.
- **Scroll jank:** after a scripted 10-swipe fling through the collapse zone + to the feed bottom:
  ```bash
  adb shell dumpsys gfxinfo com.faazio.customer   # Janky frames %, 95th-percentile frame time
  ```
- **Re-render count:** export a React DevTools Profiler session of a Home scroll; `FilterFeedSection`
  re-render count should be **0** during a pure scroll (only chip-switch/add feedback re-renders it).

If a change doesn't move its number (jank ≤ baseline ÷ 3, or cold-start ≥ 30% faster), revert it
instead of keeping the complexity.

## 🔧 Minified (R8) release build

Release CI builds now enable R8 (`minifyEnabled`) + resource shrinking. This is safe **only if**
you smoke-test the release APK on a device before trusting it — R8 keep-rule gaps surface at
runtime, not build time.

- **Install a minified release APK on a device:**
  ```bash
  cd /tmp/opencode
  gh release download v1.0.2 --repo FaizalBasha-123/faazio-workspace --pattern "*.apk" --clobber
  adb uninstall com.faazio.customer     # if a debug-signed install is present
  adb install -r app-customer-release.apk   # flavor-named: app-delivery-release.apk / app-seller-release.apk
  ```
  Walk the core flows: **Home → Cart → Checkout → Pharma**. If something crashes that worked
  before minification, add a keep rule to the committed `android/app/proguard-rules.pro` and rebuild.
- **Retracing a minified crash** — release stack traces have obfuscated class/method names. Retrace
  with the run's `mapping.txt` (private Actions artifact `faazio-<app>-mapping-<run_id>` — never
  publish it, it defeats obfuscation):
  ```bash
  # Android SDK build-tools retrace
  retrace.sh <mapping.txt> <obfuscated-stacktrace.txt>
  ```
- **`mapping.txt` missing** → it is uploaded only when R8 runs; confirm the build used the
  minify flags (`-Pandroid.enableMinifyInReleaseBuilds=true`) and that the job isn't `--no-daemon`
  skipping minification (it won't; `assembleRelease` always runs R8 with minify on).
- **Build gets much slower (~+2–4 min) after enabling R8** → expected; size + obfuscation win
  outweighs it. If a memory-pressured **local** build OOMs under R8, use CI (it tunes the heap up
  to 6 G safely on the runner).

## 🔧 Release signing

- **Release APK installs as debug-signed / needs `adb install` only** → the `release` build type is
  not signed with the release keystore. In CI this should not happen (the workflow runs
  `scripts/restore-keystore.sh` before `./gradlew assembleRelease`). For a manual build, run
  that script first (see RELEASE.md).
- **"Store file not found"** → `keystore/keystore.properties` (`STORE_FILE`) points to a missing
  file. Confirm the keystore exists and the path is correct (relative to project root). In CI,
  ensure the app's `KEYSTORE_BASE64_<APP>` secret is set.
- **CI build fails on `restore-keystore.sh`** → the `KEYSTORE_BASE64_<APP>`/`KEYSTORE_PASS_<APP>`/
  `KEY_ALIAS_<APP>`/`ALIAS_PASS_<APP>` secrets are missing or wrong; verify with `gh secret list`.
  For `customer`, re-add the `_CUSTOMER` secrets from `keystore/keystore.properties` after an
  upload-key reset.
- **"App not installed as package appears to be invalid" (with a Done button, app name in the
  header)** → the device already has a **different-signature** Faazio installed, almost always a
  **debug-signed** build (from earlier `npm run android` dev testing) that was never uninstalled.
  The release APK is signed with the release keystore (`CN=Faazio`); the debug build is signed
  with the debug keystore (`CN=Android Debug`) — a *different cert*, so Android refuses the update
  with this exact error. Verify the certs differ (use `apksigner`: the v2/v3-only APK has no
  v1/JAR signature for `keytool -printcert -jarfile` to read):
  ```bash
  apksigner verify --print-certs faazio.apk | grep 'certificate DN'
  # release: CN=Faazio…   prior debug install: CN=Android Debug
  ```
  **Fix (installer side):** uninstall the existing Faazio first, then install the release APK:
  ```bash
  adb uninstall com.faazio.customer
  adb install faazio.apk
  ```
  On the phone: Settings → Apps → Faazio → Uninstall, then open the release APK. The release APK
  itself is valid (v2-signed, minSdk 24 → installs on Android 7.0+); a v1/JAR signature is not
  required for minSdk ≥ 24 (AGP/apksigner skip it by design).
- **Release APK is signed with only v2 (no v1)** → this is **expected and correct** for
  `minSdkVersion 24` (Android 7.0+); v1 (JAR) signing is only needed for Android < 7.0. Do not try
  to force v1 — both AGP and `apksigner` intentionally omit it when minSdk ≥ 24, and v2-only APKs
  install fine on Android 7.0+.

## 🔧 iOS CI (signing / archive / TestFlight)

`codemagic.yaml` runs on a Codemagic macOS M2 machine with Xcode 27. The GitHub
`ios-release.yml` workflow is disabled. There is no local iOS build on the Linux host.

- **Firebase SPM resolution fails with "using Swift tools version 6.2.1 but the installed version is
  6.1.0"** → the configured Xcode is too old. `@react-native-firebase` 27 resolves Firebase iOS
  SDK 13 via Swift Package Manager, which requires Xcode 26.1+ (Swift 6.2.1). Bump
  `environment.xcode` in `codemagic.yaml`.

- **`CocoaPods could not find compatible versions for pod "react-native-hms"` / "... required a
  higher minimum deployment target"** → the 100ms iOS SDK pod (`@100mslive/react-native-hms`,
  autolinked from `node_modules`) declares iOS 16.0, while the Podfile used React Native's 15.1
  floor. CocoaPods validates pods against the Podfile `platform` before the Xcode project, so the
  project's 16.4 target does not save it. `ios/Podfile` pins `platform :ios, '16.4'` to match
  `IPHONEOS_DEPLOYMENT_TARGET`; keep the two in sync when the app target changes.

- **`ARCHIVE FAILED` with only warnings above it** → the "Compile caching is not supported with
  implicit modules" and "'FirebaseCore' is missing a dependency on 'FirebaseCoreInternal'" lines are
  warnings, not the cause; xcodebuild prints the real cause as an `error:` line earlier in the step
  log. Look for `error:` above the first warning. If there is no error line, clear the workflow
  cache (Codemagic → Caching tab) and re-run — a stale SwiftPM cache can fail the archive midway.
  The workflow resolves packages explicitly before archiving so a bad cache fails with a clear error.

- **`ARCHIVE FAILED` with `error: lstat(…/Faazio/Fonts/Faazio/Fonts/…ttf): No such file or directory`**
  → the `HindMadurai-*.ttf` `PBXFileReference`s repeat the group path. The `Fonts` group already sets
  `path = Faazio/Fonts`, so each child file reference must be the bare filename (`path =
  HindMadurai-Regular.ttf`), not `Faazio/Fonts/HindMadurai-Regular.ttf`. Verify with `ruby -r xcodeproj`
  (or Xcode) that every font `real_path` exists. Adding fonts by hand in the pbxproj is the usual cause;
  add them through Xcode or keep child paths relative to their group.

- **`xcode-project use-profiles` fails on `node_modules/...xcodeproj`** ("Failed to set code signing
  settings for …") → it searches recursively by default. Pass the app project explicitly:
  `xcode-project use-profiles --project ios/Faazio.xcodeproj` (the workflow does).
- **`-exportArchive` says no signing certificate / no profiles although `find-identity` is valid** →
  export must read Codemagic's generated `~/export_options.plist` from `xcode-project use-profiles`
  (the workflow does). A hand-written plist is easy to drift out of sync; if you override it, keep
  `method`, `signingStyle: manual`, `teamID`, `provisioningProfiles` and a `signingCertificate`
  matching the identity.
- **`restore-ios-signing.sh` fails** → `APPSTORE_CERTIFICATE_BASE64` / `APPSTORE_CERTIFICATE_PASSWORD`
  / `APPSTORE_TEAM_ID` / `APPSTORE_PROVISIONING_PROFILE_CUSTOMER` are missing or wrong in the
  Codemagic group `ios app`. The `.p12` password must match; the profile must be an
  **App Store** profile for `com.faazio.customer`. The script now fails early when
  `security find-identity -v -p codesigning` finds no `Apple Distribution` identity — usually a
  `.p12` exported without its private key (re-export cert + key from Keychain Access).
- **`xcodebuild` "No signing certificate" / "provisioning profile doesn't match"** → on Codemagic,
  this usually means the temporary keychain created by `restore-ios-signing.sh` is no longer visible:
  each script step runs in a fresh shell/session. The workflow therefore runs the restore, archive
  and `-exportArchive` in the **same step**. If it still fails, check
  the step's `security find-identity -v -p codesigning` output — zero valid identities means the
  keychain is locked/not in the search list or the certificate chain is untrusted; an identity whose
  team/name is unexpected points at the wrong `.p12` in `APPSTORE_CERTIFICATE_BASE64`.
  The profile's bundle id must equal the built configuration's (`com.faazio.customer`), and the
  certificate, profile and `APPSTORE_TEAM_ID` must belong to the same team. The workflow uses
  `xcode-project use-profiles` to apply `CODE_SIGN_STYLE=Manual` to the app target and to generate
  `~/export_options.plist`. That plist pins `signingCertificate` to the identity's SHA-1 fingerprint
  (Xcode 26 asks for "iOS Distribution" even though the certificate is named "Apple Distribution",
  so name matching can miss it), and the script fails early if `APPSTORE_TEAM_ID` differs from the
  profile's team.
- **Xcode can't find the profile** → profiles must be installed under
  `~/Library/Developer/Xcode/UserData/Provisioning Profiles` (Xcode 26) as well as the legacy
  `~/Library/MobileDevice/Provisioning Profiles`. The script writes both, named by the profile UUID.
- **App Store Connect upload rejects the build** → the workflow sets `CFBundleVersion` to a UTC
  timestamp (`YYYYMMDDHHmm`) on every run so each upload outranks the previous build. A collision
  means the same `.ipa` was submitted twice (or the build number was overridden) — re-run the
  workflow to generate a higher build number. Also check `APPSTORE_ISSUER_ID` /
  `APPSTORE_API_KEY_ID` / `APPSTORE_API_PRIVATE_KEY` and that the API key has the App Manager role.
  See `docs/RUNBOOKS/APPSTORE_API_KEY.md` for the full key-creation workflow.
- **`Provided value ... is not a valid PEM encoded private key`** → `scripts/ios-appstore-key.sh`
  already normalises literal `\n` escapes, quotes, CRLF, file paths and base64. If the build still
  stops here, the stored value is not the `.p8` (often the Key ID or a truncated paste in
  `APPSTORE_API_PRIVATE_KEY`, or a stale Developer Portal integration key). Re-copy the whole file,
  regenerate the key if needed, and update the group `ios app`.
- **Upload fails with `409 … usesNonExemptEncryption … You cannot update when the value is already
  set`** → App Store Connect already derived encryption compliance from
  `ITSAppUsesNonExemptEncryption=false` in `Info.plist`. Do not add a manual encryption PATCH; the
  plist is the single source for that declaration.
- **Archive is slow / build times out** → Codemagic's M2 machines build natively (no Intel
  cross-compile); if it still exceeds 120 minutes, check the CocoaPods/SPM cache and confirm the
  build is not re-resolving packages. Clear the workflow cache in Codemagic and retry.
- **"no such module 'React'" with `ld: warning: search path '…/Debug-iphonesimulator/<Pod>' not
  found` for every pod** → you opened/built `Faazio.xcodeproj` instead of `Faazio.xcworkspace`.
  Building the `.xcodeproj` skips the `Pods` project, so React and every pod framework are never
  compiled. Always `open client/mobile/ios/Faazio.xcworkspace` (the build log shows
  `from project 'Faazio'` / `cd …/Faazio.xcodeproj` when you got it wrong). Fix by closing Xcode,
  opening the `.xcworkspace`, then build. Re-run `pod install` if the workspace itself is stale.
- **"no such module 'React'" / `Undefined symbols …` (e.g. `RCTEventEmitter`, `AVAudioSession`) on
  a local Xcode build from the workspace** → React Native Firebase 27 resolves Firebase 13 through
  SPM, which requires `use_frameworks! :linkage => :dynamic` (see `ios/Podfile`). After any native
  dependency change, run `cd client/mobile/ios && pod install` (delete `Pods/` + `Podfile.lock`
  first if the workspace looks stale). Because dynamic pods must resolve their own symbols, the
  Podfile `post_install` declares missing React/system frameworks per pod
  (`dynamic_linkage_frameworks`) — add an entry there when a new native module fails to link.
- **`Sandbox: … deny(1) file-write-create …/Pods/resources-to-copy-<target>.txt`** →
  `ENABLE_USER_SCRIPT_SANDBOXING` must be `NO` on the app build configurations; CocoaPods resource
  scripts write into `Pods/`, which the Xcode 15+ script sandbox otherwise blocks.

## 🔧 iOS local simulator run

- **Status-bar red boxes from `RCTStatusBarManager` ("requires that the
  `UIViewControllerBasedStatusBarAppearance` key … is set to NO") or from
  `RNSScreenWindowTraits assertViewControllerBasedStatusBarAppearenceSet` ("… set to YES")** →
  the app has two status-bar APIs and they require opposite plist values:
  - RN's `StatusBar` (`App.tsx`, `DeliveryPartnerApp.tsx`, `SellerPartnerApp.tsx`, and the Home
    focus effect in `HomeTabScreen.tsx`) only works when the key is **`NO`**.
  - `react-native-screens`/native-stack's per-screen `statusBarStyle`/`statusBarHidden`/
    `statusBarAnimation` options only work when it is **`YES`**.

  This app standardises on RN's `StatusBar`, so `ios/Faazio/Info.plist` sets the key to `NO`, and
  navigators **must not** set `statusBarStyle`/`statusBarHidden` in
  `screenOptions` — doing so fires the `react-native-screens` assertion under `NO`. Change bar
  style with `StatusBar.setBarStyle(...)` (e.g. `useFocusEffect` for the blue Home header). If you
  ever switch to `YES`, remove **every** RN `StatusBar` usage first.
- **`No script URL provided` / `Could not connect to the server (localhost:8081)` /
  `The default Firebase app has not yet been configured`** → Metro isn't running. Start it with
  `cd client/mobile && npm run start` before launching the simulator build. Firebase is configured
  by JS (`initializeApp`), so these all clear once the bundle loads.
- **`Class … is implemented in both …RNFBMessaging and …PackageFrameworks/GULAppDelegateSwizzler…`
  (duplicate Objective-C classes)** → expected with React Native Firebase 27 + Firebase 13 SPM.
  Firebase 13 products are plain (static) Swift-Package libraries; RNFB requires
  `use_frameworks! :linkage => :dynamic`, and its own `firebase_spm.rb` documents that "dynamic pods
  … still embed a private copy per pod, so third-party pods cannot share one FirebaseCore/FirebaseApp
  with RNFB under SPM." The app builds and runs; these are upstream warnings, not a local misconfig.
- **`empty dSYM file detected … created with an executable with no debug info`** → harmless Xcode
  debug-dylib (`Faazio.debug.dylib`) artifact in Debug; ignore it.
- **OTP appears to be accepted, then the app bounces straight back to the phone-entry/Login page
  (a login loop), or no SMS is ever sent on iOS** → the default Firebase app was never configured,
  so `getApps()` is empty and `firebaseAuthConfigured()` is false. `LoginScreen` then uses its
  `__DEV__` placeholder path (any six digits, fake `placeholder.*` token), the gateway 401s,
  `recoverSession` finds no native user and `expireSession` clears the session and drops back to guest browsing (`MainTabs`). Fix: `ios/Faazio/
  AppDelegate.swift` must `import FirebaseCore` and call `FirebaseApp.configure()` before React
  Native starts (RNFB does not auto-configure iOS; see `docs/RUNBOOKS/FIREBASE_AUTH.md`).
- **The app crashes with `SIGTRAP` / `EXC_BREAKPOINT` the moment OTP is sent, and the device log
  shows `FirebaseAuth/PhoneAuthProvider.swift: … Fatal error: Please register custom URL scheme
  app-<…>`** → the Firebase Phone Auth callback scheme is missing from the **built** `Info.plist`.
  `ios/scripts/firebase-url-scheme.sh` (the `Firebase URL scheme` build phase) derives it from
  the bundled `GoogleService-Info.plist` and injects it, so this should not happen on a current
  build. If it does: the app is a pre-fix build or the phase did not run — clean build and look for
  `note: added Firebase Auth URL scheme …`; verify the active `GoogleService-Info*.plist` has
  `GOOGLE_APP_ID`. See `docs/RUNBOOKS/FIREBASE_AUTH.md` → "iOS: why a browser opens".
- **`pod install` prints `xcode-select: error: tool 'xcodebuild' requires Xcode` / ends with
  `[!] Unexpected XCode version string ''`, or `xcodebuild` / `npm run ios` fails with the same
  error** → the active developer directory is the Command Line Tools, not full Xcode
  (`xcode-select -p` shows `/Library/Developer/CommandLineTools`; CLT has no iOS SDK). Point it at
  the real Xcode install and confirm: `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`
  then `xcodebuild -version`. Xcode must live outside `~/Downloads` for App Store/GUI reliability.
  To test a build without changing the system setting, prefix it:
  `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild -workspace …`.

## Seller onboarding / payouts (manual)

- **Razorpay Route (seller splits) is gone (`0077`)** — `internal/platform/razorpayroute` +
  `internal/settlement` were removed. There are **no** `RAZORPAY_ROUTE_*` env vars, no linked
  accounts, no held transfers, no hold releaser worker and no `/webhooks/razorpay/route` endpoint;
  do not set Route keys and do not apply `0039`/`0040` as a Route enablement step (the customer rail
  `0066` is separate and unchanged). Seller and rider payouts are manual mark-paid ledgers
  (`internal/payouts`, `internal/delivery`).
- **`POST /delivery/payouts/{orderId}/settle` returns `409 manual_fare_required`** — for a MANUAL
  payout, record the admin distance/fare via `POST …/manual-fare` before marking paid. Since `0077`,
  the mark is amount-based (`POST /admin/delivery/payouts/{orderId}/mark-paid`, `{amountPaisa}`) and
  stays `PARTIAL` until `paid_amount_paisa` reaches the total; the balance carries forward.
- **A COD DROP will not advance to DELIVERED (`409 payment_not_received`)** — the rider must confirm
  "Payment received" via `POST /delivery/{orderId}/stop/{stopId}/payment-received` first. The delivery
  UPI QR shown at COD stops is fetched from `GET /app-config/delivery-upi-qr`; if it 404s, upload one
  via the super-admin `PUT /app-config/delivery-upi-qr` (app-config page).
- **Customer UPI/COD rail returns `503 payments_disabled`** — the base `RAZORPAY_KEY_ID` /
  `RAZORPAY_KEY_SECRET` pair (and `RAZORPAY_WEBHOOK_SECRET` for the customer webhook) is unset in
  Render. The customer rail never fabricates a synthetic paid order; set the keys before accepting
  live payments and register `/webhooks/razorpay/payments`.
- **`POST /sellers` returns `otp_required`** — the client did not complete the OTP digital signature.
  Re-send the OTP; the mobile flow uses a disposable secondary Firebase app, so the shopper session
  should stay signed in. If `sendOtp` fails, confirm `FIREBASE_AUTH_ENABLED` and the native
  `google-services.json` / `GoogleService-Info.plist`.
- **`POST /sellers` returns `otp_unverified` (401)** — the bearer token has no `phone`/`phone_number`
  claim matching `contactPhone` (last 10 digits). Locally, without Firebase, mint legacy HS256 tokens
  with `SUPABASE_JWT_SECRET` and drive the flow with
  `server/gateway/scripts/simulate-seller-registration.sh` (see the seller-registration workflow doc).
- **`POST /public/sellers` returns `400 bad_request` / `429 rate_limited`** — the public landing
  form sends the same `createSellerRequest` shape as the app (PAN, optional GSTIN, one shop with
  photos, bank and passbook). The anonymous route is capped at 5 applications per IP per UTC day
  (`faazio:v1:sellers:apply:{ipHash}:{yyyymmdd}` in Valkey); `/media/avif` has its own 30/day cap
  (`faazio:v1:media:avif:*`). Clear the day's counters during local testing.
- **`POST /media/avif` returns `415 unsupported_media_type`** — the route decodes JPEG and PNG only
  (`image/jpeg`, `image/png`); HEIC/WebP must be converted before sending. It also rejects a body over
  12 MiB (`413`) — downscale client-side first.
- **`PATCH /sellers/{id}/status` returns `409 not_an_application`** — the row is a legacy `INQUIRY`
  record with no KYC. It can only move to `PENDING_REVIEW`/`REJECTED`; an application can never jump
  straight to `ACTIVE`.
- **The `/sell-with-us` map panel never appears, or appears with no search suggestions** — the
  landing page reads `VITE_GOOGLE_MAPS_API_KEY` at build time, so a missing value means no panel at
  all and a value added after a build needs a redeploy. If the panel renders but typing yields no
  suggestions, the key's project is missing **Places API (New)** (`places.googleapis.com`): the
  legacy `places.Autocomplete` widget and the `libraries=places` parameter are retired for new
  projects, and `src/lib/google-maps.ts` now loads `maps` / `geocoding` / `places` via
  `importLibrary` and drives search with `AutocompleteSuggestion`. Enable
  `maps-backend.googleapis.com`, `geocoding-backend.googleapis.com` and `places.googleapis.com`,
  restrict the key by HTTP referrer, and rebuild. A `RefererNotAllowedMapError` in the console means
  the referrer pattern does not cover the origin being tested (add `http://localhost:3000/*` locally
  only). Both failures degrade to the manual address + district path with **no** pin — never a
  fabricated coordinate.
- **Seller picker on `/admin/super/credentials` is empty** — the create sheet lists the sellers on
  the board that have **no login** (`GET /admin/seller-credentials` → `sellers`), not a roster: a
  seller that already has a login is deliberately absent (a second credential cannot be minted). If the
  list is empty while a seller still has no login: check the gateway is up (`GET /health` →
  `"db":true`), then confirm migration `0209` was applied (it records `login_state` /
  `login_block_reason`) and that the account is `PENDING_REVIEW` or `ACTIVE` — Render never runs
  migrations (see `DATABASE_MIGRATIONS.md`).
- **KYC image upload rejected (`unsupported image type` / `image too large`)** — the allowlist is
  JPEG/PNG/WebP/AVIF up to 8 MiB. Re-capture at lower resolution; do not convert to PDF. Confirm
  `R2_PRIVATE_BUCKET` is set or `/media/upload-url` returns 503.
- **Image load fails with `ERR_NAME_NOT_RESOLVED` for `img.faazio.in`** — that hostname is retired; the
  live R2 custom domain is `https://img.faazio.com` and the same object path returns the image there.
  The gateway's current live SDUI layouts return `api.faazio.com/assets/{key}` when no resolvable CDN
  domain is configured; that path 302s to a short-lived presigned R2 GET. The portal build also embeds
  `NEXT_PUBLIC_MEDIA_CDN_BASE` at build time. Set the GitHub Actions repository variable
  `NEXT_PUBLIC_MEDIA_CDN_BASE` to `https://img.faazio.com` and redeploy (Deploy Portal
  workflow); changing the local `.env` does not change the production bundle. The portal temporarily
  rewrites the known retired hostname to `.com` in config and gateway JSON responses, so both stale
  build config and persisted banner/catalog URLs recover while the deployment is corrected.
- **Portal image upload blocked by CORS (`No 'Access-Control-Allow-Origin' header … preflight`) on the
  R2 S3 host** — a browser `PUT` to `https://<account>.r2.cloudflarestorage.com/...` (the presigned
  URL from `POST /media/upload-url`) triggers a CORS preflight the bucket cannot answer: the
  object-scoped `R2_ACCESS_KEY_ID` cannot create a bucket CORS rule (see the banner entry above). The
  portal now POSTs the image bytes to **`POST /media/upload`** and the gateway writes the object
  server-side (`PutObject`) and returns `{assetId,key,url}` with the asset already `ACTIVE`; the
  product-image, menu-image, KYC, delivery-QR and rider-document-replacement uploads all use it. React
  Native keeps presigning — native fetch is not CORS-bound. If you still see the console error, the
  portal build predates `POST /media/upload` — rebuild/redeploy the portal (and the gateway).
- **Banner poster upload blocked by CORS (`No 'Access-Control-Allow-Origin' header … preflight`)** —
  a browser `PUT` to the R2 S3 endpoint (`https://<account>.r2.cloudflarestorage.com/...`) needs a
  bucket CORS rule allowing the portal origin. The Super Admin App layout hero editor no longer uploads
  browser→R2: it POSTs the cropped WebP to `POST /admin/sdui/media`, and the gateway writes the
  object server-side (`PutObject`) and returns the public URL. If you still see this error, the
  portal is serving a stale build that calls `/admin/sdui/media/upload-url` directly — rebuild/
  redeploy the portal. (Alternatively, add a bucket CORS rule for `PUT` + `content-type` from
  `https://app.faazio.com`, but that needs a bucket-admin token the object-scoped `R2_ACCESS_KEY_ID`
  does not have.)
- **Direct-to-R2 upload returns `403 SignatureDoesNotMatch`** — the presigned `PUT` (passbook, KYC,
  product/ads posters, Rx) 403s with a SigV4 mismatch; the app surfaces it as `error 403` on the
  "Sell with us" submit (shop photos then fail too via `POST /media/avif`). The hand-rolled signer
  (`internal/platform/r2/r2.go`) must put the HTTP **method** on the first line of the canonical
  request — `METHOD \n URI \n QUERY \n canonical-headers \n signed-headers \n UNSIGNED-PAYLOAD`.
  Omitting it still produces a syntactically valid URL but R2 recomputes a different signature.
  `TestPresignCanonicalRequestSignature` pins the exact hex so the regression cannot return; run the
  live probe against the real bucket with `RUN_LIVE_R2=1 go test ./internal/platform/r2 -run
  TestLivePresignPut` (reads `R2_*` from `server/gateway/.env`). Redeploy the gateway — the fix ships
  server-side, so a rebuilt mobile app is not required.
- **Seller's passbook link 404s for an admin** — admin access is role-based; the district admin must
  match the seller's `district_code` (super admin is global). A seller-created asset is also readable by
  its creator. Expired presigned GETs (300 s) must be re-minted by reopening the document.
