import React, { memo } from 'react';
import { View, StyleSheet, TouchableOpacity } from 'react-native';
import { hs, vs, ms } from '@/utils/responsive';
import type { Product } from '@data/types';
import AdLabelBadge from '@/components/shared/AdLabelBadge';
import AddToCartControl from '@/components/shared/AddToCartControl';
import MartImage from '@/features/ecommerce/components/mart-home/MartImage';
import AppText from '@/components/AppText';
import { localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import { useStoreClosed } from '@/state/storeHoursStore';
import { ADD_CONTROL } from '@/theme/tokens';
import { parentRamp, PRICE_COLOR } from '@/theme/brandTokens';

interface AdProductCardProps {
  product: Product;
  width?: number;
  /** Cart line quantity (0 = not added). */
  quantity?: number;
  onPress?: (product: Product) => void;
  onAdd?: (product: Product) => void;
  onIncrement?: () => void;
  onDecrement?: () => void;
}

/**
 * Minimal, presentational ad product card — deliberately modeled on `MartDealCard`,
 * NOT `ProductCardBase`. Ad impressions: a big **square** image with only the 'AD'
 * pill (bottom-right), a 2-line title, slashed grey MRP + bold black price and the
 * shared Add pill (white fill, blue border and label) that becomes a stepper once
 * the line exists. No badge, no rating. The card body is the tap target. Stretches
 * to fill its row (`flex: 1`) unless a fixed `width` is supplied.
 */
const AdProductCard = memo(function AdProductCard({
  product,
  width,
  quantity = 0,
  onPress,
  onAdd,
  onIncrement,
  onDecrement,
}: AdProductCardProps) {
  const language = useLanguageStore((s) => s.language);
  // Active hours (0155): an ad for a closed shop greys out and loses its add control.
  const closed = useStoreClosed(product.storeId);
  const name = localizedName(product, language);
  const hasDiscount =
    product.originalPrice !== undefined && product.originalPrice > product.price;

  return (
    <TouchableOpacity
      style={[styles.card, width ? { width } : styles.cardFlex]}
      onPress={() => onPress?.(product)}
      activeOpacity={0.92}
      accessibilityRole="button"
      accessibilityLabel={name}
    >
      <View style={styles.imageWrap}>
        <MartImage
          uri={product.image}
          style={closed ? [styles.image, styles.imageClosed] : styles.image}
          contentFit="cover"
        />
        <View style={styles.adLabelWrap}>
          <AdLabelBadge />
        </View>
      </View>

      <AppText style={styles.name} numberOfLines={2}>
        {name}
      </AppText>

      <View style={styles.footer}>
        <View style={styles.priceRow}>
          {hasDiscount ? (
            <AppText style={styles.originalPrice}>₹{product.originalPrice}</AppText>
          ) : null}
          <AppText style={styles.price}>₹{product.price}</AppText>
        </View>
        {onAdd && !closed ? (
          <AddToCartControl
            quantity={quantity}
            onAdd={() => onAdd(product)}
            onIncrement={onIncrement}
            onDecrement={onDecrement}
            accent={ADD_CONTROL.border}
            onAccent={ADD_CONTROL.text}
            variant="solid"
            addedAccent={parentRamp.base}
            compact
            label={name}
          />
        ) : null}
      </View>
    </TouchableOpacity>
  );
});

export default AdProductCard;

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#ffffff',
    borderRadius: ms(14),
    overflow: 'hidden',
    padding: hs(6),
  },
  cardFlex: {
    flex: 1,
  },
  imageWrap: {
    aspectRatio: 1,
    width: '100%',
    position: 'relative',
    borderRadius: ms(12),
    overflow: 'hidden',
    backgroundColor: '#f8fafc',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  imageClosed: { filter: [{ grayscale: 1 }], opacity: 0.6 },
  adLabelWrap: {
    position: 'absolute',
    bottom: vs(6),
    right: hs(6),
  },
  name: {
    fontSize: ms(12),
    fontWeight: '700',
    color: '#1E2022',
    lineHeight: ms(15),
    marginTop: vs(4),
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: hs(4),
    rowGap: vs(4),
    marginTop: vs(4),
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    gap: hs(5),
    flexShrink: 1,
  },
  originalPrice: {
    fontSize: ms(11),
    fontWeight: '600',
    color: '#94a3b8',
    textDecorationLine: 'line-through',
  },
  price: {
    fontSize: ms(13),
    fontWeight: '900',
    color: PRICE_COLOR,
  },
});
