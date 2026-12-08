import { useEffect, useState } from 'react';
import { gateway } from '@/services/api/GatewayClient';
import { decodePolyline, type LatLng } from './routeGeometry';

/**
 * The road polyline for each carried job, fetched from `GET /delivery/route/{deliveryId}` (the only
 * projection that encodes one) and decoded for `react-native-maps`. Best-effort: a failed fetch just
 * means the map draws the stop path instead, never an error banner on the rider's shift.
 */
export function useRoutePolylines(orderIds: string[]): LatLng[][] {
  const key = orderIds.join(',');
  const [lines, setLines] = useState<LatLng[][]>([]);

  useEffect(() => {
    if (!key) {
      setLines([]);
      return undefined;
    }
    let active = true;
    void Promise.all(
      orderIds.map((orderId) =>
        gateway
          .getDeliveryRoute(orderId)
          .then((order) => decodePolyline(order.polyline))
          .catch(() => [] as LatLng[]),
      ),
    )
      .then((decoded) => {
        if (active) setLines(decoded.filter((line) => line.length > 1));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
    // `key` is the order-id set; re-running on a new array identity would re-fetch every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return lines;
}