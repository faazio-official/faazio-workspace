import { Linking } from 'react-native';
import type { DeliveryStop } from '@/services/api/GatewayClient';

/**
 * Hand a stop to the phone's own navigation app. Zero-cost by contract: the rider app bundles no
 * routing SDK — it opens a maps intent and the maps app owns turn-by-turn. Uses the stop's lat/lng
 * when it has a fix, otherwise the free-text address. Never throws.
 */
export function navigateToStop(stop: DeliveryStop | undefined): void {
  if (!stop) return;
  const hasFix = typeof stop.latitude === 'number' && typeof stop.longitude === 'number';
  const destination = hasFix ? `${stop.latitude},${stop.longitude}` : stop.address || stop.label;
  if (!destination) return;
  const url =
    'https://www.google.com/maps/dir/?api=1' +
    `&destination=${encodeURIComponent(destination)}&travelmode=driving&dir_action=navigate`;
  void Linking.openURL(url).catch(() => undefined);
}
