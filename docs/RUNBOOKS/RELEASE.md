# Release Runbook

> Build, sign, and ship the Faazio mobile app.

> **Prefer `docs/RUNBOOKS/CI_PIPELINE.md`** for the CI-based build/release flow (gh CLI + GitHub
> Actions). This runbook covers the manual/local steps and store upload as fallback.

## 🔑 Signing credentials

- Debug builds use the committed per-app debug keystore (automatic, one per product).
- **Each product has its own release keystore.** The CI workflow
  (`.github/workflows/release-apk.yml`) runs `scripts/restore-keystore.sh <app>`, which decodes the
  matching `KEYSTORE_BASE64_<APP>` secret and writes that product's properties file before
  `./gradlew assemble<App>Release`. A release build without that product's file fails fast.
  - customer → `keystore/keystore.properties` / `faazio-release.keystore` (alias `faazio`) — key reset 2026-11-10, Play Console upload-key reset effective 2026-11-12 08:43 UTC
  - delivery → `keystore/keystore-delivery.properties` / `faazio-delivery-release.keystore` (alias `faazio-delivery`)
  - seller → `keystore/keystore-seller.properties` / `faazio-seller-release.keystore` (alias `faazio-seller`)
- The keystore files live at `client/mobile/keystore/` (gitignored).
  **Back up the delivery, seller and customer keystores securely — losing one means you can never update that
  app on the store.** (The customer upload key was purged on 2026-11-06 and re-provisioned on 2026-11-10.)
- **Release signing must use the release keystore, not the debug keystore.** A debug-signed
  build (`CN=Android Debug`) differs from the release cert (`CN=Faazio…`); a user who installed
  one can no longer update — Android reports a signature conflict as
  **"App not installed as package appears to be invalid."** `android/app/build.gradle` assigns each
  product flavor its own release signing config and never falls back to the debug key. CI also runs
  `apksigner verify` and pins the signer certificate's SHA-256 **per app** (table below), so a
  debug-signed APK or a cross-app keystore mix (e.g. customer key on a delivery APK) fails the build.
- **Signature schemes:** release APKs are signed with **v2 (APK Signature Scheme) only** (plus v3),
  which is correct for `minSdkVersion 26` (Android 8.0+). v1 (JAR) signing is intentionally omitted
  by both AGP and `apksigner` when minSdk ≥ 24 and is not required for install on Android 7.0+.
- **minSdk is 26, not 24** — `android/build.gradle` pins `minSdkVersion = 26` because the rider face
  gate uses `react-native-vision-camera-face-detector`, whose manifest declares minSdk 26. Raising it
  was the alternative to `tools:overrideLibrary` (which installs on API 24–25 and can crash at
  runtime). Android 7.0/7.1 devices are therefore no longer supported.

### Register the release cert (Firebase + Google Play + Maps keys)

Each product has its own signing cert, so the fingerprints are **different per app**. They are
public (embedded in every signed APK) but must be whitelisted before a signed build can verify
phone OTP or render restricted Maps keys.

**Two lanes — register both.** With Play App Signing enabled, the APK users install from Play is
signed by **Google's Play App Signing key**, not the upload keystore:
- **Play-delivered / production** → the **Play App Signing** cert (Play Console → **Protected with
  Play** → **Play Store protection** → **Manage Play app signing** → **App signing key**). This is
  the cert that must be in Firebase and Maps for
  real users.
- **Sideloaded / CI release APK** (GitHub Releases, `assemble<App>Release`) → the **upload key**.
  The customer upload key was reset on 2026-11-10 (Play effective 2026-11-12); the `_CUSTOMER`
  secrets are set and customer release APKs/AABs build again.

> **All fingerprints live in one local file:** `docs/RUNBOOKS/SIGNING_FINGERPRINTS.md`.
> It is the single source of truth for every app's Play App Signing, upload, and debug SHA-1/SHA-256
> and for what is registered where. It is **gitignored** (see the repo-root `.gitignore`), so it
> exists only on a machine that has it — it is not in a fresh clone. Do not restate a digest in
> another document; point at that file. The one exception is the CI pin in
> `.github/workflows/release-apk.yml`, which inlines the delivery/seller upload-key SHA-256s because
> CI cannot read a gitignored file. The customer pin was set on 2026-11-14 with the reset upload key.

- **Firebase** (Project Settings → Your apps): add the **Play App Signing** SHA-1/SHA-256 for each
  listed app, the **upload-key** SHA-1/SHA-256 for sideloaded/CI release APKs (all three products),
  and each app's own
  **debug** SHA-1/SHA-256 for debug-APK testing. Without the right cert that build fails phone OTP
  with `auth/missing-client-identifier` / `auth/invalid-app-credential` (`INVALID_CERT_HASH 400` in
  logcat). Current state is tracked in `SIGNING_FINGERPRINTS.md` §5 and
  `docs/RUNBOOKS/FIREBASE_AUTH.md` §4. That file is gitignored — read it on a machine that has it.
- **Maps / Places API keys**: only the **customer** and **delivery** apps mount a native map
  (customer "Sell with us" pin picker, delivery route). Restrict each shared key to those packages
  **+ the Play App Signing SHA-1** (and the new upload-key SHA-1 once the customer key is
  re-provisioned, if sideloaded APKs must render maps).
  The **seller** app is a WebView shell with no `MapView`, so its package is **not** needed on the
  Maps/Places allowlist and its flavor strips the key (`tools:node="remove"` + an empty string
  override under `android/app/src/seller/`). The workflow passes one shared
  `GOOGLE_MAPS_API_KEY_ANDROID` / `GOOGLE_PLACES_API_KEY`; create per-app keys in Google Cloud and
  set per-app secrets if you want them independent. See TROUBLESHOOTING.md → "Location / maps".
- **CI pin:** `.github/workflows/release-apk.yml` compares the built APK's signer cert SHA-256
  against the matching value in `SIGNING_FINGERPRINTS.md` and fails on any mismatch. CI builds are
  signed with the **upload key**, so the pin stays the upload-key SHA-256 even after Play App
  Signing is enabled. Because that file is gitignored, the delivery/seller SHA-256s are inlined in
  the workflow — update **both** whenever a keystore is rotated (public digests, safe to commit).
  The customer pin is the reset upload-key SHA-256 (set in the workflow 2026-11-14).
