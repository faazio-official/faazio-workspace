import React, { useCallback, useState } from 'react';
import { RefreshControl, StyleSheet, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { Bell } from 'lucide-react-native';
import AppText from '@/components/AppText';
import {
  DPPage,
  DPBackLink,
  DPPageHeader,
  DPSectionCard,
  DPToneDot,
  DPEmptyState,
  DPErrorState,
  DPSkeleton,
  DPButton,
  DPFadeIn,
} from '@/components/shared/dp';
import { DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { useDpStyles } from '@/delivery/theme/useDpStyles';
import { gateway, type NotificationRecord } from '@/services/api/GatewayClient';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { hs, ms, vs } from '@/utils/responsive';
import { DeliveryHeader } from '../components/DeliveryHeader';

const formatWhen = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};

/**
 * Durable in-app inbox backed by the shared `notifications.outbox` (the same
 * `getNotifications` seam the customer app uses). Push delivers the alert; this
 * screen is the record that keeps working when FCM is unavailable.
 */
export function NotificationsScreen() {
  const C = useCockpitColors();
  const styles = useDpStyles(makeStyles);
  const navigation = useNavigation();
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const setUnread = useDeliveryPartnerStore((s) => s.setUnread);

  const load = useCallback(async () => {
    try {
      const rows = await gateway.getNotifications();
      setItems(rows);
      setUnread(rows.filter((item) => !item.readAt).length);
      setError(null);
    } catch {
      setError('Could not load notifications.');
    } finally {
      setLoading(false);
    }
  }, [setUnread]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const unreadCount = items.filter((item) => !item.readAt).length;

  const markRead = useCallback(
    (id: string) => {
      setItems((prev) =>
        prev.map((item) => (item.id === id && !item.readAt ? { ...item, readAt: new Date().toISOString() } : item)),
      );
      setUnread(Math.max(0, useDeliveryPartnerStore.getState().unread - 1));
      void gateway.markNotificationRead(id).catch(() => void load());
    },
    [load, setUnread],
  );

  const markAllRead = useCallback(() => {
    if (markingAll) return;
    setMarkingAll(true);
    const stamped = new Date().toISOString();
    setItems((prev) => prev.map((item) => (item.readAt ? item : { ...item, readAt: stamped })));
    setUnread(0);
    void gateway
      .markAllNotificationsRead()
      .catch(() => void load())
      .finally(() => setMarkingAll(false));
  }, [load, markingAll, setUnread]);

  return (
    <DPPage
      header={<DeliveryHeader />}
      refreshControl={<RefreshControl refreshing={loading && items.length > 0} onRefresh={() => void load()} />}
    >
      <DPBackLink onPress={() => navigation.goBack()} />
      <DPPageHeader
        title="Notifications"
        description={unreadCount > 0 ? `${unreadCount} unread` : 'You are all caught up.'}
        actions={
          unreadCount > 0 ? (
            <DPButton
              label="Mark all read"
              size="sm"
              variant="outline"
              fullWidth={false}
              loading={markingAll}
              onPress={markAllRead}
            />
          ) : undefined
        }
      />

      {loading && items.length === 0 ? (
        <DPSkeleton lines={4} />
      ) : error && items.length === 0 ? (
        <DPErrorState title="Notifications unavailable" description={error} onRetry={() => void load()} />
      ) : items.length === 0 ? (
        <DPEmptyState
          icon={<Bell size={ms(26)} color={C.brand} strokeWidth={1.9} />}
          title="No notifications yet"
          description="Order and payout updates will appear here."
        />
      ) : (
        items.map((item, index) => {
          const unread = !item.readAt;
          return (
            <DPFadeIn key={item.id} index={index}>
            <TouchableOpacity
              onPress={() => markRead(item.id)}
              activeOpacity={0.9}
              accessibilityRole="button"
              accessibilityLabel={`${unread ? 'Unread' : 'Read'} notification: ${item.title}`}
            >
              <DPSectionCard style={[styles.card, unread && styles.cardUnread]}>
                <View style={styles.cardHead}>
                  {unread ? (
                    <View style={styles.unreadDot}>
                      <DPToneDot tone="brand" size={8} />
                    </View>
                  ) : null}
                  <AppText style={[styles.title, unread && styles.titleUnread]}>{item.title}</AppText>
                </View>
                <AppText style={styles.body}>{item.body}</AppText>
                <AppText style={styles.when}>{formatWhen(item.createdAt)}</AppText>
              </DPSectionCard>
            </TouchableOpacity>
            </DPFadeIn>
          );
        })
      )}
    </DPPage>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    card: { marginBottom: vs(10) },
    cardUnread: { backgroundColor: C.brandSoft },
    cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: hs(8) },
    unreadDot: { marginTop: vs(5) },
    title: { ...DP_TYPE.label, color: C.ink, fontWeight: '500', flex: 1 },
    titleUnread: { fontWeight: '600' },
    body: { ...DP_TYPE.body, color: C.inkMuted, marginTop: vs(6) },
    when: { ...DP_TYPE.caption, color: C.inkSubtle, marginTop: vs(10) },
  });