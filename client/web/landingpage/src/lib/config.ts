/**
 * Landing-page environment — the only module that reads env, so app code stays portable.
 *
 * Mirrors `client/web/platform/src/lib/config.ts` (the Partner Portal): one gateway origin, read on
 * the server, with a hard default so the site works with no configuration at all.
 *
 * Two different env conventions meet here because the two runtimes differ:
 *   - `GATEWAY_URL`         server runtime value; `VITE_GATEWAY_URL` is the browser build fallback.
 *   - `VITE_GATEWAY_URL`    browser build fallback for local dev (Vite inlines `VITE_*`).
 *   - `VITE_GOOGLE_MAPS_API_KEY` build-time, public (referrer-restricted) — browser only.
 *
 * No secret belongs here. The landing page never authenticates: the public seller routes are open,
 * so there is no token, cookie or credential to configure.
 */

/** Production gateway, behind Cloudflare. */
export const DEFAULT_GATEWAY_URL = "https://api.faazio.com";

/** Trim a value and drop a trailing slash so `${base}/path` never doubles up. */
function origin(value: string | undefined): string {
  return (value ?? "").trim().replace(/\/+$/, "");
}

/**
 * Gateway origin the browser client calls for public seller application routes.
 *
 * Resolved at call time. Uses the server runtime origin when set, then a browser build fallback, and
 * finally production so a missing value does not silently disable the seller application.
 */
export function gatewayUrl(): string {
  if (typeof process !== "undefined" && process.env) {
    const server = origin(process.env["GATEWAY_URL"]);
    if (server) return server;
  }
  const env = import.meta.env as Record<string, string | boolean | undefined>;
  const rawBuild = env["VITE_GATEWAY_URL"];
  const build = origin(typeof rawBuild === "string" ? rawBuild : undefined);
  if (build) return build;
  // Only a production build may fall back to the live gateway; a dev/test build that forgets the
  // env must fail loudly instead of silently submitting seller applications to production.
  if (env["PROD"] === true || env["MODE"] === "production") return DEFAULT_GATEWAY_URL;
  throw new Error(
    "VITE_GATEWAY_URL is not set: non-production landing builds must not fall back to production (set it in .env.local)",
  );
}

/**
 * Public Google Maps JS key (Maps JS + Places), restricted by HTTP referrer in the Cloudflare/Google
 * console. Absent → the map panel is not rendered and a shop cannot be pinned.
 */
export function mapsKey(): string | undefined {
  const key = (import.meta.env as Record<string, string | undefined>)["VITE_GOOGLE_MAPS_API_KEY"];
  const trimmed = (key ?? "").trim();
  // Placeholder values (e.g. `test`) pass the non-empty check but make Maps call `gm_authFailure`
  // with a console error; treating them as absent lets the picker show its phone/email fallback.
  if (!trimmed || !trimmed.startsWith("AIza")) {
    // A production build must not silently ship without a working map key: warn loudly so the
    // deploy log shows the map is in the ENV_MISSING_KEY state rather than looking configured.
    if (import.meta.env.PROD) {
      console.warn(
        "[landing] VITE_GOOGLE_MAPS_API_KEY is missing or invalid: interactive map disabled (ENV_MISSING_KEY)",
      );
    }
    return undefined;
  }
  return trimmed;
}
