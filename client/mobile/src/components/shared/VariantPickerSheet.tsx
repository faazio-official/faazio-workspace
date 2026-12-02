import React, { memo, useEffect, useState } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { Check, Minus, Plus, X } from 'lucide-react-native';
import AppText from '@/components/AppText';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import { hs, ms, vs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { neutral, semantic } from '@/theme/brandTokens';
import type { ProductVariant } from '@data/types';

interface VariantPickerSheetProps {
  visible: boolean;
  productName: string;
  variants: ProductVariant[];
  onClose: () => void;
  /** The chosen sibling SKU and how many units of it to add. */
  onConfirm: (variant: ProductVariant, quantity: number) => void;
}

const inr = (value: number) => `₹${Math.round(value).toLocaleString('en-IN')}`;

/**
 * Single-select size/shade sheet shown before a product with sibling SKUs is added, so the
 * cart never gains an ambiguous line. Mirrors the add-on sheet's shape (title, rows, one
 * confirm) in the neutral shared palette rather than a sub-app tint.
 *
 * The ticked row carries its own `- 1 +` stepper, so a shopper can take three litres in one
 * pass instead of opening the sheet three times; the confirm button totals quantity × price.
 */
const VariantPickerSheet = memo(function VariantPickerSheet({
  visible,
  productName,
  variants,
  onClose,
  onConfirm,
}: VariantPickerSheetProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState(1);

  // Start clean and preselect the first sellable sibling, the way the PDP chips do.
  useEffect(() => {
    if (!visible) {
      setSelectedId(null);
      setQuantity(1);
      return;
    }
    setSelectedId(variants.find((v) => v.available)?.id ?? null);
    setQuantity(1);
  }, [visible, variants]);

  const selected = variants.find((v) => v.id === selectedId) ?? null;
  const total = selected ? selected.price * quantity : 0;

  return (
    <SlideUpSheet visible={visible} onRequestClose={onClose}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <AppText style={styles.title}>Choose an option</AppText>
          <AppText style={styles.subtitle} numberOfLines={1}>
            {productName}
          </AppText>
        </View>
        <TouchableOpacity
          onPress={onClose}
          style={styles.closeBtn}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Close options"
        >
          <X size={ms(22)} color={neutral.inkMuted} strokeWidth={2.2} />
        </TouchableOpacity>
      </View>

      {variants.map((variant) => {
        const checked = variant.id === selectedId;
        return (
          <TouchableOpacity
            key={variant.id}
            onPress={() => {
              setSelectedId(variant.id);
              setQuantity(1);
            }}
            disabled={!variant.available}
            style={[styles.row, !variant.available && styles.rowDisabled]}
            activeOpacity={0.8}
            accessibilityRole="radio"
            accessibilityState={{ checked, disabled: !variant.available }}
            accessibilityLabel={`${variant.label}, ${inr(variant.price)}${
              variant.available ? '' : ', unavailable'
            }`}
          >
            <View style={[styles.radio, checked && styles.radioActive]}>
              {checked ? <Check size={ms(14)} color={neutral.card} strokeWidth={3} /> : null}
            </View>
            <View style={styles.rowText}>
              <AppText style={styles.rowName}>{variant.label}</AppText>
              {variant.unit ? <AppText style={styles.rowUnit}>{variant.unit}</AppText> : null}
              {checked ? (
                <AppText style={styles.rowUnit}>
                  {inr(variant.price)} each
                  {variant.originalPrice && variant.originalPrice > variant.price
                    ? `  ·  ${inr(variant.originalPrice)}`
                    : ''}
                </AppText>
              ) : null}
            </View>
            {checked ? (
              <View style={styles.stepper}>
                <TouchableOpacity
                  onPress={() => setQuantity((q) => Math.max(1, q - 1))}
                  disabled={quantity <= 1}
                  style={[styles.stepBtn, quantity <= 1 && styles.stepBtnDisabled]}
                  hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel="Decrease quantity"
                >
                  <Minus size={ms(14)} color={neutral.ink} strokeWidth={2.6} />
                </TouchableOpacity>
                <AppText style={styles.stepValue}>{quantity}</AppText>
                <TouchableOpacity
                  onPress={() => setQuantity((q) => Math.min(99, q + 1))}
                  style={styles.stepBtn}
                  hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel="Increase quantity"
                >
                  <Plus size={ms(14)} color={neutral.ink} strokeWidth={2.6} />
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.rowPrices}>
                <AppText style={styles.rowPrice}>{inr(variant.price)}</AppText>
                {variant.originalPrice && variant.originalPrice > variant.price ? (
                  <AppText style={styles.rowStrike}>{inr(variant.originalPrice)}</AppText>
                ) : null}
              </View>
            )}
          </TouchableOpacity>
        );
      })}

      <TouchableOpacity
        onPress={() => selected && onConfirm(selected, quantity)}
        disabled={!selected}
        style={[styles.confirmBtn, !selected && styles.confirmBtnDisabled]}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityState={{ disabled: !selected }}
        accessibilityLabel={selected ? `Add to cart, ${inr(total)}` : 'Add to cart'}
      >
        <AppText style={styles.confirmText}>
          {selected ? `Add to cart · ${inr(total)}` : 'Add to cart'}
        </AppText>
      </TouchableOpacity>
    </SlideUpSheet>
  );
});

export default VariantPickerSheet;

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    alignSelf: 'stretch',
    marginTop: vs(4),
    marginBottom: SPACE.BLOCK,
  },
  headerText: { flex: 1 },
  title: { fontSize: ms(18), fontWeight: '600', color: neutral.ink },
  subtitle: { marginTop: vs(2), fontSize: ms(12), color: neutral.inkMuted },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: ms(18),
    backgroundColor: neutral.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'stretch',
    paddingVertical: vs(12),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: neutral.border,
  },
  rowDisabled: { opacity: 0.45 },
  rowText: { flex: 1, marginLeft: hs(10) },
  rowName: { fontSize: ms(14), fontWeight: '600', color: neutral.ink },
  rowUnit: { marginTop: vs(1), fontSize: ms(11), color: neutral.inkMuted },
  rowPrices: { alignItems: 'flex-end' },
  rowPrice: { fontSize: ms(14), fontWeight: '600', color: neutral.ink },
  rowStrike: {
    marginTop: vs(1),
    fontSize: ms(11),
    color: neutral.inkSubtle,
    textDecorationLine: 'line-through',
  },
  radio: {
    width: ms(20),
    height: ms(20),
    borderRadius: ms(10),
    borderWidth: 1.5,
    borderColor: neutral.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioActive: { backgroundColor: semantic.success, borderColor: semantic.success },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: neutral.border,
    borderRadius: ms(10),
    paddingHorizontal: hs(2),
  },
  stepBtn: {
    width: ms(30),
    height: ms(30),
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnDisabled: { opacity: 0.35 },
  stepValue: {
    minWidth: ms(18),
    textAlign: 'center',
    fontSize: ms(13),
    fontWeight: '600',
    color: neutral.ink,
    fontVariant: ['tabular-nums'],
  },
  confirmBtn: {
    marginTop: SPACE.BLOCK,
    borderRadius: ms(12),
    backgroundColor: neutral.ink,
    alignItems: 'center',
    paddingVertical: vs(13),
  },
  confirmBtnDisabled: { backgroundColor: neutral.border },
  confirmText: { fontSize: ms(14), fontWeight: '600', color: neutral.card },
});
