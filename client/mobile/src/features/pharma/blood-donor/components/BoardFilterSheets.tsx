import React, { memo, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Check, Search } from 'lucide-react-native';
import type { DistrictInfo } from '@data/districts';
import { BLOOD_GROUPS, type BloodGroup } from '@data/index';
import AppText from '@/components/AppText';
import AppTextInput from '@/components/AppTextInput';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import { gateway } from '@/services/api/GatewayClient';
import { hs, vs, ms } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { SEARCH_FIELD } from '@/theme/tokens';
import { OptionChipGrid } from './OptionChipGrid';
import {
  BLOOD_RED,
  BLOOD_TEXT,
  BLOOD_TEXT_MUTED,
  BLOOD_BORDER,
  BLOOD_RADII,
} from '../tokens';

interface DistrictSheetProps {
  visible: boolean;
  onClose: () => void;
  selectedCode: string | null;
  /** `null` clears the district constraint ("All districts"). */
  onSelect: (district: DistrictInfo | null) => void;
}

/**
 * Board district filter: the districts Faazio actually has on file (`GET /geo/districts`), never a
 * seeded lookalike. Picking a row applies the filter straight away — the sheet has no Apply button.
 */
export const DistrictSheet = memo(function DistrictSheet({
  visible,
  onClose,
  selectedCode,
  onSelect,
}: DistrictSheetProps) {
  const [districts, setDistricts] = useState<DistrictInfo[]>([]);
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!visible || state === 'ready' || state === 'loading') return;
    let active = true;
    setState('loading');
    gateway
      .fetchDistricts()
      .then((list) => {
        if (!active) return;
        setDistricts(list);
        setState('ready');
      })
      .catch(() => {
        if (active) setState('error');
      });
    return () => {
      active = false;
    };
  }, [visible, state]);

  useEffect(() => {
    if (!visible) setQuery('');
  }, [visible]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return districts;
    return districts.filter(
      (d) => d.name.toLowerCase().includes(q) || d.stateCode.toLowerCase().includes(q),
    );
  }, [districts, query]);

  const pick = (district: DistrictInfo | null) => {
    onSelect(district);
    onClose();
  };

  return (
    <SlideUpSheet visible={visible} onRequestClose={onClose}>
      <View style={styles.header}>
        <AppText style={styles.title}>Choose district</AppText>
      </View>

      <View style={styles.field}>
        <Search size={ms(17)} color={BLOOD_TEXT_MUTED} strokeWidth={2.2} />
        <AppTextInput
          style={styles.input}
          value={query}
          onChangeText={setQuery}
          placeholder="Search district"
          placeholderTextColor={BLOOD_TEXT_MUTED}
          autoCapitalize="none"
        />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <TouchableOpacity
          style={styles.row}
          onPress={() => pick(null)}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityState={{ selected: selectedCode === null }}
        >
          <AppText style={styles.rowText}>All districts</AppText>
          {selectedCode === null ? <Check size={ms(18)} color={BLOOD_RED} strokeWidth={2.6} /> : null}
        </TouchableOpacity>

        {state === 'loading' ? (
          <View style={styles.stateRow}>
            <ActivityIndicator size="small" color={BLOOD_RED} />
            <AppText style={styles.stateText}>Loading districts…</AppText>
          </View>
        ) : state === 'error' ? (
          <AppText style={styles.stateText}>Couldn't load districts. Check your connection.</AppText>
        ) : filtered.length === 0 ? (
          <AppText style={styles.stateText}>{`No district matches "${query.trim()}".`}</AppText>
        ) : (
          filtered.map((district) => {
            const active = district.districtCode === selectedCode;
            return (
              <TouchableOpacity
                key={district.districtCode}
                style={styles.row}
                onPress={() => pick(district)}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <AppText style={[styles.rowText, active && styles.rowTextActive]}>
                  {district.name} · {district.stateCode}
                </AppText>
                {active ? <Check size={ms(18)} color={BLOOD_RED} strokeWidth={2.6} /> : null}
              </TouchableOpacity>
            );
          })
        )}
      </ScrollView>
    </SlideUpSheet>
  );
});

interface BloodGroupSheetProps {
  visible: boolean;
  onClose: () => void;
  selected: BloodGroup | null;
  /** `null` clears the constraint ("Any group"). */
  onSelect: (group: BloodGroup | null) => void;
  title?: string;
  subtitle?: string;
}

/** Blood-group chooser, used both as the board filter and as the donor's own group editor. */
export const BloodGroupSheet = memo(function BloodGroupSheet({
  visible,
  onClose,
  selected,
  onSelect,
  title = 'Choose blood group',
  subtitle,
}: BloodGroupSheetProps) {
  const pick = (group: BloodGroup | null) => {
    onSelect(group);
    onClose();
  };

  return (
    <SlideUpSheet visible={visible} onRequestClose={onClose}>
      <View style={styles.header}>
        <AppText style={styles.title}>{title}</AppText>
      </View>
      {subtitle ? <AppText style={styles.subtitle}>{subtitle}</AppText> : null}

      <View style={styles.gridBlock}>
        <OptionChipGrid<BloodGroup> options={BLOOD_GROUPS} selected={selected} onSelect={pick} />
      </View>

      <TouchableOpacity
        style={[styles.row, styles.clearRow]}
        onPress={() => pick(null)}
        activeOpacity={0.8}
        accessibilityRole="button"
      >
        <AppText style={styles.rowText}>Any group</AppText>
      </TouchableOpacity>
    </SlideUpSheet>
  );
});

const styles = StyleSheet.create({
  header: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { fontSize: ms(18), fontWeight: '900', color: BLOOD_TEXT },
  subtitle: { fontSize: ms(12), color: BLOOD_TEXT_MUTED, marginTop: vs(4) },
  field: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
    paddingHorizontal: hs(14),
    marginTop: SPACE.BLOCK,
    borderWidth: 1,
    borderColor: BLOOD_BORDER,
    borderRadius: BLOOD_RADII.pill,
    backgroundColor: '#ffffff',
  },
  input: { ...SEARCH_FIELD, flex: 1, minHeight: ms(44), color: BLOOD_TEXT, fontSize: ms(13) },
  scroll: { width: '100%', maxHeight: vs(360) },
  content: { paddingTop: SPACE.ITEM, paddingBottom: SPACE.BLOCK },
  gridBlock: { width: '100%', paddingTop: SPACE.BLOCK, paddingBottom: SPACE.ITEM },
  row: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: ms(46),
    paddingHorizontal: hs(4),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: BLOOD_BORDER,
  },
  clearRow: { borderBottomWidth: 0 },
  rowText: { fontSize: ms(13), fontWeight: '700', color: BLOOD_TEXT },
  rowTextActive: { color: BLOOD_RED },
  stateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
    paddingVertical: vs(16),
    paddingHorizontal: hs(4),
  },
  stateText: { fontSize: ms(12), color: BLOOD_TEXT_MUTED, paddingVertical: vs(14) },
});
