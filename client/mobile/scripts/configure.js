#!/usr/bin/env node
/**
 * configure.js — the single JS <-> native configuration contract.
 *
 * Build-time values are generated into `src/lib/config.ts` (bundled by Metro in
 * debug, embedded by Gradle/Xcode in release). Release builds additionally
 * rewrite the Android network-security-config with the configured certificate
 * pins.
 *
 * Inputs are read from the process environment, then `.env.local`, then the app/platform env
 * file (process env wins). Android is per-app — `.env.android.<customer|delivery|seller>`,
 * selected by APP_VARIANT; iOS is a single `.env.ios` for all apps. The platform is selected
 * by CONFIGURE_PLATFORM=android|ios; when unset (Metro / typecheck) the selected Android file
 * and `.env.ios` both load so the generated `config.ts` is complete. Each file is standalone
 * (the shared build values are duplicated across them on purpose).
 *
 * Usage:
 *   node scripts/configure.js                  # debug / Metro (both platforms)
 *   CONFIGURE_PLATFORM=android APP_VARIANT=seller node scripts/configure.js
 *   CONFIGURE_PLATFORM=ios node scripts/configure.js
 *   BUILD_VARIANT=prod node scripts/configure.js   # prod (release) config
 *
 * BUILD_VARIANT=debug|prod is the explicit debug-vs-prod switch. It defaults to `debug` and is
 * what the two CI workflows set (android-debug.yml -> debug, release-apk.yml -> prod), so the
 * generated config can never drift from the build type Gradle is producing. CONFIGURE_RELEASE=1
 * is still accepted as an alias for BUILD_VARIANT=prod (older scripts/runbooks); setting both to
 * conflicting values is an error rather than a silent winner.
 *
 * Nothing here is secret at rest: values are public client config. Never put
 * tokens or passwords in these variables.
 *
 * Remote-manageable vs permanently baked (central remote config, migration 0059):
 *   - Remote-manageable at runtime (admins.app_config → GET /app-config, set by SUPER_ADMIN in the
 *     partner portal, applied on the next app boot with no app-store release):
 *       GOOGLE_PLACES_API_KEY  (maps.places_api_key — consumed by usePlaceAutocomplete)
 *       plus future keys the app reads from remoteConfigStore (see src/state/remoteConfigStore.ts).
 *   - Permanently baked — changing these still needs a build + store release; they are NEVER
 *     overridden by remote config (chicken-and-egg: the app needs GATEWAY_URL to fetch config):
 *       GATEWAY_URL, USE_GATEWAY, TRANSPORT, APP_VARIANT, DEV_USER, CERT_PINS,
 *       USE_FIREBASE_AUTH, GOOGLE_MAPS_API_KEY_ANDROID (consumed natively at build time by the
 *       Android Maps SDK via google_maps_api_key.xml), GOOGLE_MAPS_API_KEY_IOS.
 *   Do not expect an env change to GATEWAY_URL to reach running apps without a release.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LIB_DIR = path.join(ROOT, 'src', 'lib');
const CONFIG_FILE = path.join(LIB_DIR, 'config.ts');
const TRANSPORT_FILE = path.join(LIB_DIR, 'activeTransport.ts');
const VARIANT_FILE = path.join(LIB_DIR, 'appVariant.ts');
// Per-app release version — `app-versions.json` is the single source of truth (the three products
// release independently). Resolved after APP_VARIANT is parsed, below. Sent with crash reports so
// the operator can tell which build failed.
const APP_VERSIONS_FILE = path.join(ROOT, 'app-versions.json');
const NSC_FILE = path.join(
  ROOT,
  'android',
  'app',
  'src',
  'main',
  'res',
  'xml',
  'network_security_config.xml',
);
const MAPS_KEY_FILE = path.join(
  ROOT,
  'android',
  'app',
  'src',
  'main',
  'res',
  'values',
  'google_maps_api_key.xml',
);

/** Parse a dotenv file without adding a dependency. Missing file -> {}. */
function readEnvFile(file) {
  try {
    const out = {};
    for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let value = line.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

// Precedence (low → high): the selected env file(s) < .env.local < process env.
// Android is per-app (.env.android.<customer|delivery|seller>), selected by APP_VARIANT;
// iOS is a single file (.env.ios) for all three apps. With no platform (Metro / typecheck)
// the selected Android file and the iOS file are both loaded so config.ts is complete.
const platform = String(process.env.CONFIGURE_PLATFORM || '')
  .trim()
  .toLowerCase();
const requestedVariant = String(process.env.APP_VARIANT || '')
  .trim()
  .toLowerCase();
// `deliveryPreview` is the mock-preview flavor: it is the delivery product for every purpose
// except its native package id, so it loads the delivery env file and versions.
const requestedPreview = ['deliverypreview', 'delivery-preview', 'delivery_preview'].includes(requestedVariant);
const fileVariant = requestedPreview
  ? 'delivery'
  : requestedVariant === 'delivery' || requestedVariant === 'seller'
    ? requestedVariant
    : 'customer';
const platformFiles =
  platform === 'android'
    ? [`.env.android.${fileVariant}`]
    : platform === 'ios'
      ? ['.env.ios']
      : [`.env.android.${fileVariant}`, '.env.ios'];
const fileEnv = {
  ...Object.assign({}, ...platformFiles.map((file) => readEnvFile(path.join(ROOT, file)))),
  ...readEnvFile(path.join(ROOT, '.env.local')),
};

function env(name) {
  const value = process.env[name];
  if (value !== undefined && value !== '') return value;
  return fileEnv[name] ?? '';
}

function flag(name) {
  return ['1', 'true', 'yes'].includes(String(env(name)).toLowerCase());
}

const gatewayUrl = env('GATEWAY_URL').replace(/\/+$/, '');
// Web Partner Portal origin loaded by the seller WebView shell. The portal owns the session
// (HttpOnly cookies), so this is the only seller-side endpoint the native shell talks to.
const webPortalUrl = env('WEB_PORTAL_URL').replace(/\/+$/, '');
// Server-only by default: an explicitly empty value still means "on"; set USE_GATEWAY=false to
// build a deliberately offline app. A missing GATEWAY_URL leaves the app offline too.
// STRICT is retained below as a legacy flag; it no longer changes read/write behavior.
const useGateway = env('USE_GATEWAY') === '' ? true : flag('USE_GATEWAY');
if (useGateway && !gatewayUrl) {
  warn('USE_GATEWAY=true but GATEWAY_URL is empty — the app boots offline and every GatewayClient call throws GatewayOfflineError.');
}
const strict = env('STRICT') === '' ? true : flag('STRICT');
// Masked delivery calling UI. The gateway remains the authority (it returns 503 when no provider
// is configured); this flag only hides the affordance for builds that must not offer calling.
// No provider secret ever enters the client bundle — the server mints rooms/tokens and returns
// only the masked virtual number or a short-lived room token.
const callingEnabled = env('CALLING_ENABLED') === '' ? true : flag('CALLING_ENABLED');
const devUser = env('DEV_USER').trim();
const googleMapsAndroidKey = env('GOOGLE_MAPS_API_KEY_ANDROID').trim();
const googleMapsIosKey = env('GOOGLE_MAPS_API_KEY_IOS').trim();
const googlePlacesKey = env('GOOGLE_PLACES_API_KEY').trim();
const appVariantRaw = env('APP_VARIANT').trim().toLowerCase();
// `deliveryPreview` is the mock-preview flavor: it reuses the delivery product's env/version/Firebase
// values, and only its native google-services file differs (preview applicationId).
const previewVariant =
  requestedPreview || ['deliverypreview', 'delivery-preview', 'delivery_preview'].includes(appVariantRaw);
const appVariant = previewVariant
  ? 'delivery'
  : appVariantRaw === 'delivery' || appVariantRaw === 'seller'
    ? appVariantRaw
    : 'customer';
// This product's release version (its own Play/App Store line — never another app's).
const appVersions = JSON.parse(fs.readFileSync(APP_VERSIONS_FILE, 'utf8'));
const appVersionEntry = appVersions[appVariant];
if (!appVersionEntry || !appVersionEntry.version) {
  fail(`app-versions.json has no version for '${appVariant}'.`);
}
const appVersion = String(appVersionEntry.version);
const firebaseSetting = env('USE_FIREBASE_AUTH').trim().toLowerCase();
const useFirebaseAuth =
  appVariant === 'seller' ? false : firebaseSetting === '' || ['1', 'true', 'yes'].includes(firebaseSetting);
// Debug vs prod is explicit (BUILD_VARIANT), not inferred from a loosely-related flag. The CI
// workflows set it to match the Gradle build type they run, so an embedded `embedded`/`metro`
// transport can never disagree with the shell that is being produced.
const buildVariantRaw = String(env('BUILD_VARIANT') || '')
  .trim()
  .toLowerCase();
const releaseAlias = flag('CONFIGURE_RELEASE');
if (buildVariantRaw && !['debug', 'prod', 'release'].includes(buildVariantRaw)) {
  fail(`BUILD_VARIANT must be 'debug' or 'prod' (got '${buildVariantRaw}').`);
}
if (buildVariantRaw && releaseAlias) {
  const fromAlias = 'prod';
  const fromVariant = buildVariantRaw === 'debug' ? 'debug' : 'prod';
  if (fromVariant !== fromAlias) {
    fail(
      `Conflicting build type: BUILD_VARIANT=${buildVariantRaw} with CONFIGURE_RELEASE=1. ` +
        'Set only BUILD_VARIANT=debug|prod (CONFIGURE_RELEASE is a deprecated alias for prod).',
    );
  }
}
const buildVariant =
  buildVariantRaw === 'debug' ? 'debug' : buildVariantRaw ? 'prod' : releaseAlias ? 'prod' : 'debug';
const isRelease = buildVariant === 'prod';
const requirePins = flag('REQUIRE_CERT_PINS');
// Dev/simulator convenience: skip Firebase app verification so a console-registered test phone
// number signs in without the iOS reCAPTCHA Safari sheet. Never allowed in release builds.
const disableAppVerification = !isRelease && flag('FIREBASE_APP_VERIFICATION_DISABLED');
const transport = isRelease ? 'embedded' : 'metro';

// Each product has its own Firebase app entry (distinct package/bundle id). The partner build
// must not silently reuse the customer config — Firebase rejects the mismatched package.
const GOOGLE_SERVICES_JSON = path.join(
  ROOT,
  'android',
  'app',
  previewVariant
    ? 'src/deliveryPreview/google-services.json'
    : appVariant === 'delivery'
      ? 'src/delivery/google-services.json'
      : appVariant === 'seller'
        ? 'src/seller/google-services.json'
        : 'google-services.json',
);
// The preview flavor's Firebase config is generated from this delivery client by
// android/app/build.gradle, so it is expected to be absent until Gradle runs.
const DELIVERY_GOOGLE_SERVICES_JSON = path.join(ROOT, 'android', 'app', 'src', 'delivery', 'google-services.json');
// iOS is customer-only, so the bundled Firebase plist is always the customer one.
const GOOGLE_SERVICE_INFO_PLIST = path.join(ROOT, 'ios', 'Faazio', 'GoogleService-Info.plist');

const pins = String(env('CERT_PINS'))
  .split(',')
  .map((p) => p.trim())
  .filter(Boolean)
  .map((p) => p.replace(/^sha256\//i, ''));

if (gatewayUrl) {
  let parsed;
  try {
    parsed = new URL(gatewayUrl);
  } catch {
    fail(`GATEWAY_URL is not a valid URL: ${gatewayUrl}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    fail('GATEWAY_URL must be http(s).');
  }
  if (isRelease && parsed.protocol !== 'https:') {
    fail('Release builds require an https GATEWAY_URL (refusing to embed cleartext config).');
  }
  // Local device E2E uses .env.android.delivery (gitignored) with GATEWAY_URL=http://127.0.0.1:28080
  // plus `adb reverse tcp:28080 tcp:28080`; release builds must never embed a loopback host.
  if (isRelease && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname)) {
    fail('Release builds cannot target a loopback GATEWAY_URL; set the public https gateway.');
  }
}

if (webPortalUrl) {
  let parsed;
  try {
    parsed = new URL(webPortalUrl);
  } catch {
    fail(`WEB_PORTAL_URL is not a valid URL: ${webPortalUrl}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    fail('WEB_PORTAL_URL must be http(s).');
  }
  if (isRelease && parsed.protocol !== 'https:') {
    fail('Release builds require an https WEB_PORTAL_URL (the seller WebView refuses cleartext).');
  }
}
if (appVariant === 'seller' && !webPortalUrl) {
  // The seller app is a WebView shell — with no portal origin it cannot render anything.
  // Fail at configure time (dev and release) instead of shipping a non-functional build.
  fail(
    'Web Portal origin is not configured. Seller builds require WEB_PORTAL_URL ' +
      '(e.g. https://app.faazio.com; http://localhost:3000 for local Metro + portal dev). ' +
      'Set it in .env.local (gitignored) for local seller dev.',
  );
}

for (const pin of pins) {
  // Android pin values are base64 of the certificate's SubjectPublicKeyInfo.
  if (!/^[A-Za-z0-9+/=]{40,}$/.test(pin)) {
    fail(`CERT_PINS contains an invalid SHA-256 pin: ${pin}`);
  }
}

if (isRelease && useGateway && pins.length === 0) {
  const message =
    'Release build has USE_GATEWAY=true but no CERT_PINS. Set CERT_PINS ' +
    '(comma-separated base64 SHA-256 SPKI pins) before shipping.';
  if (requirePins) fail(message);
  warn(message);
}

if (isRelease && useGateway && !useFirebaseAuth && appVariant !== 'seller') {
  fail(
    'Release build has USE_GATEWAY=true but USE_FIREBASE_AUTH=false. ' +
      'Real phone-OTP sessions are required — refusing to embed a mock-login build.',
  );
}
// All three products need the native Firebase app for FCM; customer additionally needs it for OTP.
const needsFirebaseConfig = useFirebaseAuth || appVariant === 'delivery' || appVariant === 'seller';
if (needsFirebaseConfig) {
  if (!fs.existsSync(GOOGLE_SERVICES_JSON)) {
    const message =
      `Missing Firebase native config: ${path.relative(ROOT, GOOGLE_SERVICES_JSON)}. ` +
      'Native Firebase (OTP / FCM) cannot initialize without it.';
    // The preview flavor's google-services.json is written by android/app/build.gradle from the
    // delivery client, so its absence before the Gradle build is expected, not an error.
    const previewGeneratedByGradle = previewVariant && fs.existsSync(DELIVERY_GOOGLE_SERVICES_JSON);
    if (isRelease && useGateway && !previewGeneratedByGradle) fail(message);
    warn(message);
  }
  // The iOS Firebase URL-scheme build phase fails when the plist is missing, so an Android
  // release job still checks the customer plist is present.
  if (!fs.existsSync(GOOGLE_SERVICE_INFO_PLIST)) {
    warn(
      `Missing Firebase native config: ${path.relative(ROOT, GOOGLE_SERVICE_INFO_PLIST)}. ` +
        'The iOS build will fail until it is supplied.',
    );
  }
} else {
  warn('USE_FIREBASE_AUTH=false: phone OTP is disabled (dev-only mock login).');
}

function fail(message) {
  console.error(`[configure] ERROR: ${message}`);
  process.exit(1);
}

function warn(message) {
  console.warn(`[configure] WARNING: ${message}`);
}

function write(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

const header = `// AUTO-GENERATED by scripts/configure.js — do not edit, do not commit.\n`;

write(
  CONFIG_FILE,
  `${header}
export const GATEWAY_URL = ${JSON.stringify(gatewayUrl)};
/** Embedded build version (crash-sink release tag). Mirrors app-versions.json for this app. */
export const APP_VERSION = ${JSON.stringify(appVersion)};
/**
 * Web Partner Portal origin for the seller WebView shell. Empty disables the seller app
 * (native auth was removed — the portal owns the HttpOnly session).
 */
export const WEB_PORTAL_URL = ${JSON.stringify(webPortalUrl)};
export const USE_GATEWAY = ${useGateway};
export const STRICT = ${strict};
/** Masked delivery calling affordance. Server-side provider config is still authoritative. */
export const CALLING_ENABLED = ${callingEnabled};
export const DEV_USER = ${JSON.stringify(devUser)};
export const FIREBASE_AUTH_ENABLED = ${useFirebaseAuth};
/** Debug-only: use Firebase console test phone numbers without the reCAPTCHA web sheet. */
export const FIREBASE_APP_VERIFICATION_DISABLED = ${disableAppVerification};
export const CERT_PINS: readonly string[] = ${JSON.stringify(pins)};
/**
 * Build type this config was generated for. 'debug' pairs with the Metro transport (the Gradle
 * debug build type); 'prod' pairs with the embedded bundle (the Gradle release build type). Set by
 * BUILD_VARIANT so a build can assert its own type instead of inferring it.
 */
export const BUILD_VARIANT: 'debug' | 'prod' = ${JSON.stringify(buildVariant)};
export const IS_RELEASE_CONFIG = ${isRelease};
/** Restricted Google Maps SDK keys (native map rendering; Android needs the manifest resource). */
export const GOOGLE_MAPS_API_KEY_ANDROID = ${JSON.stringify(googleMapsAndroidKey)};
export const GOOGLE_MAPS_API_KEY_IOS = ${JSON.stringify(googleMapsIosKey)};
/** Restricted Places API (New) key for the address autocomplete proxy; empty disables suggestions. */
export const GOOGLE_PLACES_API_KEY = ${JSON.stringify(googlePlacesKey)};
`,
);

write(
  VARIANT_FILE,
  `${header}
/** 'delivery' selects the Delivery Partner root; 'seller' the Seller Partner root; else the SuperApp. */
export const APP_VARIANT: 'customer' | 'delivery' | 'seller' = ${JSON.stringify(appVariant)};
`,
);

write(
  TRANSPORT_FILE,
  `${header}
export type Transport = 'metro' | 'embedded';

/**
 * 'metro'    — debug shell, JS served by Metro over adb reverse / Wi-Fi.
 * 'embedded' — release shell, JS bundled and embedded in the binary.
 */
export const TRANSPORT: Transport = ${JSON.stringify(transport)};
`,
);

/**
 * Android Maps SDK key. The manifest references `@string/google_maps_api_key`;
 * writing an empty value keeps the build valid when maps are not configured
 * (the map renders blank, everything else works). The file is gitignored.
 */
write(
  MAPS_KEY_FILE,
  `<?xml version="1.0" encoding="utf-8"?>\n<!-- AUTO-GENERATED by scripts/configure.js -->\n<resources>\n  <string name="google_maps_api_key" translatable="false">${googleMapsAndroidKey}</string>\n</resources>\n`,
);

/**
 * Release-only: write the declarative Android pin set. Debug builds use the
 * committed debug override (cleartext to Metro only), so this never runs for
 * `npm run start` / `npm run android`.
 */
if (isRelease && fs.existsSync(path.dirname(NSC_FILE))) {
  const gatewayHost = gatewayUrl ? new URL(gatewayUrl).hostname : '';
  const portalHost = webPortalUrl ? new URL(webPortalUrl).hostname : '';

  const pinSet =
    pins.length > 0
      ? `    <pin-set>\n${pins
          .map((pin) => `      <pin digest="SHA-256">${pin}</pin>`)
          .join('\n')}\n    </pin-set>\n`
      : '';

  // The portal is a separate origin with its own (system-trusted) certificate — never reuse the
  // gateway pins for it. Cleartext is denied site-wide by base-config; the entry makes the
  // seller-WebView origin explicit for auditing.
  const gatewayConfig =
    gatewayHost && pins.length > 0
      ? `  <domain-config cleartextTrafficPermitted="false">\n    <domain includeSubdomains="true">${gatewayHost}</domain>\n${pinSet}  </domain-config>\n`
      : '';
  const portalConfig =
    portalHost && portalHost !== gatewayHost
      ? `  <domain-config cleartextTrafficPermitted="false">\n    <domain includeSubdomains="true">${portalHost}</domain>\n  </domain-config>\n`
      : '';
  const domainConfig = gatewayConfig + portalConfig;

  write(
    NSC_FILE,
    `<?xml version="1.0" encoding="utf-8"?>\n<!-- AUTO-GENERATED by scripts/configure.js for release builds. -->\n<network-security-config>\n  <base-config cleartextTrafficPermitted="false" />\n${domainConfig}</network-security-config>\n`,
  );
}

console.log(
  `[configure] app=${appVariant} platform=${platform || 'all'} build=${buildVariant} ` +
    `env=${platformFiles.join(',')} ` +
    `transport=${transport} ` +
    `gateway=${gatewayUrl || '(mock)'} ` +
    `portal=${webPortalUrl || '(unconfigured)'} ` +
    `useGateway=${useGateway} strict=${strict} firebaseAuth=${useFirebaseAuth} pins=${pins.length}`,
);