- **Debug builds use a per-app debug cert, not the release cert.** Debug APKs
  (`android-debug.yml`, or a local `assemble<App>Debug`) are signed with that product's committed
  debug keystore (`android/app/debug.keystore` for customer, `debug-delivery.keystore`,
  `debug-seller.keystore`; all `CN=Android Debug`). Each flavor assigns its own debug signing
  config, so the three debug certs are distinct. See `SIGNING_FINGERPRINTS.md` §1 and §2–§4
  (gitignored, local copy only).
- **Google Play Console** (**Protected with Play → Play Store protection → Manage Play app
  signing**): the page shows the **App signing key** (Google-held; copy its SHA-1/SHA-256 into
  Firebase + Maps — if the app uses **quantum-ready hybrid signing**, register all three key
  fingerprints) and the **Upload key certificate** (yours; signs AABs and sideloaded release APKs).
  Confirm both against `SIGNING_FINGERPRINTS.md` (gitignored, local copy only).
- Drill a fingerprint with `keytool -list -v -keystore <file> -alias <alias>` (store password from
  the matching `keystore[-app].properties`).

> Never commit any `keystore*.properties` or `.keystore` file. All are gitignored.
> `android/` and `ios/` are committed source-of-truth shells; CI does **not** regenerate them.

### GitHub secrets (set once)

The per-product keystores + signing properties are stored as GitHub repository secrets
(`gh secret set <NAME>`); they are never committed. `<APP>` = `CUSTOMER` / `DELIVERY` / `SELLER`:

| Secret | Value |
|---|---|
| `KEYSTORE_BASE64_<APP>` | `openssl base64 -A -in client/mobile/keystore/<app store file>` (single line) |
| `KEYSTORE_PASS_<APP>` | value from that app's `keystore[-app].properties` |
| `KEY_ALIAS_<APP>` | value from that app's properties (`faazio` / `faazio-delivery` / `faazio-seller`) |
| `ALIAS_PASS_<APP>` | value from that app's properties |
| `STORE_FILE_<APP>` | (optional) keystore file name; defaults per app |
| `GATEWAY_URL` | deployed gateway origin, `https://…` (release refuses `http://`); defaults to `https://api.faazio.com` (Cloudflare edge) |
| `WEB_PORTAL_URL` | deployed web Partner Portal origin, `https://…` (required for `app=seller`; release refuses `http://`). Set as a repo variable/secret; defaults to `https://app.faazio.com` in both workflows. A seller build fails `configure.js` when it is empty |
| `USE_GATEWAY` | `true` to embed the live gateway (defaults to `true` in the workflow) |
| `CERT_PINS` | comma-separated base64 SHA-256 SPKI pins for the gateway host — derive with `scripts/cert-pins.sh` (see "Certificate-pin rotation") |
| `GOOGLE_MAPS_API_KEY_ANDROID` | restricted Maps SDK key; `configure.js` writes the manifest string resource (empty ⇒ blank shop-pin map) |
| `GOOGLE_PLACES_API_KEY` | restricted Places API (New) key for address autocomplete (empty ⇒ static suggestions) |
| `USE_FIREBASE_AUTH` | `true` (default) — phone OTP via the committed native Firebase config |
| `GOOGLE_SERVICES_DELIVERY_JSON` | the **partner** Android `google-services.json` (Firebase app registered for `com.faazio.deliverypartner`); required only for `app=delivery` builds |
| `GOOGLE_SERVICES_SELLER_JSON` | the **seller** Android `google-services.json` (Firebase app registered for `com.faazio.sellerpartner`); required for `app=seller` builds. |

Both workflows pass `GOOGLE_MAPS_API_KEY_ANDROID` and `GOOGLE_PLACES_API_KEY` to `configure.js`
after typecheck (debug accepts them as repository variables or secrets; release uses secrets), so a
CI-built partner APK can render the map. An empty key is still a supported degraded mode.

`configure.js` **fails the release** when `USE_GATEWAY=true` and `CERT_PINS` is missing, or when
`USE_FIREBASE_AUTH=false`, or when `android/app/google-services.json` /
`ios/Faazio/GoogleService-Info.plist` is absent — a release must never embed a mock-login or
unpinned build. The Firebase files are **public client config** (not secrets) and are committed so
CI can build; see `docs/RUNBOOKS/FIREBASE_AUTH.md`.

### Back up the keystores

Three keystores sign three apps; losing one blocks updates for that app. Keep a **local
(gitignored) copy** and an **encrypted offsite copy**.

Local copy (lives beside the live keys; `/keystore/` is gitignored, so it is never committed):

```bash
cd client/mobile/keystore
mkdir -p backup && chmod 700 backup
cp faazio-*-release.keystore keystore*.properties backup/
chmod 600 backup/*
```

Encrypted offsite archive — store the passphrase in a password manager/vault, then copy the `.enc`
file to an external drive or cloud vault (never commit key material or a plaintext archive):

```bash
cd client/mobile
tar -czf - keystore \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -out ~/faazio-keystores-$(date +%F).tar.gz.enc
# restore:
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in ~/faazio-keystores-<date>.tar.gz.enc | tar -xzf -
```

Restore on a new machine: extract, `cp` the files into `client/mobile/keystore/`, `chmod 600` them,
and re-set the GitHub secrets from `keystore[-app].properties` (`scripts/restore-keystore.sh <app>`
reconstructs them in CI). A local copy alone is **not** a backup: Play can reset an *upload* key only
while Google holds the app-signing key, and a sideloaded app can never be updated after its signing
key is lost.

### Certificate-pin rotation

