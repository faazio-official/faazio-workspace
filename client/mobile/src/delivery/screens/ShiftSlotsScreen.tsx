import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Check, Clock3, Flame } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { DeliveryPartnerStackParamList } from '@/features/delivery-partner/navigation';
import {
  gateway,
  GatewayHttpError,
  type DeliverySlotRef,
  type DeliverySlotView,
} from '@/services/api/GatewayClient';
import { COCKPIT, CT_RADIUS, CT_SHADOW, CT_TYPE } from '@/delivery/theme/tokens';
import { hs, ms, vs } from '@/utils/responsive';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'ShiftSlots'>;

const IST = 'Asia/Kolkata';

/** IST calendar day, `YYYY-MM-DD`, offset by whole days from today. */
export function istDay(offsetDays: number, now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(shifted);
}

/** Current hour on the IST clock, 0–23. */
export function istHour(now: Date = new Date()): number {
  const hour = new Intl.DateTimeFormat('en-GB', {
    timeZone: IST,
    hour: '2-digit',
    hour12: false,
  }).format(now);
  return Number.parseInt(hour, 10) % 24;
}

export function slotKey(slot: { date: string; hour: number }): string {
  return `${slot.date}#${slot.hour}`;
}

function rupees(paisa: number): string {
  return `₹${Math.round(paisa / 100)}`;
}

/**
 * Two-day hourly slot booking.
 *
 * The grid is server-owned (`GET /delivery/slots`): each hour carries its demand band, payout band
 * and availability. The rider multi-selects open hours and confirms once
 * (`POST /delivery/slots/book`); a 409 means hours filled while they were choosing, so the grid is
 * reloaded and the still-open hours are re-selected rather than the whole choice being lost.
 */
