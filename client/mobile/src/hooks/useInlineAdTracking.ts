import { useCallback } from 'react';
import { useViewableTracking } from './useViewableTracking';
import { reportInlineAdClick, reportInlineAdImpression } from '@/services/adsInline';

/** A rail row that may be a server-injected sponsored card. */
interface RailRow {
  id: string;
  isSponsored?: boolean;
  slotId?: string;
  impressionToken?: string;
}

/**
 * Measurement for one horizontal rail that can carry inline sponsored cards (0208): the impression is
 * reported only when a sponsored card really scrolls into view (`useViewableTracking`), and the click on
 * the tap or quick-add, with the token the card was served with. An organic row costs nothing.
 */
export function useInlineAdTracking<T extends RailRow>(onView?: (item: T) => void) {
  const handleView = useCallback(
    (item: T) => {
      // The caller's own passive view callback (product-view history, for one) keeps working for
      // every row; the paid impression is reported only for a sponsored one.
      onView?.(item);
      if (!item.isSponsored || !item.slotId) return;
      void reportInlineAdImpression(item);
    },
    [onView],
  );
  const { onViewableItemsChanged, viewabilityConfig } = useViewableTracking<T>(handleView);
  const reportClick = useCallback((item: T) => {
    if (!item.isSponsored || !item.slotId) return;
    reportInlineAdClick(item);
  }, []);
  return { onViewableItemsChanged, viewabilityConfig, reportClick };
}
