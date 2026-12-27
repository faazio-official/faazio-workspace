import React, { useEffect, useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { CheckCircle2 } from 'lucide-react-native';
import AppText from '@/components/AppText';
import type { DeliveryPartnerStackParamList } from '@/features/delivery-partner/navigation';
import { CockpitHeader } from '../Shell';
import { CT_RADIUS, CT_TYPE } from '../theme/tokens';
import { useCockpitColors } from '../theme/themeStore';
import { formatINRShort, formatISTDateLong, formatLoginHours, tabular } from '../format';
import { useGoOnlineGateStore } from '../goOnlineGateStore';
import { hs, ms, vs } from '@/utils/responsive';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'BookingStatus'>;

export function BookingStatusScreen({ navigation, route }: Props) {
  const C = useCockpitColors();
  const { date, gigs, hours, estMinPaisa, estMaxPaisa, breakMinutes, activeNow, tier } = route.params;
  const promptActiveGig = useGoOnlineGateStore((s) => s.promptActiveGig);

  // Pop-up #2 fires as soon as the booked gig is active right now.
  useEffect(() => {
    if (activeNow) promptActiveGig(formatISTDateLong(date));
  }, [activeNow, date, promptActiveGig]);

  const rows = useMemo(
    () => Array.from({ length: Math.max(1, gigs) }, (_, i) => i + 1),
    [gigs],
  );

  return (
    <View style={[styles.screen, { backgroundColor: C.canvas }]}>
      <CockpitHeader title="Booking Status" onBack={() => navigation.goBack()} showActions={false} />
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <AppText style={[styles.date, { color: C.inkMuted }]}>{formatISTDateLong(date).toUpperCase()}</AppText>
        <View style={[styles.mint, { backgroundColor: C.successSoft }]}>
          <CheckCircle2 size={ms(18)} color={C.success} />
          <AppText style={[CT_TYPE.strong, { color: C.success }]}>
            {gigs} Gig{gigs === 1 ? '' : 's'} booked
          </AppText>
        </View>
        <View style={[styles.card, { backgroundColor: C.card }]}>
          {rows.map((n) => (
            <View
              key={n}
              style={[styles.row, n > 1 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.hairline } : null]}
            >
              <View>
                <AppText style={[CT_TYPE.strong, { color: C.ink }]}>Gig {n}</AppText>
                <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>{tier ?? 'REGULAR'}</AppText>
              </View>
              <AppText style={[CT_TYPE.label, { color: C.inkMuted }]}>{breakMinutes} min break</AppText>
            </View>
          ))}
        </View>
        <AppText style={[CT_TYPE.caption, { color: C.inkMuted, marginTop: vs(10) }]}>
          {hours} hour{hours === 1 ? '' : 's'} total · IST
        </AppText>
      </ScrollView>
      <View style={[styles.footer, { backgroundColor: C.card, borderTopColor: C.border }]}>
        <View style={[styles.strip, { backgroundColor: C.brand }]}>
          <AppText style={[styles.stripLabel, { color: C.onBrand }]}>Estimated payout</AppText>
          <AppText style={[styles.stripValue, { color: C.onBrand }]}>
            {formatINRShort(estMinPaisa)} - {formatINRShort(estMaxPaisa)}
          </AppText>
        </View>
        <Pressable
          onPress={() => navigation.navigate('Main', { screen: 'Feed' })}
          style={[styles.okBtn, { backgroundColor: C.ink }]}
        >
          <AppText style={[CT_TYPE.strong, { color: C.onInk, fontSize: ms(15) }]}>Okay, Got it</AppText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingHorizontal: hs(16), paddingTop: vs(14), paddingBottom: vs(24) },
  date: { ...CT_TYPE.micro, letterSpacing: 1.2, textAlign: 'center', marginBottom: vs(12) },
  mint: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(8),
    borderRadius: CT_RADIUS.md,
    paddingVertical: vs(12),
    marginBottom: vs(12),
  },
  card: { borderRadius: CT_RADIUS.md, paddingHorizontal: hs(14) },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: vs(12) },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: hs(16), paddingTop: vs(10), paddingBottom: vs(10) },
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopLeftRadius: CT_RADIUS.md,
    borderTopRightRadius: CT_RADIUS.md,
    paddingHorizontal: hs(14),
    paddingVertical: vs(10),
  },
  stripLabel: { ...CT_TYPE.label, color: '#FFFFFF' },
  stripValue: { ...CT_TYPE.strong, color: '#FFFFFF', ...tabular },
  okBtn: { alignItems: 'center', borderRadius: CT_RADIUS.sm, paddingVertical: vs(14), marginTop: vs(8) },
});
