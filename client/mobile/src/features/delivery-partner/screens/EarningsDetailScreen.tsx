import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AppText from '@/components/AppText';
import {
  DPPage,
  DPPageHeader,
  DPBackLink,
  DPErrorState,
  DPSkeleton,
} from '@/components/shared/dp';
import { DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useDpStyles } from '@/delivery/theme/useDpStyles';
import { gateway, type PayoutSettings, type RiderPayout } from '@/services/api/GatewayClient';
import { hs, vs } from '@/utils/responsive';
import type { DeliveryPartnerStackParamList } from '../navigation';
import { DeliveryHeader } from '../components/DeliveryHeader';
import { PayoutBreakdownCard } from '../components/PayoutBreakdownCard';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'EarningsDetail'>;

/** Single-order payout breakdown from `GET /delivery/payouts/{orderId}`. */
export function EarningsDetailScreen({ navigation, route }: Props) {
  const styles = useDpStyles(makeStyles);
  const { orderId } = route.params;
  const [payout, setPayout] = useState<RiderPayout | null>(null);
  const [rateCard, setRateCard] = useState<PayoutSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [nextPayout, card] = await Promise.all([
        gateway.getDeliveryPayout(orderId),
        gateway.getDeliveryPayoutSettings().catch(() => null),
      ]);
      setPayout(nextPayout);
      setRateCard(card);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load this payout.');
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <DPPage header={<DeliveryHeader />}>
      <DPBackLink onPress={() => navigation.goBack()} />
      <DPPageHeader title={`Order ${orderId.slice(-6)}`} description="Payout breakdown" />

      {loading && !payout ? (
        <DPSkeleton lines={5} />
      ) : error && !payout ? (
        <DPErrorState description={error} onRetry={() => void load()} />
      ) : payout ? (
        <>
          {error ? <AppText style={styles.error}>{error}</AppText> : null}
          <PayoutBreakdownCard
            payout={payout}
            baseDistanceKm={rateCard?.baseDistanceKm}
            style={styles.card}
          />
          <AppText style={styles.note}>
            Amounts are server-derived from the stored distance and surge basis. Disbursement is
            recorded by a Faazio admin; bank credit timing depends on the payout run.
          </AppText>
        </>
      ) : null}
    </DPPage>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    card: { marginBottom: vs(12) },
    note: { ...DP_TYPE.caption, color: C.inkMuted },
    error: { ...DP_TYPE.caption, color: C.danger, marginBottom: vs(10) },
  });