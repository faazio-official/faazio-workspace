import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Banknote, QrCode, ShieldCheck, X } from 'lucide-react-native';
import AppText from '@/components/AppText';
import type { DeliveryOrder } from '@/services/api/GatewayClient';
import { codDuePaisa, isCod, needsHandoverOtp } from '../stage';
import { headlineRupees } from '@/features/delivery-partner/format';
import { CallCustomerButton } from '@/features/delivery-partner/components/CallCustomerButton';
import { type CockpitPalette, CT_RADIUS, CT_TYPE, NUMERAL } from '../theme/tokens';
import { useCockpitColors } from '../theme/themeStore';
import { hs, ms, vs } from '@/utils/responsive';

interface Props {
  visible: boolean;
  order: DeliveryOrder;
  busy?: boolean;
  error?: string | null;
  onClose: () => void;
  onSubmit: (otp: string, collected: CollectedMode | null) => void;
}

export type CollectedMode = 'CASH' | 'UPI_QR';

/** Handover verification: customer OTP and/or the COD cash-vs-GPay confirmation gate. No item list. */
export function VerificationModal({ visible, order, busy = false, error, onClose, onSubmit }: Props) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const [otp, setOtp] = useState('');
  const [collected, setCollected] = useState<CollectedMode | null>(null);
  const cod = isCod(order);
  const needsOtp = needsHandoverOtp(order);
  const due = codDuePaisa(order);

  useEffect(() => {
    if (visible) {
      setOtp('');
      setCollected(null);
    }
  }, [visible]);

  const ready = (!needsOtp || otp.length === 4) && (!cod || collected !== null) && !busy;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.scrim}>
        <View style={styles.sheet}>
          <View style={styles.head}>
            <View>
              <AppText style={styles.kicker}>COMPLETE DELIVERY</AppText>
              <AppText style={styles.title}>Verify handover</AppText>
            </View>
            <Pressable onPress={onClose} hitSlop={12} accessibilityLabel="Close">
              <X size={ms(20)} color={C.inkMuted} />
            </Pressable>
          </View>

          <AppText style={styles.subtitle}>
            {needsOtp
              ? 'Ask the customer for the 4-digit code shown in their app.'
              : 'Confirm the handover to complete this delivery.'}
          </AppText>

          {needsOtp ? (
            <View style={styles.otpWrap}>
              <AppText style={styles.otpLabel}>Customer OTP</AppText>
              <TextInput
                value={otp}
                onChangeText={(v) => setOtp(v.replace(/\D/g, '').slice(0, 4))}
                keyboardType="number-pad"
                maxLength={4}
                placeholder="0000"
                placeholderTextColor={C.inkSubtle}
                style={styles.otpInput}
                autoFocus
                editable={!busy}
              />
            </View>
          ) : null}

          {cod ? (
            <View style={styles.cashBlock}>
              <View style={styles.cashHead}>
                <AppText style={styles.cashTitle}>
                  {due > 0 ? `Collect ${headlineRupees(due)} from customer` : 'Collect payment from customer'}
                </AppText>
                <AppText style={styles.cashHint}>Cash and GPay/UPI are recorded separately.</AppText>
              </View>
              <View style={styles.modeRow}>
                <ModeChoice
                  icon={Banknote}
                  label="Cash collected"
                  selected={collected === 'CASH'}
                  onPress={() => setCollected('CASH')}
                />
                <ModeChoice
                  icon={QrCode}
                  label="GPay / UPI QR"
                  selected={collected === 'UPI_QR'}
                  onPress={() => setCollected('UPI_QR')}
                />
              </View>
            </View>
          ) : (
            <View style={styles.prepaid}>
              <ShieldCheck size={ms(15)} color={C.success} strokeWidth={2.2} />
              <AppText style={styles.prepaidText}>Paid online · no cash to collect</AppText>
            </View>
          )}

          {error ? <AppText style={styles.error}>{error}</AppText> : null}

          <CallCustomerButton
            customerPhone={
              order.stops.find((s) => s.stopType === 'DROP' && s.status !== 'DELIVERED')
                ?.customerPhone
            }
            peerLabel="Customer"
            style={styles.call}
          />

          <Pressable
            onPress={() => onSubmit(otp, collected)}
            disabled={!ready}
            style={[styles.verify, !ready ? styles.verifyOff : null]}
            accessibilityRole="button"
          >
            <AppText style={styles.verifyText}>{busy ? 'Completing…' : 'Verify & Complete'}</AppText>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

type IconComponent = React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

function ModeChoice({
  icon: Icon,
  label,
  selected,
  onPress,
}: {
  icon: IconComponent;
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      style={[styles.modeChoice, selected ? styles.modeChoiceOn : null]}
    >
      <Icon size={ms(16)} color={selected ? C.onBrand : C.inkMuted} strokeWidth={2.2} />
      <AppText style={[styles.modeText, selected ? styles.modeTextOn : null]}>{label}</AppText>
    </Pressable>
  );
}

const makeStyles = (C: CockpitPalette) => StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: C.card, borderTopLeftRadius: CT_RADIUS.xl, borderTopRightRadius: CT_RADIUS.xl, padding: hs(20), paddingBottom: vs(24) },
  head: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' },
  kicker: { ...CT_TYPE.micro, color: C.brand },
  title: { ...CT_TYPE.title, color: C.ink, marginTop: vs(3) },
  subtitle: { ...CT_TYPE.body, color: C.inkMuted, marginTop: vs(8) },
  otpWrap: { marginTop: vs(16) },
  otpLabel: { ...CT_TYPE.micro, color: C.inkMuted, marginBottom: vs(6) },
  otpInput: {
    ...CT_TYPE.code,
    color: C.ink,
    backgroundColor: C.canvas,
    borderRadius: CT_RADIUS.md,
    paddingHorizontal: hs(16),
    paddingVertical: vs(10),
    letterSpacing: hs(10),
    textAlign: 'center',
    ...NUMERAL,
  },
  cashBlock: {
    marginTop: vs(16),
    backgroundColor: C.warningSoft,
    borderRadius: CT_RADIUS.md,
    padding: hs(12),
  },
  cashHead: { marginBottom: vs(10) },
  cashTitle: { ...CT_TYPE.label, color: C.warningInk },
  cashHint: { ...CT_TYPE.micro, color: C.warningInk, marginTop: vs(3) },
  modeRow: { flexDirection: 'row', gap: hs(8) },
  modeChoice: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(6),
    height: ms(42),
    borderRadius: CT_RADIUS.md,
    backgroundColor: C.card,
  },
  modeChoiceOn: { backgroundColor: C.success },
  modeText: { ...CT_TYPE.label, color: C.inkMuted },
  modeTextOn: { color: C.onBrand },
  prepaid: { flexDirection: 'row', alignItems: 'center', gap: hs(7), marginTop: vs(16), backgroundColor: C.successSoft, borderRadius: CT_RADIUS.md, padding: hs(12) },
  prepaidText: { ...CT_TYPE.label, color: C.successStrong },
  error: { ...CT_TYPE.caption, color: C.danger, marginTop: vs(10) },
  call: { marginTop: vs(14) },
  verify: { marginTop: vs(12), height: ms(50), borderRadius: CT_RADIUS.md, backgroundColor: C.success, alignItems: 'center', justifyContent: 'center' },
  verifyOff: { backgroundColor: C.inkSubtle },
  verifyText: { ...CT_TYPE.strong, color: C.onBrand },
});
