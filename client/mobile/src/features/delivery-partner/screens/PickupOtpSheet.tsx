import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import AppText from '@/components/AppText';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import { DPButton, DPField } from '@/components/shared/dp';
import { Check } from 'lucide-react-native';
import { DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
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
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const [otp, setOtp] = useState('');
  const [sealed, setSealed] = useState(false);
  const wasVisible = useRef(false);

  useEffect(() => {
    if (visible && !wasVisible.current) {
      setOtp('');
      setSealed(false);
    }
    wasVisible.current = visible;
  }, [visible]);

  // Industry-standard counter check (0258): the 4-digit pickup code AND the explicit
  // "bag sealed & item count checked" confirmation are both required before pickup.
  const ready = otp.length === 4 && sealed && !busy;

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
        <Pressable
          onPress={() => setSealed((v) => !v)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: sealed }}
          disabled={busy}
          style={styles.checkRow}
        >
          <View style={[styles.checkbox, sealed && styles.checkboxOn]}>
            {sealed ? <Check size={ms(14)} color={C.onBrand} strokeWidth={2.5} /> : null}
          </View>
          <AppText style={styles.checkLabel}>Bag sealed &amp; item count checked</AppText>
        </Pressable>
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

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    body: { width: '100%', minHeight: vs(300), paddingBottom: vs(4) },
    footer: { marginTop: 'auto', paddingTop: vs(12), gap: vs(8) },
    title: { ...DP_TYPE.title, color: C.ink, marginBottom: vs(4) },
    subtitle: { ...DP_TYPE.body, color: C.inkMuted, marginBottom: vs(16) },
    input: { fontSize: ms(22), letterSpacing: hs(8), fontVariant: ['tabular-nums'] },
    checkRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: hs(10),
      paddingVertical: vs(10),
      marginBottom: vs(4),
      minHeight: 48,
    },
    checkbox: {
      width: ms(22),
      height: ms(22),
      borderRadius: ms(6),
      backgroundColor: C.hudSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkboxOn: { backgroundColor: C.brand },
    checkLabel: { ...DP_TYPE.body, color: C.ink, flex: 1 },
  });
