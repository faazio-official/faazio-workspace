import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import AppText from '@/components/AppText';
import { DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { vs } from '@/utils/responsive';

interface DpAuthHeroProps {
  headline: string;
  description?: string;
}

/**
 * Delivery auth hero: a sentence-case headline on the 20dp keyline with one optional supporting
 * line. The Faazio wordmark is intentionally not rendered inside the app.
 */
export function DpAuthHero({ headline, description }: DpAuthHeroProps) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <View style={styles.hero}>
      <AppText style={styles.headline}>{headline}</AppText>
      {description ? <AppText style={styles.description}>{description}</AppText> : null}
    </View>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    hero: { marginBottom: vs(20) },
    headline: { ...DP_TYPE.display, color: C.ink },
    description: { ...DP_TYPE.body, color: C.inkMuted, marginTop: vs(8) },
  });