Behind Cloudflare the app pins the TLS certificate chain served at `api.faazio.com` (Universal SSL —
issued by Cloudflare's CA, auto-rotated) — **not** Render's origin cert. Android allows a connection
when **any** certificate in the presented chain matches a pin, so ship **both the leaf and its
issuing intermediate CA**. That way a routine leaf rotation (Cloudflare reissues roughly every 90
days) does not require an app update; only a full CA change does.

```bash
cd client/mobile
scripts/cert-pins.sh          # prints "<leaf-pin>,<intermediate-pin>" (subject -> pin on stderr)
```

Put that comma-separated value in every Android env file (`client/mobile/.env.android.customer`,
`.env.android.delivery`, `.env.android.seller`) and `client/mobile/.env.ios`. For CI, the Android
release workflow reads the `CERT_PINS` GitHub secret (`gh secret set CERT_PINS`); the iOS Codemagic
workflow reads it from the `ios app` environment variable group.

Rotation playbook:
1. Re-run `scripts/cert-pins.sh` after any chain change and update all four env files, the
   `CERT_PINS` GitHub secret, and the Codemagic `ios app` group.
2. Ship a release with the fresh pins; during an overlap window keep the previous pins too so an
   in-flight app never fails closed.
3. Never pin the root (servers may omit it from the served chain).

If the served chain changes before a pinned release is updated, clients fail closed (intended) — the
network-security-config is what blocks a MITM even with a valid CA. This is a real operational
hazard: an edge rotation on 2026-10-29 left the shipped v1.0.5 leaf pin stale — re-derive and
rebuild whenever the edge cert changes.

## 🚀 Release a new APK (GitHub Actions + gh CLI)

Release builds are **not** run on a local machine — they build and publish in GitHub Actions,
triggered with the `gh` CLI.

```bash
cd client/mobile
# 1) Bump the version for the app you are releasing: edit that app's entry in
#    app-versions.json (the per-app source of truth), OR pass -f version=<semver>.
#    Either way the workflow derives versionCode from that semver for THAT app only
#    (e.g. 1.0.4 -> 10004), so a customer release never moves the delivery or seller
#    version. The other two apps are untouched.

# 2) Trigger the CI build + release (app=customer|delivery|seller).
#    Default is APK-only; add -f include-aab=true to also build + attach the
#    Play-bound AAB.
gh workflow run release-apk.yml -f app=customer -f version=1.0.2 -f tag=v1.0.2
# with Play AAB:
gh workflow run release-apk.yml -f app=customer -f version=1.0.2 -f tag=v1.0.2 -f include-aab=true

# 3) Watch it finish
gh run watch

# 4) The signed APK is attached to the GitHub Release v1.0.2
#    (gh release upload --clobber replaces any previous APK on that tag).
```

Versions are **per app** in `client/mobile/app-versions.json`:

```json
{ "customer": { "version": "1.0.6", "versionCode": 10006 },
  "delivery": { "version": "1.0.0", "versionCode": 1 },
  "seller":   { "version": "1.0.6", "versionCode": 10006 } }
```

`android/app/build.gradle` reads it per flavor and `scripts/configure.js` embeds the same value as
`APP_VERSION`. A new listing starts at `1.0.0` / versionCode `1`.

The workflow: checkout → setup Node 24 + JDK 21 → `gradle/actions/setup-gradle` (caches
`~/.gradle` + build cache) → **CI Gradle tuning** (overrides laptop memory caps via
`~/.gradle/gradle.properties`) → `npm ci` → set version (writes the build app's entry in
`app-versions.json`; Gradle derives `versionName` + `versionCode` from it) → `restore-keystore.sh <app>` →
`npm run ts:check` + `npm run check:boundaries` →
`npm run configure` (release cert pins + JS config) → `./gradlew assemble<App>Release` with
**ABI + R8 minify flags** (see below), plus `bundle<App>Release` when `-f include-aab=true` →
upload APK artifact (+ AAB artifact when `include-aab`) → upload **R8 `mapping.txt` (private
artifact)** → `gh release create` + `gh release upload --clobber` (the AAB is attached to the
release only when `include-aab=true`).

The built APK is also saved as a versioned Actions artifact for direct download:
`faazio-<app>-<version|-release>-apk` (and `faazio-<app>-<version|-release>-aab` when
`include-aab=true`), e.g. `faazio-customer-1.0.4-apk`, or `...-release-apk` when `-f version`
is left empty.

### Build flags (faster + smaller + obfuscated)

- **arm64-only by default** — `REACT_NATIVE_ARCHS=arm64-v8a` (env in the workflow) is passed as
  `-PreactNativeArchitectures`. 64-bit devices only; roughly halves native (C++) compile work
  and the `.so` payload vs the old 4-ABI universal build. Dispatch with `-f include-32bit=true`
  to also compile `armeabi-v7a` (universal APK for 32-bit sideload devices; those must still run
  Android 8.0+ / minSdk 26).
- **AAB on demand** — the Play-bound `.aab` is built and attached only when the release is
  dispatched with `-f include-aab=true`; the default dispatch is APK-only.
- **R8 minify + resource shrink ON** — passed as `-Pandroid.enableMinifyInReleaseBuilds=true`
  and `-Pandroid.enableShrinkResourcesInReleaseBuilds=true`. These read the committed
  `android/app/build.gradle`'s `findProperty`. Smaller dex + obfuscation (raises the reverse-engineering bar for
  prescriptions/payments logic per the security mandate).

### R8 mapping file (crash retracing)

Minified builds produce `android/app/build/outputs/mapping/<flavor>Release/mapping.txt` (e.g.
`mapping/customerRelease/mapping.txt`). It is uploaded as a **private Actions artifact**
(`faazio-<app>-mapping-<run_id>`) — never attach it to the public
GitHub Release (that would defeat obfuscation). To retrace a release stack trace, see
`docs/RUNBOOKS/TROUBLESHOOTING.md` → "Retracing a minified crash".

### Mandatory smoke test (R8 gate)

R8 keep-rule gaps only surface at runtime. Before trusting a minified release, install it on a
device and walk the core flows: **Home → Cart → Checkout → Pharma**. See
`docs/RUNBOOKS/TROUBLESHOOTING.md` → "Minified (R8) release install" for how to install.

### Install the release APK on a device

```bash
cd /tmp/opencode
gh release download v1.0.2 --repo FaizalBasha-123/faazio-workspace --pattern "app-*-release.apk" --clobber
adb install -r app-customer-release.apk   # flavor-named: app-delivery-release.apk / app-seller-release.apk
```

> The release APK is a **static release build** — it does **not** hot-reload. For instant preview
> on code changes, use `npm run start` + a debug APK. See `docs/RUNBOOKS/CI_PIPELINE.md` for
> the dev-vs-CI decision table. If a debug-signed Faazio is already installed, uninstall it first
> (`adb uninstall com.faazio.customer`).

