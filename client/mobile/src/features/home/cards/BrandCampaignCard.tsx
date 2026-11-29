import React, { memo } from 'react';
import { View, StyleSheet, TouchableOpacity } from 'react-native';
import { hs, vs, ms } from '@/utils/responsive';
import { ChevronRight } from 'lucide-react-native';
import type { AdCampaign, Product } from '@data/types';
import { getCampaignProducts, getCampaignStore } from '@data/home/campaigns';
import type { HomeCampaignDetail } from '@/services/api/GatewayClient';
import AdProductCard from '@/features/home/cards/AdProductCard';
import AppText from '@/components/AppText';
import { parentRamp } from '@/theme/brandTokens';

interface BrandCampaignCardProps {
  campaign: AdCampaign;
  /** Server-joined store/products (`GET /home/campaigns`). When absent, the offline fixture path runs. */
  detail?: HomeCampaignDetail;
  onViewAll?: (campaign: AdCampaign) => void;
  onProductClick?: (product: Product) => void;
  quantityOf?: (productId: string) => number;
  onAddToCart?: (product: Product) => void;
  onUpdateQuantity?: (productId: string, delta: number) => void;
}

/** Max round discount % across a product set, or `null` if none carry a discount. */
function maxDiscountPct(products: Product[]): number | null {
  let max: number | null = null;
  for (const p of products) {
    if (p.originalPrice !== undefined && p.originalPrice > p.price) {
      const pct = Math.round((1 - p.price / p.originalPrice) * 100);
      if (max === null || pct > max) max = pct;
    }
  }
  return max;
}

/**
 * A single vendor campaign card inside the Home "Deals of the day" carousels.
 * Bold vendor-name title + "View all >", a computed **"Up to X% off"** discount
 * label below (no EMI / `offerTag` text), and a 3-product row of bigger minimal
 * `AdProductCard`s laid out flexibly (auto, not `space-between`). No logo icon,
 * tagline or trust chips — this is an ad zone, so product cards carry only an 'AD'
 * pill and square images.
 */
const BrandCampaignCard = memo(function BrandCampaignCard({
  campaign,
  detail,
  onViewAll,
  onProductClick,
  quantityOf,
  onAddToCart,
  onUpdateQuantity,
}: BrandCampaignCardProps) {
  // Server-joined detail wins (live prices/store). The authored fixture is used only when no
  // joined detail exists (offline shell) — never as a live substitute online.
  const store = detail ? detail.store : getCampaignStore(campaign);
  const products = (detail
    ? (detail.products as unknown as Product[])
    : getCampaignProducts(campaign)
  ).slice(0, 3);
  const name = store?.name ?? '';
  const maxPct = maxDiscountPct(products);
  if (!name && products.length === 0) return null;

  return (
    <View style={styles.card}>
      <View style={styles.titleRow}>
        <AppText style={styles.brandName} numberOfLines={1}>
          {name}
        </AppText>
        {onViewAll ? (
          <TouchableOpacity
            onPress={() => onViewAll(campaign)}
            activeOpacity={0.7}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel={`View all from ${name}`}
            style={styles.viewAllBtn}
          >
            <AppText style={styles.viewAllText}>View all</AppText>
            <ChevronRight size={ms(13)} color={parentRamp.base} strokeWidth={2} />
          </TouchableOpacity>
        ) : null}
      </View>

      {maxPct !== null ? (
        <AppText style={styles.discountLabel} numberOfLines={1}>
          Up to {maxPct}% off
        </AppText>
      ) : null}

      <View style={styles.productRow}>
        {products.map((product) => {
          const qty = quantityOf?.(product.id) ?? 0;
          return (
            <AdProductCard
              key={product.id}
              product={product}
              quantity={qty}
              onPress={onProductClick}
              onAdd={onAddToCart}
              onIncrement={
                onUpdateQuantity ? () => onUpdateQuantity(product.id, 1) : undefined
              }
              onDecrement={
                onUpdateQuantity ? () => onUpdateQuantity(product.id, -1) : undefined
              }
            />
          );
        })}
      </View>
    </View>
  );
});

export default BrandCampaignCard;

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#ffffff',
    borderRadius: ms(16),
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.05)',
    padding: hs(10),
    flex: 1,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: hs(8),
  },
  brandName: {
    fontSize: ms(16),
    fontWeight: '600',
    color: '#111827',
    flexShrink: 1,
  },
  viewAllBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  viewAllText: {
    fontSize: ms(12),
    fontWeight: '800',
    color: parentRamp.base,
  },
  discountLabel: {
    fontSize: ms(12),
    fontWeight: '600',
    color: '#B45309',
    marginTop: vs(3),
  },
  productRow: {
    flexDirection: 'row',
    gap: hs(8),
    marginTop: vs(8),
  },
});
