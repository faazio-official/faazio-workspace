import { useCallback, useEffect, useRef, useState } from 'react';
import { gateway, GatewayHttpError, type Category } from '@/services/api/GatewayClient';
import { categoryToRailItem, type CategoryRailItem } from '@/services/categoryRail';
import type { VendorApp } from '@/services/categoryVendors';
import { readCategoryRail, warmRailIsFresh } from '@/services/startupWarmup';
import { useBootCache } from '@/state/bootCacheStore';
import { useRefreshStore } from '@/state/refreshStore';
import { useLanguageStore } from '@/state/languageStore';

/** Default page size for the header rail. The rail itself is unbounded — this only batches rendering. */
export const HEADER_RAIL_PAGE_SIZE = 8;

export interface PagedRail {
  items: CategoryRailItem[];
  loadMore: () => void;
  hasMore: boolean;
  page: number;
  refreshing: boolean;
  /** False until the first fetch settles — the rail reserves its slot during this window. */
  loaded: boolean;
  /** True when the last fetch failed. The rail decides whether to advertise a retry. */
  error: boolean;
  /** Re-fetch the rail (header affordance). No-op while one is in flight. */
  refresh: () => void;
}

/** Raw curated rows → the chips this rail renders, in the active language and app scope. */
function mapRail(categories: Category[], language: string, app?: VendorApp): CategoryRailItem[] {
  return (
    categories
      .map((c) => categoryToRailItem(c, language))
      // A sub-app-scoped rail shows only that sub-app's own taxonomy — a MAIN_APP_HEADER
      // category belongs to the Home hub rail, never inside Mart or Pharma.
      .filter(
        (c): c is CategoryRailItem => c !== null && (!app || (c.app === app && c.treeApp !== 'MAIN_APP_HEADER')),
      )
  );
}

/**
 * Server-backed header category rail. Fetches the curated active categories
 * (`GET /categories/rail`, superadmin-owned `taxonomy.categories`) once, then pages over the local
 * list until every curated chip is rendered. The rail is unbounded: Mart **and** Pharma categories at
 * any tree level share it and the strip scrolls horizontally, with no fixture fallback — an
 * offline/empty result renders an empty rail. Presentation-agnostic — the rail owns rendering.
 *
 * `app` optionally scopes the rail to one sub-app so a sub-app header never shows another
 * sub-app's chips (the Home hub omits it and may cross sub-apps).
 *
 * The raw rows are read under the splash (`services/startupWarmup.ts`) and reused here for a recent
 * mount, so the header paints its chips on the first frame; the cached rows are raw, so a language
 * switch re-maps them without a request.
 *
 * The rail is a sibling of the Home body in the collapsing header, so it also reads the shared
 * `home` counter: one pull on the body re-fetches the feed and this rail together. A failed refresh
 * keeps the previously loaded chips (never blanks the header); the failure is logged in dev and
 * surfaced through `error` so a dead rail is never mistaken for "no curated categories".
 */
export function usePagedRail(pageSize = HEADER_RAIL_PAGE_SIZE, app?: VendorApp): PagedRail {
  const warmRail = useBootCache((s) => s.categoryRail);
  const [all, setAll] = useState<CategoryRailItem[]>([]);
  const [page, setPage] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const homeTick = useRefreshStore((s) => s.home);
  const bump = useRefreshStore((s) => s.bump);
  const language = useLanguageStore((s) => s.language);
  // The scope the currently-loaded chips belong to. A failure keeps the chips for the same scope
  // and clears them only when the scope genuinely changed, so a transient error never blanks the
  // header (and one app's chips never leak into another app's rail).
  const loadedScope = useRef<{ app: VendorApp | undefined } | null>(null);

  // The splash-warmed rows can land after mount: paint them instead of waiting for the request.
  useEffect(() => {
    if (!warmRail || loaded) return;
    loadedScope.current = { app };
    setAll(mapRail(warmRail, language, app));
    setLoaded(true);
  }, [warmRail, loaded, language, app]);

  useEffect(() => {
    let active = true;
    setPage(0);
    // A recent warm read already answers this mount (and a language switch re-maps it); a pull or a
    // scope change still re-reads.
    const warm = useBootCache.getState().categoryRail;
    if (homeTick === 0 && warm && warmRailIsFresh()) {
      loadedScope.current = { app };
      setError(false);
      setRefreshing(false);
      setLoaded(true);
      setAll(mapRail(warm, language, app));
      return () => {
        active = false;
      };
    }
    readCategoryRail()
      .then((categories) => {
        if (!active) return;
        loadedScope.current = { app };
        setError(false);
        setAll(mapRail(categories, language, app));
      })
      .catch((err) => {
        if (!active) return;
        // Never swallow the failure: a 401/500/offline must be diagnosable, not an empty rail that
        // looks like "no curated categories". Dev logs only; no token/PII is logged.
        if (__DEV__) {
          console.warn(`[rail] fetchCategoryRail failed (app=${app ?? 'HOME'})`, err);
        }
        const scopeChanged = loadedScope.current?.app !== app;
        loadedScope.current = { app };
        // A rail the caller may not read (signed out) or that the admin has emptied is "not
        // available", not a failure: a Retry chip there can never succeed and reads as a broken
        // header. Real network/5xx failures keep the retry affordance.
        const unavailable = err instanceof GatewayHttpError && err.status === 401;
        setError(!unavailable);
        if (scopeChanged) setAll([]);
      })
      .finally(() => {
        if (active) {
          setRefreshing(false);
          setLoaded(true);
        }
      });
    return () => {
      active = false;
    };
  }, [app, homeTick, language]);

  const items = all.slice(0, (page + 1) * pageSize);

  const loadMore = useCallback(() => {
    setPage((p) => ((p + 1) * pageSize >= all.length ? p : p + 1));
  }, [all.length, pageSize]);

  const refresh = useCallback(() => {
    if (refreshing) return;
    setRefreshing(true);
    bump('home');
  }, [refreshing, bump]);

  const hasMore = (page + 1) * pageSize < all.length;

  return { items, loadMore, hasMore, page, refreshing, loaded, error, refresh };
}
