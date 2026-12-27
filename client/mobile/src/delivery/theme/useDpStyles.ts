import { useMemo } from 'react';
import { useCockpitColors, type DeliveryTheme } from './themeStore';

/** Theme-bound StyleSheet: rebuilds when the delivery light/dark palette changes. */
export function useDpStyles<T>(factory: (C: DeliveryTheme) => T): T {
  const C = useCockpitColors();
  return useMemo(() => factory(C), [C, factory]);
}
