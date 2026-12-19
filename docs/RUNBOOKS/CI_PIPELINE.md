# CI Pipeline Runbook

> Build + release the Faazio mobile app entirely in GitHub Actions (no local machine needed).
> The build is driven through the `gh` CLI.

## 🧩 The one rule

**Never build on a local machine — neither the release APK nor a debug APK.** Whenever an Android
build is needed, run it through the CI pipeline via `gh`. Local `npm run android` /
`react-native run-android` / `./gradlew` is **forbidden**: the laptop's `systemd-oomd` SIGKILLs Gradle at
its 50% memory-pressure threshold (see `TROUBLESHOOTING.md` → "Gradle / native build failures") and
it wastes the user's RAM. Local `npm run start` (Metro) is fine — it is the JS bundler, not Gradle.

## 📐 Pipeline overview

The GitHub Actions workflows that build, verify and release — plus one Codemagic workflow:

- [`.github/workflows/release-apk.yml`](../../.github/workflows/release-apk.yml) — signed release
  APK → GitHub Release. `app: customer|delivery|seller` picks the product; delivery/seller releases
  land on a `-delivery` / `-seller` tag and need `GOOGLE_SERVICES_DELIVERY_JSON` /
  `GOOGLE_SERVICES_SELLER_JSON`.
- [`.github/workflows/android-debug.yml`](../../.github/workflows/android-debug.yml) — debug APK →
  downloadable Actions artifact (for device testing with a local Metro). Also takes
  `app: customer|delivery|seller`.
- [`.github/workflows/server-gateway.yml`](../../.github/workflows/server-gateway.yml) — Go monolith
  `build` / `vet` / `test` / `importlint` with Postgres + Valkey service containers (integration
  tests run; they skip cleanly when the services are absent). Triggers on `server/**` changes.
- [`.github/workflows/verify.yml`](../../.github/workflows/verify.yml) — **the one gate**, the same
  targets `make verify-all` runs: migration-prefix check, Go `build`/`vet`/`test`/`importlint` +
  `cmd/dbcheck` + seed against throwaway Postgres/Valkey, web `npx tsc --noEmit` + `next build`,
  mobile `npm run ts:check` + `check:boundaries`, and Playwright E2E (`make verify-e2e`: the
  landing-page seller application spec always runs; the gateway-backed duplicate-envelope probe
  posts to the public sellers endpoint with a per-run unique email and asserts the 201/409 contract
  against the throwaway docker compose stack, or against a staging gateway when
  `vars.E2E_GATEWAY_URL` is set; it skips loudly only when neither exists — never a pass, never
  production).
  Runs on **every branch push**, every pull request
  and on manual dispatch, so a shell-less agent (no terminal) pushes a `feat/*` or `fix/*` branch and
  reads the run instead of running it — see root `AGENTS.md` → "Shell-Less / Mobile Agent Protocol".
- [`.github/workflows/deploy-portal.yml`](../../.github/workflows/deploy-portal.yml) — ships the
  Next.js Partner Portal to Cloudflare Workers (`faazio-portal`). It runs **after `Verify` completes
  on `main`** (`workflow_run`, conclusion `success`) or on manual `workflow_dispatch`, so only a
  verified build goes live. GitHub Actions does the build (`npm run build:worker` =
  `opennextjs-cloudflare build`, Cloudflare never builds) and `npm run deploy:worker`
  (`opennextjs-cloudflare deploy -- --keep-vars`) uploads that build output (`.open-next`) to the
  Worker. The path scope is kept: a verified `main` commit that does not touch
  `client/web/platform/**` skips the deploy. Needs `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`
  secrets and the `NEXT_PUBLIC_*` repository variables listed in `docs/RUNBOOKS/RELEASE.md` →
  "Portal env vars".
