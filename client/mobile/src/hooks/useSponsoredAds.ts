import { useCallback, useEffect, useRef, useState } from 'react';
import { gateway, type SponsoredProduct } from '@/services/api/GatewayClient';
import { setLastClickedSlotId } from '@/services/adsAttribution';
import {
  alreadyViewed,
  claimDone,
  deviceId as getDeviceId,
  istDay,
  markClaimDone,
  markViewed,
} from '@/services/adsLedger';

/**
 * The one paid-ads pipeline shared by every shelf that reads `GET /ads/live`: the LIVE fill for a
 * placement (optionally scoped to the shopper's district), closed-loop impression reporting, and the
 * billable click. Callers own layout only — Home's carousel and `SponsoredRail` both mount this, so
 * measurement (and the guest→login claim) can never drift between surfaces.
 */
export function useSponsoredAds(placement: string, district?: string, enabled = true) {
  const [products, setProducts] = useState<SponsoredProduct[]>([]);
  // The anonymous device id powers guest measurement and the same-day sign-in merge.
  const deviceRef = useRef<string | null>(null);

  useEffect(() => {
    // A curated shelf (authored SDUI rows) is not a live placement: it never reads or measures the
    // ad plane, so the section always renders exactly what the admin published.
    if (!enabled) {
      setProducts([]);
      return;
    }
    let active = true;
    gateway
      .getSponsoredProducts(placement, district)
      .then((rows) => {
        if (active) setProducts(rows);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [placement, district, enabled]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const device = await getDeviceId();
      if (!active) return;
      deviceRef.current = device;
      // Claim this device's IST-day view/click keys onto the account once the shopper is signed in,
      // so a guest→login switch never records a duplicate view or double-bills a click.
      if (typeof gateway.authStatus === 'function') {
        const status = await gateway.authStatus();
        if (!active || (status !== 'enterprise' && status !== 'dev-bypass')) return;
        const day = istDay();
        if (await claimDone(device, day)) return;
        const claimed = await gateway.claimAdEvents?.(device);
        if (claimed) await markClaimDone(device, day);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Closed-loop ads: report one impression per rendered slot per IST day, guarded locally so a
  // re-render never re-POSTs (the server additionally de-dupes per user/device + slot + day). A slot
  // is only marked as reported once the ad-server confirms it, so a failed send can retry on remount.
  const reported = useRef<Set<string>>(new Set());
  useEffect(() => {
    let active = true;
    void (async () => {
      const device = await getDeviceId();
      const day = istDay();
      for (const p of products) {
        if (!active) return;
        if (!p.slotId || reported.current.has(p.slotId)) continue;
        if (await alreadyViewed(p.slotId, day)) {
          reported.current.add(p.slotId);
          continue;
        }
        const sent = await gateway.recordAdEvent(p.slotId, 'impression', device);
        if (!active) return;
        if (sent) {
          reported.current.add(p.slotId);
          await markViewed(p.slotId, day);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [products]);

  // A tap records the (billable, deduped) click and remembers the slot so checkout can attribute
  // the conversion. The device id lets a signed-out tap still be measured and billed exactly once.
  const reportClick = useCallback((product: SponsoredProduct) => {
    void (async () => {
      const device = deviceRef.current ?? (await getDeviceId());
      await gateway.recordAdEvent(product.slotId, 'click', device);
    })();
    setLastClickedSlotId(product.slotId);
  }, []);

  return { products, reportClick };
}
