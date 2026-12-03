import { useEffect } from 'react';
import type { VerticalKey } from '@data/districts';
import { gateway } from '@/services/api/GatewayClient';
import { useServiceabilityStore } from '@/state/serviceabilityStore';

/**
 * District vertical gate for a sub-app's home screen (0178). `blocked` is true only when the coverage
 * read has settled and it explicitly says the vertical is switched off for the matched district — an
 * unknown/unreported district (`verticals === null`), an offline read or a failed check never blocks.
 *
 * While blocked, the mount counts one visit (POST /geo/district-verticals/view) so the super admin's
 * district-admins board shows how many customers were turned away. Best effort: the notice renders
 * regardless of the request's outcome.
 */
export function useVerticalGate(vertical: VerticalKey): {
  blocked: boolean;
  districtCode: string | null;
  refresh: () => Promise<void>;
} {
  const status = useServiceabilityStore((s) => s.status);
  const verticals = useServiceabilityStore((s) => s.verticals);
  const districtCode = useServiceabilityStore((s) => s.districtCode);
  const check = useServiceabilityStore((s) => s.check);
  const blocked = status === 'serviceable' && verticals?.[vertical] === false;

  useEffect(() => {
    if (!blocked || !districtCode) return;
    void gateway.recordVerticalUnavailableView(districtCode, vertical).catch(() => undefined);
  }, [blocked, districtCode, vertical]);

  return {
    blocked,
    districtCode,
    refresh: async () => {
      await check(true);
    },
  };
}
