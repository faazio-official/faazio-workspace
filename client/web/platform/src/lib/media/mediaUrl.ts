const LEGACY_MEDIA_HOST = "img.faazio.in";
const CURRENT_MEDIA_HOST = "img.faazio.com";

export function normalizeMediaCdnBase(value: string): string {
  const base = value.trim().replace(/\/+$/, "");
  if (!base) return "";
  return normalizeMediaUrl(base).replace(/\/+$/, "");
}

export function normalizeMediaUrl(value: string): string {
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

export function normalizeMediaUrls<T>(value: T): T {
  if (typeof value === "string") return normalizeMediaUrl(value) as T;
  if (Array.isArray(value)) {
    let normalized: unknown[] | null = null;
    for (let index = 0; index < value.length; index += 1) {
      const entry = value[index];
      const next = normalizeMediaUrls(entry);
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
      const next = normalizeMediaUrls(entry);
      if (!normalized && next !== entry) normalized = { ...(value as Record<string, unknown>) };
      if (normalized) normalized[key] = next;
    }
    return (normalized ?? value) as T;
  }
  return value;
}
