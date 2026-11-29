import { create } from 'zustand';
import type { Category, HomeFeedSection } from '@/services/api/GatewayClient';

/**
 * How long a splash-warmed read may stand in for a mount-time fetch. Inside the window the Home
 * body paints from the warm result without a duplicate request; past it the reading surface
 * re-fetches (and keeps the warm rows on screen while it does).
 */
export const BOOT_FEED_TTL_MS = 60_000;
export const BOOT_RAIL_TTL_MS = 5 * 60_000;

interface BootCacheState {
  /** Home feed sections read while the splash was up (null until the first read lands). */
  homeFeed: HomeFeedSection[] | null;
  /** `Date.now()` of the last `homeFeed` write; 0 when nothing was ever read. */
  homeFeedAt: number;
  /** Curated category rail rows read while the splash was up. */
  categoryRail: Category[] | null;
  categoryRailAt: number;
  setHomeFeed: (feed: HomeFeedSection[]) => void;
  setCategoryRail: (rail: Category[]) => void;
  clear: () => void;
}

/**
 * In-memory cache for the reads fired under the splash (see `services/startupWarmup.ts`).
 *
 * The splash covers a few seconds of network the app used to spend after Home mounted, so those
 * reads start as soon as JS runs and their results land here. The Home hooks seed from this store,
 * which lets the first frame carry real rows and reserves the skeleton for a genuinely cold read.
 * Session-scoped, never persisted, and `clear()`d on sign-out so one account's feed is never
 * painted for the next.
 */
export const useBootCache = create<BootCacheState>()((set) => ({
  homeFeed: null,
  homeFeedAt: 0,
  categoryRail: null,
  categoryRailAt: 0,
  setHomeFeed: (feed) => set({ homeFeed: feed, homeFeedAt: Date.now() }),
  setCategoryRail: (rail) => set({ categoryRail: rail, categoryRailAt: Date.now() }),
  clear: () => set({ homeFeed: null, homeFeedAt: 0, categoryRail: null, categoryRailAt: 0 }),
}));

/** True while a warm result is recent enough to paint instead of re-reading on mount. */
export function bootCacheFresh(at: number, ttlMs: number): boolean {
  return at > 0 && Date.now() - at < ttlMs;
}
