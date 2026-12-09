import { useCallback, useEffect, useRef, useState } from 'react';
import {
  gateway,
  GatewayHttpError,
  GatewayOfflineError,
  type HomeFeedSection,
} from '@/services/api/GatewayClient';
import { readHomeFeed, warmFeedIsFresh } from '@/services/startupWarmup';
import { useBootCache } from '@/state/bootCacheStore';
import { useRefreshStore } from '@/state/refreshStore';
import { useServiceabilityStore } from '@/state/serviceabilityStore';

/**
 * A Home feed section joined with its resolved rows (SDUI doc + catalog/store join).
 * `stores` is populated for restaurant rails (sections that carry `storeIds`).
 */
export type { HomeFeedSection };

export interface HomeFeedState {
  feed: HomeFeedSection[] | null;
  loading: boolean;
  error: boolean;
  /**
   * The gateway code behind `error` — `sdui_unavailable` when the feed compiled to a 503,
   * `http_<status>` for any other envelope, `offline` when the gateway is disabled — or null when
   * the failure carried no answer (a dropped radio). The retry copy keys on it so a server outage is
   * not described as the shopper's connection.
   */
  errorCode: string | null;
  /** True while a manual pull-to-refresh is in flight (the initial load shows the skeleton). */
  refreshing: boolean;
  /** Re-fetch the feed and signal the sibling header rail to re-fetch too. No-op while in flight. */
  refresh: () => void;
  /** Retry the failed read (empty/error state affordance). */
  reload: () => void;
}

/**
 * Server-driven Home SDUI doc. Returns the ordered sections the gateway compiles
 * (one `admins.sdui_layout_versions` document per vertical/screen/district, joined to Postgres
 * catalog and stores). No local fixture doc is substituted: while
 * the read is in flight and nothing warm exists `feed` is null and `loading` is true, and a failed
 * read surfaces `error` so the screen can show an honest empty/error state instead of fixtures.
 *
 * The read starts under the splash (`services/startupWarmup.ts`), so on a normal launch the first
 * frame already carries rows and no skeleton is shown. A pull (or retry) bumps the shared `home`
 * counter, which both this hook and the header category rail read, so one gesture refreshes the feed
 * and its sibling rail together. A failed refresh keeps the previously loaded rows (never blanks)
 * and only flips `error`.
 */
export function useHomeFeed(): HomeFeedState {
  const warmFeed = useBootCache((s) => s.homeFeed);
  const [feed, setFeed] = useState<HomeFeedSection[] | null>(warmFeed);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const homeTick = useRefreshStore((s) => s.home);
  const bump = useRefreshStore((s) => s.bump);

  // The splash-warmed read can land after Home mounted: adopt it so the skeleton gives way to rows.
  useEffect(() => {
    if (warmFeed) setFeed((current) => current ?? warmFeed);
  }, [warmFeed]);

  // A district change is a different catalogue context: re-read the feed instead of keeping the
  // previous district's rows (the splash gate and coverage check already decide whether that
  // district is serviceable). The first district seen on boot is what the warm read used.
  const districtCode = useServiceabilityStore((s) => s.districtCode);
  const lastDistrict = useRef<string | null>(null);
  useEffect(() => {
    if (!districtCode || lastDistrict.current === districtCode) return;
    const changed = lastDistrict.current !== null;
    lastDistrict.current = districtCode;
    // A district change also invalidates the warm copy: it was compiled for the district we just
    // left, so serving it under the new one would show another district's rails on first paint.
    if (changed) useBootCache.getState().clear();
    if (changed) bump('home');
  }, [districtCode, bump]);

  useEffect(() => {
    if (!gateway.remoteEnabled) {
      setLoading(false);
      setError(false);
      setRefreshing(false);
      return;
    }
    // A recent warm read already answers this mount; a pull/retry always re-reads.
    const servedByWarm = homeTick === 0 && warmFeedIsFresh() && useBootCache.getState().homeFeed !== null;
    let active = true;
    setError(false);
    setErrorCode(null);
    if (!servedByWarm) setLoading(true);
    readHomeFeed(homeTick > 0)
      .then((sections) => {
        if (!active) return;
        setFeed(sections);
      })
      .catch((err: unknown) => {
        if (!active) return;
        // Keep the previously loaded rows so a failed pull never blanks the page; say why it failed.
        setError(true);
        setErrorCode(gatewayErrorCode(err));
        // A warm copy rebuilt from an older document must not outlive the read that failed: clear
        // its freshness stamp (the rows stay on screen for this failure, but the next mount re-reads
        // instead of serving a 60s-old feed that masks a 503).
        useBootCache.setState({ homeFeedAt: 0 });
      })
      .finally(() => {
        if (!active) return;
        setLoading(false);
        setRefreshing(false);
      });
    return () => {
      active = false;
    };
  }, [homeTick]);

  const refresh = useCallback(() => {
    if (refreshing) return;
    setRefreshing(true);
    bump('home');
  }, [refreshing, bump]);

  const reload = useCallback(() => bump('home'), [bump]);

  return { feed, loading, error, errorCode, refreshing, refresh, reload };
}

/** The envelope code a failed read carries (`sdui_unavailable`, `offline`), or null when unanswered. */
function gatewayErrorCode(reason: unknown): string | null {
  if (reason instanceof GatewayHttpError) return reason.code ?? `http_${reason.status}`;
  if (reason instanceof GatewayOfflineError) return 'offline';
  return null;
}
