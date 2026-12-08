import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import AppText from '@/components/AppText';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import { DPButton, DPField } from '@/components/shared/dp';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import { hs, ms, vs } from '@/utils/responsive';

interface Props {
  visible: boolean;
  busy?: boolean;
  /** Server-side failure of the last attempt (wrong code, locked, expired). */
  error?: string | null;
  onClose: () => void;
  onSubmit: (otp: string) => void;
}

/**
 * Seller pickup OTP entry (0194). The seller reads a 4-digit code off their Orders page; the
 * gateway binds it to this stop, caps the attempts and completes the PICKUP stop on a match.
 */
export function PickupOtpSheet({ visible, busy = false, error = null, onClose, onSubmit }: Props) {
  const [otp, setOtp] = useState('');
  const wasVisible = useRef(false);

  useEffect(() => {
    if (visible && !wasVisible.current) setOtp('');
    wasVisible.current = visible;
  }, [visible]);

  const ready = otp.length === 4 && !busy;

  return (
    <SlideUpSheet visible={visible} onRequestClose={onClose}>
      <View style={styles.body}>
        <AppText style={styles.title}>Pickup OTP</AppText>
        <AppText style={styles.subtitle}>
          Ask the seller for the 4-digit code shown against this order in their Orders page.
        </AppText>
        <DPField
          label="Seller code"
          value={otp}
          onChangeText={(v) => setOtp(v.replace(/\D/g, '').slice(0, 4))}
          keyboardType="number-pad"
          placeholder="0000"
          maxLength={4}
          autoFocus
          editable={!busy}
          error={error}
          hint="Five wrong codes lock this pickup until the seller raises a new one."
          inputStyle={styles.input}
          returnKeyType="done"
          onSubmitEditing={() => {
            if (ready) onSubmit(otp);
          }}
        />
        {/* Footer: stays at the bottom of the sheet above the keyboard, so "Verify" is always
            reachable even when the keyboard covers the field. */}
        <View style={styles.footer}>
          <DPButton
            label="Verify & pick up"
            onPress={() => onSubmit(otp)}
            loading={busy}
            disabled={!ready}
          />
          <DPButton label="Cancel" variant="ghost" disabled={busy} onPress={onClose} />
        </View>
      </View>
    </SlideUpSheet>
  );
}

const styles = StyleSheet.create({
  body: { width: '100%', minHeight: vs(300), paddingBottom: vs(4) },
  footer: { marginTop: 'auto', paddingTop: vs(12), gap: vs(8) },
  title: { ...DP_TYPE.title, color: DELIVERY.ink, marginBottom: vs(4) },
  subtitle: { ...DP_TYPE.body, color: DELIVERY.inkMuted, marginBottom: vs(16) },
  input: { fontSize: ms(22), letterSpacing: hs(8), fontVariant: ['tabular-nums'] },
});
