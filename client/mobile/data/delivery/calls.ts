/**
 * PREVIEW FIXTURE — masked delivery call sessions, one per `DeliveryCallStatus`.
 * ActiveCallScreen renders whatever the call store holds; the rail sets both together.
 */
import type { DeliveryCall, PreviewCallFixture } from './types';
import { minutesAgo, PREVIEW_RIDER } from './rider';

function call(callId: string, status: DeliveryCall['status'], overrides: Partial<DeliveryCall> = {}): DeliveryCall {
  return {
    callId,
    orderId: 'preview-route-cod',
    riderId: PREVIEW_RIDER.riderId,
    initiatedBy: 'RIDER',
    peerRole: 'CUSTOMER',
    mode: 'VOIP',
    status,
    roomId: `preview-room-${callId}`,
    createdAt: minutesAgo(2),
    updatedAt: minutesAgo(1),
    fallbackAvailable: true,
    fallbackAfterSeconds: 25,
    ...overrides,
  };
}

export const PREVIEW_CALLS: PreviewCallFixture[] = [
  {
    label: 'Ringing · VOIP room joined, customer has not answered',
    phase: 'ringing',
    call: call('preview-call-ringing', 'RINGING', { ringingAckAt: minutesAgo(0) }),
  },
  {
    label: 'Active · masked line connected for 1 m 08 s',
    phase: 'active',
    call: call('preview-call-active', 'ACTIVE', {
      mode: 'PSTN_BRIDGING',
      acceptedAt: minutesAgo(1),
      virtualNumber: '+914435000000',
      bridged: true,
    }),
  },
  {
    label: 'Ended · rider hung up after 1 m 12 s',
    phase: 'ended',
    call: call('preview-call-ended', 'ENDED', {
      acceptedAt: minutesAgo(4),
      endedAt: minutesAgo(3),
      endReason: 'RIDER_HANGUP',
    }),
  },
  {
    label: 'Missed · no answer, masked PSTN fallback offered',
    phase: 'ended',
    call: call('preview-call-missed', 'MISSED', {
      mode: 'PSTN_BRIDGING',
      virtualNumber: '+914435000001',
      fallbackAvailable: true,
      fallbackAfterSeconds: 20,
    }),
  },
  {
    label: 'Busy · customer line engaged',
    phase: 'failed',
    call: call('preview-call-busy', 'BUSY', { mode: 'PSTN_BRIDGING', virtualNumber: '+914435000002' }),
  },
  {
    label: 'Failed · network dropped mid-call',
    phase: 'failed',
    call: call('preview-call-failed', 'FAILED', { endReason: 'NETWORK_LOST' }),
  },
];

export function previewCallFixture(status: DeliveryCall['status']): PreviewCallFixture {
  return PREVIEW_CALLS.find((fixture) => fixture.call.status === status) ?? PREVIEW_CALLS[0];
}
