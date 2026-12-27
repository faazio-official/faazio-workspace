import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Check, ChevronLeft, CloudSun, Moon, PlayCircle, Star } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { gateway, type DeliverySlotView, type PartnerContent } from '@/services/api/GatewayClient';
import type { DeliveryPartnerStackParamList } from '@/features/delivery-partner/navigation';
import { CockpitHeader } from '../Shell';
import { CT_RADIUS, CT_TYPE } from '../theme/tokens';
import { useCockpitColors } from '../theme/themeStore';
import { formatINRShort, formatISTDateLong, tabular } from '../format';
import { hs, ms, vs } from '@/utils/responsive';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'GigsDate'>;

const GROUPS: { key: 'morning' | 'afternoon' | 'evening' | 'night'; title: string; from: number; to: number }[] = [
  { key: 'morning', title: 'Morning Gigs', from: 6, to: 11 },
  { key: 'afternoon', title: 'Afternoon Gigs', from: 12, to: 16 },
  { key: 'evening', title: 'Evening Gigs', from: 17, to: 20 },
  { key: 'night', title: 'Night Gigs', from: 21, to: 23 },
];

function slotStart(label: string): string {
  return label.split(/[–-]/)[0]?.trim() ?? label;
}
function slotEnd(label: string): string {
  return label.split(/[–-]/)[1]?.trim() ?? '';
}

