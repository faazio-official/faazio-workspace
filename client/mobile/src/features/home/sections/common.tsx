import React, { useMemo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { hs, vs, ms } from '@/utils/responsive';
import { PRODUCT_CARD_COLUMNS, PRODUCT_CARD_GAP, PRODUCT_CARD_WIDTH } from '@/theme/cards';
import { SPACE, GUTTER } from '@/theme/spacing';
import { neutral, parentRamp } from '@/theme/brandTokens';
import { ICON } from '@/theme/tokens';
import type { SubAppId } from '@/state/uiStore';
import type { AppBrand, Product, StoreProfile } from '@data/types';
import type { SduiCampaign } from '@data/home/sdui';
import { applyActiveDiscounts, useActiveDiscounts } from '@/services/pricing';
import AppText from '@/components/AppText';

/** Home grids are a compact 3-up layout: square images, 1-line names. */
export const HOME_GRID_COLUMNS = PRODUCT_CARD_COLUMNS;
export const HOME_GRID_GAP = PRODUCT_CARD_GAP;
export const HOME_GRID_CARD_WIDTH = PRODUCT_CARD_WIDTH;

export interface SectionProps {
  onLaunchSubApp: (subAppId: SubAppId) => void;
  onProductClick?: (product: any) => void;
  /** Resolve a paid hero's store target to the right vendor / medical-shop page. */
  onStoreClick?: (store: StoreProfile) => void;
  /** Open the Deals landing page for a campaign or vendor discounts. */
  onOpenDeals?: (params: { mode: 'campaign' | 'discounts'; campaignId?: string; storeId?: string }) => void;
  /** A promo hero that carries a coupon hands its code to the cart (the only surface that settles one). */
  onCoupon?: (code: string) => void;
  /** Server-owned campaign definitions for this section (Home "Deals of the day"); fixture fallback. */
  campaigns?: SduiCampaign[];
  /** Cart line quantity for a product (0 = not added). */
  quantityOf?: (productId: string) => number;
  /** Add a product to the cart from a 3-up grid card. */
  onAddToCart?: (product: Product) => void;
  /** Increment/decrement a cart line from a 3-up grid card. */
  onUpdateQuantity?: (productId: string, delta: number) => void;
}

// Maps the data-layer AppBrand to the navigable SubAppId.
export function subAppIdFor(app: AppBrand): SubAppId {
  return app === 'MART' ? 'FA_MART' : app;
}

/**
 * Overlay the approved festival discounts on a Home section's product list. Sections read
 * canonical sources (curated fixtures / server feed rows), so the overlay is applied exactly once.
 * No-op offline or when no discount is live.
 */
export function usePricedProducts<T extends Product>(products: T[]): T[] {
  const discounts = useActiveDiscounts(products.map((p) => p.id));
  return useMemo(() => applyActiveDiscounts(products, discounts), [products, discounts]);
}

interface SectionHeaderProps {
  title: string;
  subtitle?: string;
  leading?: React.ReactNode;
  right?: React.ReactNode;
  actionLabel?: string;
  onAction?: () => void;
  accent?: string;
}

export function SectionHeader({
  title,
  subtitle,
  leading,
  right,
  actionLabel = 'View all',
  onAction,
  accent = parentRamp.deep,
}: SectionHeaderProps) {
  return (
    <View style={styles.headerRow}>
      <View style={styles.headerTitleGroup}>
        {leading}
        <View>
          <AppText style={styles.title}>{title}</AppText>
          {subtitle ? <AppText style={styles.subtitle}>{subtitle}</AppText> : null}
        </View>
      </View>
      {right ??
        (onAction ? (
          <TouchableOpacity
            onPress={onAction}
            style={styles.action}
            activeOpacity={0.7}
            hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel={actionLabel}
          >
            <AppText style={[styles.actionLabel, { color: accent }]}>{actionLabel}</AppText>
            <ChevronRight size={ICON.sm} color={accent} strokeWidth={1.5} />
          </TouchableOpacity>
        ) : null)}
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: hs(12),
    marginTop: SPACE.BLOCK,
    marginBottom: SPACE.BLOCK,
  },
  headerTitleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  title: {
    fontSize: ms(18),
    fontWeight: '800',
    color: neutral.ink,
  },
  subtitle: {
    fontSize: ms(12),
    fontWeight: '400',
    color: neutral.inkMuted,
    marginTop: vs(1),
  },
  action: {
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(2),
    paddingLeft: hs(12),
  },
  actionLabel: {
    fontSize: ms(13),
    fontWeight: '500',
  },
});
