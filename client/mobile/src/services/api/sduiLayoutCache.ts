import AsyncStorage from '@react-native-async-storage/async-storage';
import { Image } from 'react-native';
import type { SduiScreenLayout } from './sduiLayout';

/**
 * Device-local copy of the last good SDUI layout, so a cold start paints the published hero from
 * disk before any network round trip. It is a render hint, never an authority: the server layout
 * replaces it as soon as the conditional GET answers, and a copy is dropped once it is older than
 * MAX_AGE_MS so a stale poster cannot survive an offline session indefinitely.
 *
 * The layout is public (published promo copy + media URLs), so AsyncStorage is acceptable here;
 * nothing personal is stored. The stored ETag lets the first revalidation after a cold start be a
 * bodyless 304 when nothing was published since.
 */
const PREFIX = 'faazio:sdui:layout:v1:';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface CachedLayout {
  layout: SduiScreenLayout;
  etag: string | null;
  cachedAt: number;
}

/**
 * One entry per scope and language: a district change reads its own entry instead of another
 * district's hero, and a language switch reads its own copy instead of painting the previous
 * language's header and hero from disk before the network answers. The server scopes its ETag the same
 * way (`localeTag`), so a stored ETag only ever revalidates its own language.
 */
export function layoutStorageKey(
  vertical: string,
  screen: string,
  districtId?: string,
  language = 'en',
): string {
  return `${PREFIX}${vertical}:${screen}:${districtId || 'PAN_INDIA'}:${language || 'en'}`;
}

export async function readCachedLayout(key: string): Promise<CachedLayout | null> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedLayout> | null;
    if (!parsed?.layout || typeof parsed.cachedAt !== 'number') return null;
    if (Date.now() - parsed.cachedAt > MAX_AGE_MS) return null;
    return {
      layout: parsed.layout,
      etag: typeof parsed.etag === 'string' ? parsed.etag : null,
      cachedAt: parsed.cachedAt,
    };
  } catch {
    return null;
  }
}

/** Best-effort: a storage failure only costs the next cold start its head start. */
export async function writeCachedLayout(
  key: string,
  layout: SduiScreenLayout,
  etag: string | null,
): Promise<void> {
  try {
    await AsyncStorage.setItem(
      key,
      JSON.stringify({ layout, etag: etag ?? null, cachedAt: Date.now() } satisfies CachedLayout),
    );
  } catch {
    // ignore — the network copy is still on screen
  }
}

/**
 * Warm the image cache for every hero poster the layout can show, so the download overlaps the
 * render instead of starting after it. Failures are ignored: the card's own <Image> retries.
 */
export function prefetchLayoutImages(layout: SduiScreenLayout): void {
  const urls = new Set<string>();
  for (const widget of layout.widgets) {
    if (widget.media?.url) urls.add(widget.media.url);
    if (widget.media?.fallback_image_url) urls.add(widget.media.fallback_image_url);
  }
  for (const url of urls) {
    Image.prefetch(url).catch(() => {});
  }
}
