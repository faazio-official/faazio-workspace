import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Store } from 'lucide-react-native';
import type { VerticalKey } from '@data/districts';
import AppText from '@/components/AppText';
import { FaazioLogo } from '@/components/FaazioLogo';
import { useThemeMode } from '@/hooks/useThemeMode';
import { vs, ms } from '@/utils/responsive';
import { useServiceabilityStore } from '@/state/serviceabilityStore';

const LABELS: Record<VerticalKey, string> = {
  mart: 'Mart',
  food: 'Food',
  pharma: 'Pharma',
};

/**
 * Shown instead of a sub-app's home feed when the district vertical is switched off (0178): no
 * active district admin in the customer's district keeps that vertical ticked, so the super admin
 * has it off for the area. `Check again` re-runs the coverage read — the notice lifts as soon as the
 * district master reports the vertical live again. The visit itself is counted by `useVerticalGate`.
 */
export function VerticalUnavailablePage({
  vertical,
  onBack,
}: {
  vertical: VerticalKey;
  onBack: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { palette } = useThemeMode();
  const districtName = useServiceabilityStore((s) => s.districtName);
  const check = useServiceabilityStore((s) => s.check);
  const [checking, setChecking] = useState(false);
  const label = LABELS[vertical];

  const retry = useCallback(async () => {
    setChecking(true);
    try {
      await check(true);
    } finally {
      setChecking(false);
    }
  }, [check]);

  const body = districtName
    ? `${label} isn't switched on in ${districtName} right now. We've logged your visit so the Faazio team can see the demand, and the rest of the app is still open.`
    : `${label} isn't switched on in your area right now. We've logged your visit so the Faazio team can see the demand, and the rest of the app is still open.`;

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: palette.background,
          paddingTop: insets.top + vs(32),
          paddingBottom: insets.bottom + vs(24),
        },
      ]}
    >
      <View accessible accessibilityRole="image" accessibilityLabel="Faazio">
        <FaazioLogo size={40} variant="welcome" />
      </View>

      <View style={[styles.iconCircle, { backgroundColor: palette.accentSoft }]}>
        <Store size={28} color={palette.accent} strokeWidth={2} />
      </View>

      <AppText style={[styles.title, { color: palette.text }]}>
        {`${label} from Faazio is not active in your area`}
      </AppText>
      <AppText style={[styles.body, { color: palette.textMuted }]}>{body}</AppText>

      <View style={styles.actions}>
        <Pressable
          style={({ pressed }) => [
            styles.primaryButton,
            { backgroundColor: palette.accent },
            pressed && styles.pressed,
          ]}
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel="Back to home"
        >
          <AppText style={[styles.primaryText, { color: palette.onAccent }]}>
            Back to home
          </AppText>
        </Pressable>

        <Pressable
          style={({ pressed }) => [
            styles.secondaryButton,
            { borderColor: palette.border },
            pressed && styles.pressed,
          ]}
          onPress={() => void retry()}
          disabled={checking}
          accessibilityRole="button"
          accessibilityLabel={`Check ${label} availability again`}
          accessibilityState={{ disabled: checking, busy: checking }}
        >
          {checking ? (
            <ActivityIndicator size="small" color={palette.accent} />
          ) : (
            <AppText style={[styles.secondaryText, { color: palette.text }]}>
              Check again
            </AppText>
          )}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: ms(28),
  },
  iconCircle: {
    marginTop: vs(28),
    marginBottom: vs(16),
    width: ms(72),
    height: ms(72),
    borderRadius: ms(36),
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 21,
    fontWeight: '600',
    lineHeight: 27,
    textAlign: 'center',
    marginBottom: vs(10),
  },
  body: {
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
    maxWidth: ms(320),
    marginBottom: vs(28),
  },
  actions: {
    width: '100%',
    maxWidth: ms(340),
    gap: vs(10),
  },
  primaryButton: {
    height: vs(48),
    borderRadius: ms(14),
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryText: {
    fontSize: 15,
    fontWeight: '600',
  },
  secondaryButton: {
    height: vs(48),
    borderRadius: ms(14),
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryText: {
    fontSize: 15,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.82,
  },
});
