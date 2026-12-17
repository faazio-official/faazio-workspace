import React, { memo, useCallback } from 'react';
import { FlatList, StyleSheet, TouchableOpacity, View } from 'react-native';
import { MapPin } from 'lucide-react-native';
import { hs, ms, vs } from '@/utils/responsive';
import { GUTTER, SPACE } from '@/theme/spacing';
import { useRailCardWidth } from '@/theme/cards';
import AppText from '@/components/AppText';
import { localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import type { StoreRecord } from '@data/directory/stores';
import { foodTheme } from '../constants/theme';
import FoodSectionHeader from './FoodSectionHeader';
import RatingBadge from './RatingBadge';
import RemoteImage from './RemoteImage';

interface FoodSduiStoreRailProps {
  title: string;
  subtitle?: string;
  /** The section's joined Food venues (`directory.stores`), in the Studio's order. */
  stores: StoreRecord[];
  actionLabel?: string;
  onSeeAll?: () => void;
  onStorePress: (store: StoreRecord) => void;
}

interface StoreCardProps {
  store: StoreRecord;
  width: number;
  onPress: (store: StoreRecord) => void;
}

function distanceKmOf(store: StoreRecord): number {
  if (typeof store.distanceKm === 'number' && Number.isFinite(store.distanceKm)) {
    return store.distanceKm;
  }
  const parsed = parseFloat(store.distance);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** One horizontal venue card: cover photo, name, cuisine line, rating and distance. */
const FoodStoreRailCard = memo(function FoodStoreRailCard({ store, width, onPress }: StoreCardProps) {
  const language = useLanguageStore((s) => s.language);
  const name = localizedName(store, language);
  const cuisine = store.categories.slice(0, 2).join(' •');
  const distance = distanceKmOf(store);

  return (
    <TouchableOpacity
      style={[styles.card, { width }]}
      onPress={() => onPress(store)}
      activeOpacity={0.9}
      accessibilityRole="button"
      accessibilityLabel={`${name}${cuisine ? `, ${cuisine}` : ''}${distance > 0 ? `, ${distance.toFixed(1)} km` : ''}`}
    >
      <RemoteImage uri={store.coverImage} variant="restaurant" style={styles.image} />
      <View style={styles.body}>
        <AppText style={styles.name} numberOfLines={1}>
          {name}
        </AppText>
        {cuisine ? (
          <AppText style={styles.cuisine} numberOfLines={1}>
            {cuisine}
          </AppText>
        ) : null}
        <View style={styles.metaRow}>
          <RatingBadge rating={store.rating ?? 0} size="sm" />
          {distance > 0 ? (
            <>
              <MapPin size={ms(11)} color={foodTheme.textMuted} strokeWidth={2.4} />
              <AppText style={styles.metricText}>{distance.toFixed(1)} km</AppText>
            </>
          ) : null}
        </View>
      </View>
    </TouchableOpacity>
  );
});

/**
 * A horizontal Food SDUI venue rail — the Food counterpart of Mart's `LocalVendorRail`: the section
 * header with its "View all" CTA, then a horizontally scrolling strip of restaurant cards.
 */
function FoodSduiStoreRail({
  title,
  subtitle,
  stores,
  actionLabel,
  onSeeAll,
  onStorePress,
}: FoodSduiStoreRailProps) {
  const cardWidth = useRailCardWidth();

  const renderCard = useCallback(
    ({ item }: { item: StoreRecord }) => (
      <FoodStoreRailCard store={item} width={cardWidth} onPress={onStorePress} />
    ),
    [cardWidth, onStorePress],
  );

  if (stores.length === 0) return null;

  return (
    <View style={styles.wrap}>
      <FoodSectionHeader
        title={title}
        subtitle={subtitle}
        actionLabel={actionLabel}
        onSeeAll={onSeeAll}
      />
      <FlatList
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
        testID="food-sdui-store-rail"
        data={stores}
        keyExtractor={(store) => store.id}
        renderItem={renderCard}
        initialNumToRender={3}
        maxToRenderPerBatch={4}
        windowSize={5}
      />
    </View>
  );
}

export default memo(FoodSduiStoreRail);

const styles = StyleSheet.create({
  wrap: {
    marginBottom: SPACE.ITEM,
  },
  scroll: {
    paddingHorizontal: GUTTER,
    paddingBottom: vs(4),
    gap: hs(12),
  },
  card: {
    backgroundColor: foodTheme.card,
    borderRadius: ms(16),
    borderWidth: 1,
    borderColor: foodTheme.cardBorder,
    overflow: 'hidden',
    ...foodTheme.shadowSoft,
  },
  image: {
    width: '100%',
    aspectRatio: 16 / 9,
    backgroundColor: foodTheme.divider,
  },
  body: {
    paddingHorizontal: hs(10),
    paddingTop: vs(8),
    paddingBottom: vs(10),
    gap: vs(3),
  },
  name: {
    fontSize: ms(14),
    fontWeight: '600',
    color: foodTheme.textPrimary,
  },
  cuisine: {
    fontSize: ms(11.5),
    fontWeight: '400',
    color: foodTheme.textSecondary,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(4),
    marginTop: vs(2),
  },
  metricText: {
    fontSize: ms(11),
    fontWeight: '600',
    color: foodTheme.textSecondary,
  },
});
