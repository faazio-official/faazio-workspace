import React, { memo, useEffect, useMemo, useState } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { Check, X } from 'lucide-react-native';
import type { DishOption, DishOptionGroup } from '@data/types';
import { hs, vs, ms } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import AppText from '@/components/AppText';
import { useLanguageStore } from '@/state/languageStore';
import { foodTheme } from '../constants/theme';

/** One confirmed dish customisation: chosen option ids, delta in whole rupees and a line summary. */
export interface DishOptionsSelection {
  optionIds: string[];
  priceDelta: number;
  summary: string;
}

interface DishOptionsSheetProps {
  visible: boolean;
  dishName: string;
  basePrice: number;
  variantGroups: DishOptionGroup[];
  modifierGroups: DishOptionGroup[];
  onClose: () => void;
  onConfirm: (selection: DishOptionsSelection) => void;
}

function groupMin(group: DishOptionGroup): number {
  return Math.max(0, group.minSelect || 0);
}

function groupMax(group: DishOptionGroup): number {
  return Math.max(groupMin(group), group.maxSelect || 0) || group.options.length;
}

function optionLabel(option: DishOption, language: string): string {
  return language !== 'en' && option.labelTa ? option.labelTa : option.label;
}

function optionPrice(option: DishOption): string {
  if (!option.priceDelta) return '';
  return `+₹${(option.priceDelta / 100).toLocaleString('en-IN')}`;
}

/**
 * Variant + modifier picker (0234). Variant groups pick one option (Half / Full); modifier groups
 * pick up to `maxSelect`. Confirm stays disabled until every group's `minSelect` is satisfied, and
 * the button totals the base dish plus every chosen option's price delta.
 */
const DishOptionsSheet = memo(function DishOptionsSheet({
  visible,
  dishName,
  basePrice,
  variantGroups,
  modifierGroups,
  onClose,
  onConfirm,
}: DishOptionsSheetProps) {
  const language = useLanguageStore((s) => s.language);
  const [selected, setSelected] = useState<Record<string, string[]>>({});

  const groups = useMemo(
    () => [...variantGroups, ...modifierGroups].filter((g) => g.options.length > 0),
    [variantGroups, modifierGroups],
  );

  useEffect(() => {
    if (!visible) {
      setSelected({});
      return;
    }
    const seed: Record<string, string[]> = {};
    for (const group of [...variantGroups, ...modifierGroups]) {
      const defaults = group.options.filter((o) => o.isDefault).map((o) => o.id);
      if (defaults.length > 0) {
        seed[group.id] = defaults.slice(0, groupMax(group));
      } else if (groupMax(group) <= 1 && groupMin(group) >= 1 && group.options.length > 0) {
        seed[group.id] = [group.options[0].id];
      }
    }
    setSelected(seed);
  }, [visible, variantGroups, modifierGroups]);

  const toggle = (group: DishOptionGroup, optionId: string) => {
    setSelected((prev) => {
      const current = prev[group.id] ?? [];
      const picked = current.includes(optionId);
      if (groupMax(group) <= 1) {
        if (picked) return groupMin(group) >= 1 ? prev : { ...prev, [group.id]: [] };
        return { ...prev, [group.id]: [optionId] };
      }
      if (picked) return { ...prev, [group.id]: current.filter((id) => id !== optionId) };
      if (current.length >= groupMax(group)) return prev;
      return { ...prev, [group.id]: [...current, optionId] };
    });
  };

  const { deltaPaisa, summary, valid, optionIds } = useMemo(() => {
    const ids: string[] = [];
    const labels: string[] = [];
    let paisa = 0;
    let ok = true;
    for (const group of groups) {
      const chosen = selected[group.id] ?? [];
      if (chosen.length < groupMin(group) || chosen.length > groupMax(group)) ok = false;
      for (const id of chosen) {
        const option = group.options.find((o) => o.id === id);
        if (!option) continue;
        ids.push(option.id);
        labels.push(optionLabel(option, language));
        paisa += option.priceDelta || 0;
      }
    }
    return { deltaPaisa: paisa, summary: labels.join(' · '), valid: ok, optionIds: ids };
  }, [groups, selected, language]);

  const total = basePrice + deltaPaisa / 100;

  return (
    <SlideUpSheet visible={visible} onRequestClose={onClose}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <AppText style={styles.title}>{dishName}</AppText>
          <AppText style={styles.subtitle}>
            {groups.length > 0 ? `${groups.length} choice${groups.length > 1 ? 's' : ''}` : 'Customise'}
          </AppText>
        </View>
        <TouchableOpacity
          onPress={onClose}
          style={styles.closeBtn}
          accessibilityRole="button"
          accessibilityLabel="Close dish options"
        >
          <X size={ms(18)} color={foodTheme.textSecondary} strokeWidth={2.4} />
        </TouchableOpacity>
      </View>

      {groups.map((group) => {
        const chosen = selected[group.id] ?? [];
        const max = groupMax(group);
        const min = groupMin(group);
        const single = max <= 1;
        return (
          <View key={group.id} style={styles.group}>
            <View style={styles.groupHeader}>
              <AppText style={styles.groupName}>{group.name}</AppText>
              <AppText style={styles.groupRule}>
                {min > 0 ? 'Required' : 'Optional'}
                {single ? '' : ` · up to ${max}`}
              </AppText>
            </View>
            {group.options.map((option) => {
              const picked = chosen.includes(option.id);
              return (
                <TouchableOpacity
                  key={option.id}
                  onPress={() => toggle(group, option.id)}
                  style={styles.row}
                  activeOpacity={0.8}
                  accessibilityRole={single ? 'radio' : 'checkbox'}
                  accessibilityState={{ selected: picked }}
                  accessibilityLabel={optionLabel(option, language)}
                >
                  <View
                    style={[
                      single ? styles.radio : styles.checkbox,
                      picked && styles.markActive,
                    ]}
                  >
                    {picked ? (
                      single ? (
                        <View style={styles.radioDot} />
                      ) : (
                        <Check size={ms(13)} color={foodTheme.white} strokeWidth={3} />
                      )
                    ) : null}
                  </View>
                  <View style={styles.rowText}>
                    <AppText style={styles.rowName}>{optionLabel(option, language)}</AppText>
                  </View>
                  <AppText style={styles.rowPrice}>{optionPrice(option)}</AppText>
                </TouchableOpacity>
              );
            })}
          </View>
        );
      })}

      <TouchableOpacity
        onPress={() => onConfirm({ optionIds, priceDelta: deltaPaisa / 100, summary })}
        disabled={!valid}
        style={[styles.confirmBtn, !valid && styles.confirmDisabled]}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel={`Add to cart, ₹${total.toLocaleString('en-IN')}`}
      >
        <AppText style={styles.confirmText}>
          {valid
            ? `Add to cart · ₹${total.toLocaleString('en-IN')}`
            : 'Choose the required options'}
        </AppText>
      </TouchableOpacity>
    </SlideUpSheet>
  );
});

