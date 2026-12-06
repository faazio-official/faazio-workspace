// Canonical media origin. img.faazio.com is the Cloudflare custom domain attached to the public R2
// bucket; img.faazio.in is the retired host that old rows still carry. Records written before the
// custom domain existed hold `https://api.faazio.com/assets/<key>` (a presigned 302), so those are
// rewritten onto the CDN origin too whenever a CDN base is configured.
const LEGACY_MEDIA_HOST = "img.faazio.in";
const CURRENT_MEDIA_HOST = "img.faazio.com";
const GATEWAY_MEDIA_HOST = "api.faazio.com";
const ASSET_PATH_PREFIX = "/assets/";

export function normalizeMediaCdnBase(value: string): string {
  const base = value.trim().replace(/\/+$/, "");
  if (!base) return "";
  return normalizeMediaUrl(base).replace(/\/+$/, "");
}

/**
 * Rewrites one persisted media URL: the retired host moves to the current CDN host, and a gateway
 * `/assets/<key>` reference moves to `<cdnBase>/<key>` when cdnBase is configured.
 */
export function normalizeMediaUrl(value: string, cdnBase = ""): string {
  if (!value) return value;
  const hostFixed = rewriteLegacyHost(value);
  const base = normalizeMediaCdnBase(cdnBase);
  if (!base) return hostFixed;
  const key = gatewayAssetKey(hostFixed);
  return key ? `${base}/${key}` : hostFixed;
}

export function normalizeMediaUrls<T>(value: T, cdnBase = ""): T {
  if (typeof value === "string") return normalizeMediaUrl(value, cdnBase) as T;
  if (Array.isArray(value)) {
    let normalized: unknown[] | null = null;
    for (let index = 0; index < value.length; index += 1) {
      const entry = value[index];
      const next = normalizeMediaUrls(entry, cdnBase);
      if (normalized) {
        normalized.push(next);
      } else if (next !== entry) {
        normalized = value.slice(0, index);
        normalized.push(next);
      }
    }
    return (normalized ?? value) as T;
  }
  if (value && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    let normalized: Record<string, unknown> | null = null;
    for (const [key, entry] of Object.entries(value)) {
      const next = normalizeMediaUrls(entry, cdnBase);
      if (!normalized && next !== entry) normalized = { ...(value as Record<string, unknown>) };
      if (normalized) normalized[key] = next;
    }
    return (normalized ?? value) as T;
  }
  return value;
}

function rewriteLegacyHost(value: string): string {
  if (!value.includes(LEGACY_MEDIA_HOST)) return value;
  try {
    const url = new URL(value);
    if (url.hostname !== LEGACY_MEDIA_HOST) return value;
    url.hostname = CURRENT_MEDIA_HOST;
    return url.toString();
  } catch {
    return value;
  }
}

/** The R2 object key behind a gateway `/assets/<key>` reference, or null for any other URL. */
function gatewayAssetKey(value: string): string | null {
  if (value.startsWith(ASSET_PATH_PREFIX)) {
    return value.slice(ASSET_PATH_PREFIX.length) || null;
  }
  try {
    const url = new URL(value);
    if (url.hostname !== GATEWAY_MEDIA_HOST) return null;
    if (!url.pathname.startsWith(ASSET_PATH_PREFIX)) return null;
    return url.pathname.slice(ASSET_PATH_PREFIX.length) || null;
  } catch {
    return null;
  }
}