### Debug build (CI-only)

**Never build locally** (`npm run android` / `react-native run-android` / `./gradlew`) — the host's
`systemd-oomd` kills Gradle under memory pressure. Build on GitHub's runners instead:

```bash
gh workflow run android-debug.yml -f app=customer   # or -f app=delivery
gh run watch
gh run download <run-id> -n faazio-customer-debug-apk   # -> app-customer-debug.apk
adb install -r app-customer-debug.apk
adb reverse tcp:8081 tcp:8081                   # then `npm run start` locally for Metro
```

`app=delivery` builds the standalone partner app (`com.faazio.deliverypartner`); it requires the
`GOOGLE_SERVICES_DELIVERY_JSON` secret. See `docs/RUNBOOKS/CI_PIPELINE.md` → "Trigger a debug build".

### No local release build (CI-only)

There is **no supported local release build** — `./gradlew assembleRelease` is forbidden on this
machine (systemd-oomd OOM-kills Gradle). Use `gh workflow run "Release APK"` (see
`docs/RUNBOOKS/CI_PIPELINE.md`). The CI workflow runs the equivalent of:

```bash
npm run configure                       # release env: BUILD_VARIANT=prod, GATEWAY_URL, USE_GATEWAY,
                                        # CERT_PINS, USE_FIREBASE_AUTH, GOOGLE_MAPS_API_KEY_ANDROID,
                                        # GOOGLE_PLACES_API_KEY
bash scripts/restore-keystore.sh customer
cd android && ./gradlew assembleCustomerRelease --no-daemon \
  -PreactNativeArchitectures=arm64-v8a \
  -Pandroid.enableMinifyInReleaseBuilds=true \
  -Pandroid.enableShrinkResourcesInReleaseBuilds=true
```

The Android project has three product flavors: `customer` (`com.faazio.customer`), `delivery`
(`com.faazio.deliverypartner`, label "Faazio Delivery Partner") and `seller`
(`com.faazio.sellerpartner`, label "Faazio Seller Partner"). Always name the flavor in the task —
`assembleDebug` would try all three and each partner flavor needs its own Firebase config. (iOS has
no such split: iOS ships only the customer app.)

All three flavors share **one committed native shell and one dependency set** (`android/` + `ios/`;
deps declared once in `package.json`), so a native library such as `react-native-maps` is compiled into
every APK even if one product never uses it. Never delete a shared dependency to slim a single app —
scope the exclusion in that flavor's manifest/resources instead (the seller flavor strips the Maps key
this way). CI builds each flavor separately; do not build two in one Gradle task.

Prescription **gallery import** uses `react-native-image-picker` (autolinked; system photo picker —
no Android media permission). It is a native module, so a JS-only update is not enough: a **CI native
rebuild is required** on both platforms, and iOS carries `NSPhotoLibraryUsageDescription` in
`ios/Faazio/Info.plist` (the `pod install` step in
`codemagic.yaml` picks up the autolinked pod).

To verify a **downloaded** APK is signed with the release cert (not the debug cert):
```bash
apksigner verify --verbose --print-certs app-customer-release.apk
# EXPECT a "certificate DN: CN=Faazio, ..." line (release cert, NOT "CN=Android Debug")
# EXPECT a "certificate SHA-256 digest:" line to equal that app's digest in the table above.
#        The line prefix depends on the build-tools version: "Signer #1 certificate SHA-256
#        digest:" on older releases, "V2 Signer: certificate SHA-256 digest:" on 37+.
#        (apksigner prints it as lowercase hex without colons).
```
`keytool -printcert -jarfile` cannot verify these APKs: they are v2/v3-signed with no v1/JAR
signature, so use `apksigner`.
## 🌐 Google Play (manual)

1. Build the release `.aab` — dispatch the workflow with `-f include-aab=true` (it runs
   `bundleCustomerRelease` with the release keystore; the default APK-only release does **not**
   produce one). Download the `.aab` from the GitHub Release or the `faazio-<app>-<version>-aab`
   Actions artifact.
