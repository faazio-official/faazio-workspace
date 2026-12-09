# Delivery preview APK — launch-crash forensics

**Subject:** `app-deliveryPreview-release.apk` (`com.faazio.deliverypartner.preview`) installs and
closes itself immediately on an Android phone.
**Method:** strict read-only inspection of the built APK inputs and the whole cold-start code path.
No file was changed to produce this report.
**Date:** 2026-12-09 · **Scope:** `client/mobile` (`deliveryPreview` flavor, entry
`index.delivery.preview.js`).

## Verdict

| # | Vector named in the report | Result |
|---|---|---|
| 1 | Built APK manifest + `.so` list (maps key, CAMERA, `applicationId` vs Firebase) | **Not executable here** (no APK file, no shell/`apkanalyzer`); the source-level equivalents are **ruled out** |
| 2 | Babel / worklets / reanimated plugins and native `.so` pairing | **One hard defect** — `react-native-worklets-core/plugin` is missing from `babel.config.js`; the `.so` collision and the reanimated plugin are **ruled out** |
| 3 | Native boot (`MainApplication.kt` / `MainActivity.kt`) | **Read 1→EOF, nothing fatal**; one release-only (R8) residual risk |
| 4 | JS boot (`index.delivery.preview.js` → `DeliveryPartnerApp` → `FeedScreen`) | **The crash sits here** — the launch path lands on `FaceGateScreen`, which builds a worklets-core frame processor *during render* |
| 5 | Boot the APK on a local emulator | **Not executable here** (no `adb`, no AVD, no Android toolchain) |