export default DishOptionsSheet;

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
  group: { alignSelf: 'stretch', marginBottom: vs(14) },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginBottom: vs(4),
  },
  groupName: { fontSize: ms(13), fontWeight: '600', color: foodTheme.textPrimary },
  groupRule: { fontSize: ms(11), color: foodTheme.textMuted },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: vs(10),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: foodTheme.divider,
  },
  radio: {
    width: ms(20),
    height: ms(20),
    borderRadius: ms(10),
    borderWidth: 1.5,
    borderColor: foodTheme.dotInactive,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioDot: {
    width: ms(10),
    height: ms(10),
    borderRadius: ms(5),
    backgroundColor: foodTheme.white,
  },
  checkbox: {
    width: ms(20),
    height: ms(20),
    borderRadius: ms(5),
    borderWidth: 1.5,
    borderColor: foodTheme.dotInactive,
    alignItems: 'center',
    justifyContent: 'center',
  },
  markActive: {
    backgroundColor: foodTheme.primaryDeep,
    borderColor: foodTheme.primaryDeep,
  },
  rowText: { flex: 1, marginLeft: hs(10), flexDirection: 'row', alignItems: 'center' },
  rowName: { fontSize: ms(14), fontWeight: '600', color: foodTheme.textPrimary },
  rowPrice: { fontSize: ms(13), fontWeight: '600', color: foodTheme.textPrimary },
  confirmBtn: {
    marginTop: vs(8),
    backgroundColor: foodTheme.primaryDeep,
    borderRadius: ms(16),
    paddingVertical: vs(14),
    alignItems: 'center',
  },
  confirmDisabled: { opacity: 0.45 },
  confirmText: { fontSize: ms(15), fontWeight: '600', color: foodTheme.white },
});
