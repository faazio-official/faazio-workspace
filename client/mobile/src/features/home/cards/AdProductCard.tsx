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
import { neutral, parentRamp, PRICE_COLOR, semanticTint } from '@/theme/brandTokens';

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
 * Minimal, presentational ad product card sharing `ProductCardBase`'s anatomy: a square
 * image carrying the 'AD' pill (top-right), the pack/unit pill on its bottom-left edge
 * and the Add/stepper straddling its bottom-right edge — then price, slashed MRP, % off
 * and a 2-line title. No badge, no rating. Stretches to fill its row (`flex: 1`) unless
 * a fixed `width` is supplied.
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
  // Active hours (0155): an ad for a closed shop greys its photo and its Add reads black + disabled.
  const closed = useStoreClosed(product.storeId);
  const name = localizedName(product, language);
  const unitText =
    product.unit?.trim() ||
    (product.netQty !== undefined && product.netUnit ? `${product.netQty} ${product.netUnit}` : '');
  const hasDiscount =
    product.originalPrice !== undefined && product.originalPrice > product.price;
  const discountPct = hasDiscount
    ? Math.round(((product.originalPrice! - product.price) / product.originalPrice!) * 100)
    : null;

  return (
    <TouchableOpacity
      style={[styles.card, width ? { width } : styles.cardFlex]}
      onPress={() => onPress?.(product)}
      activeOpacity={0.92}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ₹${product.price}`}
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
        {unitText.length > 0 ? (
          <View style={styles.imageUnitPill}>
            <AppText style={styles.imageUnitText} numberOfLines={1}>
              {unitText}
            </AppText>
          </View>
        ) : null}
        {onAdd ? (
          <View style={styles.imageAdd}>
            <AddToCartControl
              quantity={quantity}
              onAdd={() => onAdd(product)}
              onIncrement={onIncrement}
              onDecrement={onDecrement}
              accent={parentRamp.base}
              onAccent={parentRamp.onBase}
              variant="solid"
              addedAccent={parentRamp.base}
              compact
              elevated
              closed={closed}
              hasOptions={Boolean(product.hasVariants)}
              label={name}
            />
          </View>
        ) : null}
      </View>

      <View style={styles.body}>
        <View style={styles.priceRow}>
          <AppText numberOfLines={1} style={styles.price}>
            ₹{product.price}
          </AppText>
          {hasDiscount ? (
            <AppText numberOfLines={1} style={styles.originalPrice}>
              ₹{product.originalPrice}
            </AppText>
          ) : null}
          {discountPct !== null ? (
            <View style={styles.discountBadge}>
              <AppText style={styles.discountBadgeText}>{discountPct}% off</AppText>
            </View>
          ) : null}
        </View>
        <AppText style={styles.name} numberOfLines={2}>
          {name}
        </AppText>
      </View>
    </TouchableOpacity>
  );
});

export default AdProductCard;

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#ffffff',
    borderRadius: ms(14),
    overflow: 'visible',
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
    overflow: 'visible',
    backgroundColor: '#f8fafc',
  },
  image: {
    width: '100%',
    height: '100%',
    borderRadius: ms(12),
  },
  imageClosed: { filter: [{ grayscale: 1 }], opacity: 0.6 },
  adLabelWrap: {
    position: 'absolute',
    top: vs(6),
    right: hs(6),
  },
  /** Pack/unit pill on the image's bottom-left corner. */
  imageUnitPill: {
    position: 'absolute',
    left: hs(6),
    bottom: vs(6),
    maxWidth: '62%',
    backgroundColor: 'rgba(255,255,255,0.92)',
    borderRadius: ms(6),
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
  },
  imageUnitText: { fontSize: ms(10), fontWeight: '600', color: neutral.inkMuted },
  /** Add/stepper straddling the image's bottom-right edge (positioning only, fill is the pill). */
  imageAdd: {
    position: 'absolute',
    right: hs(6),
    bottom: -ms(6),
  },
  /** Starts the body below the Add control's lower edge. */
  body: {
    paddingHorizontal: hs(2),
    paddingTop: ms(12),
    paddingBottom: hs(2),
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'nowrap',
    marginBottom: vs(2),
  },
  price: {
    fontSize: ms(13),
    fontWeight: '900',
    color: PRICE_COLOR,
    flexShrink: 1,
  },
  originalPrice: {
    fontSize: ms(11),
    fontWeight: '600',
    color: '#94a3b8',
    textDecorationLine: 'line-through',
    marginLeft: hs(4),
    flexShrink: 1,
  },
  discountBadge: {
    marginLeft: hs(4),
    backgroundColor: semanticTint.success,
    borderRadius: ms(4),
    paddingHorizontal: hs(4),
    paddingVertical: vs(1),
  },
  discountBadgeText: { fontSize: ms(9.5), fontWeight: '700', color: PRICE_COLOR },
  name: {
    fontSize: ms(12),
    fontWeight: '700',
    color: '#1E2022',
    lineHeight: ms(16),
    minHeight: ms(32),
  },
});
