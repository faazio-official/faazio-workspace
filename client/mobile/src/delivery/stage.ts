import type { DeliveryOrder, DeliveryStop } from '@/services/api/GatewayClient';

/**
 * The rider-facing order lifecycle. The wire contract keeps the fine-grained stop statuses
 * (`AT_PICKUP`, `AT_CUSTOMER`, …); the cockpit collapses them into the five stages a rider reads.
 * `rto_initiated` / `returned_to_store` are the return-to-origin legs after a failed drop.
 */
export type DeliveryStage =
  | 'assigned'
  | 'at_store'
  | 'picked_up'
  | 'at_dropoff'
  | 'delivered'
  | 'rto_initiated'
  | 'returned_to_store';

export const STAGE_STEPS: { key: DeliveryStage; label: string }[] = [
  { key: 'assigned', label: 'Assigned' },
  { key: 'at_store', label: 'At Store' },
  { key: 'picked_up', label: 'Picked Up' },
  { key: 'at_dropoff', label: 'At Drop-off' },
  { key: 'delivered', label: 'Delivered' },
];

const DONE_STOP = new Set(['DELIVERED', 'FAILED']);

export function pickupOf(order: DeliveryOrder): DeliveryStop | undefined {
  return order.stops.find((s) => s.stopType === 'PICKUP');
}

export function dropOf(order: DeliveryOrder): DeliveryStop | undefined {
  return order.stops.find((s) => s.stopType === 'DROP');
}

export function isActiveOrder(order: DeliveryOrder): boolean {
  return order.status === 'ACCEPTED' || order.status === 'RTO';
}

/** Derive the stage shown by the HUD, the stepper and the primary action. */
export function orderStage(order: DeliveryOrder): DeliveryStage {
  if (order.status === 'RTO') return 'rto_initiated';
  if (order.status === 'ROUTE_COMPLETE' || order.status === 'COMPLETED') {
    return 'delivered';
  }
  if (order.status === 'ASSIGNED') return 'assigned';

  const pickup = pickupOf(order);
  const drop = dropOf(order);
  if (drop && drop.status === 'DELIVERED') return 'delivered';
  if (drop && drop.status === 'AT_CUSTOMER') return 'at_dropoff';
  if (drop && drop.status === 'FAILED') return 'rto_initiated';
  if (pickup && pickup.status === 'PICKED_UP') return 'picked_up';
  if (pickup && pickup.status === 'AT_PICKUP') return 'at_store';
  return 'assigned';
}

/** Index of the completed step in `STAGE_STEPS` (-1 before any progress is visible). */
export function stageIndex(stage: DeliveryStage): number {
  const index = STAGE_STEPS.findIndex((step) => step.key === stage);
  // RTO keeps the last physical milestone the rider reached.
  return index === -1 ? STAGE_STEPS.length - 1 : index;
}

export function nextAction(stage: DeliveryStage): { label: string; verb: string } | null {
  switch (stage) {
    case 'assigned':
      return { label: "I've arrived at the store", verb: 'arrive' };
    case 'picked_up':
      return { label: "I've arrived at the customer", verb: 'arrive' };
    default:
      return null;
  }
}

/** The payment chip for an order: prepaid vs cash-on-delivery. */
export function isCod(order: DeliveryOrder): boolean {
  return Boolean(order.paymentRequired) || String(order.paymentMethod ?? '').toUpperCase() === 'COD';
}

/**
 * Cash the rider must collect at the door. The wire contract carries the rider payout, not the
 * customer total; when the server does not project a COD total we still render an honest "collect
 * cash" banner rather than inventing an amount.
 */
export function codDuePaisa(order: DeliveryOrder): number {
  const value = (order as DeliveryOrder & { codAmountPaisa?: number }).codAmountPaisa;
  return typeof value === 'number' && value > 0 ? value : 0;
}

/** Whether the handover needs a 4-digit OTP from the customer. */
export function needsHandoverOtp(order: DeliveryOrder): boolean {
  const drop = dropOf(order);
  return Boolean(drop?.requiresOtp ?? order.requireOtp);
}

export function isDoneStop(stop: DeliveryStop): boolean {
  return DONE_STOP.has(stop.status);
}

/** Short rider-facing label for the HUD pill. */
export function hudLabel(order: DeliveryOrder): { stage: DeliveryStage; title: string; subtitle: string } {
  const stage = orderStage(order);
  const store = pickupOf(order);
  const drop = dropOf(order);
  if (stage === 'rto_initiated') {
    return {
      stage,
      title: 'Return to store',
      subtitle: store?.label || 'Hand the parcel back',
    };
  }
  const toStore = stage === 'assigned' || stage === 'at_store';
  const target = toStore ? store : drop;
  return {
    stage,
    title: stage === 'at_dropoff' ? 'At customer' : toStore ? 'Pick up order' : 'Deliver order',
    subtitle: target?.label || target?.address || 'Active delivery',
  };
}

export function initials(name: string | undefined): string {
  if (!name) return 'R';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'R';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