**Primary conclusion.** Sixty to two hundred milliseconds after the splash, the app renders
`FaceGateScreen` (`client/mobile/src/delivery/face/FaceGateScreen.tsx`). That screen creates a
`react-native-worklets-core` frame processor in the render phase (`:197`), but
`react-native-worklets-core`'s Babel plugin is not configured anywhere
(`client/mobile/babel.config.js:6-18`), so its worklet conversion has no compiled worklet to run.
A render-phase throw on launch is exactly the failure this repo has already recorded once for this
flavor (`docs/user-interaction-workflow/delivery/preview-build.md:35-36`: "crashed the APK on
launch"), which makes it the leading cause. It needs one `adb logcat` line to be certain — see
[Confirmation](#confirmation).

**Why the app cannot show anything first.** The first frame is the JS splash
(`src/DeliveryPartnerApp.tsx:94-96`); the cockpit never paints, so nothing buffers the failure.

---

## 1. Built APK — could not be opened; its inputs were checked instead

`downloads/apk/delivery-preview/app-deliveryPreview-release.apk` does not exist in this workspace:
`list_files '**/*.apk'` returns nothing for the project **and** for `/scratchpad`, and there is no
`downloads/` folder in the tree. This environment has no shell, so `apkanalyzer`, `aapt2 dump xmltree`
and a `python3` zip walk are all unavailable. The compiled manifest and the `lib/arm64-v8a/` listing
therefore cannot be produced here; what follows is the same evidence read from the sources the APK is
built from.

### Manifest entries that could crash at startup — all present or unnecessary

- **Maps key.** `android:name="com.google.android.geo.API_KEY"` is declared at
  `client/mobile/android/app/src/main/AndroidManifest.xml:127-129` with value
  `@string/google_maps_api_key`, written by `client/mobile/scripts/configure.js:397-404` into a
  gitignored file (`client/mobile/.gitignore:38`) and fed in the preview workflow
  (`.github/workflows/delivery-preview-apk.yml:118-132`, key at `:131`).
  **`FeedScreen` mounts no map:** `client/mobile/src/delivery/screens/FeedScreen.tsx:1-545` imports
  no `react-native-maps`; its only native views are icon fonts (`lucide-react-native`, `:6-16`). The
  two `MapView` users (`src/delivery/components/TripMap.tsx`,
  `src/delivery/screens/ZoneMapScreen.tsx`) are pushed routes, not launch surfaces. An empty key
  yields a blank map at worst, never a launch crash.
- **CAMERA / ML Kit / TFLite.** `android.permission.CAMERA` is at
  `main/AndroidManifest.xml:11` and `src/deliveryPreview/AndroidManifest.xml:11`
  (`RECORD_AUDIO`), plus `uses-feature android.hardware.camera` `required="false"` at
  `main/AndroidManifest.xml:21`. There is no ML Kit dependency and so no `<meta-data>` to declare:
  the face model is a bundled asset (`src/delivery/face/embedding.ts:13`,
  `mobilefacenet.tflite`), registered through Metro's `assetExts` (`client/mobile/metro.config.js:22-26`).
- **`applicationId` vs Firebase.** `com.faazio.deliverypartner.preview` is the flavor id
  (`android/app/build.gradle:219-224`). `build.gradle:139-160` derives
  `src/deliveryPreview/google-services.json` from the delivery client and rewrites
  `client_info.android_client_info.package_name` to the preview package before the
  `com.google.gms.google-services` plugin reads it; the block only runs when `ENTRY_FILE` contains
  `preview`, which the workflow sets twice (`.github/workflows/delivery-preview-apk.yml:130` for
  configure, `:141` for the build). Both halves agree with the installed package name.
- **Component registration.** `main/AndroidManifest.xml:88` registers `.MainApplication` and `:104`
  `.MainActivity`; both classes are `package com.faazio.customer`, matching AGP
  `namespace 'com.faazio.customer'` (`build.gradle:182`). `MainApplication.kt:33-38` maps the
  `deliveryPreview` flavor to `jsMainModulePath = "index.delivery.preview"`, and
  `client/mobile/index.delivery.preview.js:37` registers `'main'`, which
  `MainActivity.kt:63` requests. The chain is consistent.

### ABI note for the eventual `lib/` listing

`android/gradle.properties:15` pins `reactNativeArchitectures=arm64-v8a`, and the workflow defaults
to the same (`delivery-preview-apk.yml:24`, passed at `:32` and `:138`), so the artifact carries
**only `lib/arm64-v8a/`**. If that device is a 32-bit-only build, the install itself decides — it
either lands (64-bit hardware/OS) or fails with `INSTALL_FAILED_NO_MATCHING_ABIS`; a mixed-ABI crash
is therefore a secondary, not primary, explanation.

---

## 2. Babel, Worklets and Reanimated

### 2a. Reanimated's plugin — correct, not the cause

`client/mobile/babel.config.js:17` lists `'react-native-reanimated/plugin'`. In
`react-native-reanimated@4.5.1` (`client/mobile/package.json:68`) that entry point is a shim whose
entire body is `module.exports = require('react-native-worklets/plugin')`, so the documented
Reanimated 4 plugin (`react-native-worklets/plugin`, `react-native-worklets@0.10.1` at
`package.json:76`) is applied. Order is also correct (`babel.config.js:6-18`):
`transform-remove-console` → `module-resolver` → the worklets plugin **last**, which is what the
Reanimated 4 docs require. Nothing to fix here.

### 2b. `react-native-worklets-core` has no Babel plugin — the defect

`react-native-worklets-core@1.6.3` (`package.json:77`) is present as the frame-processor runtime for
`react-native-vision-camera@4.7.3` (`package.json:73`; worklets-core is a peer dependency of
VisionCamera, and VisionCamera converts every frame processor through it). Its installation requires
the plugin in `babel.config.js`:

```js
plugins: [["react-native-worklets-core/plugin"] /* , ... */]
```

`client/mobile/babel.config.js:6-18` lists only `transform-remove-console` (release),
`module-resolver` and the Reanimated/worklets plugin. **The worklets-core plugin appears nowhere in
the project** (no other `babel.config.js` exists under `client/mobile`).

Consequence: the `'worklet'` function at
`client/mobile/src/delivery/face/FaceGateScreen.tsx:197-217` (directive at `:199`) is never marked
as a worklets-core worklet, so the conversion VisionCamera performs for it has nothing to run. The
same screen's `useRunOnJS` (`:165`, `:190`) and `useSharedValue` (`:68-69`, imported from
`react-native-worklets-core` at `:15`) are affected in the same way.

### 2c. Native `.so` pairing

Both worklets runtimes are installed and both are needed (Reanimated 4 for styles, worklets-core for
camera frames). Their CMake targets do **not** collide, so both can ship in one
`lib/arm64-v8a/`:

- `react-native-worklets@0.10.1` builds `libworklets.so` — `add_library(worklets SHARED ...)` in
  `android/CMakeLists.txt`.
- `react-native-worklets-core@1.6.3` builds `librnworklets.so` — `project("rnworklets")` and
  `set(PACKAGE_NAME "rnworklets")` in its `android/CMakeLists.txt`.

The exact `.so` list of the shipped APK still has to be read from the artifact (§1), but a
same-soname overwrite is ruled out.

---

## 3. Native boot — read completely, nothing fatal

`client/mobile/android/app/src/main/java/com/faazio/customer/MainApplication.kt` (1-76):

- `loadReactNative(this)` at `:52` is the single SoLoader/feature-flag entry; the warning at
  `:45-49` (a second `ReactNativeFeatureFlags.override` aborts startup) is honoured — no override
  anywhere in the file.
- `createSellerOrderChannel()` at `:50` returns immediately for this flavor (`:57`), so the seller
  notification channel and its `raw/order_beep` sound are not touched.
- `IncomingCallModule.prepare(this)` at `:51` → `IncomingCallModule.kt:105-107` →
  `IncomingCallNotifications.kt:30-52`, a guarded `createNotificationChannel` (`?: return`, channel
  existence check) with `RingtoneManager.getDefaultUri` — it cannot throw.
- The `BuildConfig.FLAVOR` branches (`:27-29` package list, `:33-38` entry point) read the AGP
  generated constant; no flavor-name typo (`"deliveryPreview"` matches
  `build.gradle:219`).

`.../MainActivity.kt` (1-87): `installSplashScreen()` + `SplashHoldState.keepOnScreen` (`:21-22`)
with a 4 s failsafe (`:25-27`, `:85`), the orientation policy (`:48-57`), and
`getMainComponentName() = "main"` (`:63`). `SplashModule.kt:24-33` hops to the UI thread with a
looper fallback. Nothing here runs before the first frame that can abort the process.

**Residual risk (release only):** minification is on by default (`build.gradle:174`, `:327-329`) and
`android/app/proguard-rules.pro` keeps only `com.swmansion.reanimated.**` and
`com.facebook.react.turbomodule.**` (`:10-12`). No keep rule is committed for
`react-native-worklets-core` or `react-native-fast-tflite`, so if R8 strips a JNI-referenced class the
process dies in the first native call. This is the one way the crash could be native rather than JS.

---

## 4. JS boot sequence — the reachable crash

### The chain, line by line

1. `client/mobile/index.delivery.preview.js:18` — `installPreviewGateway()` runs before anything
   else. It installs the bridge, keeps the rider "signed in" and replaces the delivery methods on the
   `gateway` singleton (`src/features/delivery-partner/preview/previewGateway.ts:193-446`, instance
   mutation at `:441` — `gateway` is a plain class instance, `src/services/api/GatewayClient.ts:3480`,
   so the patching works).
2. `index.delivery.preview.js:21` — `DeliveryPartnerApp`, rendered inside a wrapper that passes
   `PreviewScenarioRail` as host children (`:33-35`).
3. `src/DeliveryPartnerApp.tsx:94-96` — the layer-2 splash until auth hydration settles. Auth is
   force-hydrated (`previewGateway.ts:145-161` sets `isAuthenticated`/`hydrated` and replaces
   `hydrate`), so the gate opens on the first effect pass.
4. `src/features/delivery-partner/DeliveryPartnerNavigator.tsx:51` — `initialRouteName="PhoneEntry"`.
5. `src/features/delivery-partner/screens/PhoneEntryScreen.tsx:69-73` — the resume effect fires,
   because `isFocused && hydrated && isAuthenticated` are all true.
6. `PhoneEntryScreen.tsx:50-67` — `gateway.getDeliveryPartnerMe()` (patched at
   `previewGateway.ts:212-215`) returns the fixture profile, whose status is `ACTIVE`
   (`data/delivery/kyc.ts:49-52` over `data/delivery/rider.ts:34-54`), so `:57` calls
   `enterCockpitAfterAuth`.
7. `src/delivery/face/faceGate.ts:47-56` — `resolveFaceGateMode()` asks
   `gateway.getDeliveryFaceStatus()`, and the preview answers `{ registered: false }`
   (`previewGateway.ts:378-381`), so the mode is `REGISTER`.
8. `faceGate.ts:31-41` — `openFaceGate` resets the stack onto `FaceGate`, which is
   `FaceGateScreen` (`DeliveryPartnerNavigator.tsx:77-81`).

**Net effect: `FaceGateScreen` mounts within a few hundred milliseconds of the first frame on every
cold start of the preview build.** It is not reachable "later" and cannot be skipped from the rail.

### What that screen does during render

- `src/delivery/face/FaceGateScreen.tsx:64` — `useFaceDetector(DETECTOR_OPTIONS)` runs
  unconditionally.
- `:165` and `:190` — `useRunOnJS(...)` from `react-native-worklets-core`.
- `:197-217` — `useFrameProcessor((frame) => { 'worklet'; ... })`, a `useMemo` in the render phase,
  i.e. the worklet conversion happens **before** the first commit. The `Camera` view itself is only
  mounted after the user taps Start (`:250-270`), but the processor is built regardless.

With the worklets-core plugin absent (§2b), this is the classic launch-time render throw, and the
repo already has that exact symptom on record for this flavor:
`docs/user-interaction-workflow/delivery/preview-build.md:34-36` — mounting the rail as a sibling put
`PickupOtpSheet → SlideUpSheet` outside every safe-area provider and "crashed the APK on launch
("No safe area value available")". The safe-area wiring is correct today (the rail is rendered inside
`SafeAreaProvider`/`OverlayHost` via `src/DeliveryPartnerApp.tsx:99-116`, and `SplashFallback` /
`SplashWordmarkReveal` read no insets), so `FaceGateScreen` is the remaining launch-time render throw.

