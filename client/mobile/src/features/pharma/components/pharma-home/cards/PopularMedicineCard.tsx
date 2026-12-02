import React, { memo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { Star } from 'lucide-react-native';
import AppText from '@/components/AppText';
import AddToCartControl from '@/components/shared/AddToCartControl';
import { hs, ms, vs } from '@/utils/responsive';
import type { PharmaPopularMedicine } from '../../../types';
import { PHARMA_GREY, PHARMA_INK, PHARMA_TEAL, PHARMA_TEAL_DARK } from '@/theme/pharmaTokens';
import { localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import PharmaImage from '../PharmaImage';
import { formatRating } from '@/components/shared/format';
import { useStoreClosed } from '@/state/storeHoursStore';

interface PopularMedicineCardProps {
  item: PharmaPopularMedicine;
  width: number;
  onPress?: () => void;
  onAdd?: () => void;
  quantity?: number;
  onIncrement?: () => void;
  onDecrement?: () => void;
}

/**
 * Popular-medicine tile. Same anatomy as `ProductCardBase`'s grid/rail card: pack-size pill on the
 * image's bottom-left, Add/stepper straddling its bottom-right edge, then price, name and rating.
 */
const PopularMedicineCard = memo(function PopularMedicineCard({
  item,
  width,
  onPress,
  onAdd,
  quantity = 0,
  onIncrement,
  onDecrement,
}: PopularMedicineCardProps) {
  const language = useLanguageStore((s) => s.language);
  const name = localizedName(item, language);
  // Active hours (0155): a closed medical store greys its tile and its Add reads black + disabled.
  const closed = useStoreClosed(item.storeId);
  return (
    <TouchableOpacity
      style={[styles.card, { width }]}
      onPress={onPress}
      activeOpacity={0.9}
      accessibilityRole="button"
      accessibilityLabel={name}
    >
      <View style={[styles.imageWrap, closed ? styles.imageWrapClosed : null]}>
        <PharmaImage
          uri={item.imageUrl}
          style={closed ? [styles.image, styles.imageClosed] : styles.image}
          contentFit="contain"
        />
        {item.details ? (
          <View style={styles.imageUnitPill}>
            <AppText style={styles.imageUnitText} numberOfLines={1}>
              {item.details}
            </AppText>
          </View>
        ) : null}
        {onAdd ? (
          <View style={styles.imageAdd}>
            <AddToCartControl
              quantity={quantity}
              onAdd={onAdd}
              onIncrement={onIncrement}
              onDecrement={onDecrement}
              accent={PHARMA_TEAL_DARK}
              onAccent="#FFFFFF"
              addedAccent={PHARMA_TEAL}
              variant="solid"
              compact
              elevated
              closed={closed}
              hasOptions={Boolean(item.hasVariants)}
              label={name}
            />
          </View>
        ) : null}
      </View>
      <View style={styles.body}>
        <AppText style={styles.price} numberOfLines={1}>
          {item.price > 0 ? `₹${item.price}` : 'Rx only'}
        </AppText>
        <AppText style={styles.name} numberOfLines={2}>
          {name}
        </AppText>
        <View style={styles.ratingRow}>
          <Star size={ms(11)} color="#f59e0b" fill="#f59e0b" />
          <AppText style={styles.rating}>{formatRating(item.rating)}</AppText>
        </View>
      </View>
    </TouchableOpacity>
  );
});

export default PopularMedicineCard;

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: ms(16),
    borderWidth: 1,
    borderColor: '#EFEFEF',
    overflow: 'hidden',
    justifyContent: 'space-between',
  },
  imageWrap: {
    width: '100%',
    aspectRatio: 1,
    backgroundColor: '#FAFAFA',
    padding: ms(8),
  },
  image: {
    width: '100%',
    height: '100%',
  },
  imageClosed: { filter: [{ grayscale: 1 }], opacity: 0.6 },
  imageWrapClosed: { filter: [{ grayscale: 1 }] },
  /** Pack size ("10 tablets", "100 ml") sitting on the image's bottom-left corner. */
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
  imageUnitText: { fontSize: ms(10), fontWeight: '600', color: PHARMA_GREY },
  /** Add/stepper straddling the image's bottom edge; the control paints its own fill and shadow. */
  imageAdd: {
    position: 'absolute',
    right: hs(6),
    bottom: -ms(6),
  },
  /** Body starts below the Add control's lower edge. */
  body: {
    paddingHorizontal: hs(8),
    paddingTop: ms(12),
    paddingBottom: hs(8),
  },
  price: { fontSize: ms(13), fontWeight: '600', color: PHARMA_INK },
  name: {
    fontSize: ms(12),
    fontWeight: '700',
    color: PHARMA_INK,
    lineHeight: ms(16),
    minHeight: ms(32),
    marginTop: vs(2),
  },
  ratingRow: { flexDirection: 'row', alignItems: 'center', marginTop: vs(2) },
  rating: {
    fontSize: ms(11),
    fontWeight: '500',
    color: '#64748b',
    marginLeft: hs(3),
  },
});
