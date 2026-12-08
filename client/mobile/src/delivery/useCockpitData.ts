import { useCallback, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { gateway, type DeliveryPartnerRider } from '@/services/api/GatewayClient';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { deliveryNavigationRef } from '@/features/delivery-partner/navigationRef';
import { useCockpitStore, EMPTY_SUMMARY } from '@/state/deliveryCockpitStore';

/**
 * One focus-scoped loader for the rider cockpit: rider profile + shift + orders + earnings ledger.
 * Everything lands in the shared store so the Feed, Pocket, More, the HUD and the cockpit agree.
 */
export function useCockpitData() {
  const riderFromStore = useDeliveryPartnerStore((s) => s.rider);
  const setRider = useDeliveryPartnerStore((s) => s.setRider);
  const setOnline = useDeliveryPartnerStore((s) => s.setOnline);
  const setUnread = useDeliveryPartnerStore((s) => s.setUnread);
  const setOrders = useCockpitStore((s) => s.setOrders);
  const setShift = useCockpitStore((s) => s.setShift);
  const setPayouts = useCockpitStore((s) => s.setPayouts);
  const setSummary = useCockpitStore((s) => s.setSummary);
  const [rider, setLocalRider] = useState<DeliveryPartnerRider | null>(riderFromStore);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const me = await gateway.getDeliveryPartnerMe();
      setRider(me);
      setLocalRider(me);
      setOnline(me.isAvailable);
      if (me.status !== 'ACTIVE') {
        setOrders([]);
        if (deliveryNavigationRef.isReady()) {
          deliveryNavigationRef.reset({ index: 0, routes: [{ name: 'SubmissionSuccess' }] });
        }
        return;
      }
      const [orders, shift, payouts, summary, unread] = await Promise.all([
        gateway.getActiveDeliveryOrders(),
        gateway.getDeliveryShiftSummary().catch(() => null),
        gateway.getDeliveryPayouts(100).catch(() => []),
        gateway.getDeliveryPayoutsSummary().catch(() => EMPTY_SUMMARY),
        gateway.getUnreadNotificationCount().catch(() => 0),
      ]);
      setOrders(orders);
      setShift(shift);
      setPayouts(payouts);
      setSummary(summary);
      setUnread(unread);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your shift.');
    } finally {
      setLoading(false);
    }
  }, [setOrders, setOnline, setPayouts, setRider, setShift, setSummary, setUnread]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  return { rider, loading, error, refresh: load };
}
