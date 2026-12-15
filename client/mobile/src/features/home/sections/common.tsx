import React, { useMemo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { hs, vs, ms } from '@/utils/responsive';
import { PRODUCT_CARD_COLUMNS } from '@/theme/cards';
import { SPACE, GUTTER } from '@/theme/spacing';
import { neutral, parentRamp } from '@/theme/brandTokens';
import { ICON } from '@/theme/tokens';
import type { SubAppId } from '@/state/uiStore';
import type { AppBrand, Product, StoreProfile } from '@data/types';
import type { SduiCampaign } from '@data/home/sdui';
import { applyActiveDiscounts, useActiveDiscounts } from '@/services/pricing';
import AppText from '@/components/AppText';
import type { SeeAllHandlers, SeeAllSection } from '@/lib/sduiSeeAll';

/** Home grids are a compact 3-up layout: square images, 1-line names. */
export const HOME_GRID_COLUMNS = PRODUCT_CARD_COLUMNS;

export interface SectionProps {
  onLaunchSubApp: (subAppId: SubAppId) => void;
  onProductClick?: (product: any) => void;
  /** Resolve a paid hero's store target to the right vendor / medical-shop page. */
  onStoreClick?: (store: StoreProfile) => void;
  /** Open the Deals landing page for a campaign or vendor discounts. */
  onOpenDeals?: (params: { mode: 'campaign' | 'discounts'; campaignId?: string; storeId?: string }) => void;
  /** Open the Food category drill-in (vertical list of one category / sub-category). */
  onOpenFoodCategory?: (categoryId: string, title: string) => void;
  /** Open the Mart / Pharma category drill-in (vertical list of one category / sub-category). */
  onOpenCategoryDrillIn?: (app: 'FA_MART' | 'PHARMA', categoryId: string, title: string) => void;
  /** Open the full row list of a metric-only section. */
  onOpenSectionList?: (list: import('@/lib/sduiSeeAll').SeeAllSectionList) => void;
  /** Open the venue list of a store rail. */
  onOpenStoreList?: (list: import('@/lib/sduiSeeAll').SeeAllStoreList) => void;
  /** A promo hero that carries a coupon hands its code to the cart (the only surface that settles one). */
  onCoupon?: (code: string) => void;
  /** Server-owned campaign definitions for this section (Home "Deals of the day"); fixture fallback. */
  campaigns?: SduiCampaign[];
  /** Authored section copy + locked geometry forwarded from the SDUI document. */
  title?: string;
  subtitle?: string;
  accent?: string;
  preset?: Record<string, unknown>;
  layout?: Record<string, unknown>;
  fillMode?: 'pinned' | 'pinned_auto' | 'auto';
  limit?: number;
  sort?: string;
  districtIds?: string[];
  seeAllLabel?: string;
  seeAllRoute?: string;
  /** The whole SDUI row the CTA belongs to, so its destination auto-resolves from the section. */
  seeAllSection?: SeeAllSection;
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

/** The CTA navigators a Home section forwards to the shared see-all resolver. */
export function sectionSeeAllHandlers(props: SectionProps): SeeAllHandlers {
  return {
    onLaunchSubApp: props.onLaunchSubApp,
    onOpenDeals: props.onOpenDeals,
    onOpenFoodCategory: props.onOpenFoodCategory,
    onOpenCategoryDrillIn: props.onOpenCategoryDrillIn,
    onOpenSectionList: props.onOpenSectionList,
    onOpenStoreList: props.onOpenStoreList,
  };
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

/**
 * The app's section header. The trailing CTA is drawn only when the SDUI document authored both a
 * label and a destination — there is no `"View all"` default, so an un-authored section never grows
 * a control the admin cannot see in the Studio.
 */
export function SectionHeader({
  title,
  subtitle,
  leading,
  right,
  actionLabel,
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
        (onAction && actionLabel ? (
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

/**
 * A section's product rows, bounded by the authored `limit`. The gateway already caps an auto-filled
 * rail, but a pinned rail ships every pinned id, so the screen honours the same bound the Studio
 * shows. No limit means no cap.
 */
export function limitRows<T>(rows: T[], limit: number | undefined): T[] {
  return limit && limit > 0 && rows.length > limit ? rows.slice(0, limit) : rows;
}

/**
 * Whole-column count from a section preset (`{"columns": 4}` / `{"columns": "4"}`). A rail preset
 * (`"rail"`) or an absent value keeps the app's 3-up grid rhythm.
 */
export function presetColumns(preset: Record<string, unknown> | undefined, fallback: number): number {
  const raw = preset?.columns;
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseInt(raw, 10) : NaN;
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 6 ? parsed : fallback;
}

/** A positive whole number from a section preset (`radiusKm`, `limit`), else the fallback. */
export function presetNumber(
  preset: Record<string, unknown> | undefined,
  key: string,
  fallback: number,
): number {
  const raw = preset?.[key];
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseFloat(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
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