export function GigsDateScreen({ navigation, route }: Props) {
  const C = useCockpitColors();
  const { date } = route.params;
  const [slots, setSlots] = useState<DeliverySlotView[]>([]);
  const [content, setContent] = useState<PartnerContent | null>(null);
  const [selected, setSelected] = useState<Record<number, boolean>>({});
  const [filter, setFilter] = useState<'all' | 'open' | 'booked'>('open');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [booking, setBooking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [grid, partner] = await Promise.all([
        gateway.getDeliverySlotGrid(),
        gateway.getDeliveryPartnerContent().catch(() => null),
      ]);
      setSlots(grid.slots.filter((s) => s.date === date));
      setContent(partner);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load slots.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [date]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    if (filter === 'open') return slots.filter((s) => s.status === 'AVAILABLE');
    if (filter === 'booked') return slots.filter((s) => s.status === 'BOOKED');
    return slots;
  }, [slots, filter]);

  const chosen = useMemo(() => slots.filter((s) => selected[s.hour]), [slots, selected]);

  const summary = useMemo(() => {
    const min = chosen.reduce((sum, s) => sum + (s.estMinPaisa ?? s.payoutMinPaisa), 0);
    const max = chosen.reduce((sum, s) => sum + (s.estMaxPaisa ?? s.payoutMaxPaisa), 0);
    const breaks = chosen.reduce((sum, s) => sum + (s.breakMinutes ?? 0), 0);
    return { min, max, breaks, hours: chosen.length };
  }, [chosen]);

  const toggle = (slot: DeliverySlotView) => {
    if (slot.status !== 'AVAILABLE') return;
    setSelected((prev) => ({ ...prev, [slot.hour]: !prev[slot.hour] }));
  };

  const book = useCallback(async () => {
    if (chosen.length === 0 || booking) return;
    setBooking(true);
    setError(null);
    try {
      await gateway.bookDeliverySlots(chosen.map((s) => ({ date: s.date, hour: s.hour })));
      const booked = await gateway.getDeliveryBookedSlots().catch(() => ({ slots: [], activeNow: false }));
      const tier = chosen.find((s) => s.tier === 'SUPER')?.tier ?? chosen[0]?.tier ?? 'REGULAR';
      setSelected({});
      navigation.replace('BookingStatus', {
        date,
        gigs: chosen.length,
        hours: chosen.length,
        estMinPaisa: summary.min,
        estMaxPaisa: summary.max,
        breakMinutes: summary.breaks,
        activeNow: booked.activeNow,
        tier,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not book these gigs.');
    } finally {
      setBooking(false);
    }
  }, [booking, chosen, date, navigation, summary]);

  const viewVideo = content?.watchVideoUrl
    ? () => {
        void import('react-native').then(({ Linking }) => Linking.openURL(content.watchVideoUrl));
      }
    : undefined;

  const zones = content?.assignedZone;
  const store = content?.assignedStore;

  return (
    <View style={[styles.screen, { backgroundColor: C.canvas }]}>
      <CockpitHeader
        title={`Gigs, ${formatISTDateLong(date)}`}
        onBack={() => navigation.goBack()}
        showActions={false}
      />
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={C.brand} />
        }
      >
        {viewVideo ? (
          <Pressable onPress={viewVideo} style={[styles.videoBanner, { backgroundColor: C.brandSoft }]}>
            <PlayCircle size={ms(18)} color={C.brand} />
            <AppText style={[CT_TYPE.strong, { color: C.brand }]}>Watch video</AppText>
          </Pressable>
        ) : null}

        {zones || store ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.storeRow}>
            {store ? (
              <View style={[styles.storeCard, { backgroundColor: C.card }]}>
                <AppText style={[CT_TYPE.micro, { color: C.inkMuted }]}>BASE STORE</AppText>
                <AppText style={[CT_TYPE.strong, { color: C.ink }]} numberOfLines={1}>{store.name}</AppText>
                <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]} numberOfLines={1}>{store.id}</AppText>
              </View>
            ) : null}
            {zones ? (
              <View style={[styles.storeCard, { backgroundColor: C.card }]}>
                <AppText style={[CT_TYPE.micro, { color: C.inkMuted }]}>ASSIGNED ZONE</AppText>
                <AppText style={[CT_TYPE.strong, { color: C.ink }]} numberOfLines={1}>{zones.zoneName}</AppText>
                <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]} numberOfLines={1}>{zones.zoneCode}</AppText>
              </View>
            ) : null}
          </ScrollView>
        ) : null}

        <View style={styles.filters}>
          {(['all', 'open', 'booked'] as const).map((f) => {
            const active = filter === f;
            return (
              <Pressable
                key={f}
                onPress={() => setFilter(f)}
                style={[
                  styles.filterPill,
                  active ? { backgroundColor: C.ink } : { backgroundColor: C.card },
                ]}
              >
                <AppText style={[CT_TYPE.label, { color: active ? C.onInk : C.ink }]}>
                  {f === 'all' ? 'All' : f === 'open' ? 'Open' : 'Booked'}
                </AppText>
              </Pressable>
            );
          })}
        </View>

        {loading ? (
          <ActivityIndicator color={C.brand} style={styles.loader} />
        ) : error ? (
          <AppText style={[CT_TYPE.label, { color: C.danger }]}>{error}</AppText>
        ) : filtered.length === 0 ? (
          <View style={styles.empty}>
            <AppText style={[CT_TYPE.label, { color: C.ink }]}>No gigs to show here</AppText>
            <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>Try another filter.</AppText>
          </View>
        ) : (
          GROUPS.map((group) => {
            const list = filtered.filter((s) => s.hour >= group.from && s.hour <= group.to);
            if (list.length === 0) return null;
            const Icon = group.key === 'night' ? Moon : CloudSun;
            const iconColor = group.key === 'night' ? C.warning : C.warning;
            return (
              <View key={group.key} style={styles.groupCard}>
                <View style={styles.groupHeader}>
                  <View style={styles.groupHeaderText}>
                    <AppText style={styles.groupTitle}>{group.title}</AppText>
                    <AppText style={styles.groupSubtitle}>
                      {slotStart(list[0].label)} - {slotEnd(list[list.length - 1].label)} • {list.length} Gig{list.length === 1 ? '' : 's'}
                    </AppText>
                  </View>
                  <Icon size={ms(22)} color={iconColor} />
                </View>
                {list.map((slot, idx) => {
                  const isBooked = slot.status === 'BOOKED';
                  const isFull = slot.status === 'FULL';
                  const on = !!selected[slot.hour];
                  const min = slot.estMinPaisa ?? slot.payoutMinPaisa;
                  const max = slot.estMaxPaisa ?? slot.payoutMaxPaisa;
                  return (
                    <React.Fragment key={slot.hour}>
                    {idx > 0 ? <View style={[styles.hairline, { backgroundColor: C.hairline }]} /> : null}
                    <Pressable
                      onPress={() => toggle(slot)}
                      disabled={isBooked || isFull}
                      style={styles.slotRow}
                    >
                      <View style={styles.slotBody}>
                        <View style={styles.slotTop}>
                          <AppText style={[CT_TYPE.strong, { color: isFull ? C.inkMuted : C.ink }]}>{slot.label}</AppText>
                          {slot.demand === 'PEAK' ? <Star size={ms(13)} color={C.warning} fill={C.warning} /> : null}
                          {slot.tier === 'SUPER' ? (
                            <View style={[styles.tierPill, { backgroundColor: C.brandDeep }]}>
                              <AppText style={styles.tierText}>SUPER</AppText>
                            </View>
                          ) : null}
                        </View>
                        <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>
                          {formatINRShort(min)} - {formatINRShort(max)} per hour
                        </AppText>
                        {slot.noMinLoginHours ? (
                          <AppText style={[CT_TYPE.caption, { color: C.danger }]}>Free Gig: No min. login hours required</AppText>
                        ) : null}
                        {slot.breakMinutes ? (
                          <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>{slot.breakMinutes} min break</AppText>
                        ) : null}
                      </View>
                      <View
                        style={[
                          styles.checkbox,
                          on
                            ? { backgroundColor: C.ink }
                            : isBooked
                              ? { backgroundColor: C.successSoft }
                              : { backgroundColor: C.canvas },
                        ]}
                      >
                        {on || isBooked ? <Check size={ms(15)} color={on ? C.onInk : C.success} strokeWidth={2.6} /> : null}
                      </View>
                    </Pressable>
                    </React.Fragment>
                  );
                })}
              </View>
            );
          })
        )}

        <AppText style={[CT_TYPE.caption, { color: C.inkMuted, marginTop: vs(12) }]}>
          {slots.find((s) => s.payoutDisclaimer)?.payoutDisclaimer ??
            'Estimated payout is indicative and depends on orders, distance and demand during the gig.'}
        </AppText>
      </ScrollView>

      <View style={[styles.footer, { backgroundColor: C.card, borderTopColor: C.border }]}>
        {chosen.length > 0 ? (
          <View style={[styles.footerStrip, { backgroundColor: C.brand }]}>
            <View>
              <AppText style={[styles.footerStripLabel, { color: C.onBrand }]}>Estimated payout</AppText>
              <AppText style={[styles.footerStripMeta, { color: C.onBrand, opacity: 0.8 }]}>Selected Gigs</AppText>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <AppText style={[styles.footerStripValue, { color: C.onBrand }]}>
                {formatINRShort(summary.min)} - {formatINRShort(summary.max)}
              </AppText>
              <AppText style={[styles.footerStripMeta, { color: C.onBrand, opacity: 0.8 }]}>
                {chosen.length} Gig{chosen.length === 1 ? '' : 's'} ({summary.hours} hours)
              </AppText>
            </View>
          </View>
        ) : null}
        <Pressable
          onPress={() => void book()}
          disabled={chosen.length === 0 || booking}
          style={[
            styles.bookBtn,
            { backgroundColor: chosen.length === 0 ? C.border : C.ink, opacity: booking ? 0.7 : 1 },
          ]}
        >
          <AppText style={[CT_TYPE.strong, { color: chosen.length === 0 ? C.inkMuted : C.onInk, fontSize: ms(15) }]}>
            {booking ? 'Booking…' : 'Book now'}
          </AppText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingHorizontal: hs(16), paddingTop: vs(12), paddingBottom: vs(24) },
  videoBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
    borderRadius: CT_RADIUS.md,
    paddingHorizontal: hs(14),
    paddingVertical: vs(10),
    marginBottom: vs(10),
  },
  storeRow: { gap: hs(10), paddingBottom: vs(12) },
  storeCard: {
    minWidth: ms(190),
    borderRadius: CT_RADIUS.md,
    padding: hs(12),
    gap: vs(2),
  },
  filters: { flexDirection: 'row', gap: hs(8), marginBottom: vs(16) },
  filterPill: { borderRadius: CT_RADIUS.pill, paddingHorizontal: hs(16), minHeight: 44, justifyContent: 'center' },
  loader: { marginTop: vs(32) },
  empty: {
    alignItems: 'center',
    gap: vs(6),
    padding: hs(22),
    marginTop: vs(16),
  },
  hairline: { height: StyleSheet.hairlineWidth, marginHorizontal: hs(14) },
  groupCard: {
    marginBottom: vs(20),
  },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: CT_RADIUS.md,
    paddingHorizontal: hs(14),
    paddingVertical: vs(12),
  },
  groupHeaderText: { flex: 1, gap: vs(2) },
  groupTitle: { ...CT_TYPE.title, fontSize: ms(16) },
  groupSubtitle: { ...CT_TYPE.caption },
  slotRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    paddingHorizontal: hs(4),
    paddingVertical: vs(12),
    minHeight: 56,
  },
  slotBody: { flex: 1, gap: vs(2) },
  slotTop: { flexDirection: 'row', alignItems: 'center', gap: hs(6) },
  tierPill: { borderRadius: CT_RADIUS.pill, paddingHorizontal: hs(6), paddingVertical: vs(1) },
  tierText: { ...CT_TYPE.micro, color: '#FFFFFF', fontSize: ms(9), letterSpacing: 0.5 },
  checkbox: {
    width: ms(28),
    height: ms(28),
    borderRadius: CT_RADIUS.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footer: { paddingHorizontal: hs(16), paddingBottom: vs(10), paddingTop: vs(10) },
  footerStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopLeftRadius: CT_RADIUS.md,
    borderTopRightRadius: CT_RADIUS.md,
    paddingHorizontal: hs(14),
    paddingVertical: vs(10),
  },
  footerStripLabel: { ...CT_TYPE.label, color: '#FFFFFF' },
  footerStripMeta: { ...CT_TYPE.micro, color: 'rgba(255,255,255,0.8)' },
  footerStripValue: { ...CT_TYPE.strong, color: '#FFFFFF', fontSize: ms(14), ...tabular },
  bookBtn: { alignItems: 'center', justifyContent: 'center', borderRadius: CT_RADIUS.sm, paddingVertical: vs(14), marginTop: vs(8) },
});
