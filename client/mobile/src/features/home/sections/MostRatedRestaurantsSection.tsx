import React, { memo } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { hs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import type { StoreProfile } from '@data/types';
import type { StoreRecord } from '@data/directory/stores';
import NearbyRestaurantRow from '@/features/food/components/NearbyRestaurantRow';
import { useLiveOrigin } from '@/hooks/useLiveLocation';
import { useStoreDistanceMap } from '@/hooks/useStoreDistanceMap';
import type { LatLng } from '@/utils/distance';
import { haversineKm } from '@/utils/distance';
import { SectionHeader, limitRows, sectionSeeAllHandlers, subAppIdFor } from './common';
import type { SectionProps } from './common';
import { seeAllHeaderProps } from '@/lib/sduiSeeAll';

interface MostRatedRestaurantsSectionProps extends SectionProps {
  /** SDUI-joined stores (directory.stores); absent → the section has no rows (no bundled fallback). */
  stores?: StoreRecord[];
}

interface RestaurantStore {
  id: string;
  name: string;
  nameTa?: string;
  coverImage: string;
  categories: string[];
  rating: number;
  distance: string;
  distanceKm?: number;
  latitude?: number;
  longitude?: number;
  app: StoreProfile['app'];
}

/**
 * Straight-line km from the shopper's live fix, falling back to whatever the row carries. The
 * SDUI store join leaves `distance` empty, so without this the rating badge stands alone.
 */
function rowDistanceKm(store: RestaurantStore, origin: LatLng | null): number {
  if (origin && store.latitude && store.longitude) {
    return haversineKm(origin, { latitude: store.latitude, longitude: store.longitude });
  }
  const carried = store.distanceKm ?? parseFloat(store.distance);
  return Number.isFinite(carried) ? carried : 0;
}

function toRow(store: RestaurantStore, origin: LatLng | null) {
  return {
    id: store.id,
    name: store.name,
    ...(store.nameTa ? { nameTa: store.nameTa } : {}),
    image: store.coverImage,
    cuisine: store.categories[0] ?? 'Restaurant',
    rating: store.rating,
    distance: rowDistanceKm(store, origin),
    priceForTwo: 0,
    tags: [],
    dietType: 'both' as const,
  };
}

/** Store rail: the authored title, its CTA and its `limit` — every value comes from the document. */
function MostRatedRestaurantsSection({
  stores,
  title,
  subtitle,
  accent,
  limit,
  seeAllLabel,
  seeAllRoute,
  seeAllSection,
  onLaunchSubApp,
  onOpenDeals,
  onOpenFoodCategory,
  onOpenCategoryDrillIn,
  onOpenSectionList,
  onOpenStoreList,
}: MostRatedRestaurantsSectionProps) {
  const origin = useLiveOrigin();
  // 25 km service radius: a Home venue rail never lists a shop beyond it (an unknown store id or
  // an unanswered directory read stays visible — the radius never blanks the rail).
  const storeDistances = useStoreDistanceMap();
  const allRows: RestaurantStore[] = stores ?? [];
  const source: RestaurantStore[] = allRows.filter((store) =>
    storeDistances.isWithinRadius(store.id),
  );
  const topRated = [...source].sort((a, b) => b.rating - a.rating);
  // No stores → no section. An empty "Most Rated" header with a blank rail is
  // worse than not rendering it.
  if (topRated.length === 0) return null;
  return (
    <>
      <SectionHeader
        title={title ?? ''}
        subtitle={subtitle}
        accent={accent}
        {...seeAllHeaderProps(
          // The CTA's store list is the same in-radius set the rail draws.
          {
            ...(seeAllSection ?? { kind: 'storeRail', title, seeAllLabel, seeAllRoute }),
            stores: source,
          },
          'FOOD',
          sectionSeeAllHandlers({
            onLaunchSubApp,
            onOpenDeals,
            onOpenFoodCategory,
            onOpenCategoryDrillIn,
            onOpenSectionList,
            onOpenStoreList,
          }),
        )}
      />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        {limitRows(topRated, limit).map((store) => (
          <NearbyRestaurantRow
            key={store.id}
            restaurant={toRow(store, origin)}
            style={styles.railItem}
            onPress={() => onLaunchSubApp(subAppIdFor(store.app))}
          />
        ))}
      </ScrollView>
    </>
  );
}

export default memo(MostRatedRestaurantsSection);

const styles = StyleSheet.create({
  scroll: {
    paddingLeft: hs(12),
    paddingRight: hs(4),
    paddingBottom: SPACE.BLOCK,
  },
  railItem: {
    width: hs(280),
    marginHorizontal: 0,
    marginRight: hs(12),
    marginBottom: 0,
  },
});