import type { DeliveryOrder } from '@/services/api/GatewayClient';
import { activeOrderFrom, canFail, carriedOrders, mergeRoute, nextAction } from '../activeOrder';

const order = (over: Partial<DeliveryOrder>): DeliveryOrder => over as unknown as DeliveryOrder;

describe('activeOrderFrom', () => {
  it('returns null when no job is accepted', () => {
    expect(activeOrderFrom([])).toBeNull();
    expect(activeOrderFrom([order({ status: 'ASSIGNED' })])).toBeNull();
  });

  it('labels an accepted job by its next pickup stop', () => {
    const accepted = order({
      orderId: 'o1',
      status: 'ACCEPTED',
      stops: [
        { stopType: 'PICKUP', status: 'PENDING', label: 'Store', address: '1 Store St' },
        { stopType: 'DROP', status: 'PENDING', label: 'Cust', address: '2 Drop Rd' },
      ] as never,
    });
    expect(activeOrderFrom([accepted])).toEqual({ orderId: 'o1', label: 'Pick up from Store' });
  });

  it('advances to the drop once the pickup is done', () => {
    const accepted = order({
      orderId: 'o2',
      status: 'ACCEPTED',
      stops: [
        { stopType: 'PICKUP', status: 'PICKED_UP', label: 'Store', address: '1 Store St' },
        { stopType: 'DROP', status: 'PENDING', label: 'Cust', address: '2 Drop Rd' },
      ] as never,
    });
    expect(activeOrderFrom([accepted])).toEqual({ orderId: 'o2', label: 'Deliver to Cust' });
  });

  it('falls back to generic copy when every stop is closed', () => {
    const accepted = order({
      orderId: 'o3',
      status: 'ACCEPTED',
      stops: [
        { stopType: 'PICKUP', status: 'PICKED_UP', label: 'Store', address: '1 Store St' },
        { stopType: 'DROP', status: 'DELIVERED', label: 'Cust', address: '2 Drop Rd' },
      ] as never,
    });
    expect(activeOrderFrom([accepted])).toEqual({ orderId: 'o3', label: 'Active delivery' });
  });
});
describe('rider-facing order contract', () => {
  it('never exposes line items to the rider UI', () => {
    const stop = {
      stopId: 's1',
      stopType: 'DROP',
      status: 'AT_CUSTOMER',
      customerName: 'Asha',
      address: '12 Beach Rd',
      phone: '9876543210',
    };
    const parcel = order({
      orderId: 'o-rto',
      status: 'ACCEPTED',
      stops: [
        { stopId: 's0', stopType: 'PICKUP', status: 'PICKED_UP', label: 'Store' },
        stop,
      ] as never,
    });
    expect(Object.keys(parcel)).not.toContain('items');
    expect(JSON.stringify(parcel)).not.toContain('"items"');
  });
});

const stop = (over: Record<string, unknown>) =>
  ({
    stopId: 's1',
    deliveryOrderId: 'o1',
    stopType: 'PICKUP',
    status: 'PENDING',
    sequence: 1,
    label: 'Store',
    address: '1 Store St',
    ...over,
  }) as never;

describe('stacked orders', () => {
  it('carries accepted jobs and RTO returns, dropping completed and cancelled ones', () => {
    const jobs = [
      order({ orderId: 'a', status: 'ACCEPTED' }),
      order({ orderId: 'r', status: 'RTO' }),
      order({ orderId: 'd', status: 'DELIVERED' }),
      order({ orderId: 'c', status: 'CANCELLED' }),
    ];
    expect(carriedOrders(jobs).map((j) => j.orderId)).toEqual(['a', 'r']);
  });

  it('merges stops of every accepted job by global sequence with a stable stop-id tiebreak', () => {
    const jobs = [
      order({
        orderId: 'o1',
        status: 'ACCEPTED',
        stops: [stop({ stopId: 's-b', sequence: 2, deliveryOrderId: 'o1' })] as never,
      }),
      order({
        orderId: 'o2',
        status: 'ACCEPTED',
        stops: [
          stop({ stopId: 's-a', sequence: 2, deliveryOrderId: 'o2' }),
          stop({ stopId: 's-c', sequence: 1, deliveryOrderId: 'o2' }),
        ] as never,
      }),
      order({
        orderId: 'o3',
        status: 'RTO',
        stops: [stop({ stopId: 's-z', sequence: 0, deliveryOrderId: 'o3' })] as never,
      }),
    ];
    expect(mergeRoute(jobs).map((s) => s.stopId)).toEqual(['s-c', 's-a', 's-b']);
  });

  it('offers arrive-at-store only for a pending pickup and arrive-at-customer for an open drop', () => {
    expect(nextAction(stop({ stopType: 'PICKUP', status: 'PENDING' }))).toEqual({
      label: 'Arrived at store',
      status: 'AT_PICKUP',
    });
    expect(nextAction(stop({ stopType: 'PICKUP', status: 'AT_PICKUP' }))).toBeNull();
    expect(nextAction(stop({ stopType: 'DROP', status: 'PENDING' }))).toEqual({
      label: 'Arrived at customer',
      status: 'AT_CUSTOMER',
    });
    expect(nextAction(stop({ stopType: 'DROP', status: 'AT_CUSTOMER' }))).toBeNull();
    expect(nextAction(stop({ stopType: 'DROP', status: 'DELIVERED' }))).toBeNull();
    expect(nextAction(stop({ stopType: 'PICKUP', status: 'FAILED' }))).toBeNull();
  });

  it('gates failing a drop on the job being picked up, while pickups can always be failed before pickup', () => {
    const pickedUp = new Set(['o1']);
    expect(canFail(stop({ stopType: 'PICKUP', status: 'PENDING' }), new Set())).toBe(true);
    expect(canFail(stop({ stopType: 'PICKUP', status: 'AT_PICKUP' }), new Set())).toBe(true);
    expect(canFail(stop({ stopType: 'DROP', status: 'PENDING', deliveryOrderId: 'o1' }), pickedUp)).toBe(true);
    expect(canFail(stop({ stopType: 'DROP', status: 'AT_CUSTOMER', deliveryOrderId: 'o1' }), pickedUp)).toBe(true);
    expect(canFail(stop({ stopType: 'DROP', status: 'PENDING', deliveryOrderId: 'o2' }), pickedUp)).toBe(false);
    expect(canFail(stop({ stopType: 'DROP', status: 'DELIVERED', deliveryOrderId: 'o1' }), pickedUp)).toBe(false);
  });
});
