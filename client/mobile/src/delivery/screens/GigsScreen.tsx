import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { CalendarDays, Lock, Sparkles } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { gateway, type DeliveryIncentiveStatus, type DeliverySlotView } from '@/services/api/GatewayClient';
import type { DeliveryPartnerStackParamList, DeliveryTabParamList } from '@/features/delivery-partner/navigation';
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import { CockpitHeader } from '../Shell';
import { CT_RADIUS, CT_SPACE, CT_TYPE } from '../theme/tokens';
import { useCockpitColors } from '../theme/themeStore';
import {
  formatINRShort,
  formatISTDateLong,
  formatISTDayNum,
  formatISTMonth,
  formatISTWeekdayShort,
  istDateKey,
  tabular,
} from '../format';
import { hs, ms, vs } from '@/utils/responsive';

type DayGroup = {
  date: string;
  slots: DeliverySlotView[];
  bookedCount: number;
  openCount: number;
  minPaisa: number;
  maxPaisa: number;
  hours: number;
  lockedUntil?: string;
  superGig: boolean;
};

export function GigsScreen({ navigation }: BottomTabScreenProps<DeliveryTabParamList, 'Gigs'>) {
  const C = useCockpitColors();
  const rootNav = useNavigation<NativeStackNavigationProp<DeliveryPartnerStackParamList>>();
  const [slots, setSlots] = useState<DeliverySlotView[]>([]);
  const [bookedDates, setBookedDates] = useState<Record<string, number>>({});
  const [incentives, setIncentives] = useState<DeliveryIncentiveStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [grid, booked, inc] = await Promise.all([
        gateway.getDeliverySlotGrid(),
        gateway.getDeliveryBookedSlots().catch(() => ({ slots: [], activeNow: false })),
        gateway.getDeliveryIncentives().catch(() => null),
      ]);
      setSlots(grid.slots);
      const counts: Record<string, number> = {};
      for (const s of booked.slots) counts[s.date] = (counts[s.date] ?? 0) + 1;
      setBookedDates(counts);
      setIncentives(inc);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load gigs.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const days = useMemo<DayGroup[]>(() => {
    const byDate = new Map<string, DeliverySlotView[]>();
    for (const s of slots) {
      const list = byDate.get(s.date) ?? [];
      list.push(s);
      byDate.set(s.date, list);
    }
    const out: DayGroup[] = [];
    for (const [date, list] of byDate) {
      const open = list.filter((s) => s.status === 'AVAILABLE');
      const minPaisa = list.reduce((m, s) => Math.min(m, s.estMinPaisa ?? s.payoutMinPaisa), Number.MAX_SAFE_INTEGER);
      const maxPaisa = list.reduce((m, s) => Math.max(m, s.estMaxPaisa ?? s.payoutMaxPaisa), 0);
      const unlock = list.find((s) => s.unlockAt && s.status !== 'AVAILABLE')?.unlockAt;
      out.push({
        date,
        slots: list,
        bookedCount: Math.max(bookedDates[date] ?? 0, list.filter((s) => s.status === 'BOOKED').length),
        openCount: open.length,
        minPaisa: minPaisa === Number.MAX_SAFE_INTEGER ? 0 : minPaisa,
        maxPaisa,
        hours: list.length,
        lockedUntil: open.length === 0 ? unlock : undefined,
        superGig: list.some((s) => s.tier === 'SUPER'),
      });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }, [slots, bookedDates]);

  const monthLabel = useMemo(() => (days[0] ? formatISTMonth(days[0].date) : formatISTMonth(istDateKey(new Date()))).toUpperCase(), [days]);
  const rules = incentives?.rules ?? [];

  return (
    <View style={[styles.screen, { backgroundColor: C.canvas }]}>
      <CockpitHeader title="Gigs" onBack={() => navigation.navigate('Feed')} />
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={C.brand} />
        }
      >
        {rules.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.carousel}>
            {rules.map((rule) => (
              <View key={rule.ruleId} style={[styles.bonusCard, { backgroundColor: C.brandSoft }]}>
                <View style={[styles.bonusIcon, { backgroundColor: C.brandSoft }]}>
                  <Sparkles size={ms(18)} color={C.brand} strokeWidth={2} />
                </View>
                <View style={styles.bonusBody}>
                  <AppText style={[CT_TYPE.title, { color: C.ink }]} numberOfLines={1}>
                    Earn extra {formatINRShort(rule.bonusPaisa)}
                  </AppText>
                  <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]} numberOfLines={1}>
                    {rule.title} · {rule.current}/{rule.threshold} orders
                  </AppText>
                </View>
              </View>
            ))}
          </ScrollView>
        ) : null}

        <AppText style={[styles.month, { color: C.inkMuted }]}>{monthLabel}</AppText>

        {loading ? (
          <ActivityIndicator color={C.brand} style={styles.loader} />
        ) : error ? (
          <View style={styles.empty}>
            <AppText style={[CT_TYPE.label, { color: C.ink }]}>{error}</AppText>
            <Pressable onPress={() => void load()} style={[styles.retry, { backgroundColor: C.ink }]}>
              <AppText style={[CT_TYPE.strong, { color: C.onInk }]}>Retry</AppText>
            </Pressable>
          </View>
        ) : days.length === 0 ? (
          <View style={styles.empty}>
            <CalendarDays size={ms(28)} color={C.inkMuted} />
            <AppText style={[CT_TYPE.title, { color: C.ink }]}>No gigs open yet</AppText>
            <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>Pull down to refresh when your zone publishes slots.</AppText>
          </View>
        ) : (
          <View style={styles.dayList}>
            {days.map((day) => {
              const booked = day.bookedCount > 0;
              const open = !booked && day.openCount > 0;
              const locked = !booked && !open;
              const tileBg = booked ? C.brand : open ? C.success : C.canvas;
              const tileInk = locked ? C.inkMuted : C.onBrand;
              return (
                <Pressable
                  key={day.date}
                  onPress={() => rootNav.navigate('GigsDate', { date: day.date })}
                  style={styles.dayCard}
                  accessibilityRole="button"
                  accessibilityLabel={`Gigs on ${formatISTDateLong(day.date)}`}
                >
                  {day.superGig ? (
                    <View style={[styles.superPill, { backgroundColor: C.brand }]}>
                      <AppText style={[styles.superPillText, { color: C.onBrand }]}>SUPER GIGS</AppText>
                    </View>
                  ) : null}
                  <View style={[styles.dateTile, { backgroundColor: tileBg }]}>
                    <AppText style={[styles.dateNum, { color: tileInk }]}>{formatISTDayNum(day.date)}</AppText>
                    <AppText style={[styles.dateDow, { color: tileInk }]}>{formatISTWeekdayShort(day.date)}</AppText>
                  </View>
                  <View style={styles.dayBody}>
                    {booked ? (
                      <>
                        <AppText style={[CT_TYPE.label, { color: C.ink }]} numberOfLines={1}>
                          {day.bookedCount} {day.bookedCount === 1 ? 'Gig' : 'Gigs'} booked - {day.hours} {day.hours === 1 ? 'hour' : 'hours'}
                        </AppText>
                        <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]} numberOfLines={1}>
                          Estimated Payout - {formatINRShort(day.minPaisa)} - {formatINRShort(day.maxPaisa)}
                        </AppText>
                      </>
                    ) : open ? (
                      <>
                        <AppText style={[CT_TYPE.label, { color: C.ink }]}>Booking open</AppText>
                        <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>Book now to earn more</AppText>
                      </>
                    ) : (
                      <>
                        <View style={[styles.storePill, { backgroundColor: C.card }]}>
                          <AppText style={[styles.storePillText, { color: C.inkMuted }]}>STORE GIGS</AppText>
                        </View>
                        <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]} numberOfLines={1}>
                          {day.lockedUntil ? `Booking opens at ${day.lockedUntil}` : 'Booking opens soon'}
                        </AppText>
                      </>
                    )}
                  </View>
                  {locked ? <Lock size={ms(16)} color={C.inkMuted} style={styles.lockIcon} /> : null}
                </Pressable>
              );
            })}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingHorizontal: hs(16), paddingTop: vs(12), paddingBottom: vs(32) },
  carousel: { gap: hs(12), paddingBottom: vs(16) },
  bonusCard: {
    width: ms(280),
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(12),
    borderRadius: CT_RADIUS.lg,
    padding: hs(14),
    minHeight: 56,
  },
  bonusIcon: { width: ms(40), height: ms(40), borderRadius: ms(20), alignItems: 'center', justifyContent: 'center' },
  bonusBody: { flex: 1, gap: vs(2) },
  month: { ...CT_TYPE.micro, textAlign: 'center', letterSpacing: 1.2, marginVertical: vs(16) },
  loader: { marginTop: vs(40) },
  empty: {
    alignItems: 'center',
    gap: vs(8),
    padding: hs(24),
    marginTop: vs(24),
  },
  retry: { borderRadius: CT_RADIUS.pill, paddingHorizontal: hs(20), minHeight: 48, justifyContent: 'center' },
  dayList: { gap: 0 },
  dayCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(12),
    minHeight: 64,
    paddingVertical: vs(12),
  },
  superPill: {
    alignSelf: 'flex-start',
    borderRadius: CT_RADIUS.pill,
    paddingHorizontal: hs(8),
    paddingVertical: vs(2),
    marginBottom: vs(2),
  },
  superPillText: { ...CT_TYPE.micro, color: '#FFFFFF', fontSize: ms(9), letterSpacing: 0.6 },
  storePill: {
    alignSelf: 'flex-start',
    borderRadius: CT_RADIUS.pill,
    paddingHorizontal: hs(8),
    paddingVertical: vs(2),
    marginBottom: vs(2),
  },
  storePillText: { ...CT_TYPE.micro, fontSize: ms(9), letterSpacing: 0.6 },
  dateTile: {
    width: ms(56),
    height: ms(56),
    borderRadius: CT_RADIUS.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dateNum: { fontFamily: CT_TYPE.title.fontFamily, fontSize: ms(20), lineHeight: ms(24), ...tabular },
  dateDow: { ...CT_TYPE.micro, fontSize: ms(10) },
  dayBody: { flex: 1, gap: vs(2) },
  lockIcon: { marginLeft: hs(4) },
});