### Top-level native access — checked, harmless

- `src/components/SplashFallback.tsx:18` reads `NativeModules.SplashModule` at module scope; the
  call site (`:128`) is optional-chained, so a missing module is a silently skipped handoff, not a
  crash.
- `src/features/call/incoming.ts:24-32` wraps `getMessaging()` in try/catch and tolerates an
  unconfigured Firebase.
- `src/services/deliveryHeartbeatTask.ts:22-34` only registers a headless task; nothing runs at boot.
- The preview fixtures (`data/delivery/previewController.ts:235` creates the first state at module
  load) are synchronous pure data and are type-checked by `npm run ts:check`, which the workflow runs
  before it builds (`.github/workflows/delivery-preview-apk.yml:104-107`).

### One observability caveat

`src/services/crashReporting.ts:31-40` replaces `ErrorUtils`'s global handler **without chaining to
the previous one** and only posts to the gateway sink (a no-op in the preview, `previewGateway.ts:436-438`).
Post-launch JS errors are therefore swallowed. A JS throw that *runs during render of the first tree*
still kills the process, which is why the launch crash remains visible; but no report of it leaves the
device — only logcat can.

---

## 5. Emulator / logcat — not possible in this environment

There is no shell here: no `adb`, no Android SDK, no AVD, and the project's own docs say the Gradle
build must not run on this machine (`docs/user-interaction-workflow/delivery/preview-build.md:70-72`,
`docs/RUNBOOKS/TROUBLESHOOTING.md`). The fatal stack has to be captured on the reporting phone or on
a CI runner.

