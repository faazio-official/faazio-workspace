import React, { memo, useCallback, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, View } from 'react-native';
import { Crosshair } from 'lucide-react-native';
import AppText from '@/components/AppText';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import { ms, vs } from '@/utils/responsive';
import { neutral, parentRamp } from '@/theme/brandTokens';
import { requestPreciseAccuracy } from '@/services/location';

/**
 * The "Enable precise location" upgrade (Step B of the OS location flow). Neither OS lets an app
 * remove the Precise/Approximate choice from its permission dialog, so when the user kept
 * "Approximate" this sheet is the way back: on iOS 14+ it triggers the system full-accuracy
 * sheet, on Android 12+ it re-prompts for fine location and falls back to the app's Settings
 * page once the OS stops asking. Position reads keep working on the coarse grant either way —
 * this only upgrades precision.
 */
type Props = {
  visible: boolean;
  /** Called after the grant becomes precise (user accepted the upgrade in this sheet). */
  onUpgraded?: () => void;
  onClose: () => void;
};

const PreciseLocationSheet = memo(function PreciseLocationSheet({
  visible,
  onUpgraded,
  onClose,
}: Props) {
  const [busy, setBusy] = useState(false);

  const upgrade = useCallback(async () => {
    setBusy(true);
    try {
      const accuracy = await requestPreciseAccuracy();
      if (accuracy === 'full') {
        onUpgraded?.();
        onClose();
        return;
      }
      // The OS stopped prompting (declined twice on Android, or the system sheet was
      // dismissed): only the app's Settings page can upgrade the grant now.
      await Linking.openSettings();
      onClose();
    } finally {
      setBusy(false);
    }
  }, [onClose, onUpgraded]);

  return (
    <SlideUpSheet visible={visible} onRequestClose={onClose}>
      <View style={styles.header}>
        <View style={styles.iconWrap}>
          <Crosshair size={ms(22)} color={parentRamp.base} strokeWidth={2} />
        </View>
        <AppText style={styles.title}>Use precise location?</AppText>
        <AppText style={styles.body}>
          You kept location approximate, so we placed you near your area — not your doorstep.
          Allow precise location so stores, delivery partners and ETAs are exact.
        </AppText>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Allow precise location"
        disabled={busy}
        onPress={() => {
          void upgrade();
        }}
        style={({ pressed }) => [styles.primary, (pressed || busy) && styles.pressed]}
      >
        {busy ? (
          <ActivityIndicator color={neutral.card} />
        ) : (
          <AppText style={styles.primaryLabel}>Use precise location</AppText>
        )}
      </Pressable>

      <Pressable
        accessibilityRole="button"
        onPress={onClose}
        style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}
      >
        <AppText style={styles.secondaryLabel}>
          Keep approximate — I&apos;ll set my pin manually
        </AppText>
      </Pressable>
    </SlideUpSheet>
  );
});

const styles = StyleSheet.create({
  header: {
    alignItems: 'center',
    gap: vs(8),
    paddingTop: vs(4),
  },
  iconWrap: {
    width: ms(52),
    height: ms(52),
    borderRadius: ms(26),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: neutral.surfaceAlt,
  },
  title: {
    fontSize: ms(17),
    fontWeight: '700',
    color: neutral.ink,
    textAlign: 'center',
  },
  body: {
    fontSize: ms(13),
    lineHeight: ms(19),
    color: neutral.inkMuted,
    textAlign: 'center',
  },
  primary: {
    marginTop: vs(18),
    minHeight: vs(48),
    borderRadius: ms(14),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: parentRamp.base,
  },
  primaryLabel: {
    fontSize: ms(15),
    fontWeight: '700',
    color: neutral.card,
  },
  secondary: {
    marginTop: vs(6),
    minHeight: vs(44),
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: ms(16),
  },
  secondaryLabel: {
    fontSize: ms(14),
    fontWeight: '600',
    color: neutral.inkMuted,
    textAlign: 'center',
  },
  pressed: {
    opacity: 0.75,
  },
});

export default PreciseLocationSheet;
