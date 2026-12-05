import React, { memo, useEffect, useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { hs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { useRailCardWidth } from '@/theme/cards';
import type { Product } from '@data/types';
import { gateway, type ProductView } from '@/services/api/GatewayClient';
import { useLiveOrigin } from '@/hooks/useLiveLocation';
import type { Coordinates } from '@/services/location';
import { formatDistanceKm } from '@/utils/distance';
import UniversalFeedCard from '@/features/home/cards/UniversalFeedCard';
import { SectionHeader, usePricedProducts } from './common';
import type { SectionProps } from './common';

interface NearbyOffersSectionProps extends SectionProps {
  /** SDUI `nearbyOffers` rows; the district nearby read takes over once it answers. */
  products?: Product[];
  /** Optional explicit origin (SDUI/registry use); otherwise the live fix is used. */
  origin?: Coordinates;
  title?: string;
  accent?: string;
}

/** Project a server nearby row onto the card `Product` shape with a real distance label. */
function toNearbyProduct(p: ProductView): Product {
  const distance = formatDistanceKm(p.distanceKm);
  return {
    id: p.id,
    name: p.name,
    ...(p.nameTa ? { nameTa: p.nameTa } : {}),
    price: p.price,
    emoji: p.emoji,
    image: p.image,
    desc: distance ? `From a store ${distance} away` : p.desc,
    rating: p.rating,
    app: p.app,
    category: p.category,
    badge: p.badge,
    shop: p.shop,
    reviewsCount: p.reviewsCount,
    unit: p.unit,
    originalPrice: p.originalPrice,
    attributes: p.attributes,
    storeId: p.storeId,
    distanceKm: p.distanceKm,
  };
}

function NearbyOffersSection({
  products,
  origin,
  title = 'Nearby Offers',
  accent,
  onProductClick,
  quantityOf,
  onAddToCart,
  onUpdateQuantity,
}: NearbyOffersSectionProps) {
  const liveOrigin = useLiveOrigin();
  const activeOrigin = origin ?? liveOrigin;
  const latitude = activeOrigin?.latitude;
  const longitude = activeOrigin?.longitude;
  // null = no authoritative live response (offline / no fix / first paint) → the server-joined
  // SDUI rows. [] = a gateway answer with no nearby ACTIVE rows → render honestly empty.
  const [live, setLive] = useState<Product[] | null>(null);

  useEffect(() => {
    if (latitude === undefined || longitude === undefined || !gateway.remoteEnabled) {
      setLive(null);
      return;
    }
    let active = true;
    gateway
      .fetchProductsNearby(
        { latitude, longitude },
        { app: 'MART', radiusKm: 25, limit: 6 },
      )
      .then((rows) => {
        if (active) setLive(rows.map(toNearbyProduct));
      })
      .catch(() => {
        if (active) setLive(null);
      });
    return () => {
      active = false;
    };
  }, [latitude, longitude]);

  const source = live ?? products ?? [];
  const priced = usePricedProducts(source);
  const railWidth = useRailCardWidth();
  if (priced.length === 0) return null;

  return (
    <>
      <SectionHeader title={title} accent={accent} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        {priced.map((product) => {
          const quantity = quantityOf?.(product.id) ?? 0;
          return (
            <UniversalFeedCard
              key={product.id}
              product={product}
              variant="rail"
              width={railWidth}
              imageAspect={1}
              showDescription
              quantity={quantity}
              isAdded={quantity > 0}
              showRating={false}
              showBadge={false}
              nameLines={2}
              compactPrice
              onPress={() => onProductClick?.(product)}
              onAdd={() => onAddToCart?.(product)}
              onIncrement={() => onUpdateQuantity?.(product.id, 1)}
              onDecrement={() => onUpdateQuantity?.(product.id, -1)}
            />
          );
        })}
      </ScrollView>
    </>
  );
}

export default memo(NearbyOffersSection);

const styles = StyleSheet.create({
  scroll: {
    paddingLeft: hs(12),
    paddingRight: hs(4),
    paddingBottom: SPACE.BLOCK,
    gap: hs(8),
  },
});