### Confirmation

```bash
# 1. the fatal stack (this alone decides between JS and native)
adb logcat -d -b crash | tail -n 200

# 2. context for the same PID
adb logcat -d | grep -E "AndroidRuntime|ReactNativeJS|libc|DEBUG|SoLoader|worklet|Worklets|reanimated"
```

How to read the output:

| Symptom in logcat | Cause | Section |
|---|---|---|
| `ReactNativeJS` / component stack ending in `FaceGateScreen`, or anything about a worklet not being compiled | missing `react-native-worklets-core/plugin` | 2b, 4 |
| `couldn't find DSO to load`, `UnsatisfiedLinkError`, `dlopen failed` | native library missing for the device ABI, or R8 strip | 1, 2c, 3 |
| `ClassNotFoundException` / `NoClassDefFoundError` on a library class | R8 removed a JNI-referenced class | 3 |
| `java.lang.IllegalStateException: Maps SDK … requires an API key` | empty Maps key (only reachable on a map route) | 1 |

### Cheapest zero-build discriminator

Install the **live delivery** release APK on the same phone. It runs the same
`FaceGateScreen` (`DeliveryPartnerNavigator.tsx:77-81`) from the same entry graph. If it also closes
on launch, the fault is in the face-gate worklet setup, not in preview-only code; if it boots, the
preview entry (`index.delivery.preview.js:18-35`) is implicated instead.

---

## Recommended fix (not applied — this audit was read-only)

1. `client/mobile/babel.config.js` — add the worklets-core plugin **before** the Reanimated/worklets
   plugin, which must stay last:

   ```js
   plugins: [
     ...(isDev ? [] : ['transform-remove-console']),
     ['module-resolver', { /* unchanged */ }],
     ['react-native-worklets-core/plugin'],
     'react-native-worklets/plugin',
   ],
   ```

   (`'react-native-reanimated/plugin'` is a shim for exactly that last entry, so either spelling
   works; keeping one name in the file avoids the confusion that made this look correct.)

2. Rebuild the artifact: `gh workflow run delivery-preview-apk.yml`, then
   `gh run download <run-id> -n faazio-delivery-preview-release-apk`, and re-install.

3. If logcat instead shows a native/DSO failure, the next change is a keep rule in
   `android/app/proguard-rules.pro` for worklets-core and fast-tflite (plus reading the artifact's
   `lib/` listing to confirm the ABI).

## What could not be verified here

- The compiled `AndroidManifest.xml` inside the APK (no APK, no shell) — §1 answers the same
  questions from the manifest sources and the build scripts.
- The APK's `lib/arm64-v8a/` and `lib/armeabi-v7a/` contents (no APK) — §2c rules out a `.so`
  soname collision, but the actual listing is unread.
- Running the APK and capturing `AndroidRuntime` (no `adb`, no emulator) — §5 gives the commands and
  the decision table for whoever has the device.
