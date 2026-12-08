/**
 * PREVIEW FIXTURE — notifications inbox (unread badge + rows) for NotificationsScreen.
 */
import type { NotificationRecord } from './types';
import { minutesAgo } from './rider';

export const PREVIEW_NOTIFICATIONS: NotificationRecord[] = [
  {
    id: 'preview-notif-offer',
    kind: 'DELIVERY_OFFER',
    title: 'New offer · Annapoorna Hotel',
    body: '3.1 km · ₹65 payout. Accept within 45 seconds or it moves to another rider.',
    status: 'SENT',
    createdAt: minutesAgo(1),
    sentAt: minutesAgo(1),
    data: { orderId: 'preview-offer-single' },
  },
  {
    id: 'preview-notif-cod',
    kind: 'DELIVERY_COD_DUE',
    title: 'Collect ₹485 in cash',
    body: 'Melur Road drop is cash-on-delivery. Confirm the payment before you mark it delivered.',
    status: 'SENT',
    createdAt: minutesAgo(9),
    sentAt: minutesAgo(9),
    readAt: minutesAgo(7),
    data: { orderId: 'preview-route-cod' },
  },
  {
    id: 'preview-notif-payout',
    kind: 'DELIVERY_PAYOUT_PAID',
    title: '₹1,480 credited',
    body: 'Yesterday’s shift payout reached your HDFC account ••••••4821.',
    status: 'SENT',
    createdAt: minutesAgo(180),
    sentAt: minutesAgo(180),
    readAt: minutesAgo(178),
  },
  {
    id: 'preview-notif-surge',
    kind: 'DELIVERY_SURGE',
    title: 'Rain surge active in Lalgudi',
    body: '₹25 extra per delivery until 18:00. Stay online to catch it.',
    status: 'SENT',
    createdAt: minutesAgo(240),
    sentAt: minutesAgo(240),
  },
  {
    id: 'preview-notif-kyc',
    kind: 'DELIVERY_KYC',
    title: 'Driving licence needs a re-upload',
    body: 'The expiry date in your licence photo is unreadable. Re-upload the front side to stay active.',
    status: 'SENT',
    createdAt: minutesAgo(1_500),
    sentAt: minutesAgo(1_500),
  },
  {
    id: 'preview-notif-shift',
    kind: 'DELIVERY_SHIFT',
    title: 'Shift reminder · Lalgudi hub',
    body: 'Evening block 17:00–22:00 is short by two riders. Tap to claim it.',
    status: 'SENT',
    createdAt: minutesAgo(2_880),
    sentAt: minutesAgo(2_880),
    readAt: minutesAgo(2_870),
  },
];

/** Unread count the Dashboard badge reads. */
export function previewUnreadCount(records: NotificationRecord[] = PREVIEW_NOTIFICATIONS): number {
  return records.filter((record) => !record.readAt).length;
}