- [`codemagic.yaml`](../../codemagic.yaml) (repo root) — signed release `.ipa` for the **customer
  app** on Codemagic (macOS M2, Xcode 27) → TestFlight. Started manually from the Codemagic UI;
  the delivery/seller partner apps are Android/Play releases, not iOS (see "🍎 iOS release" below).
  [`.github/workflows/ios-release.yml`](../../.github/workflows/ios-release.yml) is **disabled**
  (`gh workflow disable "Release iOS"`) and kept only for history/rollback.

```
you (gh CLI) ──► GitHub Actions
                    ├─ Checkout
                    ├─ Free disk space                   ← drop unused runner toolchains/SDK images
                    ├─ Setup Node 24 + JDK 21
                    ├─ gradle/actions/setup-gradle      ← caches ~/.gradle + build cache
                    ├─ Tune Gradle for CI runner         ← ~/.gradle overrides laptop caps
                    ├─ npm ci                        (postinstall: patch-package + configure.js)
                    ├─ Set version (manual override)      [release only]
                    ├─ restore-keystore.sh <app>     ← decode that product's keystore  [release only]
                    ├─ npm run ts:check + check:boundaries   ← both must pass
                    ├─ npm run configure             ← JS config + cert pins + Maps/Places keys
                    ├─ ./gradlew assemble<Customer|Delivery|Seller><Release|Debug> --no-daemon \
                    │    -PreactNativeArchitectures=... \
                    │    [-Pandroid.enableMinifyInReleaseBuilds=true \
                    │     -Pandroid.enableShrinkResourcesInReleaseBuilds=true]   [release only]
                    │    [+ bundle<App>Release only when include-aab=true]       [release only]
                    ├─ Upload APK artifact (+ AAB when include-aab=true)
                    ├─ Upload R8 mapping (faazio-<app>-mapping-<run_id>, private)      [release only]
                    └─ gh release create + upload --clobber                        [release only]
```

### Speed + size knobs (CI-only)

- **Gradle cache:** `gradle/actions/setup-gradle` caches Maven deps, wrapper dists, transform
  outputs, and the Gradle **build cache** (which lets unchanged tasks restore across runs).
- **CI Gradle tuning:** the "Tune Gradle for CI runner" step writes `~/.gradle/gradle.properties`
  (`-Xmx6144m`, `workers.max=4`, `parallel=true`, `caching=true`). `GRADLE_USER_HOME` **takes
  precedence** over the generated `android/gradle.properties`, so it lifts the laptop caps only on
  CI — the repo's `gradle.properties` stays laptop-capped by design (see TROUBLESHOOTING.md).
