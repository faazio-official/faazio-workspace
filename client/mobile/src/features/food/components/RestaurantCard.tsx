import React, { memo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import Animated, { useSharedValue, useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { MapPin } from 'lucide-react-native';
import { hs, ms, vs } from '@/utils/responsive';
import { DURATION, RE_EASE_ENTRANCE, SCALE } from '@/theme/motion';
import AppText from '@/components/AppText';
import { localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import { foodTheme } from '../constants/theme';
import type { FoodRestaurant } from '../types';
import RemoteImage from './RemoteImage';
import RatingBadge from './RatingBadge';
import FavoriteButton from './FavoriteButton';
import { formatRating } from '@/components/shared/format';
import { isStoreOpenNow, storeHoursLabel } from '@/utils/storeHours';

interface RestaurantCardProps {
  restaurant: FoodRestaurant;
  onPress?: (restaurant: FoodRestaurant) => void;
}

/**
 * Single-column restaurant row — square image on the LEFT, details on the right.
 * Flat white card: no shadow, no border, compact text (matches the home feed).
 */
const RestaurantCard = memo(function RestaurantCard({ restaurant, onPress }: RestaurantCardProps) {
  const language = useLanguageStore((s) => s.language);
  const restaurantName = localizedName(restaurant, language);
  const closed = !isStoreOpenNow(restaurant);
  const hoursLabel = storeHoursLabel(restaurant);
  const scale = useSharedValue(1);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  const onPressIn = () => {
    scale.value = withTiming(SCALE.press, { duration: DURATION.press, easing: RE_EASE_ENTRANCE });
  };
  const onPressOut = () => {
    scale.value = withTiming(1, { duration: DURATION.press, easing: RE_EASE_ENTRANCE });
  };

  return (
    <Animated.View style={[styles.wrap, animatedStyle]}>
      <TouchableOpacity
        activeOpacity={1}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        onPress={() => onPress?.(restaurant)}
        style={styles.card}
        accessibilityRole="button"
        accessibilityLabel={`${restaurantName}, ${restaurant.cuisine}${
          restaurant.rating > 0 ? `, rated ${formatRating(restaurant.rating)}` : ''
        }${restaurant.distance > 0 ? `, ${restaurant.distance} km away` : ''}`}
      >
        <View style={styles.imageWrap}>
          <RemoteImage
            uri={restaurant.image}
            variant="restaurant"
            style={closed ? [styles.image, styles.imageClosed] : styles.image}
          />
          {closed ? (
            <View style={styles.closedBadge}>
              <AppText style={styles.closedBadgeText}>Closed</AppText>
            </View>
          ) : null}
          <View style={styles.fav}>
            <FavoriteButton id={restaurant.id} size={ms(30)} iconSize={ms(14)} />
          </View>
        </View>

        <View style={styles.details}>
          <View style={styles.nameRow}>
            <AppText style={styles.name} numberOfLines={1}>
              {restaurantName}
            </AppText>
            {/* 0211: the shop declared a pure-vegetarian kitchen — say so on the card itself, the
                same words the seller picked under Stores. */}
            {restaurant.dietaryMode === 'VEG' ? (
              <View style={styles.dietBadge}>
                <AppText style={styles.dietBadgeText}>Pure Veg</AppText>
              </View>
            ) : null}
          </View>
          <AppText style={styles.cuisine} numberOfLines={1}>
            {restaurant.cuisine}
          </AppText>

          <View style={styles.metricsRow}>
            {restaurant.rating > 0 ? (
              <RatingBadge rating={restaurant.rating} size="sm" />
            ) : (
              <View style={styles.newBadge}>
                <AppText style={styles.newBadgeText}>New</AppText>
              </View>
            )}
            {restaurant.distance > 0 ? (
              <>
                <View style={styles.dot} />
                <AppText style={styles.metricText}>{restaurant.distance.toFixed(1)} km</AppText>
              </>
            ) : null}
          </View>

          {restaurant.address ? (
            <View style={styles.locationRow}>
              <MapPin size={ms(10)} color={foodTheme.textMuted} strokeWidth={2.4} />
              <AppText style={styles.address} numberOfLines={1} ellipsizeMode="tail">
                {restaurant.address}
              </AppText>
            </View>
          ) : null}
          {closed ? (
            <AppText style={styles.closedNote} numberOfLines={1}>
              {hoursLabel ? `Closed · ${hoursLabel}` : 'Closed now'}
            </AppText>
          ) : null}
        </View>
      </TouchableOpacity>
    </Animated.View>
  );
});

export default RestaurantCard;

const styles = StyleSheet.create({
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: hs(6) },
  dietBadge: {
    paddingHorizontal: hs(6),
    paddingVertical: vs(1),
    borderRadius: ms(4),
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#15803D',
  },
  dietBadgeText: { fontSize: ms(11), fontWeight: '600', color: '#15803D' },
  wrap: {
    marginBottom: vs(12),
    borderRadius: ms(14),
    backgroundColor: foodTheme.card,
    borderWidth: 1,
    borderColor: foodTheme.cardBorder,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: ms(14),
    padding: hs(10),
    gap: hs(10),
  },
  imageWrap: {
    position: 'relative',
    width: ms(100),
    height: ms(100),
  },
  image: {
    width: '100%',
    height: '100%',
    borderRadius: ms(12),
    backgroundColor: foodTheme.divider,
  },
  /** Closed kitchen: true greyscale (RN `filter`, New Architecture) plus a dim for older devices. */
  imageClosed: {
    filter: [{ grayscale: 1 }],
    opacity: 0.6,
  },
  closedBadge: {
    position: 'absolute',
    top: vs(6),
    right: hs(6),
    backgroundColor: 'rgba(0,0,0,0.72)',
    borderRadius: ms(6),
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
  },
  closedBadgeText: { fontSize: ms(9), fontWeight: '700', color: '#FFFFFF', letterSpacing: 0.3 },
  closedNote: { fontSize: ms(10), fontWeight: '600', color: foodTheme.textMuted, marginTop: vs(2) },
  fav: {
    position: 'absolute',
    top: vs(6),
    right: hs(6),
  },
  details: {
    flex: 1,
    gap: vs(3),
  },
  name: {
    fontSize: ms(14.5),
    fontWeight: '700',
    color: foodTheme.textPrimary,
  },
  cuisine: {
    fontSize: ms(11),
    fontWeight: '400',
    color: foodTheme.textSecondary,
  },
  metricsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(5),
    marginTop: vs(2),
  },
  metricText: {
    fontSize: ms(11),
    fontWeight: '600',
    color: foodTheme.textSecondary,
  },
  newBadge: {
    borderRadius: ms(5),
    paddingHorizontal: hs(6),
    paddingVertical: vs(1),
    backgroundColor: foodTheme.primarySoft,
  },
  newBadgeText: {
    fontSize: ms(11),
    fontWeight: '700',
    color: foodTheme.primaryDeep,
  },
  dot: {
    width: ms(3),
    height: ms(3),
    borderRadius: ms(1.5),
    backgroundColor: foodTheme.dotInactive,
    marginHorizontal: hs(1),
  },
  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(3),
    marginTop: vs(1),
  },
  address: {
    flex: 1,
    fontSize: ms(10.5),
    fontWeight: '400',
    color: foodTheme.textMuted,
  },
});
