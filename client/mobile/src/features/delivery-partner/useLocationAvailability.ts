import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  getLocationAuthorizationStatus,
  isLocationServicesEnabled,
} from '@/services/location';

/** Why the rider's live position is unavailable, or null when it is fine. */
export type LocationIssue = 'denied' | 'services-off' | null;

const RECHECK_MS = 20_000;

/**
 * Watches the device's location availability without ever prompting: a rider whose permission is
 * revoked (or whose GPS is switched off) mid-shift is told immediately instead of silently going
 * invisible to dispatch. Re-checks on foreground and on a slow timer while mounted.
 */
export function useLocationAvailability(): LocationIssue {
  const [issue, setIssue] = useState<LocationIssue>(null);
  const mounted = useRef(true);

  const check = useCallback(async () => {
    try {
      const enabled = await isLocationServicesEnabled();
      if (!mounted.current) return;
      if (!enabled) {
        setIssue('services-off');
        return;
      }
      const access = await getLocationAuthorizationStatus();
      if (!mounted.current) return;
      setIssue(access === 'granted' ? null : 'denied');
    } catch {
      if (mounted.current) setIssue('denied');
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void check();
    const timer = setInterval(() => void check(), RECHECK_MS);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void check();
    });
    return () => {
      mounted.current = false;
      clearInterval(timer);
      sub.remove();
    };
  }, [check]);

  return issue;
}