import React from 'react';
import { StyleSheet, View } from 'react-native';
import { parentRamp } from '@/theme/brandTokens';

/**
 * The Home hub header backdrop: one solid Faazio-blue field behind the location, search and sector
 * rows. It deliberately does **not** fade into the content background — the header reads as a single
 * blue band, and the first feed section (the SDUI hero) carries the same blue so the two join.
 */
export function HubGradient({ backgroundHex }: { backgroundHex?: string | null }) {
  return (
    <View
      style={[styles.wrap, backgroundHex ? { backgroundColor: backgroundHex } : null]}
    />
  );
}

const styles = StyleSheet.create({
  wrap: {
    ...StyleSheet.absoluteFill,
    backgroundColor: parentRamp.base,
  },
});
