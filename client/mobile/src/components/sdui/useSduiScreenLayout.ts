import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { gateway } from '@/services/api/GatewayClient';
import { useLanguageStore } from '@/state/languageStore';
import { parseScreenLayout, type SduiScreenLayout } from '@/services/api/sduiLayout';
import {
  layoutStorageKey,
  prefetchLayoutImages,
  readCachedLayout,
  writeCachedLayout,
} from '@/services/api/sduiLayoutCache';

/**
 * Poll cadence while the host screen is focused and the app is in the foreground. Each tick is a
 * conditional GET, so an unchanged layout costs a bodyless 304 and a publish lands within this
 * window. Polling stops entirely when the screen loses focus or the app backgrounds, which keeps the
 * cost off low-end devices.
 */
const REFRESH_MS = 30_000;

interface State {
  layout: SduiScreenLayout | null;
  /** Measured server clock offset in ms (server time minus device time). */
  clockOffset: number;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

const IDLE: State = { layout: null, clockOffset: 0, error: null, loading: false, reload: () => {} };

/**
 * Fetches the SDUI screen layout and keeps a server-corrected clock.
 *
 * Expiry must not trust the device clock - a user can change it. Every full fetch records
 * `server_timestamp_utc - Date.now()` and "now" is derived from that offset. A publish is picked up
 * on the next focused poll, on screen focus, on foreground and on an explicit `reload`, so a
 * published takedown lands quickly without a cold start. Pass `null` as the vertical to opt out (a
 * host that is handed an already-fetched layout must not poll the same scope twice).
 */
export function useSduiScreenLayout(
  vertical: string | null,
  screen: string,
  districtId?: string,
): State {
  const focused = useIsFocused();
  // The server compiles one layout per language, and scopes its ETag the same way, so the store's
  // language is part of every read and of the disk key: a switch refetches instead of replaying the
  // previous language's header and hero.
  const language = useLanguageStore((s) => s.language);
  const [layout, setLayout] = useState<SduiScreenLayout | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(vertical !== null);
  const [clockOffset, setClockOffset] = useState(0);
  const mounted = useRef(true);
  const focusedRef = useRef(focused);
  const wasFocused = useRef(focused);
  const etag = useRef<string | null>(null);
  const inFlight = useRef(false);

  focusedRef.current = focused;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(
    async (force = false) => {
      if (vertical === null || inFlight.current) return;
      inFlight.current = true;
      try {
        const res = await gateway.getSduiLayout(
          vertical,
          screen,
          districtId,
          force ? null : etag.current,
        );
        etag.current = res.etag ?? etag.current;
        if (res.notModified) {
          if (mounted.current) setError(null);
          return;
        }
        const parsed = parseScreenLayout(res.layout);
        if (!parsed) throw new Error('layout_payload_invalid');
        const serverTime = Date.parse(parsed.server_timestamp_utc);
        if (!Number.isNaN(serverTime) && mounted.current) setClockOffset(serverTime - Date.now());
        if (mounted.current) {
          setLayout(parsed);
          setError(null);
        }
        // Overlap the poster download with the render, and keep the validated copy for the next
        // cold start (both best-effort; neither can fail the read).
        prefetchLayoutImages(parsed);
        void writeCachedLayout(layoutStorageKey(vertical, screen, districtId, language), parsed, etag.current);
      } catch (err) {
        if (mounted.current) setError(err instanceof Error ? err.message : 'layout_unavailable');
      } finally {
        inFlight.current = false;
        if (mounted.current) setLoading(false);
      }
    },
    [vertical, screen, districtId, language],
  );

  // Cold start: paint the last validated layout from disk immediately, then revalidate in the
  // background. The stored ETag makes that revalidation a bodyless 304 when nothing was published.
  useEffect(() => {
    if (vertical === null) return;
    const key = layoutStorageKey(vertical, screen, districtId, language);
    let cancelled = false;
    void readCachedLayout(key).then((cached) => {
      if (cancelled || !cached) return;
      // Never let a disk copy overwrite a fresher network read that already landed.
      setLayout((current) => current ?? cached.layout);
      if (!etag.current) etag.current = cached.etag;
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [vertical, screen, districtId, language]);

  useEffect(() => {
    if (vertical === null) {
      etag.current = null;
      setLayout(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    void load();
  }, [load, vertical]);

  useEffect(() => {
    if (vertical === null || !focused) return;
    const id = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(id);
  }, [load, vertical, focused]);

  // Returning to the screen (tab switch) refreshes immediately instead of waiting for the next tick.
  useEffect(() => {
    const regained = focused && !wasFocused.current;
    wasFocused.current = focused;
    if (regained) void load();
  }, [focused, load]);

  useEffect(() => {
    if (vertical === null) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && focusedRef.current) void load();
    });
    return () => sub.remove();
  }, [load, vertical]);

  if (vertical === null) return IDLE;

  return { layout, clockOffset, error, loading, reload: () => void load(true) };
}
