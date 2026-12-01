import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import type { ReactNode } from 'react';
import { vs } from '@/utils/responsive';
import { PRODUCT_CARD_COLUMNS, useGridMetrics } from '@/theme/cards';

/** Pharma home is a fixed three-column catalogue; every section shares the app-wide grid. */
export const PHARMA_GRID_COLUMNS = PRODUCT_CARD_COLUMNS;

/**
 * The pharma home grid is the shared 3-up product grid, not its own scale: the same gutter, gap and
 * cell width as the Mart rails and grids, so cards line up when a customer crosses modules.
 */
export function usePharmaGridItemWidth(): number {
  return useGridMetrics(PHARMA_GRID_COLUMNS).itemWidth;
}

interface PharmaGridProps {
  children: ReactNode;
}

const PharmaGrid = memo(function PharmaGrid({ children }: PharmaGridProps) {
  const { gutter, gap } = useGridMetrics(PHARMA_GRID_COLUMNS);
  return (
    <View style={[styles.grid, { columnGap: gap, rowGap: vs(12), paddingHorizontal: gutter }]}>
      {children}
    </View>
  );
});

export default PharmaGrid;

const styles = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
});