2. Sign in to [Play Console](https://play.google.com/console/), open the Faazio app
   (package `com.faazio.customer`).
3. **Testing** → create a release, upload the `.aab`.
4. Fill metadata, Content Rating, and Data Safety (note CAMERA + location + media permissions and
   Keychain/Keystore token storage).
   - **Store graphics:** upload `client/mobile/store-assets/google-play/<app>/icon-512.png`
     (512×512 RGBA PNG, ≤ 1024 KB) and `feature-graphic-1024x500.png`. These are generated by
     `python3 scripts/generate-store-assets.py`; they are not the launcher icons.
   - **Target audience:** 18+ only, minors restricted.
   - **Delete account URL:** `https://faazio.com/privacy` (prominent `#delete-account` steps);
     in-app: Account → Privacy and security → Delete account.
   - **Delete data without deleting account:** Yes (Request data deletion).
   - **Advertising ID:** No (no ad SDK / `AD_ID` permission).
   - **Financial:** mobile payments/digital wallets + rewards/points. **Health:** medication and
     treatment management + healthcare services.
   - Full answer sheet: `client/mobile/docs/PLAYSTORE_RELEASE_CUSTOMER.md` Step 3c.
5. **Rollout** to begin review.

> See `client/mobile/docs/PLAYSTORE_RELEASE_CUSTOMER.md` for store-console specifics (customer
> listing). Delivery listing: `client/mobile/docs/PLAYSTORE_RELEASE_DELIVERY.md`. Seller listing:
> `client/mobile/docs/PLAYSTORE_RELEASE_SELLER.md`. Test accounts / review sign-in:
> `client/mobile/docs/TEST_ACCOUNTS.md`.

## 🍎 App Store (iOS)

### Codemagic release (preferred)

Build the signed `.ipa` and upload it to App Store Connect (TestFlight) on Codemagic — no local Mac
needed. The pipeline is the committed [`codemagic.yaml`](../../codemagic.yaml) workflow **iOS
Customer Release**, and it is started **manually** from the Codemagic UI; it builds the pushed
`main` branch on GitHub, not the local working tree.

1. Push the commits you want released to `main` (`git push origin main`) — unpushed local commits
   are not built.
2. Codemagic → **Start new build** → branch `main` → workflow **iOS Customer Release**.
3. Optionally enter `version` (blank uses the customer entry in `app-versions.json`). To re-release the current marketing
   version, leave it blank; the UTC-timestamp build number still increments.
4. Start the build. It signs, exports, verifies, and uploads automatically; the IPA is also kept as
   a Codemagic artifact.

> **iOS / App Store is customer-only.** Only the Faazio SuperApp (`com.faazio.customer`) is built and
> released to the App Store. The Delivery Partner and Seller Partner apps ship on **Google Play
> (Android) only** — they have no iOS target and **no planned iOS build or App Store release**.

[`codemagic.yaml`](../../codemagic.yaml) runs on a Codemagic macOS M2 machine (Xcode 27):
`npm ci` → `ts:check`/`check:boundaries`/`check:ui` → version rewrite →
`npm run configure` (release) → `pod install` → `xcodebuild -resolvePackageDependencies` → the
combined signing/archive/export step: `scripts/restore-ios-signing.sh customer` (imports the shared
distribution cert into a temporary keychain, installs the App Store profile) +
`xcode-project use-profiles --project ios/Faazio.xcodeproj` (applies the profile to the app target
and writes `~/export_options.plist`) → `xcodebuild archive` → `xcodebuild -exportArchive` with that
generated plist → `codesign` verify (Apple Distribution) → App Store Connect upload. Restore,
archive and export share one step because Codemagic gives each script step a fresh shell/session, so
keychain state does not survive between steps. Credentials are in the Codemagic environment variable
group `ios app` (see `docs/RUNBOOKS/CI_PIPELINE.md` → "iOS / App Store") — the same Apple
certificate/profile/API key used by the old GitHub Actions run, copied over, not re-created. The GitHub
`ios-release.yml` workflow is disabled; re-enable it only as a rollback (see
`docs/RUNBOOKS/IOS_RELEASE_WITHOUT_MACOS.md`).

An App Store SDK warning (e.g. ITMS-90725: built with an older SDK; iOS 27 SDK required from
April 2027) is avoided by the pinned `xcode: 27` and, if Apple raises the minimum again, by raising
`environment.xcode` in `codemagic.yaml` and rebuilding — no app-code, project or signing change.

The version input (or the customer entry in `app-versions.json`) sets `MARKETING_VERSION`; `CURRENT_PROJECT_VERSION` is a UTC
timestamp (`YYYYMMDDHHmm`) generated on every run. `Info.plist` reads
`$(MARKETING_VERSION)`/`$(CURRENT_PROJECT_VERSION)`, so both flow into the submitted bundle. The
timestamp guarantees each upload — including a rebuild of the same marketing version — is strictly
higher than the previous build, which App Store Connect requires.

Only the **Faazio** customer app is an App Store listing. It is built from the `Release`
configuration of the shared target:

| Product | App Store release? | Configuration | Bundle id | Firebase plist |
|---|---|---|---|---|
| Faazio (customer) | **Yes** | `Release` | `com.faazio.customer` | `GoogleService-Info.plist` (committed) |

The customer `Firebase URL scheme` build phase runs `ios/scripts/firebase-url-scheme.sh`, which reads
`GOOGLE_APP_ID` from the bundled Firebase plist and injects the matching Firebase Phone Auth callback
scheme (`app-<GOOGLE_APP_ID with : → ->`) into the built `Info.plist`. This is what keeps
`verifyPhoneNumber()` from `fatalError`-ing (SIGTRAP) on iOS.

APNs entitlements are split by configuration: the `*Release` configs sign with
`ios/Faazio/Faazio.entitlements` (`aps-environment = production`) and the `*Debug` configs with
`ios/Faazio/Faazio-Debug.entitlements` (`development`). The **customer** App Store provisioning
profile must therefore carry the Push Notifications capability, or `xcodebuild archive`/export fails
with an entitlements/profile mismatch. The workflow does not validate this — check it when rotating
the profile.

### Manual fallback (macOS + Xcode)

Requires macOS + Xcode; run `cd client/mobile && npm install && cd ios && pod install` first. Archive
the **customer** app (`Release` config, `index.js`) — it is the only App Store release.

```bash
cd client/mobile
npm run ios                                    # debug build + Metro in simulator
# release: open ios/Faazio.xcworkspace, Product → Scheme → Edit Scheme → <App>-Release, then Archive
```

Upload via Xcode Organizer / Transporter; then fill App Store Connect metadata. For the App Store
Connect app icon use `client/mobile/store-assets/app-store/customer/AppIcon-1024.png` (1024×1024,
opaque, no alpha). Regenerate with `python3 scripts/generate-store-assets.py`.
The iOS plist (`ios/Faazio/Info.plist`) declares only the usage strings the customer app triggers —
camera plus foreground location; no unused/generic permission strings.

## 🌍 Web (Partner Portal) — Cloudflare Workers

The portal (`client/web/platform`) deploys to **Cloudflare Workers** via `@opennextjs/cloudflare`:
the worker `faazio-portal` in `wrangler.jsonc` serves `.open-next/worker.js` + `.open-next/assets`.
GitHub Actions (`.github/workflows/deploy-portal.yml`) ships **only the build that passed `Verify` on
`main`**: the workflow is triggered by `Verify` completing (`workflow_run`, conclusion `success`) and
skips unless that commit touched `client/web/platform/**`. GitHub Actions does the build
(`npm run build:worker` = `opennextjs-cloudflare build`; `npm run deploy` =
`npm run build:worker && npm run deploy:worker`), and `npm run deploy:worker`
(`opennextjs-cloudflare deploy -- --keep-vars`) uploads that build output to the Worker — Cloudflare
never builds, so its Workers Builds quota is never used. CI runs Node 22 (`engines.node`), and
`public/robots.txt` + `metadata.robots` keep the console unindexed. Security headers come from
`next.config.ts` `headers()` + `public/_headers` (with immutable `/_next/static/*` caching). See
`docs/architecture/web-portal.md` → "Deployment (Cloudflare Workers)".

Only `NEXT_PUBLIC_GATEWAY_URL` (and optionally `NEXT_PUBLIC_MEDIA_CDN_BASE`) is
required — portal auth is the only auth mode. The gateway needs
`PORTAL_JWT_SECRET`, `PORTAL_PEPPER`, migrations `0032` + `0033` + `0034` + `0038` applied, and at
least one superadmin provisioned. Full provisioning/rotation/rollback steps:
`docs/RUNBOOKS/PORTAL_AUTH.md`.

`NEXT_PUBLIC_*` is inlined at build time: **changing a GitHub Actions variable requires a new
build/deploy** (the live Worker keeps the previous values until the workflow runs).
`NEXT_PUBLIC_GATEWAY_URL` must be a bare `http(s)` origin
(e.g. `https://api.faazio.com`), with no path such as `/api` or `/v1`, credentials, query or fragment;
the portal appends gateway routes itself and the env guard blocks malformed origins. Keep
`NEXT_PUBLIC_MEDIA_CDN_BASE=https://img.faazio.com`; the
retired `img.faazio.in` is temporarily normalized at runtime, but the env guard warns so production
builds converge on the live host. `npm run build` runs `scripts/check-env.mjs --strict` and fails the
build when `NEXT_PUBLIC_GATEWAY_URL` is missing, so a deployment can never ship with every portal auth
route returning `503 not_configured`.

### Portal env vars — GitHub Actions + Cloudflare Worker

Set these on the **portal** only (the landing-page project needs none of them). Values are never
committed. GitHub Actions secrets: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` (Cloudflare API
token with **Edit Cloudflare Workers**). Build-time `NEXT_PUBLIC_*` values are GitHub Actions
repository variables (`gh variable set <NAME> --body "<value>"`), consumed by the deploy workflow.
Runtime keys are Cloudflare Worker secrets (`cd client/web/platform && npx wrangler secret put <NAME>`
in the `faazio-portal` worker); `--keep-vars` preserves dashboard variables on deploy.

**Build-time GitHub Actions variables** (inlined by `next build`; redeploy after a change):

| Key | Value | Required |
| --- | --- | --- |
| `NEXT_PUBLIC_GATEWAY_URL` | bare gateway origin, e.g. `https://api.faazio.com` (no path/query/fragment/credentials); workflow falls back to this value when the variable is unset | yes (build-time; redeploy after a change) |
| `NEXT_PUBLIC_MEDIA_CDN_BASE` | `https://img.faazio.com` | optional |
| `NEXT_PUBLIC_INDIA_PMTILES_URL` | `https://img.faazio.com/maps/basemap/india-<YYYYMMDD>.pmtiles` — plain `https`, **no** `pmtiles://` prefix (the component adds it); the `faazio-public` bucket CORS must allow the portal origin (`https://app.faazio.com`) with `GET`/`HEAD` + `Range` | optional (build-time; unset ⇒ navy grid fallback) |
| `NEXT_PUBLIC_INDIA_BOUNDARY_GEOJSON_URL` | optional India national/state boundary GeoJSON overlay URL | optional |
| `NEXT_PUBLIC_TERMS_URL` / `NEXT_PUBLIC_PRIVACY_URL` | landing-page legal pages (empty ⇒ `https://faazio.com/terms` / `/privacy`) | optional |
| `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_APP_ID`, `NEXT_PUBLIC_FIREBASE_VAPID_KEY`, `NEXT_PUBLIC_FIREBASE_RECAPTCHA_SITE_KEY` | Firebase Web project values for seller phone-OTP + browser push (full notes in `client/web/platform/.env.example`; reCAPTCHA key is optional Enterprise-only) | required for phone-OTP/push |

**Cloudflare Worker runtime values** (read at request time; set with `npx wrangler secret put <NAME>`
or as Worker variables in the dashboard):

| Key | Value | Required |
| --- | --- | --- |
| `SMTP_HOST` | `smtp.gmail.com` (or the transactional provider's host) | for invite email |
| `SMTP_PORT` | `587` (STARTTLS) or `465` with `SMTP_SECURE=true` | for invite email |
| `SMTP_SECURE` | `false` for 587, `true` for 465 | for invite email |
| `SMTP_USERNAME` | SMTP login (alias: `SMTP_USER`) | for invite email |
| `SMTP_PASSWORD` | SMTP app password (alias: `SMTP_PASS`) | for invite email |
| `SMTP_SENDER` | full From header, e.g. `AARVETHU <hicoretechofficial@gmail.com>` (alias: `SMTP_FROM`) | for invite email |
| `SMTP_REPLY_TO` | reply-to mailbox | optional |
| `OTP_EMAIL_SECRET` | 64-char shared secret; **identical** to the gateway's `PORTAL_INVITE_EMAIL_SECRET` (alias: `PORTAL_EMAIL_SECRET`) | for invite email |
| `PORTAL_PUBLIC_URL` | `https://app.faazio.com` (invite links must match this host) | for invite email |
| `OTP_STORE_DSN` | Neon Postgres DSN for the email-OTP store — reserved, no route reads it yet | not yet |

**Rollback:** every key here is additive and read at request time. Unset `SMTP_*`,
`OTP_EMAIL_SECRET` or `PORTAL_PUBLIC_URL` (delete the Worker secret/var) and roll the Worker — the
invite endpoint answers `503 disabled` / `503 smtp_unconfigured` and the admin drawer falls back to
the copyable invite link; nothing is lost. Reverting the code side is symmetric: `SMTP_USER` /
`SMTP_PASS` / `SMTP_FROM` / `PORTAL_EMAIL_SECRET` still resolve, so an old deployment keeps sending
after a key rename.

A Gmail sender is fine for a pilot but lands in spam easily: prefer a domain with SPF + DKIM + DMARC.
All of these are read at **request time** except `NEXT_PUBLIC_*`, so an SMTP change needs only a
Worker secret update, not a code rebuild.

### Razorpay Route removed — manual payouts (`0077`)

Razorpay Route (seller splits) is **removed**: `internal/platform/razorpayroute` + `internal/settlement`
are gone, and **`RAZORPAY_ROUTE_KEY_ID` / `RAZORPAY_ROUTE_KEY_SECRET` / `RAZORPAY_ROUTE_WEBHOOK_SECRET`
are no longer required or read** — do not set them. There are no linked accounts, no held transfers,
no Route webhook (`/webhooks/razorpay/route` is gone) and no hold releaser. Migration `0077` (manual
payouts + delivery COD payment gate) must be applied. Seller and rider payouts are manual ledgers
(mark-paid, no Razorpay transfer); the private KYC bucket is still `R2_PRIVATE_BUCKET`; KYC images
are never public.

### Razorpay customer payments (UPI + COD)

**Status: not yet configured — rail disabled (`503 payments_disabled`).** The Razorpay merchant
registration/key setup is **pending** (near-term task). Until the keys are set, the gateway deploys
and runs with the customer rail off: `POST /razorpay/customer/orders` and
`POST /webhooks/razorpay/payments` return `503 payments_disabled`, and no synthetic paid order is ever
fabricated. UPI checkout fails at the order step while disabled; COD and manual payouts are unaffected.

Migration `0066` (customer Razorpay link columns) must be applied. When enabling, set the base
`RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET` in Render and roll the gateway.
No merchant VPA env is used — reconciliation is by `razorpay_order_id` and the raw UPI intent `pa` is the
client-side default. Register the customer webhook in the Razorpay dashboard at
`https://api.faazio.com/webhooks/razorpay/payments` for `payment.captured`,
`payment.authorized` and `payment.failed`; routing back into the app also relies on the
`faazio://payment/callback` URL scheme (registered on Android + iOS).

## 🛒 Web (Landing page) — Vercel

The marketing landing page (`client/web/landingpage`) deploys **zero-config** on Vercel: import the
repo, set **Root Directory** to `client/web/landingpage`, and Vercel runs `bun run build` (TanStack
Start + Nitro). `vercel.json` only ships security/caching headers. See
`client/web/landingpage/README.md` for the project contract.

Because builds are immutable on Vercel, **a merged commit does not go live until the production
deployment runs.** If `https://faazio.com` serves a stale page (e.g. the Play data-safety
`https://faazio.com/privacy#delete-account` anchor not resolving), trigger a redeploy of the same
commit:

- **Vercel dashboard:** open the landingpage project → **Deployments** → latest **Production**
  deployment → **⋮ → Redeploy**.
- **Vercel CLI** (authenticated): from `client/web/landingpage`, `vercel --prod`.
- **No-op commit + push** falls back to an automatic production build when a deploy hook is wired.

Verify afterwards: `https://faazio.com/privacy#delete-account` renders "Delete your account".

## 🚀 Server (Gateway) — Render + database migrations

The gateway deploys to **Render** (repo-root `render.yaml` Blueprint → `server/gateway/Dockerfile`,
`/health`). **Render never applies migrations** — the runtime image is distroless with only the
binary, and the gateway only logs `hint=apply migration NN` for a missing schema. Migrations land
exclusively from a dev terminal:

```bash
# from the repo root — reads DATABASE_URL from server/gateway/.env (pgx, no psql/Docker):
server/supabase/apply-migration.sh server/supabase/migrations/0050_district_rls.sql   # each pending file
# or everything newer than the last applied:
server/supabase/apply-migration.sh --from 0050
```

Run **each pending** migration (numeric order) → then roll the Render deploy. Release order is
**DB first, gateway second**. Full command set + fresh-DB/seed flow:
`docs/RUNBOOKS/DATABASE_MIGRATIONS.md`.

## ✅ Release checklist

- [ ] `npm run ts:check` and `npm run check:boundaries` pass (both are CI steps).
- [ ] `versionCode` > this app's previous release (derived from `-f version` / `version-code`, or the committed `app-versions.json` entry).
- [ ] **Play App Signing** SHA-1/SHA-256 registered in Firebase for each Play-listed app (customer production), plus the **upload-key** SHA-1/SHA-256 if sideloaded CI APKs must pass phone OTP; each app's **debug** cert registered for debug testing. Maps/Places keys restricted to the Play App Signing SHA-1 (+ upload-key SHA-1) for **customer + delivery** only (seller mounts no map — see "Register the release cert").
- [ ] `CERT_PINS` set and Firebase native config committed when `USE_GATEWAY=true` (release configure fails without them).
- [ ] Per-app GitHub secrets set: `KEYSTORE_BASE64_<APP>`, `KEYSTORE_PASS_<APP>`, `KEY_ALIAS_<APP>`, `ALIAS_PASS_<APP>` for each product being released (all three keystores backed up; customer key reset 2026-11-10).
- [ ] Release APK signed with that app's **release cert** (CI pins its SHA-256: delivery `E1:B6…5E:ED`, seller `B7:DA…B7:A6`; customer pin removed pending upload-key reset), not the debug cert.
- [ ] `gh workflow run release-apk.yml` succeeded and the signed APK is on the GitHub Release.
- [ ] Portal (if deploying): `0032` + `0033` applied, `PORTAL_JWT_SECRET`/`PORTAL_PEPPER` set, a superadmin hash provisioned (`PORTAL_AUTH.md`).
- [ ] **Server/Render:** all `server/supabase/migrations/` files up to the latest are applied from a dev terminal (`DATABASE_MIGRATIONS.md` — Render never auto-applies); then the gateway deploy rolled.
- [ ] SDUI drift (optional but recommended): `node server/supabase/diagnostics/generate-sdui-references.mjs` regenerates `verify-sdui-references.sql`; run it in the Supabase SQL Editor — expect **no rows** (a referenced `storeId`/`productId` with no `directory.vendors`/`catalog.products` row renders its SDUI section empty).
- [ ] Push delivery: `FCM_PROJECT_ID` + `FCM_SERVICE_ACCOUNT_JSON` (server-side Firebase service-account key — a Render secret env var) set for the gateway's embedded FCM sender. See `FIREBASE_AUTH.md`.
- [ ] Delivery calling (if shipping): `0104` applied; `HMS_APP_ACCESS_KEY`/`HMS_APP_SECRET` + a room source (`HMS_TEMPLATE_ID` for per-call rooms, optional `HMS_MANAGEMENT_TOKEN` override, or dev `HMS_ROOM_ID`; optional `HMS_ENDPOINT`/`HMS_ROLE`) and/or `DELIVERY_CALL_VIRTUAL_NUMBER` set. `render.yaml` declares all of them (secrets `sync:false`). Without them the API returns `503 calling_unavailable` (never a fake room/number). The delivery APK must be built in CI because of the new native deps/permissions. See `docs/user-interaction-workflow/delivery/calling/index.md`.
- [ ] Manual payouts: `0077` applied; no Razorpay Route keys/webhook required (Route + `internal/settlement` removed — seller/rider payouts are manual mark-paid ledgers); `R2_PRIVATE_BUCKET` set.
- [ ] Customer payments: `0066` applied. **Pending today** (Razorpay merchant keys not set): the rail stays `503 payments_disabled`, which is the intended state for now — when the keys are ready, set `RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET`/`RAZORPAY_WEBHOOK_SECRET`, register `/webhooks/razorpay/payments` (`payment.captured/authorized/failed`) and roll the gateway.
- [ ] Release signed and smoke-tested on a device (R8 gate: Home → Cart → Checkout → Pharma).
- [ ] Store metadata / data-safety updated (see Google Play §4 answer sheet; delete-account URL + in-app flow verified).
- [ ] Delivery Data Safety applied: complete per-data-type answers recorded in `client/mobile/docs/PLAYSTORE_RELEASE_DELIVERY.md` §3b (§5 master summary).
- [ ] **Test accounts active and documented:** every listing's Play Console sign-in test account is live and matches `client/mobile/docs/TEST_ACCOUNTS.md` (customer `+91 9000000001` / `123456`; delivery `+91 9876543210` / `123456` — never the same number; seller email/password). Firebase test numbers are registered and the delivery test rider is **ACTIVE** (lands on the Dashboard), before submitting any build for review.

## 🍎 iOS Release Checklist (customer only)

- [ ] `APPSTORE_CERTIFICATE_BASE64`, `APPSTORE_CERTIFICATE_PASSWORD`, `APPSTORE_TEAM_ID` set in the Codemagic group `ios app`.
- [ ] `APPSTORE_PROVISIONING_PROFILE_CUSTOMER` set as the base64 App Store `.mobileprovision` (must include the Push Notifications capability).
- [ ] `APPSTORE_API_PRIVATE_KEY` (full `.p8` contents), `APPSTORE_ISSUER_ID`, `APPSTORE_API_KEY_ID` set (App Store Connect API key; needs App Manager role).
- [ ] `CERT_PINS` set in the Codemagic group `ios app` (derived via `scripts/cert-pins.sh`); `REQUIRE_CERT_PINS=1` fails the build if missing.
- [ ] `GOOGLE_MAPS_API_KEY_IOS` and `GOOGLE_PLACES_API_KEY` set in the same group.
- [ ] Export compliance: `ITSAppUsesNonExemptEncryption=false` is present in `ios/Faazio/Info.plist` (the app uses only exempt HTTPS + OS Keychain encryption), so App Store Connect does not flag the build as "Missing Compliance".
- [ ] Codemagic workflow **iOS Customer Release** (branch `main`, optional `version`) succeeds.
- [ ] Build appears in App Store Connect → TestFlight → Builds (the workflow uploads automatically — no Xcode Organizer needed).
- [ ] Store metadata complete in the browser: description, screenshots, privacy policy URL (`https://faazio.com/privacy`), **English (U.K.)** keywords, App Privacy questionnaire.
- [ ] `ios/Faazio/PrivacyInfo.xcprivacy` `NSPrivacyCollectedDataTypes` matches the App Store Connect answers (19 data types; see `client/mobile/docs/APPSTORE_RELEASE.md` §5a) and `NSPrivacyTracking` is `false`.
- [ ] App Privacy questionnaire completed and **published** in App Store Connect (all 19 data types with linked/tracking/purposes set — `APPSTORE_RELEASE.md` §5a).
- [ ] **ATT determination:** the app does **not** track — no IDFA, no `ATTrackingManager` / `requestTrackingAuthorization`, no ad/monetization SDK, `NSPrivacyTracking = false` in `ios/Faazio/PrivacyInfo.xcprivacy`, and no `NSUserTrackingUsageDescription` in `ios/Faazio/Info.plist`. No ATT prompt is required; do **not** add `NSUserTrackingUsageDescription` preemptively.
- [ ] **Privacy manifest verified:** `ios/Faazio/PrivacyInfo.xcprivacy` — `NSPrivacyTracking = false`, `NSPrivacyCollectedDataTypes` matches the 19 App Store Connect answers (all Tracking = No), and only Required Reason API declarations are present (file timestamp `C617.1`/`3B52.1`, UserDefaults `CA92.1`, system boot time `35F9.1`).
- [ ] **App Privacy answer sheet applied** (`APPSTORE_RELEASE.md` §5a): Phone Number → **App Functionality only** (Firebase phone OTP auth, re-auth before deletion, checkout pick-up contact, seller verification). No Third-Party Advertising, no Developer's Advertising/Marketing, no Analytics, no Product Personalization, no Other Purposes. First-party `/ads/*` impression/click data is declared as Usage Data → Advertising Data (Tracking: No).
- [ ] **First-party ads are not tracking:** closed-loop retail media via the gateway (`GET /ads/hero`, `GET /ads/live`, `POST /ads/events`) uses slot-based attribution only (`services/adsAttribution.ts`); phone number is not used in attribution; no data broker, third-party ad network or IDFA. Do not add an ATT prompt for it.
- [ ] **Permission strings audit:** every `NSCameraUsageDescription`, `NSLocationWhenInUseUsageDescription`, `NSLocationAlwaysAndWhenInUseUsageDescription` and `NSPhotoLibraryUsageDescription` in `ios/Faazio/Info.plist` is feature-specific — no unused or generic strings (no Face ID, no motion, no unused photo-library access).
- [ ] Build selected under **App Store → Add Build** and submitted for review (inviting TestFlight testers is optional).

### Expected build-time / size impact (CI workflow)

| Metric | Before | After (arm64-only + R8) |
|---|---|---|
| CI build time, APK-only (default) | ~43 min (cold) | ~18–26 min (cached) |
| CI build time, `include-aab=true` | ~43 min (cold) | ~18–26 min + the extra bundle task |
| GitHub APK download | universal 4-ABI, unminified | ~−50% (arm64-only, minified) |
| Dex size / cold start | unminified | smaller dex (R8) → faster cold start |
