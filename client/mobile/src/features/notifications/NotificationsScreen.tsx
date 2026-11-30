import React, { useCallback, useState } from 'react';
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Bell, ChevronLeft, PackageOpen } from 'lucide-react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AppText from '@/components/AppText';
import { hs, vs, ms } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { semantic } from '@/theme/brandTokens';
import type { RootStackParamList } from '@/navigation/types';
import { gateway, type NotificationRecord } from '@/services/api/GatewayClient';
import { useNotificationsStore } from '@/state/notificationsStore';
import { withRefreshToing } from '@/services/refreshToing';
import { parentRamp } from '@/theme/brandTokens';

type Props = NativeStackScreenProps<RootStackParamList, 'Notifications'>;

const formatWhen = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
};

/**
 * Server-authoritative notification inbox (`notifications.outbox`). Push delivers the alert; this
 * screen is the durable in-app record and works even when FCM/APNs is unavailable.
 */
export function NotificationsScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const setUnread = useNotificationsStore((s) => s.setUnread);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    try {
      const rows = await gateway.getNotifications();
      setItems(rows);
      setUnread(rows.filter((item) => !item.readAt).length);
      setError(null);
    } catch {
      setError('Could not load notifications.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [setUnread]);

  const unreadCount = items.filter((item) => !item.readAt).length;

  // Tapping a notification marks it read and, when it refers to an order, opens the order in

  // Opening a notification marks it read (optimistic; reloaded on failure).
  const markRead = useCallback((id: string) => {
    setItems((prev) =>
      prev.map((item) =>
        item.id === id && !item.readAt ? { ...item, readAt: new Date().toISOString() } : item,
      ),
    );
    setUnread(Math.max(0, useNotificationsStore.getState().unread - 1));
    void gateway.markNotificationRead(id).catch(() => void load());
  }, [load, setUnread]);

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
  }, [markingAll, load, setUnread]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // Tapping a notification marks it read and opens it in context: a seller-doc request in the
  // seller wizard, a blood nudge on the district board (or straight onto the request when the payload
  // carries its id), and anything with an order id in that order.
  const openNotification = useCallback(
    (item: NotificationRecord) => {
      markRead(item.id);
      if (item.kind === 'SELLER_DOC_REQUEST') {
        navigation.navigate('SellWithUs');
        return;
      }
      const data = item.data as { orderId?: unknown; requestId?: unknown } | undefined;
      const orderId = typeof data?.orderId === 'string' ? data.orderId : undefined;
      if (orderId) {
        navigation.navigate('MyOrders', { highlightOrderId: orderId });
        return;
      }
      if (item.kind === 'BLOOD_REQUEST_NEW') {
        const requestId = typeof data?.requestId === 'string' ? data.requestId : undefined;
        if (requestId) {
          navigation.navigate('BloodRequestDescription', { requestId });
        } else {
          navigation.navigate('BloodDonor');
        }
      }
    },
    [markRead, navigation],
  );

  const empty = !loading && items.length === 0;

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <View style={styles.headerRow}>
          <TouchableOpacity
            onPress={() => navigation.goBack()}
            style={styles.backButton}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <ChevronLeft size={ms(26)} color="#0f172a" strokeWidth={1.75} />
          </TouchableOpacity>
          <AppText style={styles.headerTitle}>Notifications</AppText>
          {unreadCount > 0 ? (
            <TouchableOpacity
              onPress={markAllRead}
              disabled={markingAll}
              style={styles.markAllBtn}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel={`Mark all ${unreadCount} notifications as read`}
              accessibilityState={{ disabled: markingAll }}
            >
              <AppText style={styles.markAllText}>Mark all read</AppText>
            </TouchableOpacity>
          ) : (
            <View style={styles.headerSpacer} />
          )}
        </View>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={withRefreshToing(() => void load(true))}
            tintColor={parentRamp.base}
          />
        }
      >
        {loading && items.length === 0 ? (
          <View style={styles.emptyState}>
            <AppText style={styles.emptyTitle}>Loading notifications...</AppText>
          </View>
        ) : empty ? (
          <View style={styles.emptyState}>
            <View style={styles.emptyIconBox}>
              {error ? (
                <Bell size={ms(32)} color="#9CA3AF" strokeWidth={1.75} />
              ) : (
                <PackageOpen size={ms(32)} color="#9CA3AF" strokeWidth={1.75} />
              )}
            </View>
            <AppText style={styles.emptyTitle}>
              {error ? 'Notifications unavailable' : 'No notifications yet'}
            </AppText>
            <AppText style={styles.emptySubtitle}>
              {error
                ? 'Check your connection and try again.'
                : 'Order and prescription updates will appear here.'}
            </AppText>
            {error ? (
              <TouchableOpacity
                style={styles.retryBtn}
                onPress={() => void load()}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel="Try loading notifications again"
              >
                <AppText style={styles.retryText}>Try again</AppText>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : (
          <View style={styles.list}>
            {error ? (
              <View style={styles.errorBanner}>
                <AppText style={styles.errorBannerText}>
                  Could not refresh notifications. Showing the last loaded items.
                </AppText>
                <TouchableOpacity
                  onPress={() => void load()}
                  accessibilityRole="button"
                  accessibilityLabel="Retry loading notifications"
                  style={styles.errorBannerAction}
                >
                  <AppText style={styles.retryText}>Retry</AppText>
                </TouchableOpacity>
              </View>
            ) : null}
            {items.map((item) => {
              const unread = !item.readAt;
              return (
              <TouchableOpacity
                key={item.id}
                style={[styles.card, unread && styles.cardUnread]}
                activeOpacity={0.9}
                onPress={() => openNotification(item)}
                accessibilityRole="button"
                accessibilityLabel={`${unread ? 'Unread' : 'Read'} notification: ${item.title}`}
              >
                <View style={styles.cardHeader}>
                  <View style={styles.cardTitleRow}>
                    {unread ? <View style={styles.unreadDot} /> : null}
                    <AppText style={[styles.cardTitle, unread && styles.cardTitleUnread]} numberOfLines={2}>
                      {item.title}
                    </AppText>
                  </View>
                  <View
                    style={[
                      styles.statusPill,
                      item.status === 'SENT' ? styles.statusSent : styles.statusPending,
                    ]}
                  >
                    <AppText
                      style={[
                        styles.statusText,
                        item.status === 'SENT' ? styles.statusTextSent : styles.statusTextPending,
                      ]}
                    >
                      {item.status === 'SENT' ? 'Delivered' : item.status}
                    </AppText>
                  </View>
                </View>
                <AppText style={styles.cardBody}>{item.body}</AppText>
                <AppText style={styles.cardWhen}>{formatWhen(item.createdAt)}</AppText>
              </TouchableOpacity>
              );
            })}
            <View style={styles.bottomSpacer} />
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FFFFFF' },
  header: {
    backgroundColor: '#FFFFFF',
    paddingBottom: SPACE.BLOCK,
    zIndex: 10,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: hs(16),
    paddingTop: vs(10),
  },
  backButton: {
    marginRight: hs(8),
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: ms(18), fontWeight: '600', color: '#111827' },
  headerSpacer: { width: ms(34) },
  markAllBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: hs(4) },
  markAllText: { fontSize: ms(13), fontWeight: '600', color: parentRamp.base },
  scroll: { flex: 1 },
  scrollContent: { paddingBottom: SPACE.LIST_BOTTOM },
  list: { paddingHorizontal: hs(16), paddingTop: SPACE.BLOCK },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: ms(12),
    padding: hs(16),
    marginBottom: SPACE.BLOCK,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  cardUnread: {
    borderColor: parentRamp.base,
    backgroundColor: '#F5F8FF',
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: hs(8),
  },
  cardTitleRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: hs(6),
  },
  unreadDot: {
    width: ms(8),
    height: ms(8),
    borderRadius: ms(4),
    backgroundColor: parentRamp.base,
    marginTop: vs(5),
  },
  cardTitle: { flex: 1, fontSize: ms(14), fontWeight: '400', color: '#111827' },
  cardTitleUnread: { fontWeight: '600' },
  cardBody: {
    fontSize: ms(13),
    color: '#4B5563',
    lineHeight: ms(19),
    marginTop: vs(6),
  },
  cardWhen: { fontSize: ms(11), color: '#9CA3AF', marginTop: vs(10) },
  statusPill: {
    paddingHorizontal: hs(8),
    paddingVertical: vs(2),
    borderRadius: ms(6),
  },
  statusSent: { backgroundColor: '#DCFCE7' },
  statusPending: { backgroundColor: '#FEF3C7' },
  statusText: { fontSize: ms(11), fontWeight: '600' },
  statusTextSent: { color: '#16A34A' },
  statusTextPending: { color: semantic.warning },
  emptyState: {
    alignItems: 'center',
    paddingTop: vs(72),
    paddingHorizontal: hs(32),
  },
  emptyIconBox: {
    width: ms(72),
    height: ms(72),
    borderRadius: ms(36),
    backgroundColor: '#F3F4F6',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACE.BLOCK,
  },
  emptyTitle: {
    fontSize: ms(16),
    fontWeight: '600',
    color: '#111827',
    marginBottom: vs(6),
    textAlign: 'center',
  },
  emptySubtitle: { fontSize: ms(13), color: '#6B7280', textAlign: 'center' },
  retryBtn: {
    minHeight: 44,
    marginTop: vs(16),
    paddingHorizontal: hs(20),
    borderRadius: ms(22),
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryText: {
    fontSize: ms(13),
    fontWeight: '600',
    color: parentRamp.base,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
    paddingVertical: vs(10),
    paddingHorizontal: hs(12),
    marginBottom: SPACE.BLOCK,
    borderRadius: ms(10),
    backgroundColor: '#FEF3C7',
  },
  errorBannerText: {
    flex: 1,
    fontSize: ms(12),
    lineHeight: vs(17),
    color: semantic.warning,
  },
  errorBannerAction: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: hs(4),
  },
  bottomSpacer: { height: vs(40) },
});
