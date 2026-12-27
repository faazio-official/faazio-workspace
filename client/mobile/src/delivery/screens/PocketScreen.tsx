import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { CheckCircle2, ChevronRight, X } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { gateway, type DeliveryPocketSummary } from '@/services/api/GatewayClient';
import type { DeliveryPartnerStackParamList } from '@/features/delivery-partner/navigation';
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { DeliveryTabParamList } from '@/features/delivery-partner/navigation';
import { CockpitHeader } from '../Shell';
import { CT_RADIUS, CT_TYPE } from '../theme/tokens';
import { useCockpitColors } from '../theme/themeStore';
import { formatINR, formatISTDateNumeric, tabular } from '../format';
import { hs, ms, vs } from '@/utils/responsive';

const WITHDRAW_REASON_COPY: Record<string, string> = {
  withdrawals_not_enabled: 'Withdrawals are not enabled for your account yet.',
  rider_is_not_active: 'Withdrawals unlock once your rider account is active.',
  below_minimum: 'Your pocket balance is below the minimum withdrawal amount.',
};

function withdrawUnavailableCopy(reason: string): string {
  return WITHDRAW_REASON_COPY[reason] ?? 'Withdrawals are unavailable right now.';
}

export function PocketScreen({ navigation }: BottomTabScreenProps<DeliveryTabParamList, 'Pocket'>) {
  const C = useCockpitColors();
  const rootNav = useNavigation<NativeStackNavigationProp<DeliveryPartnerStackParamList>>();
  const [data, setData] = useState<DeliveryPocketSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<'deposit' | 'withdraw' | null>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'UPI' | 'CASH_HEAD'>('UPI');
  const [utr, setUtr] = useState('');
  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await gateway.getDeliveryPocket());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your pocket.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openModal = (kind: 'deposit' | 'withdraw') => {
    setAmount('');
    setUtr('');
    setModalError(null);
    setModal(kind);
  };

  const submit = async () => {
    const paisa = Math.round(Number(amount) * 100);
    if (!Number.isFinite(paisa) || paisa <= 0) {
      setModalError('Enter a valid amount.');
      return;
    }
    setBusy(true);
    setModalError(null);
    try {
      if (modal === 'deposit') {
        if (method === 'UPI' && !utr.trim()) {
          setModalError('Enter the UPI/UTR reference for the transfer.');
          return;
        }
        await gateway.submitCodDeposit({
          amountPaisa: paisa,
          method,
          ...(utr.trim() ? { utrRef: utr.trim() } : {}),
        });
      } else {
        const key = `pocket-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        await gateway.withdrawDeliveryPocket(paisa, key);
      }
      setModal(null);
      await load();
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      setModalError(
        WITHDRAW_REASON_COPY[message] ?? (message || 'Please try again.'),
      );
    } finally {
      setBusy(false);
    }
  };

  const withdrawEnabled = data?.withdraw.enabled ?? false;
  const payout = data?.latestPayout;

  return (
    <View style={[styles.screen, { backgroundColor: C.canvas }]}>
      <CockpitHeader title="Pocket" onBack={() => navigation.navigate('Feed')} />
      {loading ? (
        <ActivityIndicator color={C.brand} style={styles.loader} />
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={C.brand} />}
        >
          {error ? <AppText style={[CT_TYPE.label, { color: C.danger, marginBottom: vs(8) }]}>{error}</AppText> : null}
          <View style={styles.hero}>
            <Pressable onPress={() => rootNav.navigate('Earnings')} style={styles.heroLabelRow} accessibilityRole="button" hitSlop={8}>
              <AppText style={[CT_TYPE.label, { color: C.inkMuted }]}>
                Earnings: {data ? `${formatISTDateNumeric(data.cycle.from)} - ${formatISTDateNumeric(data.cycle.to)}` : 'Current cycle'}
              </AppText>
              <ChevronRight size={ms(15)} color={C.inkMuted} />
            </Pressable>
            <AppText style={[styles.heroValue, { color: C.ink }]}>
              {formatINR(data?.balancePaisa ?? 0)}
            </AppText>
          </View>

          <AppText style={[styles.sectionLabel, { color: C.inkMuted }]}>POCKET</AppText>
          <View style={styles.card}>
            <Pressable onPress={() => rootNav.navigate('PocketStatement')} style={styles.row}>
              <AppText style={[CT_TYPE.label, { color: C.ink }]}>Pocket balance</AppText>
              <View style={styles.rowRight}>
                <AppText style={[CT_TYPE.strong, { color: C.ink, ...tabular }]}>{formatINR(data?.balancePaisa ?? 0)}</AppText>
                <ChevronRight size={ms(16)} color={C.inkMuted} />
              </View>
            </Pressable>
            <View style={[styles.hairline, { backgroundColor: C.hairline }]} />
            <Pressable onPress={() => rootNav.navigate('PocketStatement')} style={styles.row}>
              <AppText style={[CT_TYPE.label, { color: C.ink }]}>Available cash limit</AppText>
              <View style={styles.rowRight}>
                <AppText style={[CT_TYPE.strong, { color: C.ink, ...tabular }]}>{formatINR(data?.availableCashLimitPaisa ?? 0)}</AppText>
                <ChevronRight size={ms(16)} color={C.inkMuted} />
              </View>
            </Pressable>
            <View style={styles.actionsRow}>
              <Pressable
                onPress={() => openModal('deposit')}
                style={[styles.actionBtn, { backgroundColor: C.ink }]}
                accessibilityRole="button"
                accessibilityLabel="Deposit to pocket"
              >
                <AppText style={[CT_TYPE.strong, { color: C.onInk }]}>Deposit</AppText>
              </Pressable>
              <Pressable
                onPress={() => openModal('withdraw')}
                disabled={!withdrawEnabled}
                style={[styles.actionBtn, { backgroundColor: C.brandSoft, opacity: withdrawEnabled ? 1 : 0.5 }]}
                accessibilityRole="button"
                accessibilityLabel="Withdraw from pocket"
              >
                <AppText style={[CT_TYPE.strong, { color: withdrawEnabled ? C.brand : C.inkMuted }]}>Withdraw</AppText>
              </Pressable>
            </View>
            {!withdrawEnabled && data?.withdraw.reason ? (
              <AppText style={[CT_TYPE.caption, { color: C.inkMuted, paddingHorizontal: hs(4), paddingBottom: vs(10) }]}>
                {withdrawUnavailableCopy(data.withdraw.reason)}
              </AppText>
            ) : null}
          </View>

          <View style={[styles.hairline, styles.insetHairline, { backgroundColor: C.hairline }]} />

          <Pressable
            onPress={() => rootNav.navigate('TipsStatement')}
            style={styles.singleRow}
          >
            <AppText style={[CT_TYPE.label, { color: C.ink }]}>Customer tips balance</AppText>
            <View style={styles.rowRight}>
              <AppText style={[CT_TYPE.strong, { color: C.ink, ...tabular }]}>{formatINR(data?.customerTipsPaisa ?? 0)}</AppText>
              <ChevronRight size={ms(16)} color={C.inkMuted} />
            </View>
          </Pressable>

          <AppText style={[styles.sectionLabel, { color: C.inkMuted }]}>MORE SERVICES</AppText>
          <View style={styles.grid}>
            <Pressable onPress={() => rootNav.navigate('Payout')} style={[styles.tile, { backgroundColor: C.card }]}>
              <AppText style={[CT_TYPE.label, { color: C.ink }]}>Payout</AppText>
              {payout ? (
                <>
                  <View style={styles.payoutRow}>
                    <AppText style={[styles.tileValue, { color: C.ink }]}>{formatINR(payout.netPaisa)}</AppText>
                    <CheckCircle2 size={ms(15)} color={C.success} />
                  </View>
                  <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>
                    {formatISTDateNumeric(payout.periodStart)} - {formatISTDateNumeric(payout.periodEnd)}
                  </AppText>
                </>
              ) : (
                <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>No payout yet</AppText>
              )}
            </Pressable>
            <Pressable onPress={() => rootNav.navigate('PocketStatement')} style={[styles.tile, { backgroundColor: C.card }]}>
              <AppText style={[CT_TYPE.label, { color: C.ink }]}>Pocket statement</AppText>
              <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>Credit & withdrawal ledger</AppText>
            </Pressable>
            <Pressable onPress={() => rootNav.navigate('DeductionStatement')} style={[styles.tile, { backgroundColor: C.card }]}>
              <AppText style={[CT_TYPE.label, { color: C.ink }]}>Deduction statement</AppText>
              <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>Penalties & adjustments</AppText>
            </Pressable>
            <Pressable onPress={() => rootNav.navigate('TipsStatement')} style={[styles.tile, { backgroundColor: C.card }]}>
              <AppText style={[CT_TYPE.label, { color: C.ink }]}>Customer tips statement</AppText>
              <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>Tips from delivered orders</AppText>
            </Pressable>
          </View>
        </ScrollView>
      )}

      <Modal visible={modal !== null} transparent animationType="fade" onRequestClose={() => setModal(null)}>
        <View style={styles.backdrop}>
          <View style={[styles.modalCard, { backgroundColor: C.card }]}>
            <View style={styles.modalTop}>
              <AppText style={[CT_TYPE.title, { color: C.ink }]}>{modal === 'deposit' ? 'Deposit cash' : 'Withdraw to bank'}</AppText>
              <Pressable onPress={() => setModal(null)} accessibilityLabel="Close"><X size={ms(20)} color={C.inkMuted} /></Pressable>
            </View>
            {modal === 'deposit' ? (
              <View style={styles.methodRow}>
                {(['UPI', 'CASH_HEAD'] as const).map((m) => (
                  <Pressable
                    key={m}
                    onPress={() => setMethod(m)}
                    style={[styles.methodPill, { backgroundColor: method === m ? C.ink : C.canvas }]}
                  >
                    <AppText style={[CT_TYPE.label, { color: method === m ? C.onInk : C.ink }]}>{m === 'UPI' ? 'UPI' : 'Cash head'}</AppText>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <TextInput
              value={amount}
              onChangeText={setAmount}
              keyboardType="decimal-pad"
              placeholder="Amount (₹)"
              placeholderTextColor={C.inkMuted}
              style={[styles.input, { color: C.ink, backgroundColor: C.canvas }]}
            />
            {modal === 'deposit' && method === 'UPI' ? (
              <TextInput
                value={utr}
                onChangeText={setUtr}
                placeholder="UPI / UTR reference"
                placeholderTextColor={C.inkMuted}
                autoCapitalize="characters"
                style={[styles.input, { color: C.ink, backgroundColor: C.canvas }]}
              />
            ) : null}
            {modalError ? <AppText style={[CT_TYPE.caption, { color: C.danger }]}>{modalError}</AppText> : null}
            <Pressable onPress={() => void submit()} disabled={busy} style={[styles.modalCta, { backgroundColor: C.ink, opacity: busy ? 0.7 : 1 }]}>
              <AppText style={[CT_TYPE.strong, { color: C.onInk }]}>{busy ? 'Submitting…' : modal === 'deposit' ? 'Submit deposit' : 'Withdraw'}</AppText>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  loader: { marginTop: vs(48) },
  content: { paddingBottom: vs(32) },
  hero: { alignItems: 'center', paddingVertical: vs(20), marginBottom: vs(12) },
  heroLabelRow: { flexDirection: 'row', alignItems: 'center', gap: hs(4), marginBottom: vs(6), minHeight: 32 },
  heroValue: { fontFamily: CT_TYPE.hero.fontFamily, fontSize: ms(34), lineHeight: ms(40), ...tabular },
  sectionLabel: { ...CT_TYPE.micro, letterSpacing: 1.1, paddingHorizontal: hs(20), marginBottom: vs(8), marginTop: vs(8) },
  card: { marginHorizontal: hs(20), marginBottom: vs(12) },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: vs(14), minHeight: 48 },
  rowRight: { flexDirection: 'row', alignItems: 'center', gap: hs(4) },
  hairline: { height: StyleSheet.hairlineWidth },
  insetHairline: { marginHorizontal: hs(20) },
  actionsRow: { flexDirection: 'row', gap: hs(12), paddingTop: vs(8), paddingBottom: vs(12) },
  actionBtn: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 48, borderRadius: CT_RADIUS.md, paddingVertical: vs(12) },
  singleRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    marginHorizontal: hs(20), minHeight: 48, paddingVertical: vs(14), marginBottom: vs(20),
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: hs(12), paddingHorizontal: hs(20) },
  tile: { width: '47.5%', flexGrow: 1, borderRadius: CT_RADIUS.md, padding: hs(14), gap: vs(4), minHeight: ms(96) },
  payoutRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: hs(6) },
  tileValue: { ...CT_TYPE.strong, fontSize: ms(17), ...tabular },
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)', justifyContent: 'center', paddingHorizontal: hs(20) },
  modalCard: { borderRadius: CT_RADIUS.xl, padding: hs(18), gap: vs(10) },
  modalTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48 },
  methodRow: { flexDirection: 'row', gap: hs(8) },
  methodPill: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 48, borderRadius: CT_RADIUS.md, paddingVertical: vs(10) },
  input: { borderRadius: CT_RADIUS.md, paddingHorizontal: hs(12), paddingVertical: vs(12), minHeight: 48, fontSize: ms(14) },
  modalCta: { alignItems: 'center', justifyContent: 'center', minHeight: 48, borderRadius: CT_RADIUS.md, paddingVertical: vs(13), marginTop: vs(4) },
});
