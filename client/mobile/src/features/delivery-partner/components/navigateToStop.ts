import { Linking, Platform } from 'react-native';
import { gateway, type DeliveryStop } from '@/services/api/GatewayClient';

/**
 * Hand a stop to the phone's own navigation app. Zero-cost by contract: the rider app bundles no
 * routing SDK — it opens a maps intent and the maps app owns turn-by-turn. Uses the stop's lat/lng
 * when it has a fix, otherwise the free-text address. A PICKUP stop points at the shop before
 * collection; a DROP stop points at the customer (only reachable once the pickup is done, because
 * the route screen advances to the DROP stop after the pickup is marked). Never throws.
 */
export function navigateToStop(stop: DeliveryStop | undefined): void {
  if (!stop) return;
  const hasFix =
    typeof stop.latitude === 'number' &&
    typeof stop.longitude === 'number' &&
    Number.isFinite(stop.latitude) &&
    Number.isFinite(stop.longitude);
  const destination = hasFix ? `${stop.latitude},${stop.longitude}` : stop.address || stop.label;
  if (!destination) return;

  // 0257 beacon: an external deep-link tap is a ₹0 Google Maps SKU (`external_deeplink_nav`),
  // recorded with the delivery job id so the server can check the rider owns it.
  void gateway.reportMapsUsage([
    {
      eventType: 'external_nav_click',
      skuKey: 'external_deeplink_nav',
      appSurface: 'rider_app',
      orderId: stop.deliveryOrderId,
      billableUnits: 0,
    },
  ]);

  const webUrl =
    'https://www.google.com/maps/dir/?api=1' +
    `&destination=${encodeURIComponent(destination)}&travelmode=driving&dir_action=navigate`;
  // Android: the Google Maps app's own turn-by-turn intent, `mode=l` (two-wheeler). If Maps is
  // not installed the intent rejects and the universal deep-link opens the browser.
  if (Platform.OS === 'android' && hasFix) {
    const intentUrl = `google.navigation:q=${stop.latitude},${stop.longitude}&mode=l`;
    void Linking.openURL(intentUrl).catch(() => Linking.openURL(webUrl).catch(() => undefined));
    return;
  }
  void Linking.openURL(webUrl).catch(() => undefined);
}
