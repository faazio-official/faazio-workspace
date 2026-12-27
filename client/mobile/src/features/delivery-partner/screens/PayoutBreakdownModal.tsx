import React from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { X } from 'lucide-react-native';
import AppText from '@/components/AppText';
import OverlaySurface from '@/components/shared/OverlaySurface';
import { DPButton } from '@/components/shared/dp';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { useDpStyles } from '@/delivery/theme/useDpStyles';
import type { RiderPayout } from '@/services/api/GatewayClient';
import { hs, ms, vs } from '@/utils/responsive';
import { PayoutBreakdownCard } from '../components/PayoutBreakdownCard';

interface Props {
  visible: boolean;
  payout: RiderPayout | null;
  /** Collision-safe short order reference shown in the header (defaults to the last 6 chars). */
  orderRef?: string;
  /** Live base distance from the rate card, so the "Base (first N km)" label never drifts. */
  baseDistanceKm?: number;
  onClose: () => void;
}

export function PayoutBreakdownModal({ visible, payout, orderRef, baseDistanceKm, onClose }: Props) {
  // The overlay paints inside the app root, so a nested provider still reports real insets.
  return (
    <OverlaySurface visible={visible} onRequestClose={onClose} fade={false}>
      <SafeAreaProvider>
        <BreakdownBody
          payout={payout}
          orderRef={orderRef}
          baseDistanceKm={baseDistanceKm}
          onClose={onClose}
        />
      </SafeAreaProvider>
    </OverlaySurface>
  );
}

function BreakdownBody({ payout, orderRef, baseDistanceKm, onClose }: Omit<Props, 'visible'>) {
  const insets = useSafeAreaInsets();
  const C = useCockpitColors();
  const styles = useDpStyles(makeStyles);

  if (!payout) {
    return <View style={styles.page} />;
  }

  return (
    <View style={styles.page}>
      <View style={[styles.header, { paddingTop: insets.top + vs(8) }]}>
        <View style={styles.headerText}>
          <AppText style={styles.title}>Payout breakdown</AppText>
          <AppText style={styles.subtitle}>Order {orderRef ?? payout.orderId.slice(-6)}</AppText>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close payout breakdown"
          onPress={onClose}
          hitSlop={hs(8)}
          style={styles.close}
        >
          <X size={ms(20)} color={C.ink} strokeWidth={2} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <PayoutBreakdownCard payout={payout} baseDistanceKm={baseDistanceKm} />

        <AppText style={styles.note}>
          Amounts are server-derived from the stored distance and surge basis. Disbursement is
          recorded by a Faazio admin; bank credit timing depends on the payout run.
        </AppText>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: insets.bottom + vs(16) }]}>
        <DPButton label="Done" onPress={onClose} />
      </View>
    </View>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: C.canvas },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: hs(12),
      paddingHorizontal: hs(16),
      paddingBottom: vs(12),
      backgroundColor: C.canvas,
    },
    headerText: { flexShrink: 1 },
    title: { ...DP_TYPE.title, color: C.ink, fontWeight: '600' },
    subtitle: { ...DP_TYPE.caption, color: C.inkMuted, marginTop: vs(2) },
    close: {
      width: DELIVERY.touch.min,
      height: DELIVERY.touch.min,
      borderRadius: DELIVERY.radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: C.hudSoft,
    },
    body: { padding: hs(16), paddingBottom: vs(24) },
    note: { ...DP_TYPE.caption, color: C.inkMuted, marginTop: vs(12) },
    footer: {
      paddingHorizontal: hs(16),
      paddingTop: vs(12),
      backgroundColor: C.canvas,
    },
  });