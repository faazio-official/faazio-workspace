import { gateway, type Category, type HomeFeedSection } from '@/services/api/GatewayClient';
import { parseScreenLayout } from '@/services/api/sduiLayout';
import {
  layoutStorageKey,
  prefetchLayoutImages,
  readCachedLayout,
  writeCachedLayout,
} from '@/services/api/sduiLayoutCache';
import { BOOT_FEED_TTL_MS, BOOT_RAIL_TTL_MS, bootCacheFresh, useBootCache } from '@/state/bootCacheStore';
import { useLanguageStore } from '@/state/languageStore';

/**
 * The Home reads that used to start only after Home mounted, fired while the splash is still up.
 *
 * JS starts under splash layer 2 (the native layer 1 splash precedes it), so this is the earliest
 * moment a request can leave the device. The splash window — 3 s minimum — is spent on the reads
 * the first frame needs: the Home feed, the category rail, and the hero layout with its poster
 * images. Results land in `bootCacheStore`, so Home paints real rows on mount instead of a skeleton.
 */

let feedInFlight: Promise<HomeFeedSection[]> | null = null;
let railInFlight: Promise<Category[]> | null = null;
/** Sequence guards: a slower earlier read must never overwrite a newer one in the cache. */
let feedSeq = 0;
let feedWritten = 0;
let railSeq = 0;
let railWritten = 0;
let layoutInFlight: Promise<void> | null = null;

/**
 * Read the Home feed, reusing the in-flight splash read. `force` starts a fresh request (a pull to
 * refresh must never be answered from the warm one).
 */
export function readHomeFeed(force = false): Promise<HomeFeedSection[]> {
  if (!force && feedInFlight) return feedInFlight;
  const seq = ++feedSeq;
  const request = gateway.getHomeFeed().then((sections) => {
    if (seq >= feedWritten) {
      feedWritten = seq;
      useBootCache.getState().setHomeFeed(sections);
    }
    return sections;
  });
  feedInFlight = request;
  void request
    .catch(() => undefined)
    .then(() => {
      if (feedInFlight === request) feedInFlight = null;
    });
  return request;
}

/** Read the curated category rail (raw rows; the rail hook applies its own language/audience map). */
export function readCategoryRail(force = false): Promise<Category[]> {
  if (!force && railInFlight) return railInFlight;
  const seq = ++railSeq;
  const request = gateway.fetchCategoryRail().then((rows) => {
    if (seq >= railWritten) {
      railWritten = seq;
      useBootCache.getState().setCategoryRail(rows);
    }
    return rows;
  });
  railInFlight = request;
  void request
    .catch(() => undefined)
    .then(() => {
      if (railInFlight === request) railInFlight = null;
    });
  return request;
}

/**
 * Warm the Home hero: revalidate the disk-cached SDUI layout (a bodyless 304 when nothing was
 * published) and start the poster download, so the poster is decoded before Home mounts. The Home
 * hero also writes this cache on mount; both use the same key, so whichever lands first wins.
 */
function warmHomeLayout(): Promise<void> {
  if (layoutInFlight) return layoutInFlight;
  // The hydrated language is already applied before the app renders (App.tsx awaits it with the other
  // stores), so the warm read uses the same disk key the Home hero will read.
  const key = layoutStorageKey('home', 'home', undefined, useLanguageStore.getState().language);
  const run = (async () => {
    const cached = await readCachedLayout(key);
    const res = await gateway.getSduiLayout('home', 'home', undefined, cached?.etag ?? null);
    if (res.notModified) {
      if (cached) prefetchLayoutImages(cached.layout);
      return;
    }
    const parsed = parseScreenLayout(res.layout);
    if (!parsed) return;
    prefetchLayoutImages(parsed);
    await writeCachedLayout(key, parsed, res.etag ?? null);
  })().finally(() => {
    layoutInFlight = null;
  });
  layoutInFlight = run;
  return run;
}

/**
 * Fire every first-frame read now, while the splash is up. Best-effort and idempotent: a failure
 * only costs the reading surface its head start, and the hooks re-read on their own.
 */
export function warmSplashReads(): void {
  if (!gateway.remoteEnabled) return;
  void readHomeFeed().catch(() => undefined);
  void readCategoryRail().catch(() => undefined);
  void warmHomeLayout().catch(() => undefined);
}

/** Whether the warm feed/rail may still stand in for a mount-time fetch. */
export const warmFeedIsFresh = (): boolean =>
  bootCacheFresh(useBootCache.getState().homeFeedAt, BOOT_FEED_TTL_MS);

export const warmRailIsFresh = (): boolean =>
  bootCacheFresh(useBootCache.getState().categoryRailAt, BOOT_RAIL_TTL_MS);
