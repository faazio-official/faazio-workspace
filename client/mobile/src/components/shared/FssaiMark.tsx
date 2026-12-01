import React, { memo } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { ms } from '@/utils/responsive';

/**
 * The FSSAI food-label mark's fixed artwork colours (issuer artwork, not Faazio
 * tokens — the label spec allows no brand re-skin): dark-blue lettering, orange
 * strokes + top rule, green underline + leaf, brown fruit dot on the "i".
 */
const MARK = {
  blue: '#202060',
  orange: '#EB6303',
  green: '#007534',
  brown: '#803D10',
} as const;

const SERIF = Platform.select({ ios: 'Georgia-Italic', android: 'serif', default: 'serif' });

/**
 * The FSSAI mark drawn from views (no image asset, sharp at any size): italic
 * serif "fssai", the f's crossbar extended as an orange top rule, the "i" in
 * orange with a brown fruit dot + green leaf, and a green underline. Adjacent
 * "License No: …" text carries the licence number, so the mark itself stays a
 * single accessible node labelled "FSSAI".
 */
const FssaiMark = memo(function FssaiMark({ size = ms(19) }: { size?: number }) {
  const stroke = Math.max(1.5, size * 0.1);
  const dot = size * 0.3;
  return (
    <View
      style={styles.mark}
      accessible
      accessibilityRole="image"
      accessibilityLabel="FSSAI mark"
    >
      <View style={[styles.rule, { height: stroke, backgroundColor: MARK.orange }]} />
      <View style={styles.wordRow}>
        <Text
          allowFontScaling={false}
          style={{
            fontFamily: SERIF,
            fontStyle: 'italic',
            fontWeight: '600',
            fontSize: size,
            lineHeight: size * 1.02,
            color: MARK.blue,
            includeFontPadding: false,
          }}
        >
          fssa
        </Text>
        <View style={styles.iCol}>
          <View style={styles.dotRow}>
            <View
              style={{
                width: dot,
                height: dot,
                borderRadius: dot / 2,
                backgroundColor: MARK.brown,
              }}
            />
            <View
              style={{
                width: size * 0.32,
                height: size * 0.2,
                borderTopLeftRadius: 999,
                borderBottomRightRadius: 999,
                backgroundColor: MARK.green,
                marginLeft: -dot * 0.3,
                marginBottom: dot * 0.75,
                transform: [{ rotate: '-22deg' }],
              }}
            />
          </View>
          <View
            style={{
              width: Math.max(2, size * 0.14),
              height: size * 0.5,
              borderRadius: size * 0.07,
              backgroundColor: MARK.orange,
              marginTop: size * 0.08,
            }}
          />
        </View>
      </View>
      <View
        style={[
          styles.rule,
          { height: stroke, backgroundColor: MARK.green, marginTop: size * 0.08 },
        ]}
      />
    </View>
  );
});

export default FssaiMark;

const styles = StyleSheet.create({
  mark: { alignItems: 'flex-start' },
  rule: { alignSelf: 'stretch', borderRadius: 999 },
  // 'baseline' puts the drawn "i" stem's bottom edge on the wordmark's baseline,
  // so the mark holds together on every platform font instead of relying on
  // guessed font metrics.
  wordRow: { flexDirection: 'row', alignItems: 'baseline', alignSelf: 'flex-start' },
  iCol: { alignItems: 'center', marginLeft: 1 },
  dotRow: { flexDirection: 'row', alignItems: 'flex-end' },
});
