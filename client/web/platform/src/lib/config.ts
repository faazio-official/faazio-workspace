/** Only module allowed to read env. Keeps app code portable. */
import { normalizeMediaCdnBase } from "@/lib/media/mediaUrl";

const env = {
  gatewayUrl: process.env["NEXT_PUBLIC_GATEWAY_URL"]?.replace(/\/+$/, "") ?? "",
  /** Cloudflare R2 media CDN origin (custom domain in front of the public bucket), e.g. https://img.faazio.com. */
  mediaCdnBase: normalizeMediaCdnBase(process.env["NEXT_PUBLIC_MEDIA_CDN_BASE"] ?? ""),
  /** Public legal pages shown on the sign-in screen. */
  termsUrl: process.env["NEXT_PUBLIC_TERMS_URL"]?.trim() ?? "",
  privacyUrl: process.env["NEXT_PUBLIC_PRIVACY_URL"]?.trim() ?? "",
  /** Cloudflare R2 byte-range vector tiles for the India base map (`.pmtiles`). */
  indiaPmtilesUrl: process.env["NEXT_PUBLIC_INDIA_PMTILES_URL"]?.trim() ?? "",
  /** Optional official India national/state boundary GeoJSON overlay. */
  indiaBoundaryGeojsonUrl:
    process.env["NEXT_PUBLIC_INDIA_BOUNDARY_GEOJSON_URL"]?.trim() ?? "",
};

/** Firebase Web project for phone OTP + Cloud Messaging web push (see .env.example). */
const firebase = {
  apiKey: process.env["NEXT_PUBLIC_FIREBASE_API_KEY"] ?? "",
  authDomain: process.env["NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN"] ?? "",
  projectId: process.env["NEXT_PUBLIC_FIREBASE_PROJECT_ID"] ?? "",
  appId: process.env["NEXT_PUBLIC_FIREBASE_APP_ID"] ?? "",
  /** Cloud Messaging Web Push certificate key (Firebase Console → Cloud Messaging → Web Push). */
  vapidKey: process.env["NEXT_PUBLIC_FIREBASE_VAPID_KEY"] ?? "",
  /** Optional — reCAPTCHA Enterprise site key (only when Enterprise is enabled on the project). */
  recaptchaSiteKey: process.env["NEXT_PUBLIC_FIREBASE_RECAPTCHA_SITE_KEY"] ?? "",
} as const;

/** Landing-page legal pages, used when the matching NEXT_PUBLIC_* URL is not set. */
const DEFAULT_TERMS_URL = "https://faazio.com/terms";
const DEFAULT_PRIVACY_URL = "https://faazio.com/privacy";

export const config = {
  appName: "Faazio Partner Portal",
  storageKey: "faazio.portal.v1",
  tcsPercent: 1,
  coinEarnRate: 1, // ops.platform_settings.COIN_EARN_RATE (coins per ₹100)
  coinRedeemRate: 0.5, // ops.platform_settings.COIN_REDEEM_RATE (₹ per coin)
  slaHours: 4,
  /** Go Chi gateway base URL. The browser only talks to the same-origin /api/gateway proxy. */
  gatewayUrl: env.gatewayUrl,
  /** Cloudflare R2 media CDN origin (maps stored `r2:<key>` values to displayable URLs). */
  mediaCdnBase: env.mediaCdnBase,
  /** Terms & Conditions URL, defaulting to the landing page when unset. */
  termsUrl: env.termsUrl || DEFAULT_TERMS_URL,
  /** Privacy Policy URL, defaulting to the landing page when unset. */
  privacyUrl: env.privacyUrl || DEFAULT_PRIVACY_URL,
  /** Cloudflare R2 byte-range vector tiles for the India base map (`.pmtiles`). Empty = grid fallback. */
  indiaPmtilesUrl: env.indiaPmtilesUrl,
  /** Optional India national/state boundary GeoJSON overlay. Empty = no overlay. */
  indiaBoundaryGeojsonUrl: env.indiaBoundaryGeojsonUrl,
  /** Firebase Web project (phone OTP + web push). */
  firebase,
} as const;

/** True when the portal is wired to the live gateway. */
export function remoteConfigured(): boolean {
  return config.gatewayUrl.length > 0;
}
