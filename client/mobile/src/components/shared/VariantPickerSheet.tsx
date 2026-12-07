import React, { memo, useEffect, useState } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { Minus, Plus, X } from 'lucide-react-native';
import AppText from '@/components/AppText';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import { hs, ms, vs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { neutral } from '@/theme/brandTokens';
import type { ProductVariant } from '@data/types';
import { availabilityLabel } from '@/lib/availability';

/** One chosen sibling SKU and how many of it the shopper wants. */
export interface VariantSelection {
  variant: ProductVariant;
  quantity: number;
}

interface VariantPickerSheetProps {
  visible: boolean;
  productName: string;
  variants: ProductVariant[];
  onClose: () => void;
  /** Every sibling SKU the shopper picked, with how many units of each. */
  onConfirm: (selections: VariantSelection[]) => void;
}

const inr = (value: number) => `₹${Math.round(value).toLocaleString('en-IN')}`;

/**
 * Size/shade sheet shown before a product with sibling SKUs is added, so the cart never gains an
 * ambiguous line. Mirrors the add-on sheet's shape (title, rows, one confirm) in the neutral
 * shared palette rather than a sub-app tint.
 *
 * Each row has no tick: its price sits on the right with an **Add** beside it, and that Add becomes
 * a `− 1 +` stepper for that SKU. Several sibling SKUs — and several of each — can therefore be
 * taken in one pass; the footer confirm totals every chosen line.
 */
const VariantPickerSheet = memo(function VariantPickerSheet({
  visible,
  productName,
  variants,
  onClose,
  onConfirm,
}: VariantPickerSheetProps) {
  const [quantities, setQuantities] = useState<Record<string, number>>({});

  // Each opening starts clean: a closed sheet holds no pending lines.
  useEffect(() => {
    if (!visible) setQuantities({});
  }, [visible]);

  const setQuantity = (id: string, next: number) =>
    setQuantities((prev) => {
      const q = Math.min(99, Math.max(0, next));
      const updated = { ...prev };
      if (q === 0) delete updated[id];
      else updated[id] = q;
      return updated;
    });

  const selections: VariantSelection[] = variants
    .filter((v) => (quantities[v.id] ?? 0) > 0)
    .map((v) => ({ variant: v, quantity: quantities[v.id] }));
  const total = selections.reduce((sum, s) => sum + s.variant.price * s.quantity, 0);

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
        const quantity = quantities[variant.id] ?? 0;
        // Stock AND window: a pack outside its own IST slots is refused by the gateway even when a
        // sibling pack is open, so its row is disabled with the reopening time instead of a bare Add.
        const outsideWindow = variant.isAvailableNow === false;
        const selectable = variant.available && !outsideWindow;
        return (
          <View
            key={variant.id}
            style={[styles.row, !selectable && styles.rowDisabled]}
          >
            <View style={styles.rowText}>
              <AppText style={styles.rowName}>{variant.label}</AppText>
              {variant.unit ? <AppText style={styles.rowUnit}>{variant.unit}</AppText> : null}
              {outsideWindow ? (
                <AppText style={styles.rowWindow} numberOfLines={1}>
                  {availabilityLabel(variant.nextAvailableAt)}
                </AppText>
              ) : null}
            </View>

            <View style={styles.rowPrices}>
              <AppText style={styles.rowPrice}>{inr(variant.price)}</AppText>
              {variant.originalPrice && variant.originalPrice > variant.price ? (
                <AppText style={styles.rowStrike}>{inr(variant.originalPrice)}</AppText>
              ) : null}
            </View>

            <View style={styles.controlSlot}>
              {quantity > 0 ? (
                <View style={styles.stepper}>
                  <TouchableOpacity
                    onPress={() => setQuantity(variant.id, quantity - 1)}
                    style={styles.stepBtn}
                    hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove one ${variant.label}`}
                  >
                    <Minus size={ms(13)} color={neutral.ink} strokeWidth={2.6} />
                  </TouchableOpacity>
                  <AppText style={styles.stepValue}>{quantity}</AppText>
                  <TouchableOpacity
                    onPress={() => setQuantity(variant.id, quantity + 1)}
                    disabled={!selectable}
                    style={styles.stepBtn}
                    hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                    accessibilityRole="button"
                    accessibilityLabel={`Add one more ${variant.label}`}
                  >
                    <Plus size={ms(13)} color={neutral.ink} strokeWidth={2.6} />
                  </TouchableOpacity>
                </View>
              ) : (
                <TouchableOpacity
                  onPress={() => setQuantity(variant.id, 1)}
                  disabled={!selectable}
                  style={styles.addBtn}
                  activeOpacity={0.85}
                  hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: !selectable }}
                  accessibilityLabel={`Add ${variant.label} to cart`}
                >
                  <AppText style={styles.addText}>Add</AppText>
                </TouchableOpacity>
              )}
            </View>
          </View>
        );
      })}

      <TouchableOpacity
        onPress={() => onConfirm(selections)}
        disabled={selections.length === 0}
        style={[styles.confirmBtn, selections.length === 0 && styles.confirmBtnDisabled]}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityState={{ disabled: selections.length === 0 }}
        accessibilityLabel={
          selections.length > 0 ? `Add to cart, ${inr(total)}` : 'Add to cart'
        }
      >
        <AppText style={styles.confirmText}>
          {selections.length > 0 ? `Add to cart · ${inr(total)}` : 'Add to cart'}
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
  rowText: { flex: 1, marginRight: hs(8) },
  rowName: { fontSize: ms(14), fontWeight: '600', color: neutral.ink },
  rowUnit: { marginTop: vs(1), fontSize: ms(11), color: neutral.inkMuted },
  rowWindow: { marginTop: vs(2), fontSize: ms(10.5), fontWeight: '700', color: neutral.inkMuted },
  rowPrices: { alignItems: 'flex-end', minWidth: ms(50) },
  rowPrice: { fontSize: ms(14), fontWeight: '600', color: neutral.ink },
  rowStrike: {
    marginTop: vs(1),
    fontSize: ms(11),
    color: neutral.inkSubtle,
    textDecorationLine: 'line-through',
  },
  controlSlot: {
    width: ms(74),
    alignItems: 'flex-end',
    justifyContent: 'center',
    marginLeft: hs(10),
  },
  addBtn: {
    minWidth: ms(50),
    height: ms(30),
    paddingHorizontal: hs(10),
    borderRadius: ms(8),
    backgroundColor: neutral.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addText: { fontSize: ms(12), fontWeight: '600', color: neutral.card },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: neutral.border,
    borderRadius: ms(8),
    paddingHorizontal: hs(1),
  },
  stepBtn: {
    width: ms(26),
    height: ms(28),
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepValue: {
    minWidth: ms(16),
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
