import React, { memo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { Star, Clock, MapPin, ChevronRight } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import { hs, ms, vs } from '@/utils/responsive';
import { brandRamp } from '@/theme/brandTokens';
import type { StoreProfile } from '@data/types';
import MartImage from './MartImage';
import { formatRating } from '@/components/shared/format';
import { isStoreOpenNow, storeHoursLabel } from '@/utils/storeHours';

const IMG_SIZE = 96;
/** Mart anchor. `base` is a fill only — it cannot carry text or sit on white. */
const MART_YELLOW = brandRamp.MART.base;
/** Mart ink. Use for text and icons on light surfaces. */
const MART_INK = brandRamp.MART.deep;

interface LocalVendorCardProps {
  store: StoreProfile;
  onPress?: (store: StoreProfile) => void;
}

const LocalVendorCard = memo(function LocalVendorCard({
  store,
  onPress,
}: LocalVendorCardProps) {
  const language = useLanguageStore((s) => s.language);
  const storeName = localizedName(store, language);
  const closed = !isStoreOpenNow(store);
  const hoursLabel = storeHoursLabel(store);

  return (
    <TouchableOpacity
      style={styles.card}
      onPress={() => onPress?.(store)}
      activeOpacity={0.94}
      accessibilityRole="button"
      accessibilityLabel={`${storeName}, ${store.distance}${closed ? ', closed' : ''}`}
    >
      <View style={styles.imageWrap}>
        <MartImage
          uri={store.coverImage}
          style={closed ? [styles.image, styles.imageClosed] : styles.image}
        />
        <View style={styles.distanceBadge}>
          <MapPin size={ms(9)} color="#FFFFFF" strokeWidth={2.4} />
          <AppText style={styles.distanceText}>{store.distance}</AppText>
        </View>
        {closed ? (
          <View style={styles.closedBadge}>
            <AppText style={styles.closedBadgeText}>Closed</AppText>
          </View>
        ) : null}
      </View>
      <View style={styles.body}>
        <AppText style={[styles.name, closed ? styles.textClosed : null]} numberOfLines={1}>
          {storeName}
        </AppText>
        <View style={styles.metaRow}>
          <View style={styles.ratingBadge}>
            <Star size={ms(10)} color="#FFFFFF" fill="#FFFFFF" strokeWidth={1.5} />
            <AppText style={styles.ratingText}>{formatRating(store.rating)}</AppText>
          </View>
          <View style={styles.timeRow}>
            <Clock size={ms(10)} color="#666666" strokeWidth={1.8} />
            <AppText style={styles.timeText}>{store.deliveryTime}</AppText>
          </View>
        </View>
        {store.offerTag ? (
          <AppText style={styles.offerText} numberOfLines={1}>
            {store.offerTag}
          </AppText>
        ) : null}
        <View style={styles.ctaRow}>
          {closed ? (
            <AppText style={styles.closedNote} numberOfLines={1}>
              {hoursLabel ? `Closed · ${hoursLabel}` : 'Closed now'}
            </AppText>
          ) : (
            <>
              <AppText style={styles.ctaText}>Visit Store</AppText>
              <ChevronRight size={ms(14)} color={MART_INK} strokeWidth={2.6} />
            </>
          )}
        </View>
      </View>
    </TouchableOpacity>
  );
});

export default LocalVendorCard;

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#EFEFEF',
    borderRadius: ms(12),
    padding: hs(10),
  },
  imageWrap: {
    width: IMG_SIZE,
    height: IMG_SIZE,
    borderRadius: ms(10),
    backgroundColor: '#FAFAFA',
    overflow: 'hidden',
    position: 'relative',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  /** Closed shop: true greyscale (RN `filter`, New Architecture) plus a dim for older devices. */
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
  closedBadgeText: {
    fontSize: ms(9),
    fontWeight: '700',
    color: '#FFFFFF',
    letterSpacing: 0.3,
  },
  closedNote: {
    fontSize: ms(10),
    fontWeight: '600',
    color: '#8A8A8A',
  },
  textClosed: {
    color: '#8A8A8A',
  },
  distanceBadge: {
    position: 'absolute',
    bottom: vs(6),
    left: hs(6),
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: ms(6),
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
    gap: hs(2),
  },
  distanceText: {
    fontSize: ms(9),
    fontWeight: '700',
    color: '#FFFFFF',
  },
  body: {
    flex: 1,
    marginLeft: hs(12),
    gap: vs(6),
  },
  name: {
    fontSize: ms(14),
    fontWeight: '700',
    color: '#1E2022',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
  },
  ratingBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: MART_YELLOW,
    borderRadius: ms(4),
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
    gap: hs(3),
  },
  ratingText: {
    fontSize: ms(10),
    fontWeight: '800',
    color: '#1E2022',
  },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(4),
  },
  timeText: {
    fontSize: ms(10),
    fontWeight: '600',
    color: '#666666',
  },
  ctaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(3),
    alignSelf: 'flex-start',
  },
  offerText: {
    fontSize: ms(9),
    fontWeight: '600',
    color: '#B45309',
  },
  ctaText: {
    fontSize: ms(11),
    fontWeight: '700',
    color: MART_INK,
  },
});