- **arm64-only build + R8:** `reactNativeArchitectures=arm64-v8a` and both minify/shrink
  flags are passed via `-P` (they read `android/app/build.gradle`'s `findProperty`). Minified
  builds emit `mapping.txt`, uploaded as a **private** artifact for crash retracing. Pass
  `-f include-aab=true` to also build and attach the Play-bound AAB (default is APK-only).
- **Disk headroom:** the "Free disk space" step removes unused runner payloads (`.NET`, GHC,
  Boost, Swift, emulator/system images) before Gradle starts. Without it the runner's root
  filesystem can fill mid-build and the job dies with `No space left on device`.
- **`concurrency: group: release-apk`** prevents two release builds from running at once.

- **`android/` + `ios/` are committed** (bare RN) and are the source of truth. CI builds them
  directly — there is no prebuild/regeneration step.
- **Signing is not committed.** Each product has its own keystore, stored only as GitHub secrets.
  `scripts/restore-keystore.sh <app>` decodes `KEYSTORE_BASE64_<APP>` → that app's store file and
  writes `keystore/keystore[-app].properties` from `KEYSTORE_PASS_<APP>`/`KEY_ALIAS_<APP>`/
  `ALIAS_PASS_<APP>`. `android/app/build.gradle` reads the matching file per flavor; a release build
  fails fast if it is missing. CI also runs `apksigner verify` and pins the APK signer certificate's
  SHA-256 **per app** (customer/delivery/seller — values in `release-apk.yml`). An unsigned APK, a
  debug-signed APK, or one signed with another app's keystore fails the build. The **customer
  upload key was reset on 2026-11-10** (Play Console reset effective 2026-11-12 08:43 UTC) and the
  `_CUSTOMER` secrets + CI pin are set, so customer release builds run again.

## 🔐 Secrets (set once, never committed)

Set on the repo with `gh secret set`:

| Secret | Value |
|---|---|
| `KEYSTORE_BASE64_<APP>` | `openssl base64 -A -in client/mobile/keystore/<app store file>` (single line, portable) |
| `KEYSTORE_PASS_<APP>` | value from that app's `keystore[-app].properties` |
| `KEY_ALIAS_<APP>` | value from that app's properties (`faazio` / `faazio-delivery` / `faazio-seller`) |
| `ALIAS_PASS_<APP>` | value from that app's properties |

`<APP>` = `CUSTOMER` / `DELIVERY` / `SELLER` (each release reads only its own). All four
`_CUSTOMER` secrets are set as of 2026-11-14 (upload key reset 2026-11-10; Play reset effective
2026-11-12) — rotate by re-running `gh secret set` after a keystore reset. `STORE_FILE_<APP>` is
optional (defaults per app).

### iOS / App Store (customer only — set once, never committed)

The **customer app** (`com.faazio.customer`) is the only iOS/App Store release; delivery/seller are
Android/Play only, so no partner iOS profile or Firebase plist secret is needed. These values live in
the Codemagic environment variable group `ios app` and are consumed by
[`codemagic.yaml`](../../codemagic.yaml).

| Secret / variable | Kind | Value |
|---|---|---|
| `APPSTORE_CERTIFICATE_BASE64` | secret | `base64 -w0 faazio-customer.p12` (single line) |
| `APPSTORE_CERTIFICATE_PASSWORD` | secret | that `.p12` password |
| `APPSTORE_TEAM_ID` | plain | 10-char Apple Developer Team ID |
| `APPSTORE_PROVISIONING_PROFILE_CUSTOMER` | secret | `base64 -w0 customer.mobileprovision` (App Store, Push-enabled) |
| `APPSTORE_ISSUER_ID` | plain | App Store Connect API issuer ID |
| `APPSTORE_API_KEY_ID` | plain | App Store Connect API key ID |
| `APPSTORE_API_PRIVATE_KEY` | secret | contents of `AuthKey_XXXXXXXXXX.p8` |
| `CERT_PINS` | plain | comma-separated base64 SHA-256 SPKI pins (from `scripts/cert-pins.sh`) |
| `GOOGLE_MAPS_API_KEY_IOS` | secret | restricted iOS Maps key |
| `GOOGLE_PLACES_API_KEY` | secret | Places API (New) key for address autocomplete |

The disabled GitHub workflow also references `APPSTORE_PROVISIONING_PROFILE_DELIVERY` / `_SELLER`
and `GOOGLE_SERVICE_INFO_DELIVERY_PLIST` / `_SELLER_PLIST`, but these are only read by the unused
`delivery` / `seller` code paths. Codemagic only builds the customer app.

The `ios app` group holds the **same** Apple credentials that were the GitHub Actions repo secrets
when `ios-release.yml` was active — they were copied over, not re-created, so no certificate,
profile or API key needs regenerating for a Codemagic build (or for the Xcode-version bump below).

📖 The full step-by-step UI workflow for creating and downloading this `.p8` key (including the "App Manager" role choice and the one-time download warning) is on the dedicated runbook **`docs/RUNBOOKS/APPSTORE_API_KEY.md`**.

`GATEWAY_URL`, `WEB_PORTAL_URL`, `USE_GATEWAY`, `STRICT` and `USE_FIREBASE_AUTH` are set in
`codemagic.yaml`; the group supplies the certificate/profile, App Store Connect key, certificate
pins and Google keys. `REQUIRE_CERT_PINS=1` makes a missing pin set fatal.
`scripts/restore-ios-signing.sh customer` imports the certificate (leaf + private key) into a
temporary keychain, ensures the Apple WWDR G3 intermediate is present (a duplicate is tolerated when
the `.p12` already carries it), verifies a valid `Apple Distribution` identity for `APPSTORE_TEAM_ID`
(also checked against the profile's team), proves `codesign` can use it, and installs the profile
(Xcode 26 + legacy paths). `xcode-project use-profiles --project ios/Faazio.xcodeproj` then applies
that profile to the app target (never to `node_modules` projects) and writes the supported
`~/export_options.plist`; the script's own plist remains a fallback. No fastlane.

### Partner Portal (Cloudflare Workers)

`gh secret set CLOUDFLARE_ACCOUNT_ID` and `gh secret set CLOUDFLARE_API_TOKEN` (Cloudflare API token
from the **Edit Cloudflare Workers** template). Build-time public env vars are GitHub repository
variables: `gh variable set NEXT_PUBLIC_GATEWAY_URL --body "https://api.faazio.com"`, plus any
optional `NEXT_PUBLIC_*` listed in `docs/RUNBOOKS/RELEASE.md` → "Portal env vars". Worker runtime
secrets (`SMTP_*`, `OTP_EMAIL_SECRET`, `PORTAL_PUBLIC_URL`) are set with
`npx wrangler secret put <NAME>` from `client/web/platform` (Cloudflare side, not `gh`). The workflow
runs when `Verify` finishes successfully on `main` (and skips unless that commit touched
`client/web/platform/**`), or on `gh workflow run deploy-portal.yml`.

### Env files (mobile)

`scripts/configure.js` layers, lowest → highest: the selected env file (Android is per-app —
`.env.android.customer` / `.env.android.delivery` / `.env.android.seller`, chosen by `APP_VARIANT`;
iOS is one `.env.ios`; these are local/gitignored and complete/standalone with the shared values
duplicated) → `.env.local` (gitignored) → process env. CI does not rely on those files: the release
workflows set `CONFIGURE_PLATFORM`, `APP_VARIANT` and the required values as environment
variables/secrets, so the local defaults **never affect a CI release**.

### 🚫 iOS provisioning profile — local macOS setup

The App Store provisioning profile is **not a repo file**. It is created in the Apple Developer Console and installed **only on your local Mac** (or via CI as a base64-encoded Codemagic environment variable).

#### Required local file placement (Xcode 26 with `CODE_SIGN_STYLE=Manual`)

The `.mobileprovision` file **must** exist at one of these paths on the Mac that runs `xcodebuild`:

| Path | Priority |
|------|----------|
| `~/Library/Developer/Xcode/UserData/Provisioning Profiles/` | ✅ Primary (Xcode 26) |
| `~/Library/MobileDevice/Provisioning Profiles/` | ⚠️ Legacy fallback (Xcode ≤ 15) |

**Workflow:**
1. Create an **App Store** provisioning profile for `com.faazio.customer` in Apple Developer Console (not Development, not Ad Hoc)
2. Download `Faazio Customer AppStore.mobileprovision` (or equivalent)
3. Install it to `~/Library/Developer/Xcode/UserData/Provisioning Profiles/` (or the legacy path)
4. Restart Xcode or run `xcodebuild` fresh — the profile is discovered by its embedded UUID

**CRITICAL: The `.mobileprovision` file lives ONLY on the local Mac or as a CI secret. It is never committed to the repo.**

#### Required Codemagic environment variable

Codemagic (`codemagic.yaml` → `scripts/restore-ios-signing.sh customer`) reads the profile as a
base64 secret in the `ios app` group:

```bash
# On a Mac with the .mobileprovision file:
base64 -i <path-to-mobileprovision> | pbcopy   # copy base64 to clipboard
# Then in Codemagic: App settings → Environment variables → group ios app
#   Name: APPSTORE_PROVISIONING_PROFILE_CUSTOMER
#   Value: <the base64 string you copied>
#   Secret: checked
```

## 🚀 Trigger a release

```bash
cd client/mobile
gh workflow run "Release APK" -f version=1.0.2 -f tag=v1.0.2                    # APK only
gh workflow run "Release APK" -f version=1.0.2 -f tag=v1.0.2 -f include-aab=true  # APK + Play AAB
gh run watch              # wait for the green check
gh run view --log-failed  # if it fails, pull the Gradle error here
```

Add `-f include-aab=true` only for a Play Console upload — it adds the `bundle<App>Release` task and
attaches the `.aab`; the default dispatch produces the signed APK alone.

### Debug vs prod — one command per app, still CI-only

`scripts/ci-build.mjs` (exposed as npm scripts) is the single entry point for "build `<app>` as
`debug|prod`". It does not run Gradle — it dispatches the matching workflow, because both build types
are CI-only:

| npm script | Dispatches | Gradle task | `BUILD_VARIANT` |
|---|---|---|---|
| `npm run assembleDebugDelivery` | `android-debug.yml` | `assembleDeliveryDebug` | `debug` |
| `npm run assembleProdDelivery` | `release-apk.yml` | `assembleDeliveryRelease` | `prod` |
| `assembleDebugCustomer` / `assembleProdCustomer` | same workflows, `app=customer` | `assembleCustomer<Debug\|Release>` | `debug` / `prod` |
| `assembleDebugSeller` / `assembleProdSeller` | same workflows, `app=seller` | `assembleSeller<Debug\|Release>` | `debug` / `prod` |

```bash
cd client/mobile
npm run assembleDebugDelivery                      # debug APK artifact (Metro shell)
npm run assembleProdDelivery -- --version=1.0.1 --include-aab   # signed release APK + Play AAB
npm run ci:build -- --app=delivery --build=prod --dry-run        # print the gh command only
npm run ci:build -- --app=delivery --build=debug --watch         # dispatch, then gh run watch
```

`BUILD_VARIANT` is the explicit debug-vs-prod switch read by `scripts/configure.js`: `debug` writes
`transport=metro` and `BUILD_VARIANT='debug'` into `src/lib/config.ts`, `prod` writes
`transport=embedded` and enforces the release gates (https gateway/portal, cert pins, real Firebase
auth). Each workflow sets it to match the Gradle build type it runs, so the embedded config can never
disagree with the shell being built. `CONFIGURE_RELEASE=1` is a deprecated alias for
`BUILD_VARIANT=prod`; setting both with conflicting values fails configure. The two Gradle build types
also carry `BuildConfig.BUILD_VARIANT` / `BuildConfig.DEBUG_BUILD` so a binary can assert its own type.

## 🍎 iOS release (customer only — Codemagic)

Builds a release-signed `.ipa` for the **customer app** on Codemagic (macOS M2, Xcode 27) and
uploads it to App Store Connect, where it appears under **TestFlight → Builds**. The committed
`ios/` Xcode project is the source of truth — no prebuild. Delivery/seller have no planned iOS
release (Android/Play only). The GitHub `ios-release.yml` workflow is disabled; see
`docs/RUNBOOKS/IOS_RELEASE_WITHOUT_MACOS.md` for the full no-Mac runbook.

> **SDK deadline (e.g. ITMS-90725).** Apple periodically requires a newer SDK (iOS 27 SDK from
> April 2027; `codemagic.yaml` already pins `xcode: 27`). That is a toolchain bump, not a code
> change: raise `environment.xcode` in `codemagic.yaml` when Apple raises the minimum, push, then
> Start new build. No cert/profile/API-key change.

**Trigger it from the Codemagic UI:**

1. Open the Faazio application → **Start new build**.
2. Select branch `main` and workflow **iOS Customer Release**.
3. Optionally enter `version` (blank uses the customer entry in `app-versions.json`), then start the build.

Steps in [`codemagic.yaml`](../../codemagic.yaml): `npm ci` → `ts:check` + `check:boundaries` +
`check:ui` → rewrite `app-versions.json` + Xcode `MARKETING_VERSION`/`CURRENT_PROJECT_VERSION` →
`npm run configure` (release) → `pod install` → `xcodebuild -resolvePackageDependencies` →
`restore-ios-signing.sh customer` + `xcode-project use-profiles --project ios/Faazio.xcodeproj`
(writes `~/export_options.plist`) → `xcodebuild archive` → `xcodebuild -exportArchive` with that
generated plist (pinned to the identity SHA-1) → `codesign` verify (must be an "Apple
Distribution" authority) → App Store Connect upload. iOS builds do **not** create a GitHub Release.

### 🍎 iOS Release from Linux (no macOS needed)

Codemagic builds on Apple silicon in the cloud; you start builds and submit for review from a
browser. No local Mac is required at any step.

**Prerequisites** — create the Codemagic environment variable group `ios app` with these
names (App settings → Environment variables; mark the rows listed as secret **Secret**):

| Variable | Kind | Value |
|---|---|---|
| `APPSTORE_CERTIFICATE_BASE64` | secret | base64 of the shared distribution `.p12` |
| `APPSTORE_CERTIFICATE_PASSWORD` | secret | that `.p12` password |
| `APPSTORE_PROVISIONING_PROFILE_CUSTOMER` | secret | base64 App Store `.mobileprovision` (`com.faazio.customer`, Push-enabled) |
| `APPSTORE_API_PRIVATE_KEY` | secret | contents of the App Store Connect `AuthKey_*.p8` |
| `APPSTORE_TEAM_ID` | plain | 10-char Apple Developer Team ID |
| `APPSTORE_ISSUER_ID` | plain | App Store Connect API issuer ID |
| `APPSTORE_API_KEY_ID` | plain | App Store Connect API key ID |
| `CERT_PINS` | plain | comma-separated base64 SHA-256 SPKI pins (from `scripts/cert-pins.sh`) |
| `GOOGLE_MAPS_API_KEY_IOS` | secret | restricted iOS Maps key |
| `GOOGLE_PLACES_API_KEY` | secret | Places API (New) key |

The gateway URL, portal URL, `USE_GATEWAY`, `STRICT` and `USE_FIREBASE_AUTH` are set in
`codemagic.yaml`; the group supplies the certificate/profile, App Store Connect key, pins and Google
keys. Do not rely on the local `client/mobile/.env.ios` file — it is gitignored and absent on the
Codemagic build machine.

**What happens after the build succeeds:**

The build appears in App Store Connect → TestFlight → Builds. You then submit for review from the
website (App Store → Add Build). Inviting TestFlight testers is optional — you can submit the
Codemagic build directly to App Store review. Every successful build uploads automatically; beta
review / App Store submission stays manual.

The build number is a UTC timestamp (`YYYYMMDDHHmm`) generated on every run, so each upload is
strictly higher than the last one — including a rebuild of the same marketing version. App Store
Connect rejects a build number that is not higher than the previously uploaded build, so never
hardcode it.

## 🐞 Trigger a debug build (device testing)

Builds a debug APK in CI without touching local Gradle, then installs it for use with a local
Metro bundler (so ErrorBoundary messages / RedBox are visible, since dev does not strip
`console.*`):

```bash
gh workflow run android-debug.yml -f app=customer   # or -f app=delivery
gh run watch
gh run view --log-failed                           # build errors, if any
gh run download <run-id> -n faazio-customer-debug-apk   # -> app-customer-debug.apk
adb install -r app-customer-debug.apk
adb reverse tcp:8081 tcp:8081                       # then `npm run start` locally
```

The `delivery` product is a **separate app** (`com.faazio.deliverypartner`, "Faazio Delivery Partner");
it needs the partner `google-services.json` in the `GOOGLE_SERVICES_DELIVERY_JSON` secret. The workflow
sets `APP_VARIANT=delivery` and `ENTRY_FILE=index.delivery.js`, so Gradle bundles only the partner
root (the customer build uses `index.js`). `app: seller` is the Seller Partner app
(`com.faazio.sellerpartner`, "Faazio Seller Partner"); it needs `GOOGLE_SERVICES_SELLER_JSON` and
`ENTRY_FILE=index.seller.js`.

> A debug APK is signed with that product's own **debug** keystore (`android/app/debug.keystore`
> for customer, `debug-delivery.keystore`, `debug-seller.keystore`; all `CN=Android Debug`) —
> different from any product's release key. Digests: see `docs/RUNBOOKS/SIGNING_FINGERPRINTS.md`
> §2–§4 (gitignored, local copy only). If a release build is
> installed, `adb uninstall com.faazio.customer` (or `com.faazio.deliverypartner` /
> `com.faazio.sellerpartner`) before installing it.

The signed APK lands on the GitHub Release at `<tag>` (e.g. `v1.0.2`). Because the publish step
uses `gh release upload --clobber`, re-running the same tag **replaces** the old APK.

### Inputs

| Input | Description |
|---|---|
| `version` | Overrides this app's version in `app-versions.json` (e.g. `1.0.2`). Empty = keep the committed value. |
| `version-code` | Overrides this app's `versionCode`. Empty = derived from the semver (`1.0.4` → `10004`). |
| `tag` | Git tag for the release (e.g. `v1.0.2`). Empty = `v<version>` (`-delivery` / `-seller` suffix for the partner apps). |
| `prerelease` | `true` marks the release as a prerelease. |
| `include-aab` | `true` also builds and attaches the Play-bound AAB (`.aab`); default `false` (APK only). |

### Version bump — per app

`client/mobile/app-versions.json` is the single source of truth, **one entry per product**
(`customer` / `delivery` / `seller`). The three apps ship on independent schedules, so a customer
bump never moves the partner apps' `versionName`/`versionCode`.

```json
{ "customer": { "version": "1.0.6", "versionCode": 10006 },
  "delivery": { "version": "1.0.0", "versionCode": 1 },
  "seller":   { "version": "1.0.6", "versionCode": 10006 } }
```

`android/app/build.gradle` reads that file per flavor, and `scripts/configure.js` embeds the same
`version` as `APP_VERSION` (crash-sink release tag, Settings → Version), so the APK/AAB, the
Settings screen and the crash tag always agree.

Bump **only the app you are releasing**:

- `-f version=<semver>` rewrites that app's entry; `-f version-code=<n>` sets the code explicitly.
- Without inputs, the committed entry for that app is used unchanged (so a new listing keeps
  `versionCode: 1` instead of jumping to the semver-derived value).
- A bumped `-f version` derives the code from the semver (`1.0.4` → `10004`) unless
  `-f version-code` is also given. A lower code than the committed one fails the build.

A lower `versionCode` is a downgrade and `adb install`/Play reject it, so an existing listing's
`versionCode` must increase every release. A **brand-new** listing starts at `1.0.0` / `1`.

> Replacing an older **debug-signed** install with the release-signed APK will fail with
> `INSTALL_FAILED_UPDATE_INCOMPATIBLE` — `adb uninstall com.faazio.customer` first (clears local
> data), then `adb install -r`.

## 📲 Install the release APK on a device

The published APK is a static release build — it does **not** hot-reload. To install it:

```bash
cd /tmp/opencode
gh release download v1.0.2 --repo FaizalBasha-123/faazio-workspace --pattern "app-customer-release.apk" --clobber
adb install -r app-customer-release.apk   # flavor-named: app-delivery-release.apk / app-seller-release.apk
```

> The release APK is signed with the **release** keystore. If a **debug**-signed Faazio is
> already installed, `adb install -r` fails with a signature mismatch — uninstall it first
> (`adb uninstall com.faazio.customer`, which clears its data).

## 🧑‍💻 Dev vs CI — when to use which

| Need | Command |
|---|---|
| Instant preview / hot reload on code change | `npm run start` + installed debug APK (Metro) |
| **Debug APK for device testing** (no local Gradle) | `gh workflow run android-debug.yml -f app=customer\|delivery` → `gh run download` |
| **Ship / replace a release APK** | `gh workflow run "Release APK" …` |
| Download the latest release APK | `gh release download … --pattern "*.apk"` |

> **Never** `npm run android` / `react-native run-android` / `./gradlew` locally — CI only (memory).

## ⚠️ Failure triage

- `npm ci` fails on `patch-package` → a stale patch references a removed package. Remove the
  orphan `patches/<pkg>.patch` (e.g. the old `react-native-skia` one).
- `restore-keystore.sh` fails → the `_<APP>` `KEYSTORE_BASE64`/`KEYSTORE_PASS`/`KEY_ALIAS`/`ALIAS_PASS`
  secrets are missing or wrong (`gh secret list`). For `customer`, re-add the `_CUSTOMER` secrets from
  `keystore/keystore.properties` / `faazio-release.keystore` after an upload-key reset.
- **`Typecheck` fails with "Seller builds require WEB_PORTAL_URL"** → `configure.js` runs in the
  Typecheck step too, and a seller build needs a portal origin. Both workflows pass `WEB_PORTAL_URL`
  (falling back to `https://app.faazio.com`) plus `GATEWAY_URL` in that step; if you renamed the
  secret/variable, update the Typecheck step as well as the config step.
- "missing release keystore properties for: …" → run `scripts/restore-keystore.sh <app>` (release) or
  create the gitignored `keystore/keystore[-app].properties` locally.
- "Store file not found" → `STORE_FILE`/keystore path mismatch in that app's `keystore[-app].properties`.
- "release APK is not signed / not signed with a Faazio cert" → the per-app signing config was not
  applied; check the variant hook in `android/app/build.gradle` and the `KEY_ALIAS_<APP>` secret.
- **R8/minify build fails** (native `R8: ...` errors, or the APK crashes at runtime) → check the
  generated `android/app/proguard-rules.pro` and add keep rules; then the smoke-test gate in
  `RELEASE.md` is the runtime check. Minified stack traces must be retraced with `mapping.txt`
  (see TROUBLESHOOTING.md → "Retracing a minified crash").
- **iOS `restore-ios-signing.sh` fails** → the `APPSTORE_CERTIFICATE_BASE64` /
  `APPSTORE_CERTIFICATE_PASSWORD` / `APPSTORE_TEAM_ID` / `APPSTORE_PROVISIONING_PROFILE_CUSTOMER`
  variables are missing or wrong (Codemagic → App settings → Environment variables → group
  `ios app`); the profile must be an **App Store** profile for `com.faazio.customer`.
- **iOS archive/export fails with a signing error** → the profile's bundle id must match the built
  configuration (`com.faazio.customer`), and `APPSTORE_TEAM_ID` must be the team that owns both the
  certificate and the profile.
- **Codemagic App Store Connect upload fails** → check `APPSTORE_ISSUER_ID`/`APPSTORE_API_KEY_ID`
  and `APPSTORE_API_PRIVATE_KEY` (the full `.p8` contents). The API key needs the App Manager role.
- **`Provided value ... is not a valid PEM encoded private key`** → the upload step runs
  `scripts/ios-appstore-key.sh`, which repairs literal `\n`, quotes, CRLF, file paths and base64
  before calling `app-store-connect publish`. If it still fails, the stored value is not the key
  itself (Key ID pasted instead of the `.p8`, truncated paste, or a revoked key) — re-copy the whole
  file from App Store Connect. See `docs/RUNBOOKS/APPSTORE_API_KEY.md`.
