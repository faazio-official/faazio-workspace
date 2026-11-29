import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { gateway } from '@/services/api/GatewayClient';
import { parseScreenLayout, type SduiScreenLayout } from '@/services/api/sduiLayout';

/** The layout TTL the gateway serves; refetching on it is the mid-session kill switch. */
const REFRESH_MS = 60_000;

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
 * Expiry must not trust the device clock - a user can change it. Every fetch records
 * `server_timestamp_utc - Date.now()` and "now" is derived from that offset, refreshing at
 * the TTL and whenever the app returns to the foreground so a published takedown lands
 * within one cycle. Pass `null` as the vertical to opt out (a host that is handed an
 * already-fetched layout must not poll the same scope twice).
 */
export function useSduiScreenLayout(
  vertical: string | null,
  screen: string,
  districtId?: string,
): State {
  const [layout, setLayout] = useState<SduiScreenLayout | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(vertical !== null);
  const [clockOffset, setClockOffset] = useState(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    if (vertical === null) return;
    try {
      const raw = await gateway.getSduiLayout(vertical, screen, districtId);
      const parsed = parseScreenLayout(raw);
      if (!parsed) throw new Error('layout_payload_invalid');
      const serverTime = Date.parse(parsed.server_timestamp_utc);
      if (!Number.isNaN(serverTime) && mounted.current) setClockOffset(serverTime - Date.now());
      if (mounted.current) {
        setLayout(parsed);
        setError(null);
      }
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : 'layout_unavailable');
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [vertical, screen, districtId]);

  useEffect(() => {
    if (vertical === null) {
      setLayout(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    void load();
  }, [load, vertical]);

  useEffect(() => {
    if (vertical === null) return;
    const id = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(id);
  }, [load, vertical]);

  useEffect(() => {
    if (vertical === null) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void load();
    });
    return () => sub.remove();
  }, [load, vertical]);

  if (vertical === null) return IDLE;

  return { layout, clockOffset, error, loading, reload: () => void load() };
}
