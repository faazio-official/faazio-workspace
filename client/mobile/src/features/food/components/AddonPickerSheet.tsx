import React, { memo, useMemo, useState } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { Check, Minus, Plus, X } from 'lucide-react-native';
import { hs, vs, ms } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import AppText from '@/components/AppText';
import { localizedAddonGroup, localizedAddonName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import { foodTheme } from '../constants/theme';
import type { DishAddon } from '@/services/api/GatewayClient';
import type { AddonSelection } from '@/services/quickAdd';

/** Re-exported so a caller importing the sheet's props also gets the line shape. */
export type { AddonSelection };

interface AddonPickerSheetProps {
  visible: boolean;
  dishName: string;
  basePrice: number;
  /** Approved + linked add-ons fetched for this dish. */
  addons: DishAddon[];
  onClose: () => void;
  onConfirm: (selected: AddonSelection[]) => void;
}

/**
 * Multi-select add-on sheet shown before a dish with extras is added to the cart.
 *
 * Each ticked row carries its own `- 1 +` stepper, so "extra cheese ×2" is one pass instead of
 * adding the dish twice; the confirm button totals basePrice + Σ(price × quantity).
 */
const AddonPickerSheet = memo(function AddonPickerSheet({
  visible,
  dishName,
  basePrice,
  addons,
  onClose,
  onConfirm,
}: AddonPickerSheetProps) {
  const [selected, setSelected] = useState<Record<string, number>>({});
  const language = useLanguageStore((s) => s.language);

  // Reset the selection whenever the sheet closes so the next dish starts clean.
  React.useEffect(() => {
    if (!visible) setSelected({});
  }, [visible]);

  const lines = useMemo(
    () =>
      addons
        .filter((a) => selected[a.id])
        .map((addon) => ({ addon, quantity: selected[addon.id] })),
    [addons, selected],
  );
  const addonTotal = lines.reduce((sum, l) => sum + l.addon.price * l.quantity, 0);

  const toggle = (id: string) =>
    setSelected((prev) => {
      if (prev[id]) {
        const next = { ...prev };
        delete next[id];
        return next;
      }
      return { ...prev, [id]: 1 };
    });

  const step = (id: string, delta: number) =>
    setSelected((prev) => {
      if (!prev[id]) return prev;
      const next = Math.min(99, prev[id] + delta);
      if (next <= 1) return { ...prev, [id]: 1 };
      return { ...prev, [id]: next };
    });

  return (
    <SlideUpSheet visible={visible} onRequestClose={onClose}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <AppText style={styles.title}>Make it yours</AppText>
          <AppText style={styles.subtitle} numberOfLines={1}>{dishName}</AppText>
        </View>
        <TouchableOpacity
          onPress={onClose}
          style={styles.closeBtn}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Close add-ons"
        >
          <X size={ms(22)} color={foodTheme.textSecondary} strokeWidth={2.2} />
        </TouchableOpacity>
      </View>

      {addons.map((addon) => {
        const quantity = selected[addon.id] ?? 0;
        const checked = quantity > 0;
        const addonName = localizedAddonName(addon, language);
        const addonGroup = localizedAddonGroup(addon, language);
        return (
          <TouchableOpacity
            key={addon.id}
            onPress={() => toggle(addon.id)}
            style={styles.row}
            activeOpacity={0.8}
            accessibilityRole="checkbox"
            accessibilityState={{ checked }}
            accessibilityLabel={`${addonName}, ₹${addon.price}`}
          >
            <View style={[styles.checkbox, checked && styles.checkboxActive]}>
              {checked ? <Check size={ms(14)} color={foodTheme.white} strokeWidth={3} /> : null}
            </View>
            <View style={styles.rowText}>
              <AppText style={styles.rowName}>{addonName}</AppText>
              {addonGroup ? <AppText style={styles.rowGroup}>{addonGroup}</AppText> : null}
              {checked ? (
                <AppText style={styles.rowGroup}>
                  ₹{addon.price.toLocaleString('en-IN')} × {quantity}
                </AppText>
              ) : null}
            </View>
            {checked ? (
              <View style={styles.stepper}>
                <TouchableOpacity
                  onPress={() => step(addon.id, -1)}
                  style={[styles.stepBtn, quantity <= 1 && styles.stepBtnDisabled]}
                  hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel={`Decrease ${addonName} quantity`}
                >
                  <Minus size={ms(14)} color={foodTheme.textPrimary} strokeWidth={2.6} />
                </TouchableOpacity>
                <AppText style={styles.stepValue}>{quantity}</AppText>
                <TouchableOpacity
                  onPress={() => step(addon.id, 1)}
                  style={styles.stepBtn}
                  hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel={`Increase ${addonName} quantity`}
                >
                  <Plus size={ms(14)} color={foodTheme.textPrimary} strokeWidth={2.6} />
                </TouchableOpacity>
              </View>
            ) : (
              <AppText style={styles.rowPrice}>₹{addon.price.toLocaleString('en-IN')}</AppText>
            )}
          </TouchableOpacity>
        );
      })}

      <TouchableOpacity
        onPress={() => onConfirm(lines)}
        style={styles.confirmBtn}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel={`Add to cart, ₹${basePrice + addonTotal}`}
      >
        <AppText style={styles.confirmText}>
          {lines.length > 0
            ? `Add to cart · ₹${(basePrice + addonTotal).toLocaleString('en-IN')}`
            : `Add without extras · ₹${basePrice.toLocaleString('en-IN')}`}
        </AppText>
      </TouchableOpacity>
    </SlideUpSheet>
  );
});

export default AddonPickerSheet;

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    alignSelf: 'stretch',
    marginTop: vs(4),
    marginBottom: SPACE.BLOCK,
  },
  headerText: { flex: 1 },
  title: { fontSize: ms(18), fontWeight: '600', color: foodTheme.textPrimary },
  subtitle: { marginTop: vs(2), fontSize: ms(12), color: foodTheme.textSecondary },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: ms(18),
    backgroundColor: foodTheme.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'stretch',
    paddingVertical: vs(12),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: foodTheme.divider,
  },
  rowText: { flex: 1, marginLeft: hs(10) },
  rowName: { fontSize: ms(14), fontWeight: '600', color: foodTheme.textPrimary },
  rowGroup: { marginTop: vs(1), fontSize: ms(11), color: foodTheme.textMuted },
  rowPrice: { fontSize: ms(14), fontWeight: '600', color: foodTheme.textPrimary },
  checkbox: {
    width: ms(20),
    height: ms(20),
    borderRadius: ms(5),
    borderWidth: 1.5,
    borderColor: foodTheme.dotInactive,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxActive: {
    backgroundColor: foodTheme.ratingGreen,
    borderColor: foodTheme.ratingGreen,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: foodTheme.divider,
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
    color: foodTheme.textPrimary,
    fontVariant: ['tabular-nums'],
  },
  confirmBtn: {
    marginTop: SPACE.BLOCK,
    borderRadius: ms(12),
    backgroundColor: foodTheme.primary,
    alignItems: 'center',
    paddingVertical: vs(13),
  },
  confirmText: { fontSize: ms(14), fontWeight: '600', color: foodTheme.white },
});
