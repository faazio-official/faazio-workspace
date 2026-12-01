import React, { memo } from 'react';
import { View, StyleSheet } from 'react-native';
import { FileText } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { ms, vs } from '@/utils/responsive';
import type { PharmaQuickReorderItem } from '../../types';
import { PHARMA_PALE, PHARMA_TEAL, PHARMA_TEAL_DARK } from '@/theme/pharmaTokens';
import PharmaSectionHeader from './PharmaSectionHeader';
import PharmaGrid, { usePharmaGridItemWidth } from './PharmaGrid';
import QuickReorderCard from './cards/QuickReorderCard';

interface QuickReorderRailProps {
  items: PharmaQuickReorderItem[];
  onPress?: (item: PharmaQuickReorderItem) => void;
  onAdd?: (item: PharmaQuickReorderItem) => void;
  quantityOf?: (id: string) => number;
  onIncrement?: (item: PharmaQuickReorderItem) => void;
  onDecrement?: (item: PharmaQuickReorderItem) => void;
  onViewAll?: () => void;
}

const QuickReorderRail = memo(function QuickReorderRail({
  items,
  onPress,
  onAdd,
  quantityOf,
  onIncrement,
  onDecrement,
  onViewAll,
}: QuickReorderRailProps) {
  const itemWidth = usePharmaGridItemWidth();
  return (
    <View style={styles.wrap}>
      <PharmaSectionHeader title="Quick Reorder" onViewAll={onViewAll} />
      <PharmaGrid>
        <View style={[styles.introBox, { width: itemWidth }]}>
          <View style={styles.introIconWrap}>
            <FileText size={ms(20)} color={PHARMA_TEAL} strokeWidth={2.2} />
          </View>
          <AppText style={styles.introText} numberOfLines={3}>
            Your health essentials, delivered again
          </AppText>
        </View>
        {items.map((item) => (
          <QuickReorderCard
            key={item.id}
            item={item}
            width={itemWidth}
            quantity={quantityOf?.(item.id) ?? 0}
            onPress={() => onPress?.(item)}
            onAdd={() => onAdd?.(item)}
            onIncrement={onIncrement ? () => onIncrement(item) : undefined}
            onDecrement={onDecrement ? () => onDecrement(item) : undefined}
          />
        ))}
      </PharmaGrid>
    </View>
  );
});

export default QuickReorderRail;

const styles = StyleSheet.create({
  wrap: {
    paddingVertical: vs(8),
  },
  introBox: {
    backgroundColor: PHARMA_PALE,
    borderRadius: ms(12),
    padding: ms(10),
    justifyContent: 'center',
    alignItems: 'flex-start',
  },
  introIconWrap: {
    width: ms(30),
    height: ms(30),
    borderRadius: ms(15),
    backgroundColor: 'rgba(255,255,255,0.8)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: vs(8),
  },
  introText: {
    fontSize: ms(11),
    fontWeight: '800',
    color: PHARMA_TEAL_DARK,
    lineHeight: ms(15),
  },
});
