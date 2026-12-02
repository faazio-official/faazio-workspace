import React, { memo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import AppText from '@/components/AppText';
import AddToCartControl from '@/components/shared/AddToCartControl';
import { ADD_CONTROL } from '@/theme/tokens';
import { ms, vs } from '@/utils/responsive';
import type { PharmaQuickReorderItem } from '../../../types';
import { PHARMA_GREY, PHARMA_INK } from '@/theme/pharmaTokens';
import { localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import { useStoreClosed } from '@/state/storeHoursStore';

interface QuickReorderCardProps {
  item: PharmaQuickReorderItem;
  width: number;
  onPress?: () => void;
  onAdd?: () => void;
  quantity?: number;
  onIncrement?: () => void;
  onDecrement?: () => void;
}

const QuickReorderCard = memo(function QuickReorderCard({
  item,
  width,
  onPress,
  onAdd,
  quantity = 0,
  onIncrement,
  onDecrement,
}: QuickReorderCardProps) {
  const language = useLanguageStore((s) => s.language);
  const name = localizedName(item, language);
  // Active hours (0155): a closed medical store's Add reads black and stays disabled.
  const closed = useStoreClosed(item.storeId);
  return (
    <TouchableOpacity
      style={[styles.card, { width }]}
      onPress={onPress}
      activeOpacity={0.9}
    >
      <AppText style={styles.strip} numberOfLines={1}>
        {item.stripDetails}
      </AppText>
      <AppText style={styles.name} numberOfLines={2}>
        {name}
      </AppText>
      <View style={styles.priceWrap}>
        <AppText style={styles.price} numberOfLines={2}>
          Price on prescription
        </AppText>
        {item.mrp && item.mrp > item.price ? (
          <AppText style={styles.mrp} numberOfLines={1}>
            ₹{item.mrp}
          </AppText>
        ) : null}
      </View>
      {onAdd ? (
        <AddToCartControl
          quantity={quantity}
          onAdd={onAdd}
          onIncrement={onIncrement}
          onDecrement={onDecrement}
          accent={ADD_CONTROL.border}
          onAccent={ADD_CONTROL.text}
          variant="solid"
          compact
          closed={closed}
          label={name}
          style={styles.addControl}
        />
      ) : null}
    </TouchableOpacity>
  );
});

export default QuickReorderCard;

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#EFEFEF',
    borderRadius: ms(12),
    padding: ms(10),
    justifyContent: 'space-between',
  },
  strip: {
    fontSize: ms(9),
    fontWeight: '600',
    color: PHARMA_GREY,
  },
  name: {
    fontSize: ms(11),
    fontWeight: '700',
    color: PHARMA_INK,
    marginTop: vs(4),
  },
  priceWrap: {
    marginTop: vs(6),
  },
  price: {
    fontSize: ms(11),
    fontWeight: '900',
    color: PHARMA_INK,
    lineHeight: ms(14),
  },
  mrp: {
    fontSize: ms(9),
    fontWeight: '600',
    color: PHARMA_GREY,
    textDecorationLine: 'line-through',
    marginTop: vs(1),
  },
  addControl: {
    alignSelf: 'flex-start',
    marginTop: vs(8),
  },
});
