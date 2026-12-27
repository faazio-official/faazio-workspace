import type { DeliveryOrder, DeliveryStop, DeliveryStopStatus } from '@/services/api/GatewayClient';
import type { DeliveryActiveOrder } from '@/state/deliveryPartnerStore';

/**
 * Jobs the rider is currently carrying: an accepted route, or an RTO job (the customer order was
 * cancelled after pickup and the goods still have to go back to the store).
 */
export const ACTIVE_ORDER_STATUSES = ['ACCEPTED', 'RTO'] as const;

/** True for a job the rider must still act on — the only statuses the cockpit treats as "active". */
export function isActiveOrderStatus(status: string): boolean {
  return (ACTIVE_ORDER_STATUSES as readonly string[]).includes(status);
}

/**
 * First carried job (accepted route or RTO return) → the raised CTA model shown above the bottom
 * bar. Returns null when the rider has no active delivery.
 */
export function activeOrderFrom(orders: DeliveryOrder[]): DeliveryActiveOrder | null {
  const order = orders.find((o) => isActiveOrderStatus(o.status));
  return order ? { orderId: order.orderId, label: activeOrderLabel(order) } : null;
}

const isOpenStop = (status: string) => status !== 'DELIVERED' && status !== 'FAILED' && status !== 'PICKED_UP';

function activeOrderLabel(order: DeliveryOrder): string {
  if (order.status === 'RTO') {
    const store = order.stops.find((s) => s.stopType === 'PICKUP');
    return `Return parcel to ${store?.label || 'the store'} · RTO`;
  }
  const pickup = order.stops.find((s) => s.stopType === 'PICKUP' && isOpenStop(s.status));
  const drop = order.stops.find((s) => s.stopType === 'DROP' && isOpenStop(s.status));
  if (pickup) return `Pick up from ${pickup.label || pickup.address}`;
  if (drop) return `Deliver to ${drop.label || drop.address}`;
  return 'Active delivery';
}

/** Jobs the rider still carries: an accepted route plus RTO returns. */
export function carriedOrders(orders: DeliveryOrder[]): DeliveryOrder[] {
  return orders.filter((o) => o.status === 'ACCEPTED' || o.status === 'RTO');
}

/** All open stops of every accepted job, ordered by the server's global route sequence. */
export function mergeRoute(orders: DeliveryOrder[]): DeliveryStop[] {
  return orders
    .filter((o) => o.status === 'ACCEPTED')
    .flatMap((o) => o.stops)
    .sort((a, b) =>
      a.sequence !== b.sequence ? a.sequence - b.sequence : a.stopId.localeCompare(b.stopId),
    );
}

export function nextAction(stop: DeliveryStop): { label: string; status: DeliveryStopStatus } | null {
  if (stop.status === 'DELIVERED' || stop.status === 'FAILED') return null;
  if (stop.stopType === 'PICKUP') {
    // AT_PICKUP → PICKED_UP completes in PickupOtpSheet with the seller's 4-digit pickup code
    // (the same handover check as the customer OTP). Pickup handover is OTP-only.
    if (stop.status === 'PENDING') return { label: 'Arrived at store', status: 'AT_PICKUP' };
    return null;
  }
  if (stop.status === 'AT_CUSTOMER') return null;
  return { label: 'Arrived at customer', status: 'AT_CUSTOMER' };
}

export function canFail(stop: DeliveryStop, pickedUpOrders: Set<string>): boolean {
  if (stop.stopType === 'PICKUP') {
    return stop.status === 'PENDING' || stop.status === 'AT_PICKUP';
  }
  return (
    (stop.status === 'PENDING' || stop.status === 'AT_CUSTOMER') &&
    pickedUpOrders.has(stop.deliveryOrderId)
  );
}