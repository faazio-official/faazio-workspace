import { Alert } from 'react-native';
import { gateway } from '@/services/api/GatewayClient';
import { useAuthStore } from '@/state/authStore';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { useCockpitStore } from '@/state/deliveryCockpitStore';
import { saveIOSBackgroundConsent, stopIOSBackgroundLocation } from '@/services/deliveryBackgroundLocation';
import { shutdownCalling } from './calling/callController';
import { deliveryNavigationRef } from './navigationRef';

const ACTIVE_ORDER_STATUSES = new Set(['ASSIGNED', 'ACCEPTED', 'RTO']);

async function hasActiveDelivery(): Promise<boolean> {
  try {
    const orders = await gateway.getActiveDeliveryOrders();
    return orders.some((order) => ACTIVE_ORDER_STATUSES.has(String(order.status).toUpperCase()));
  } catch {
    const { activeOrder } = useDeliveryPartnerStore.getState();
    if (activeOrder) return true;
    return useCockpitStore
      .getState()
      .orders.some((order) => ACTIVE_ORDER_STATUSES.has(String(order.status).toUpperCase()));
  }
}

async function performLogout(): Promise<void> {
  const store = useDeliveryPartnerStore.getState();
  stopIOSBackgroundLocation();
  await saveIOSBackgroundConsent(false).catch(() => undefined);
  if (store.online) {
    await gateway.setDeliveryAvailability(false).catch(() => undefined);
  }
  store.setOnline(false);
  await shutdownCalling().catch(() => undefined);
  await useAuthStore.getState().logout();
  store.reset();
  useCockpitStore.getState().reset();
}

/**
 * Shared delivery-partner sign-out: refuses while an order is assigned, picked up or returning
 * (RTO), otherwise goes offline, clears rider/cockpit state and returns to PhoneEntry.
 */
export function confirmDeliveryLogout(): void {
  Alert.alert('Sign out?', 'You will stop receiving orders on this device.', [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Sign out',
      style: 'destructive',
      onPress: () => {
        void (async () => {
          if (await hasActiveDelivery()) {
            Alert.alert(
              'Finish your current delivery first',
              'You still have an active delivery or return in progress. Complete it before signing out, or contact support if you are unable to.',
            );
            return;
          }
          await performLogout();
          if (deliveryNavigationRef.isReady()) {
            deliveryNavigationRef.reset({ index: 0, routes: [{ name: 'PhoneEntry' }] });
          }
        })();
      },
    },
  ]);
}