export function ShiftSlotsScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const [slots, setSlots] = useState<DeliverySlotView[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [booking, setBooking] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [dayIndex, setDayIndex] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const days = useMemo(
    () => [
      { date: istDay(0), label: 'Today', hint: 'Remaining hours' },
      { date: istDay(1), label: 'Tomorrow', hint: 'Full day' },
      { date: istDay(2), label: 'Day after', hint: 'Full day' },
    ],
    [],
  );

  const load = useCallback(async (mode: 'initial' | 'refresh' = 'initial') => {
    if (mode === 'refresh') setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const grid = await gateway.getDeliverySlotGrid();
      setSlots(grid.slots);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the slot grid.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const daySlots = useMemo(() => {
    const date = days[dayIndex].date;
    const nowHour = istHour();
    return slots
      .filter((slot) => slot.date === date)
      .filter((slot) => (dayIndex === 0 ? slot.hour > nowHour : true))
      .sort((a, b) => a.hour - b.hour);
  }, [days, dayIndex, slots]);

  const selectable = useMemo(
    () => daySlots.filter((slot) => slot.status === 'AVAILABLE'),
    [daySlots],
  );

  const selectedInDay = useMemo(
    () => selectable.filter((slot) => selected.has(slotKey(slot))),
    [selectable, selected],
  );

  const allSelected = selectable.length > 0 && selectedInDay.length === selectable.length;

  const toggle = useCallback((slot: DeliverySlotView) => {
    setNotice(null);
    setSelected((prev) => {
      const next = new Set(prev);
      const key = slotKey(slot);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const toggleAll = useCallback(() => {
    setNotice(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSelected) selectable.forEach((slot) => next.delete(slotKey(slot)));
      else selectable.forEach((slot) => next.add(slotKey(slot)));
      return next;
    });
  }, [allSelected, selectable]);

  const cancelSlot = useCallback(async (slot: DeliverySlotView) => {
    setCancelling(slotKey(slot));
    setError(null);
    setNotice(null);
    try {
      const res = await gateway.cancelDeliverySlots([{ date: slot.date, hour: slot.hour }]);
      setSlots(res.grid);
      setNotice(`${slot.label} cancelled.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel that slot.');
    } finally {
      setCancelling(null);
    }
  }, []);

  const confirm = useCallback(async () => {
    const refs: DeliverySlotRef[] = selectable
      .filter((slot) => selected.has(slotKey(slot)))
      .map((slot) => ({ date: slot.date, hour: slot.hour }));
    if (refs.length === 0 || booking) return;

    setBooking(true);
    setNotice(null);
    setError(null);
    try {
      const result = await gateway.bookDeliverySlots(refs);
      setSelected(new Set());
      setNotice(
        `${result.booked} ${result.booked === 1 ? 'hour' : 'hours'} booked. Arrive at your hub 10 minutes early.`,
      );
      setSlots(result.slots);
    } catch (err) {
      if (err instanceof GatewayHttpError && err.status === 409) {
        setNotice('Some of those hours filled while you were choosing. Pick from what is still open.');
        await load('refresh');
        setSelected((prev) => {
          const open = new Set(slots.map(slotKey));
          const next = new Set<string>();
          prev.forEach((key) => {
            if (open.has(key)) next.add(key);
          });
          return next;
        });
      } else {
        setError(err instanceof Error ? err.message : 'Could not book those hours.');
      }
    } finally {
      setBooking(false);
    }
  }, [booking, load, selectable, selected, slots]);

  const active = days[dayIndex];

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close slot booking"
          onPress={() => navigation.goBack()}
          style={styles.back}
        >
          <AppText style={styles.backText}>Close</AppText>
        </Pressable>
        <AppText style={styles.title}>Book hourly slots</AppText>
        <AppText style={styles.subtitle}>
          Choose the hours you will be on the road. Unbooked hours are yours.
        </AppText>
      </View>

      <View style={styles.tabs}>
        {days.map((day, index) => {
          const open = slots.filter(
            (slot) =>
              slot.date === day.date &&
              slot.status === 'AVAILABLE' &&
              (index !== 0 || slot.hour > istHour()),
          ).length;
          return (
            <Pressable
              key={day.date}
              accessibilityRole="tab"
              accessibilityState={{ selected: index === dayIndex }}
              onPress={() => setDayIndex(index)}
              style={[styles.tab, index === dayIndex && styles.tabActive]}
            >
              <AppText style={[styles.tabLabel, index === dayIndex && styles.tabLabelActive]}>
                {day.label}
              </AppText>
              <AppText style={[styles.tabHint, index === dayIndex && styles.tabHintActive]}>
                {index === 0 ? `${open} hrs left` : `${open} hrs open`}
              </AppText>
            </Pressable>
          );
        })}
      </View>

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator color={COCKPIT.brand} />
          <AppText style={styles.muted}>Loading the slot grid…</AppText>
        </View>
      ) : (
        <ScrollView
          style={styles.list}
          contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom + vs(120) }]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void load('refresh')}
              tintColor={COCKPIT.brand}
            />
          }
        >
          {notice ? (
            <View style={styles.notice}>
              <AppText style={styles.noticeText}>{notice}</AppText>
            </View>
          ) : null}
          {error ? (
            <View style={[styles.notice, styles.noticeError]}>
              <AppText style={[styles.noticeText, styles.noticeErrorText]}>{error}</AppText>
              <Pressable accessibilityRole="button" onPress={() => void load()} style={styles.retry}>
                <AppText style={styles.retryText}>Retry</AppText>
              </Pressable>
            </View>
          ) : null}

          {daySlots.length === 0 ? (
            <View style={styles.empty}>
              <Clock3 size={ms(22)} color={COCKPIT.inkSubtle} strokeWidth={2} />
              <AppText style={styles.emptyTitle}>
                {dayIndex === 0 ? 'No hours left today' : 'This day is not open yet'}
              </AppText>
              <AppText style={styles.emptyBody}>
                {dayIndex === 0
                  ? 'Tomorrow’s grid is already open — pick your hours there.'
                  : 'The hub publishes hourly slots two days ahead.'}
              </AppText>
            </View>
          ) : (
            <>
              <View style={styles.listHead}>
                <AppText style={styles.listHeadText}>
                  {active.label} · {active.hint}
                </AppText>
                <Pressable
                  accessibilityRole="button"
                  onPress={toggleAll}
                  disabled={selectable.length === 0}
                  style={[styles.selectAll, selectable.length === 0 && styles.disabled]}
                >
                  <AppText style={styles.selectAllText}>
                    {allSelected ? 'Clear all' : 'Select All Available'}
                  </AppText>
                </Pressable>
              </View>

              {daySlots.map((slot) => {
                const key = slotKey(slot);
                const isSelected = selected.has(key);
                const isOpen = slot.status === 'AVAILABLE';
                return (
                  <Pressable
                    key={key}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: isSelected, disabled: !isOpen }}
                    accessibilityLabel={`${slot.label}, ${slot.demand.toLowerCase()}, ${slot.status.toLowerCase()}`}
                    onPress={() => (isOpen ? toggle(slot) : undefined)}
                    style={[
                      styles.slot,
                      isSelected && styles.slotSelected,
                      !isOpen && styles.slotClosed,
                    ]}
                  >
                    <View style={[styles.check, isSelected && styles.checkOn, !isOpen && styles.checkClosed]}>
                      {isSelected ? <Check size={ms(14)} color={COCKPIT.onBrand} strokeWidth={3} /> : null}
                    </View>
                    <View style={styles.slotBody}>
                      <View style={styles.slotTop}>
                        <AppText style={[styles.slotTime, !isOpen && styles.slotTimeClosed]}>
                          {slot.label}
                        </AppText>
                        <View
                          style={[
                            styles.pill,
                            slot.demand === 'PEAK' ? styles.pillPeak : styles.pillStandard,
                          ]}
                        >
                          {slot.demand === 'PEAK' ? (
                            <Flame size={ms(10)} color={COCKPIT.warning} strokeWidth={2.5} />
                          ) : null}
                          <AppText
                            style={[
                              styles.pillText,
                              slot.demand === 'PEAK' ? styles.pillTextPeak : styles.pillTextStandard,
                            ]}
                          >
                            {slot.demand === 'PEAK' ? 'Peak' : 'Standard'}
                          </AppText>
                        </View>
                        <View
                          style={[
                            styles.pill,
                            slot.status === 'AVAILABLE'
                              ? styles.pillOpen
                              : slot.status === 'BOOKED'
                                ? styles.pillBooked
                                : styles.pillFull,
                          ]}
                        >
                          <AppText
                            style={[
                              styles.pillText,
                              slot.status === 'AVAILABLE'
                                ? styles.pillTextOpen
                                : slot.status === 'BOOKED'
                                  ? styles.pillTextBooked
                                  : styles.pillTextFull,
                            ]}
                          >
                            {slot.status === 'AVAILABLE'
                              ? 'Available'
                              : slot.status === 'BOOKED'
                                ? 'Booked'
                                : 'Full'}
                          </AppText>
                        </View>
                        {slot.status === 'BOOKED' ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Cancel ${slot.label}`}
                            disabled={cancelling === key}
                            onPress={() => void cancelSlot(slot)}
                            style={styles.selectAll}
                          >
                            <AppText style={styles.selectAllText}>
                              {cancelling === key ? 'Cancelling…' : 'Cancel'}
                            </AppText>
                          </Pressable>
                        ) : null}
                      </View>
                      <AppText style={[styles.slotPay, !isOpen && styles.muted]}>
                        Est. {rupees(slot.payoutMinPaisa)}–{rupees(slot.payoutMaxPaisa)}/hr
                      </AppText>
                    </View>
                  </Pressable>
                );
              })}
            </>
          )}
        </ScrollView>
      )}

      <View style={[styles.footer, { paddingBottom: insets.bottom + vs(12) }]}>
        <View style={styles.footerMeta}>
          <AppText style={styles.footerCount}>
            {selected.size} {selected.size === 1 ? 'hour' : 'hours'} selected
          </AppText>
          <AppText style={styles.footerHint}>Paid per completed delivery + hourly band</AppText>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Confirm booking, ${selected.size} hours`}
          disabled={selected.size === 0 || booking}
          onPress={() => void confirm()}
          style={[styles.confirm, (selected.size === 0 || booking) && styles.disabled]}
        >
          {booking ? (
            <ActivityIndicator color={COCKPIT.onBrand} />
          ) : (
            <AppText style={styles.confirmText}>Confirm Booking ({selected.size} hrs)</AppText>
          )}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COCKPIT.canvas },
  header: { paddingTop: vs(52), paddingHorizontal: hs(20) },
  back: { alignSelf: 'flex-start', paddingVertical: vs(6) },
  backText: { ...CT_TYPE.label, color: COCKPIT.brand },
  title: { ...CT_TYPE.title, color: COCKPIT.ink, marginTop: vs(4) },
  subtitle: { ...CT_TYPE.body, color: COCKPIT.inkMuted, marginTop: vs(4), lineHeight: ms(19) },
  tabs: { flexDirection: 'row', gap: hs(8), paddingHorizontal: hs(20), marginTop: vs(16) },
  tab: {
    flex: 1,
    borderRadius: CT_RADIUS.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.card,
    paddingVertical: vs(10),
    alignItems: 'center',
    gap: vs(2),
  },
  tabActive: { backgroundColor: COCKPIT.brand, borderColor: COCKPIT.brand },
  tabLabel: { ...CT_TYPE.label, color: COCKPIT.ink },
  tabLabelActive: { color: COCKPIT.onBrand },
  tabHint: { fontSize: ms(11), color: COCKPIT.inkSubtle, fontWeight: '600' },
  tabHintActive: { color: 'rgba(255,255,255,0.78)' },
  list: { flex: 1, marginTop: vs(12) },
  listContent: { paddingHorizontal: hs(20), gap: vs(8) },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: vs(10) },
  muted: { color: COCKPIT.inkMuted },
  notice: {
    backgroundColor: COCKPIT.brandSoft,
    borderRadius: CT_RADIUS.md,
    padding: hs(12),
    gap: vs(6),
  },
  noticeError: { backgroundColor: COCKPIT.dangerSoft },
  noticeText: { ...CT_TYPE.body, color: COCKPIT.brandDeep },
  noticeErrorText: { color: COCKPIT.danger },
  retry: { alignSelf: 'flex-start', paddingVertical: vs(4) },
  retryText: { ...CT_TYPE.label, color: COCKPIT.danger },
  empty: {
    alignItems: 'center',
    gap: vs(6),
    paddingVertical: vs(40),
    backgroundColor: COCKPIT.card,
    borderRadius: CT_RADIUS.lg,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    paddingHorizontal: hs(20),
  },
  emptyTitle: { ...CT_TYPE.label, color: COCKPIT.ink },
  emptyBody: { ...CT_TYPE.body, color: COCKPIT.inkMuted, textAlign: 'center', lineHeight: ms(19) },
  listHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: vs(4),
    marginBottom: vs(2),
  },
  listHeadText: { ...CT_TYPE.label, color: COCKPIT.inkMuted, textTransform: 'uppercase', letterSpacing: 0.8 },
  selectAll: { paddingVertical: vs(6), paddingHorizontal: hs(4) },
  selectAllText: { ...CT_TYPE.label, color: COCKPIT.brand },
  slot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(12),
    backgroundColor: COCKPIT.card,
    borderRadius: CT_RADIUS.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    paddingHorizontal: hs(14),
    paddingVertical: vs(12),
    ...CT_SHADOW.card,
  },
  slotSelected: { borderColor: COCKPIT.brand, backgroundColor: COCKPIT.brandSoft },
  slotClosed: { backgroundColor: '#F1F5F9' },
  check: {
    width: ms(22),
    height: ms(22),
    borderRadius: ms(7),
    borderWidth: 1.5,
    borderColor: COCKPIT.inkSubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkOn: { backgroundColor: COCKPIT.brand, borderColor: COCKPIT.brand },
  checkClosed: { borderColor: COCKPIT.border, backgroundColor: 'transparent' },
  slotBody: { flex: 1, gap: vs(4) },
  slotTop: { flexDirection: 'row', alignItems: 'center', gap: hs(6), flexWrap: 'wrap' },
  slotTime: { ...CT_TYPE.label, color: COCKPIT.ink, minWidth: ms(92) },
  slotTimeClosed: { color: COCKPIT.inkSubtle },
  slotPay: { ...CT_TYPE.body, color: COCKPIT.inkMuted },
  pill: { flexDirection: 'row', alignItems: 'center', gap: hs(3), borderRadius: 999, paddingHorizontal: hs(7), paddingVertical: vs(2) },
  pillText: { fontSize: ms(11), fontWeight: '600' },
  pillPeak: { backgroundColor: COCKPIT.warningSoft },
  pillTextPeak: { color: '#B45309' },
  pillStandard: { backgroundColor: '#F1F5F9' },
  pillTextStandard: { color: COCKPIT.inkMuted },
  pillOpen: { backgroundColor: COCKPIT.successSoft },
  pillTextOpen: { color: COCKPIT.successStrong },
  pillBooked: { backgroundColor: COCKPIT.brandSoft },
  pillTextBooked: { color: COCKPIT.brandDeep },
  pillFull: { backgroundColor: '#FEE2E2' },
  pillTextFull: { color: COCKPIT.danger },
  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: COCKPIT.card,
    borderTopWidth: 1,
    borderTopColor: COCKPIT.border,
    paddingHorizontal: hs(20),
    paddingTop: vs(12),
    gap: vs(10),
  },
  footerMeta: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  footerCount: { ...CT_TYPE.label, color: COCKPIT.ink },
  footerHint: { fontSize: ms(11), color: COCKPIT.inkSubtle },
  confirm: {
    backgroundColor: COCKPIT.brand,
    borderRadius: CT_RADIUS.md,
    paddingVertical: vs(14),
    alignItems: 'center',
  },
  confirmText: { ...CT_TYPE.label, color: COCKPIT.onBrand },
  disabled: { opacity: 0.45 },
});
