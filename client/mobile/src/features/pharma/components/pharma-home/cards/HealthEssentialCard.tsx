import React, { memo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import AppText from '@/components/AppText';
import { hs, ms, vs } from '@/utils/responsive';
import type { PharmaHealthEssential } from '../../../types';
import { neutral } from '@/theme/brandTokens';
import { PHARMA_INK } from '@/theme/pharmaTokens';
import PharmaImage from '../PharmaImage';

interface HealthEssentialCardProps {
  item: PharmaHealthEssential;
  width: number;
  onPress?: () => void;
}

/** Health-essentials tile: same card shell as the product cards (image on top, body below). */
const HealthEssentialCard = memo(function HealthEssentialCard({
  item,
  width,
  onPress,
}: HealthEssentialCardProps) {
  return (
    <TouchableOpacity
      style={[styles.card, { width }]}
      onPress={onPress}
      activeOpacity={0.9}
      accessibilityRole="button"
      accessibilityLabel={item.title}
    >
      <View style={styles.imageWrap}>
        <PharmaImage uri={item.imageUrl} style={styles.image} contentFit="cover" />
      </View>
      <View style={styles.body}>
        <AppText style={styles.title} numberOfLines={2}>
          {item.title}
        </AppText>
      </View>
    </TouchableOpacity>
  );
});

export default HealthEssentialCard;

const styles = StyleSheet.create({
  card: {
    backgroundColor: neutral.card,
    borderRadius: ms(16),
    borderWidth: 1,
    borderColor: neutral.border,
    overflow: 'hidden',
  },
  imageWrap: {
    width: '100%',
    aspectRatio: 1,
    backgroundColor: '#F1F5F5',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  body: {
    paddingHorizontal: hs(8),
    paddingVertical: hs(8),
  },
  title: {
    fontSize: ms(12),
    fontWeight: '700',
    color: PHARMA_INK,
    lineHeight: ms(16),
    minHeight: ms(32),
  },
});
